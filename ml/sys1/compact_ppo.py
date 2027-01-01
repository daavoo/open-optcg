"""Self-play PPO for the small scorer (`compact.py`).

    .venv/bin/python -m sys1.compact_ppo --init checkpoints/compact-bc --out checkpoints/compact-ppo

The text scorer trains on a few hundred decisions a second against a policy
gradient whose noise scale is tens of thousands of decisions; this trainer
exists to spend samples instead. The small model plays both seats of most
games, and both seats' decisions are trained on, so a self-play game gives
twice the data of a game against a frozen opponent.

Games are split into two groups that alternate: the GPU scores one group's
decisions while the native Rust workers play the other's forward. Each decision
keeps the probability and value of the weights that chose it, so a game can
span an update; decisions more than `MAX_STALENESS` versions old are not
trained on. Rewards are the result alone, +1 or -1: see `outcome`.

Self-play and `--league` (against a frozen checkpoint in `League` or a
specialist adapter) share the slots; `--leader` narrows the learner seat for
single-Leader adapter training.

A run can be stopped and continued: it writes `<out>/resume` after every
`--resume-every` iterations, and after the iteration in progress when it is
sent SIGTERM or SIGINT, and the same command run again continues from there
(`resume_identity`, `save_resume`).
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import shutil
import signal
import sys
import threading
import time
from contextlib import nullcontext
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from . import timers
from .compact import (
    AUX_DIM,
    CARD_NUMBERS,
    CARD_VECTORS_FILE,
    CARD_VOCAB_FILE,
    COMPACT_VERSION,
    FEATURES,
    GLOBAL_NUMBERS,
    HIDDEN_INDICES,
    KINDS,
    OPTION_NUMBERS,
    V6_ZONES,
    V9_OPTION_NUMBERS,
    ZONES,
    BatchedLoraHandle,
    BatchedLoraPolicy,
    CompactCorpus,
    CompactPolicy,
    CompactScorer,
    add_lora,
    cards_of,
    check_version,
    collate,
    configure_torch,
    default_device,
    globals_of,
    kinds_of,
    known_cards,
    known_globals,
    known_options,
    known_zones,
    load_card_vectors,
    load_card_vocab,
    load_safetensors,
    load_widened,
    lora_layers,
    mask_play_payoff,
    merge_lora,
    options_of,
    resolve_compute_dtype,
    save_card_vocab,
    save_model_weights,
    should_compile,
    size_order,
    synchronize_device,
    zones_of,
)
from .evaluate import DeckFilter, catalog, deck_leaders, deck_variants, head_to_head
from .timers import timed


def outcome(result: dict, seat: str) -> float:
    """The reward a finished bridge game pays `seat`: +1 for a win, -1 for a loss.

    A game cut off at the bridge's action cap has no winner; `capped` names the
    seat whose turn it was, which loses the stall. 0 is left for a result with
    neither field, which only a game the engine threw on produces.
    """
    if result.get("winner") is not None and not result.get("truncated"):
        return 1.0 if result["winner"] == seat else -1.0
    capped = result.get("capped")
    if capped is None:
        return 0.0
    return -1.0 if capped == seat else 1.0


def gae(records: list[dict], lam: float, gamma: float = 1.0) -> tuple[np.ndarray, np.ndarray]:
    """GAE over each game's scorer decisions, in play order."""
    games: dict[int, list[int]] = {}
    for index, record in enumerate(records):
        games.setdefault(record["traj"], []).append(index)
    adv = np.zeros(len(records), dtype=np.float32)
    for members in games.values():
        running, next_value = 0.0, 0.0
        for i in reversed(members):
            delta = records[i]["reward"] + gamma * next_value - records[i]["value"]
            running = delta + gamma * lam * running
            adv[i] = running
            next_value = records[i]["value"]
    values = np.array([r["value"] for r in records], dtype=np.float32)
    return adv, adv + values


def learning_rate(schedule: str, iteration: int, iterations: int, peak: float, final: float,
                  warmup: float = 0.0, lr_div: float = 10.0) -> float:
    """The rate for `iteration` (from 1) of `iterations`.

    With `warmup > 0`, the first `warmup` share of the run ramps linearly from
    `peak / lr_div` to `peak` so Adam's second moments settle before full steps
    are taken; after warmup, `constant` holds `peak` and `linear` decays from
    `peak` to `final`.
    """
    t = (iteration - 1) / max(iterations - 1, 1)
    if warmup > 0.0 and t < warmup:
        start = peak / max(lr_div, 1.0)
        return start + (peak - start) * (t / warmup)
    if schedule == "constant":
        return peak
    decay_t = (t - warmup) / max(1.0 - warmup, 1e-9) if warmup > 0.0 else t
    return peak + (final - peak) * decay_t


class League:
    """Frozen opponents for the learner, picked by prioritised fictitious
    self-play (AlphaStar's PFSP): member `m` is drawn with weight
    `(1 - P[learner beats m]) ** power`, so the games go to the opponents the
    learner has not yet beaten, and one it beats every time is left alone
    without being forgotten.

    P is read off the training games themselves, sampled play on both sides,
    as a decayed count with a uniform prior: the learner moves, so an old
    result should fade. Members are kept as policies, and one evicted while a
    game against it is in flight still finishes that game.
    """

    def __init__(self, rng, power: float = 2.0, decay: float = 0.995, size: int = 16, on_evict=None):
        self.rng, self.power, self.decay, self.size = rng, power, decay, size
        self.on_evict = on_evict
        self.members: dict[str, dict] = {}

    def add(self, name: str, policy, path: Path | None = None) -> None:
        # `path`, the member's checkpoint, is what a resumed run reloads it from.
        self.members[name] = {"policy": policy, "path": str(path.resolve()) if path else None, "wins": 0.0, "games": 0.0}
        if len(self.members) > self.size:
            # The one the learner beats most teaches least. The newcomer has
            # only its prior, so it is not the one judged.
            victim = max((n for n in self.members if n != name), key=self.win_rate)
            evicted = self.members.pop(victim)
            if self.on_evict is not None:
                self.on_evict(evicted["policy"])

    def win_rate(self, name: str) -> float:
        m = self.members[name]
        return (m["wins"] + 1) / (m["games"] + 2)

    def pick(self) -> tuple[str, object]:
        names = list(self.members)
        weights = np.array([(1 - self.win_rate(n)) ** self.power for n in names])
        name = names[int(self.rng.choice(len(names), p=weights / weights.sum()))]
        return name, self.members[name]["policy"]

    def record(self, name: str, won: bool) -> None:
        if name in self.members:
            m = self.members[name]
            m["wins"] = m["wins"] * self.decay + won
            m["games"] = m["games"] * self.decay + 1

    def table(self) -> dict[str, list[float]]:
        return {n: [round(self.win_rate(n), 3), round(m["games"], 1)] for n, m in self.members.items()}

    def state(self) -> dict:
        # In order: `pick` draws an index into the members as they were added.
        return {"rng": self.rng.bit_generator.state,
                "members": [[n, m["path"], m["wins"], m["games"]] for n, m in self.members.items()]}

    def restore(self, state: dict, load) -> None:
        """The members, their results and the generator `state` recorded;
        `load` reads a member's policy back from its checkpoint."""
        self.rng.bit_generator.state = state["rng"]
        self.members = {name: {"policy": load(Path(path)), "path": path, "wins": wins, "games": games}
                        for name, path, wins, games in state["members"]}


class LivePolicy(CompactPolicy):
    """`CompactPolicy` over an in-memory `CompactScorer` snapshot."""

    def __init__(
        self,
        model: CompactScorer,
        device: torch.device | None = None,
        compile: bool | None = None,
        zones: int = ZONES,
        globs: int = GLOBAL_NUMBERS,
        opts: int = OPTION_NUMBERS,
        card_nums: int = CARD_NUMBERS,
        play_payoff: bool = False,
        card_vocab: tuple[str, ...] | None = None,
    ):
        self.model = model
        self.device = device or next(model.parameters()).device
        self.compile = should_compile(compile, self.device)
        self.zones = zones
        self.globs = globs
        self.opts = opts
        self.card_nums = card_nums
        self.play_payoff = play_payoff
        self.card_vocab = card_vocab
        self.render = None
        self.model.to(self.device)
        self.model.eval()
        for p in self.model.parameters():
            p.requires_grad_(False)
        self.refresh()

    def sync_from(self, src_model: CompactScorer) -> None:
        with torch.no_grad():
            for dst, src in zip(self.model.parameters(), src_model.parameters(), strict=True):
                dst.copy_(src)

    def refresh(self) -> None:
        def _fwd(batch: dict[str, torch.Tensor]):
            return self.model(batch)

        self._forward = torch.compile(_fwd, dynamic=True) if self.compile else _fwd


class TeacherEntry:
    """CPU-cached merged teacher weights and metadata for `TeacherPool`."""

    def __init__(
        self,
        key: str,
        arch_key: tuple,
        weights: dict[str, torch.Tensor],
        card_vectors: np.ndarray | None,
        lacks_v10: bool,
    ):
        self.key = key
        self.arch_key = arch_key
        self.weights = weights
        self.card_vectors = card_vectors
        self.lacks_v10 = lacks_v10


class TeacherPool:
    """Stores merged teacher weights on CPU and shares one compiled GPU runner
    per architecture so kickstarting across many specialists uses 1x VRAM and
    compiles once."""

    def __init__(self, device: torch.device, compile: bool):
        self.device = device
        self.compile = compile
        self.entries: dict[str, TeacherEntry] = {}
        self._runners: dict[tuple, tuple[LivePolicy, str | None]] = {}

    def load(self, checkpoint: Path) -> TeacherEntry:
        key = str(checkpoint.resolve())
        if key in self.entries:
            return self.entries[key]
        cfg = json.loads((checkpoint / "config.json").read_text())
        check_version(cfg, checkpoint)
        zones = zones_of(cfg)
        globs = globals_of(cfg)
        opts = options_of(cfg)
        card_nums = cards_of(cfg)
        card_vocab = load_card_vocab(checkpoint, cfg)
        kinds = kinds_of(cfg)
        play_payoff = bool(cfg.get("play_payoff", False))
        card_vectors_np = load_card_vectors(checkpoint) if cfg.get("card_vectors") else None
        cpu_pol = CompactPolicy(checkpoint, device="cpu", compile=False)
        if lora_layers(cpu_pol.model):
            merge_lora(cpu_pol.model)
        opt_w = cpu_pol.model.option_num.layers[0].weight
        lacks_v10 = (
            opts <= V9_OPTION_NUMBERS
            or float(opt_w[:, V9_OPTION_NUMBERS:].abs().max().item()) < 1e-7
        )
        weights = {
            k: v.detach().to(device="cpu", dtype=torch.float32).contiguous()
            for k, v in cpu_pol.model.state_dict().items()
        }
        arch_key = (
            cfg["cards"],
            cfg["d"],
            cfg["layers"],
            cfg["heads"],
            zones,
            cfg.get("aux", 0),
            globs,
            opts,
            card_nums,
            kinds,
            card_vectors_np.shape if card_vectors_np is not None else None,
            card_vocab,
            bool(cfg.get("leader_adaln", False)),
            bool(cfg.get("opp_leader_adaln", False)),
            play_payoff,
        )
        entry = TeacherEntry(
            key=key,
            arch_key=arch_key,
            weights=weights,
            card_vectors=card_vectors_np,
            lacks_v10=lacks_v10,
        )
        self.entries[key] = entry
        if arch_key not in self._runners:
            runner_model = CompactScorer(
                cfg["cards"],
                cfg["d"],
                cfg["layers"],
                cfg["heads"],
                compute=torch.float32,
                zones=zones,
                aux=cfg.get("aux", 0),
                globs=globs,
                opts=opts,
                card_nums=card_nums,
                kinds=kinds,
                card_vectors=card_vectors_np,
                leader_adaln=bool(cfg.get("leader_adaln", False)),
                opp_leader_adaln=bool(cfg.get("opp_leader_adaln", False)),
            )
            runner_model.load_state_dict(weights, strict=True)
            runner = LivePolicy(
                runner_model,
                device=self.device,
                compile=self.compile,
                zones=zones,
                globs=globs,
                opts=opts,
                card_nums=card_nums,
                play_payoff=play_payoff,
                card_vocab=card_vocab,
            )
            self._runners[arch_key] = (runner, key)
        return entry

    def score(
        self,
        entry: TeacherEntry,
        decisions: list[dict],
        chunk: int | None = None,
    ) -> tuple[list[np.ndarray], np.ndarray]:
        runner, loaded_key = self._runners[entry.arch_key]
        if loaded_key != entry.key:
            with torch.no_grad():
                state = runner.model.state_dict()
                for name, src in entry.weights.items():
                    state[name].copy_(src)
                if entry.card_vectors is not None and runner.model.card_vectors is not None:
                    runner.model.card_vectors.copy_(torch.from_numpy(entry.card_vectors))
            self._runners[entry.arch_key] = (runner, entry.key)
        return runner.score(decisions, chunk=chunk)


def losses(
    model: CompactScorer,
    batch: dict[str, torch.Tensor],
    ent_w: torch.Tensor,
    clip: float,
    value_coef: float,
    aux_coef: float = 0.0,
    kick_coef: float = 0.0,
):
    if aux_coef:
        logits, values, aux = model(batch, with_aux=True)
        aux_loss = ((aux - batch["aux_target"]) ** 2).mean()
    else:
        logits, values = model(batch)
        aux_loss = logits.new_zeros(())
    logp_all = logits - torch.logsumexp(logits, dim=-1, keepdim=True)
    if "temp_power" in batch:
        scaled_logits = torch.where(batch["option_mask"], logits * batch["temp_power"].unsqueeze(-1), logits)
        logp_beh_all = scaled_logits - torch.logsumexp(scaled_logits, dim=-1, keepdim=True)
        logp = torch.gather(logp_beh_all, -1, batch["chosen"].unsqueeze(-1)).squeeze(-1)
    else:
        logp = torch.gather(logp_all, -1, batch["chosen"].unsqueeze(-1)).squeeze(-1)
    log_ratio = logp - batch["old_logp"]
    ratio = torch.exp(log_ratio)
    advantage = batch["advantage"]
    policy_loss = -torch.minimum(ratio * advantage, torch.clamp(ratio, 1.0 - clip, 1.0 + clip) * advantage).mean()
    value_loss = ((values - batch["returns"]) ** 2).mean()
    probs = torch.exp(logp_all) * batch["option_mask"].to(logp_all.dtype)
    entropy = -(probs * torch.where(batch["option_mask"], logp_all, 0.0)).sum(dim=-1).mean()
    approx_kl = ((ratio - 1.0) - log_ratio).mean()
    clipped = ((ratio - 1.0).abs() > clip).float().mean()
    # Kickstarting (`--teacher`): on a decision whose deck has a specialist,
    # `probs` holds the specialist's policy and the learner is pulled toward
    # it by cross-entropy; every other row's `probs` is zero and adds nothing.
    # Averaged over the whole batch, so each such row weighs what a PPO row does;
    # `kick_w` is this iteration's weight (`--kick` annealed to `--kick-final`).
    kick_rows = -(batch["probs"] * torch.where(batch["option_mask"], logp_all, 0.0)).sum(dim=-1)
    kick_loss = kick_rows.mean()
    kick_term = (batch["kick_w"] * kick_rows).mean() if kick_coef else logits.new_zeros(())
    loss = (
        policy_loss
        + value_coef * value_loss
        - ent_w * entropy
        + aux_coef * aux_loss
        + kick_term
    )
    return loss, torch.stack([policy_loss, value_loss, entropy, approx_kl, clipped, aux_loss, kick_loss]).detach()


META_TEMPER = 0.8
META_FLOOR = 0.05


class Rollouts:
    """`concurrent` games in flight in two alternating groups.

    Each move sent carries the spec of the game to start in its slot should
    the move end the one there (`next`), so no reset is ever sent while the
    other group's step is in flight. A slot whose replacement fails to start
    is relaunched by `relaunch`, once nothing is in flight.

    Both seats draw Leaders symmetrically from `meta_weights` (tempered with
    `META_TEMPER = 0.8` and mixed with `META_FLOOR = 0.05`, or uniform if
    omitted) and pick a variant uniformly at random from that Leader's builds.
    Passing `leader` (as `<LEADER>` or `<LEADER>#<index>`) pins the learner
    seat for single-Leader adapter training.
    """

    def __init__(
        self, env, concurrent: int, workers: int, rng, seed: str,
        league: League | None = None, league_share: float = 0.0,
        leader: str | None = None, deck_ids: list[str] | None = None,
        mirror: float = 0.0,
        teachers: dict[str, object] | None = None,
        specialists: dict[str, object] | None = None, exploiter_share: float = 0.0,
        variants: dict[str, list[str]] | None = None,
        meta_weights: dict[str, float] | None = None,
        leaders_map: dict[str, str] | None = None,
        explore_eps: float = 0.0,
        gpu_lock: threading.Lock | None = None,
        rollout_chunk: int | None = None,
    ):
        self.env, self.concurrent, self.workers, self.rng, self.seed = env, concurrent, workers, rng, seed
        self.explore_eps = float(explore_eps)
        self.gpu_lock = gpu_lock
        self.rollout_chunk = rollout_chunk
        self.league, self.league_share = league, league_share if league else 0.0
        self.deck_ids = list(deck_ids or [])
        self.mirror = mirror
        self.teachers = teachers or {}
        self.specialists = specialists or {}
        self.variants = {base: list(ids) for base, ids in (variants or {}).items() if ids}
        self.leaders_map = leaders_map or {}

        # Leader -> all unique builds (`[default, *variants]`), and build -> Leader.
        self.leader_decks: dict[str, list[str]] = {}
        self.leader_of_deck: dict[str, str] = {}
        for base in self.deck_ids:
            ldr = self.leaders_map.get(base) or base.split("#", 1)[0]
            builds = self.leader_decks.setdefault(ldr, [])
            for d in (base, *self.variants.get(base, ())):
                if d not in builds:
                    builds.append(d)
                self.leader_of_deck[d] = ldr
        self.leaders = sorted(self.leader_decks)
        if not self.leaders:
            raise ValueError("Rollouts requires a non-empty deck pool")

        # Optional single-Leader or single-build pin (`--leader OP18-060` or `OP18-060#0`).
        self.pilot_leader: str | None = None
        self.pilot_exact: str | None = None
        if leader:
            if "#" in leader:
                ldr = self.leader_of_deck.get(leader)
                if ldr is None:
                    raise SystemExit(f"--leader {leader}: unknown deck build")
                self.pilot_leader = ldr
                self.pilot_exact = leader
            else:
                if leader not in self.leader_decks:
                    raise SystemExit(f"--leader {leader}: unknown Leader")
                self.pilot_leader = leader

        # Single symmetric Leader distribution shared identically by both seats.
        if meta_weights:
            raw = np.array([max(float(meta_weights.get(ldr, 0.0)), 0.0) ** META_TEMPER for ldr in self.leaders], dtype=np.float64)
            total = raw.sum()
            if total <= 0:
                self.leader_p = np.full(len(self.leaders), 1.0 / len(self.leaders), dtype=np.float64)
            else:
                norm = raw / total
                self.leader_p = (1.0 - META_FLOOR) * norm + META_FLOOR / len(self.leaders)
        else:
            self.leader_p = np.full(len(self.leaders), 1.0 / len(self.leaders), dtype=np.float64)
        self.leader_w = {ldr: float(self.leader_p[i]) for i, ldr in enumerate(self.leaders)}

        self.exploiter_share = exploiter_share if (self.specialists and self.leaders) else 0.0
        self.specialist_leaders = (
            [ldr for ldr in self.leaders if ldr in self.specialists]
            if self.exploiter_share else []
        )

        self.generation = [0] * concurrent
        self.learner: dict[int, set[str]] = {}
        self.steps: dict[tuple[int, str], list[dict]] = {}
        self.open: dict[int, dict] = {}
        self.upcoming: dict[int, dict] = {}
        self.dead: list[int] = []
        self.game: dict[int, str] = {}
        self.kind: dict[int, str] = {}
        self.decks: dict[int, dict[str, str]] = {}
        self.opponent: dict[int, tuple[str, str, object]] = {}
        self.results = {"self_games": 0, "league_games": 0, "league_won": 0,
                        "truncated": 0, "failed": 0,
                        "specialist_games": 0, "specialist_won": 0,
                        "exploiter_games": 0, "exploiter_won": 0}

    def group(self, slot: int) -> int:
        # Each worker holds games of both groups, so neither phase idles half of them.
        return (slot // self.workers) % 2

    def pick_build(self, leader: str, pinned: str | None = None) -> str:
        if pinned is not None:
            return pinned
        builds = self.leader_decks[leader]
        if len(builds) == 1:
            return builds[0]
        return str(self.rng.choice(builds))

    def next_spec(self, slot: int) -> dict:
        """The game to start in `slot` next."""
        if slot not in self.upcoming:
            draw = self.rng.random()
            share = self.league_share + self.exploiter_share
            seat = "p1" if self.rng.random() < 0.5 else "p2"
            other = "p2" if seat == "p1" else "p1"
            opponent = None
            if draw < self.league_share:
                kind, seats = "league", {seat}
                opponent = (other, *self.league.pick())
            elif draw < share:
                kind, seats = "exploiter", {seat}
            else:
                kind, seats = "self", {"p1", "p2"}

            mine_leader = self.pilot_leader or str(self.rng.choice(self.leaders, p=self.leader_p))
            if kind == "self" and self.pilot_leader:
                their_leader = self.pilot_leader
            elif kind == "exploiter" and self.specialist_leaders:
                pool = self.specialist_leaders
                pw = np.array([self.leader_w[ldr] for ldr in pool], dtype=np.float64)
                their_leader = str(self.rng.choice(pool, p=pw / pw.sum()))
            elif self.mirror > 0 and self.rng.random() < self.mirror:
                their_leader = mine_leader
            else:
                their_leader = str(self.rng.choice(self.leaders, p=self.leader_p))

            mine = self.pick_build(mine_leader, self.pilot_exact)
            theirs = self.pick_build(their_leader, self.pilot_exact if (kind == "self" and self.pilot_exact) else None)
            decks = {seat: mine, other: theirs}

            if (kind == "exploiter" or (kind == "league" and self.pilot_leader)) and (specialist := self.specialist_for(their_leader)):
                opponent = (other, *specialist)
            spec = {"id": slot, **decks, "rules": "none", "seed": f"{self.seed}-{slot}-{self.generation[slot]}"}
            if opponent is not None and isinstance(opponent[2], int):
                spec["frozen"] = {opponent[0]: {"scorerId": opponent[2], "sample": True}}
            self.generation[slot] += 1
            self.upcoming[slot] = {"seats": seats, "spec": spec, "kind": kind, "opponent": opponent}
        return self.upcoming[slot]

    def specialist_for(self, key: str) -> tuple[str, object] | None:
        """The opponent seat's policy when its Leader has a specialist
        (`--opponent-adapters`), as `(name, policy)`; `key` is a deck or a Leader."""
        leader = self.leader_of_deck.get(key) or self.leaders_map.get(key) or key.split("#", 1)[0]
        policy = self.specialists.get(leader)
        return (f"specialist:{leader}", policy) if policy is not None else None

    def begin(self, slot: int) -> None:
        """The slot's upcoming game has started: its seats and trajectories begin."""
        upcoming = self.upcoming.pop(slot)
        self.learner[slot] = upcoming["seats"]
        self.game[slot] = upcoming["spec"]["seed"]
        self.kind[slot] = upcoming["kind"]
        played = {seat: upcoming["spec"][seat] for seat in ("p1", "p2")}
        self.decks[slot] = {
            seat: self.leader_of_deck.get(deck, deck.split("#", 1)[0])
            for seat, deck in played.items()
        }
        if upcoming["opponent"]:
            self.opponent[slot] = upcoming["opponent"]
        for seat in upcoming["seats"]:
            self.steps[(slot, seat)] = []

    def relaunch(self) -> list[list[dict]]:
        """Start games in dead slots; call only with no step in flight."""
        slots, self.dead = self.dead, []
        if not slots:
            return []
        specs = [self.next_spec(slot)["spec"] for slot in slots]
        for slot in slots:
            self.begin(slot)
        return self.settle(self.env.reset(specs))

    def settle(self, results: list[dict]) -> list[list[dict]]:
        finished = []
        pending_q = list(results)
        while pending_q:
            r = pending_q.pop()
            if not r["done"]:
                self.open[r["id"]] = r
                continue
            slot = r["id"]
            seats = self.learner.pop(slot, set())
            kind = self.kind.pop(slot, None)
            self.decks.pop(slot, None)
            opponent = self.opponent.pop(slot, None)
            trajectories = [self.steps.pop((slot, seat), []) for seat in seats]
            if "failed" in r:
                self.results["failed"] += 1
            elif seats:
                truncated = r["truncated"] or r["winner"] is None
                self.results["truncated"] += int(truncated)
                if kind == "self":
                    self.results["self_games"] += 1
                else:
                    won = not truncated and r["winner"] in seats
                    self.results[f"{kind}_games"] += 1
                    self.results[f"{kind}_won"] += int(won)
                    if opponent and not truncated:
                        self.league.record(opponent[1], won)
                        if opponent[1].startswith("specialist:"):
                            self.results["specialist_games"] += 1
                            self.results["specialist_won"] += int(won)
                for seat, steps in zip(seats, trajectories):
                    if steps:
                        steps[-1]["reward"] = outcome(r, seat)
                        finished.append(steps)
            if "next" in r:
                self.begin(slot)
                pending_q.append(r["next"])
            else:
                self.dead.append(slot)
        return finished

    def start(self) -> list[list[dict]]:
        self.dead = list(range(self.concurrent))
        return self.relaunch()

    def play(self, policy, version: int, group: int) -> list[int] | None:
        """Score `group`'s open decisions and send its moves; returns the workers to read."""
        mine = [r for slot, r in self.open.items() if self.group(slot) == group]
        if not mine:
            return None
        for r in mine:
            del self.open[r["id"]]
        # Group by encoding signature so each signature does one CPU collate,
        # one H2D transfer, and zero-copy contiguous slicing per runner.
        by_sig: dict[tuple[int, int, int, int, bool], list[tuple[dict, object, int, bool]]] = {}
        for r in mine:
            opponent = self.opponent.get(r["id"])
            if opponent and opponent[0] == r["seat"] and not isinstance(opponent[2], int):
                chooser = opponent[2]
            else:
                chooser = policy
            if chooser is policy:
                runner, slot, is_learner = policy, -1, r["seat"] in self.learner[r["id"]]
            elif isinstance(chooser, BatchedLoraHandle):
                runner, slot, is_learner = chooser.runner, chooser.slot, False
            else:
                runner, slot, is_learner = chooser, -1, False
            sig = (
                runner.zones,
                runner.globs,
                runner.opts,
                runner.card_nums,
                bool(getattr(runner, "play_payoff", False)),
                getattr(runner, "card_vocab", None),
            )
            by_sig.setdefault(sig, []).append((r, runner, slot, is_learner))

        chunk = self.rollout_chunk or (512 if policy.device.type == "cuda" else 128)
        prepared: list[tuple[list[tuple[dict, object, int, bool]], CompactCorpus, dict[str, torch.Tensor], list[tuple[object, int, int]]]] = []
        for (zones, globs, opts, card_nums, play_payoff, card_vocab), items in by_sig.items():
            items.sort(key=lambda item: (id(item[1]), item[2]))
            decisions = [item[0] for item in items]
            with timed("corpus"):
                if not play_payoff:
                    decisions = mask_play_payoff(decisions)
                corpus = CompactCorpus.from_records(
                    known_cards(
                        known_options(
                            known_globals(known_zones(decisions, zones), globs),
                            opts,
                        ),
                        card_nums,
                    ),
                    for_inference=True,
                    card_vocab=card_vocab,
                )
            has_batched = any(isinstance(item[1], BatchedLoraPolicy) for item in items)
            extras = (
                {"adapter_idx": np.array([max(item[2], 0) for item in items], dtype=np.int64)}
                if has_batched
                else None
            )
            with timed("collate"):
                cpu_batch = collate(
                    corpus,
                    np.arange(len(decisions), dtype=np.int64),
                    extras=extras,
                    device=None,
                    include_targets=False,
                )
            spans: list[tuple[object, int, int]] = []
            start = 0
            while start < len(items):
                runner = items[start][1]
                end = start + 1
                while end < len(items) and items[end][1] is runner:
                    end += 1
                spans.append((runner, start, end))
                start = end
            prepared.append((items, corpus, cpu_batch, spans))

        # Queue every runner's forward passes before synchronizing once.
        queued: list[tuple[list[tuple[dict, object, int, bool]], CompactCorpus, list[tuple[int, int, torch.Tensor, torch.Tensor]]]] = []
        ctx = self.gpu_lock if self.gpu_lock is not None else nullcontext()
        with ctx:
            with torch.no_grad():
                for items, corpus, cpu_batch, spans in prepared:
                    if policy.device.type != "cpu":
                        with timed("h2d"):
                            dev_batch = {k: v.to(policy.device) for k, v in cpu_batch.items()}
                    else:
                        dev_batch = cpu_batch
                    pending: list[tuple[int, int, torch.Tensor, torch.Tensor]] = []
                    for runner, s0, s1 in spans:
                        is_batched = isinstance(runner, BatchedLoraPolicy)
                        for sub0 in range(s0, s1, chunk):
                            sub1 = min(sub0 + chunk, s1)
                            sub = {
                                k: v[sub0:sub1]
                                for k, v in dev_batch.items()
                                if is_batched or k != "adapter_idx"
                            }
                            logits, value = runner._forward(sub)
                            pending.append((sub0, sub1, F.softmax(logits, dim=-1), value))
                    queued.append((items, corpus, pending))
            with timed("gpu"):
                synchronize_device(policy.device)
            unbatched: list[tuple[list[tuple[dict, object, int, bool]], list[np.ndarray], np.ndarray]] = []
            with timed("unbatch"):
                for items, corpus, pending in queued:
                    n = len(items)
                    probs: list[np.ndarray] = [np.empty(0)] * n
                    values = np.zeros(n, dtype=np.float32)
                    for sub0, sub1, p, v in pending:
                        p_np = p.float().cpu().numpy()
                        v_np = v.float().cpu().numpy()
                        for off in range(sub1 - sub0):
                            idx = sub0 + off
                            probs[idx] = p_np[off, : corpus.options(idx)]
                            values[idx] = v_np[off]
                    unbatched.append((items, probs, values))

        actions: dict[int, int] = {}
        for items, probs, values in unbatched:
            with timed("sample"):
                draws = self.rng.random(len(items))
                for (r, _runner, _slot, is_learner), p, v, u in zip(items, probs, values, draws):
                    eps = self.explore_eps if is_learner else 0.0
                    power = max(1.0 - eps, 0.1) if (is_learner and eps > 0.0 and len(p) > 1) else 1.0
                    if power < 1.0:
                        p64 = np.maximum(np.asarray(p, dtype=np.float64), 1e-12) ** power
                        cumulative = np.cumsum(p64, dtype=np.float64)
                        action = min(int(np.searchsorted(cumulative, u * cumulative[-1], side="right")), len(p64) - 1)
                        chosen_prob = float(p64[action] / max(cumulative[-1], 1e-12))
                    else:
                        cumulative = np.cumsum(p, dtype=np.float64)
                        action = min(int(np.searchsorted(cumulative, u * cumulative[-1], side="right")), len(p) - 1)
                        chosen_prob = float(p[action] / max(cumulative[-1], 1e-12))
                    actions[r["id"]] = action
                    if is_learner:
                        hidden = {"hidden": np.asarray(r["privileged"], dtype=np.float32)[list(HIDDEN_INDICES)]} if "privileged" in r else {}
                        self.steps[(r["id"], r["seat"])].append({**hidden,
                            "compact": r["compact"], "seat": r["seat"], "game_seed": self.game[r["id"]], "deck": self.decks[r["id"]][r["seat"]], "chosen": action, "old_logp": float(np.log(max(chosen_prob, 1e-12))),
                            "temp_power": float(power),
                            "value": float(v), "reward": 0.0, "version": version,
                        })
        # Active slots step via binary `optcg_env_step_fast`; only finished slots reset.
        dead_slots, self.dead = self.dead, []
        resets: list[dict] = []
        for slot in dead_slots:
            resets.append(self.next_spec(slot)["spec"])
            self.begin(slot)
        return self.env.send_step(actions, resets=resets or None)

    def collect(self, policy, version: int, decisions: int, batch: list[list[dict]],
                until: threading.Event | None = None) -> list[list[dict]]:
        """Play until `batch` holds `decisions` decisions from finished games,
        or until `until` is set; returns it with nothing left in flight, so the
        caller may update the weights. Games still running carry on into the
        next call."""
        collected = sum(map(len, batch))
        pending: list[list[int] | None] = [None, None]
        while collected < decisions and not (until is not None and until.is_set()):
            # Group 0 scored while group 1's moves are played, and the other way round.
            for group in (0, 1):
                if pending[group] is not None:
                    with timed("env"):
                        results = self.env.receive(pending[group])
                    with timed("settle"):
                        finished = self.settle(results)
                    pending[group] = None
                    batch.extend(finished)
                    collected += sum(map(len, finished))
                pending[group] = self.play(policy, version, group)
            if pending == [None, None]:
                # Nothing open and nothing in flight: every slot is waiting on
                # a relaunch, which is safe only now.
                finished = self.relaunch()
                batch.extend(finished)
                collected += sum(map(len, finished))
                if not self.open:
                    raise RuntimeError("no game could be started")
        # Nothing may be in flight while the slots that failed to restart
        # are relaunched, or a reset would read a step's reply.
        for group in (0, 1):
            if pending[group] is not None:
                batch.extend(self.settle(self.env.receive(pending[group])))
        batch.extend(self.relaunch())
        return batch

    def take_results(self) -> dict:
        out = self.results
        self.results = {k: 0 for k in out}
        return out

    def state(self) -> dict:
        """What accumulates across collections. The games in flight are not
        part of it: a resumed run starts fresh ones, and since each slot's
        generation counter carries on, no seed is played twice. The generator
        is the trainer's own and is saved with it."""
        return {"generation": self.generation, "results": self.results}

    def restore(self, state: dict) -> None:
        self.generation = list(state["generation"])
        self.results = dict(state["results"])


class Collector:
    """Every collection on a thread of its own, so that one can run while the
    main thread trains.

    On CUDA the collector runs on its own stream so inference overlaps with
    training updates without stalling either thread; `wait_event` lets the
    collector wait for a main-thread weight snapshot copy without syncing the
    CPU. On MPS/CPU, callers pass a shared `gpu_lock` to serialize device work
    while still overlapping Rust stepping with training.
    """

    def __init__(self, device: torch.device):
        self.device = device
        self.jobs: queue.Queue = queue.Queue()
        self.done: queue.Queue = queue.Queue()
        self.thread = threading.Thread(target=self._run, name="collector", daemon=True)
        self.thread.start()

    def _run(self) -> None:
        stream = torch.cuda.Stream(device=self.device) if self.device.type == "cuda" else None
        while (item := self.jobs.get()) is not None:
            job, wait_event = item
            try:
                if stream is not None:
                    if wait_event is not None:
                        stream.wait_event(wait_event)
                    with torch.cuda.stream(stream), torch.no_grad():
                        value = job()
                    stream.synchronize()
                else:
                    with torch.no_grad():
                        value = job()
                self.done.put((value, None))
            except BaseException as error:  # handed to the main thread, which raises it
                self.done.put((None, error))

    def submit(self, job, wait_event=None) -> None:
        self.jobs.put((job, wait_event))

    def result(self):
        value, error = self.done.get()
        if error is not None:
            raise error
        return value

    def close(self) -> None:
        self.jobs.put(None)


def breakdown(wall: float, workers: int) -> dict:
    """Where a collection's `wall` seconds went (`timers`): this process's
    stages, `other` for the rest of its loop, and with `--profile` each
    worker's own stages as a mean over the workers, `idle` being the rest of
    `wall` (a worker's own idle count would include the update before)."""
    mine, theirs = timers.take()
    out = {stage: round(seconds, 2) for stage, seconds in sorted(mine.items())}
    out["other"] = round(wall - sum(mine.values()), 2)
    theirs.pop("idle", None)
    if theirs:
        busy = {stage: seconds / workers for stage, seconds in sorted(theirs.items())}
        out["worker"] = {**{stage: round(s, 2) for stage, s in busy.items()}, "idle": round(wall - sum(busy.values()), 2)}
    return out


def normalised(adv: np.ndarray, records: list[dict], per_deck: bool) -> np.ndarray:
    """Advantages scaled to unit variance: across the batch, or with
    `per_deck` within each pilot deck. A deck whose games the value head
    mostly calls right has small advantages, and across the batch its
    decisions barely move the update; within its own deck they count as much
    as any other deck's. A deck with too few decisions this update for a
    stable spread is scaled with the batch."""
    out = (adv - adv.mean()) / (adv.std() + 1e-8)
    if per_deck:
        decks = np.array([r.get("deck", "random") for r in records])
        for deck in np.unique(decks):
            mask = decks == deck
            if deck != "random" and mask.sum() >= 256:
                a = adv[mask]
                out[mask] = (a - a.mean()) / (a.std() + 1e-8)
    return out.astype(np.float32)


# A decision is trained on only while it is at most this many updates behind
# the weights the iteration holds. Games are played on while an update trains
# (`Collector`), under the weights from before it, so a decision is one
# version older when trained on than it would be otherwise: two keeps the
# decisions one would keep without the overlap.
MAX_STALENESS = 2


# The arguments a resumed run must share with the one it continues: the
# learning-rate and `--kick` schedules are functions of the iteration and of
# `--iterations`, the generation counters are one per `--concurrent` slot, the
# weights saved have the shape `--lora` and `--aux-hidden` give the model, and
# the league is restored rather than rebuilt from `--league-seed`.
RESUME_ARGS = ("init", "out", "iterations", "lr", "lr_final", "lr_schedule", "warmup", "lr_div",
               "new_layers_lr",
               "kick", "kick_final", "kick_horizon", "concurrent", "lora", "lora_alpha", "aux_hidden",
               "league", "league_seed", "gamma", "entropy_final", "lr_kl")


def resume_identity(args: argparse.Namespace, schedule: str, lr_final: float) -> dict:
    """`RESUME_ARGS` as this command gives them, with the schedule's defaults
    resolved and paths made absolute, so the same run named another way matches."""
    values = {k: getattr(args, k) for k in RESUME_ARGS}
    if args.gamma == 1.0:
        del values["gamma"]
    if args.entropy_final is None:
        del values["entropy_final"]
    if not args.warmup:
        del values["warmup"]
        del values["lr_div"]
    if args.new_layers_lr == 1.0:
        del values["new_layers_lr"]
    if args.kick_horizon == 1.0:
        del values["kick_horizon"]
    values.update(lr_schedule=schedule, lr_final=lr_final, init=str(Path(args.init).resolve()),
                  out=str(Path(args.out).resolve()), league_seed=[str(Path(p).resolve()) for p in args.league_seed])
    return values


def resume_mismatches(recorded: dict, current: dict) -> list[str]:
    """Each argument that differs, as `--flag: recorded -> current`."""
    return [f"--{k.replace('_', '-')}: {recorded.get(k)!r} -> {current[k]!r}"
            for k in current if recorded.get(k) != current[k]]


def build_parser() -> argparse.ArgumentParser:
    """The command line: `sys1.cycle` reads this parser too, to check that a
    recipe's keys are real flags and to report the defaults it inherits."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--init", required=True, help="a compact checkpoint (sys1.compact train)")
    parser.add_argument("--out", required=True)
    parser.add_argument("--iterations", type=int, default=200)
    parser.add_argument("--decisions", type=int, default=196608, help="decisions per update")
    parser.add_argument("--minibatch", type=int, default=8192, help="decisions an optimizer step averages")
    parser.add_argument("--micro", type=int, default=1024, help="decisions per forward/backward pass")
    parser.add_argument("--lr", type=float, default=3e-5)
    parser.add_argument("--new-columns-lr", type=float, default=1.0,
                        help="step multiplier for the input columns --init lacked (zero-started by load_widened)")
    parser.add_argument("--new-layers-lr", type=float, default=1.0,
                        help="step multiplier for block Linear modules that were zero-initialized in --init (grow_model)")
    parser.add_argument("--lr-final", type=float, default=None)
    parser.add_argument(
        "--lr-schedule", choices=["constant", "linear"], default=None,
        help="default: linear to --lr-final if given, else constant",
    )
    parser.add_argument("--warmup", type=float, default=0.0,
                        help="share of iterations ramping linearly from --lr / --lr-div to --lr (0: off)")
    parser.add_argument("--lr-div", type=float, default=10.0,
                        help="initial rate divisor during --warmup")
    parser.add_argument("--clip", type=float, default=0.2)
    parser.add_argument("--value-coef", type=float, default=0.5)
    parser.add_argument("--entropy-coef", type=float, default=0.01)
    parser.add_argument("--entropy-final", type=float, default=None, help="linearly anneal --entropy-coef to this at the last iteration")
    parser.add_argument("--gamma", type=float, default=1.0, help="per-decision GAE discount factor (1.0: undiscounted)")
    parser.add_argument("--save-every", type=int, default=0, help="save iter-NNNN snapshot every N iterations without adding to league (0: off)")
    parser.add_argument("--lam", type=float, default=0.95)
    parser.add_argument("--target-kl", type=float, default=0.02)
    parser.add_argument(
        "--lr-kl", type=float, default=0.0,
        help="target KL for the learning rate: after each iteration the rate is scaled toward it "
             "(the measured KL over the target, gain 0.5, clamped to [0.5, 2] a step and [lr/10, lr*10] overall); "
             "0: use --lr-schedule. The rate the iteration used is logged as `lr`",
    )
    parser.add_argument("--concurrent", type=int, default=1024)
    parser.add_argument("--workers", type=int, default=14)
    parser.add_argument("--eval-workers", type=int, default=6)
    parser.add_argument(
        "--guard-every", type=int, default=0,
        help="every N iterations, play the checkpoint head to head against --init; stop the run when it is "
             "behind by more than --guard-drop (0: off). The one check that sees a policy drifting away from "
             "its start while KL sits on target",
    )
    parser.add_argument("--guard-games", type=int, default=500)
    parser.add_argument("--guard-drop", type=float, default=0.02,
                        help="stop when the win rate against --init is below 0.5 minus this")
    parser.add_argument("--guard-decks", default=None,
                        help="a deck list: the guard plays only pairings with one of its decks")
    parser.add_argument(
        "--compute", choices=("bfloat16", "float32"), default="bfloat16",
        help="dtype of the blocks' activations in rollouts and updates; checks score the saved weights in float32",
    )
    parser.add_argument("--device", default=None, help="torch device: cuda, mps, or cpu (default: auto)")
    parser.add_argument(
        "--compile",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="enable torch.compile (default: on for CUDA, off for MPS/CPU)",
    )
    parser.add_argument("--league", type=float, default=0.0, help="share of games against a frozen league member (0: off)")
    parser.add_argument(
        "--exploiter-share", type=float, default=0.0,
        help="share of games against a specialist on a deck of its own Leader (needs --opponent-adapters); "
             "the opponent the adapter was trained to be, drawn where the meta plays it",
    )
    parser.add_argument("--league-seed", nargs="*", default=[], help="checkpoints the league starts with, beside --init")
    parser.add_argument("--league-every", type=int, default=10, help="add the learner to the league every this many iterations (0: never)")
    parser.add_argument("--league-size", type=int, default=16, help="members kept; past it the most-beaten one leaves")
    parser.add_argument("--league-power", type=float, default=2.0, help="PFSP weight (1 - win rate) ** this")
    parser.add_argument(
        "--leader",
        help="pin the learner seat for adapter training: <LEADER> (uniform across all variants) or <LEADER>#<index> (exact build)",
    )
    parser.add_argument("--mirror", type=float, default=0.0, help="share of games with the same Leader on both seats")
    parser.add_argument("--deck-norm", action="store_true", help="normalise advantages within each Leader")
    parser.add_argument(
        "--aux-hidden", type=float, default=0.0,
        help="weight of an auxiliary loss predicting what the seat cannot see (the opponent's hand and Life, its own "
             "Life and deck top) from the global token; dense targets for every decision, unused in play",
    )
    parser.add_argument(
        "--lora", type=int, default=0,
        help="train only a rank-N low-rank update of the blocks and heads (a deck adapter over a shared base; 0: off)",
    )
    parser.add_argument("--lora-alpha", type=float, default=32.0, help="the update's scale is this over --lora")
    parser.add_argument(
        "--meta-weights",
        help=f"JSON Leader play shares (oplay-meta-stats.json or {{leader: weight}}), shared identically by both seats "
             f"(temper={META_TEMPER}, floor={META_FLOOR})",
    )
    parser.add_argument(
        "--teacher", nargs="*", default=[],
        help="deck=checkpoint or leader=checkpoint (a Leader card number: every build of that Leader): whenever the learner pilots that Leader, pull it toward that specialist's policy (kickstarting)",
    )
    parser.add_argument(
        "--opponent-adapters",
        help="JSON mapping Leader codes to specialist checkpoints: used for --exploiter-share games (and as rival opponents in --leader adapter runs)",
    )
    parser.add_argument("--kick", type=float, default=1.0, help="weight of the --teacher cross-entropy")
    parser.add_argument(
        "--kick-final", type=float, default=None,
        help="the --teacher weight at the end of the kick schedule, reached linearly from --kick (default: --kick throughout): "
             "the learner copies the specialist first, then improves on it",
    )
    parser.add_argument(
        "--kick-horizon", type=float, default=1.0,
        help="fraction of --iterations over which --kick reaches --kick-final (e.g. 0.45 frees the second half for pure self-play)",
    )
    parser.add_argument("--resume-every", type=int, default=1, help="iterations between resume checkpoints in <out>/resume")
    parser.add_argument(
        "--pause-after", type=int, default=None, metavar="K",
        help="stop after iteration K, resumable, without changing the schedules --iterations sets",
    )
    parser.add_argument(
        "--explore-eps", type=float, default=0.0,
        help="initial logit-tempering exploration (samples from softmax((1 - eps) * logits), 0: pure policy)",
    )
    parser.add_argument(
        "--explore-final", type=float, default=0.0,
        help="final uniform action exploration floor at --explore-horizon",
    )
    parser.add_argument(
        "--explore-horizon", type=float, default=0.50,
        help="fraction of --iterations over which --explore-eps anneals linearly to --explore-final",
    )
    parser.add_argument(
        "--rust-opponents",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="run frozen league and specialist opponent seats inside Rust worker threads (default: off; GPU BatchedLoraPolicy)",
    )
    parser.add_argument(
        "--rollout-chunk",
        type=int,
        default=None,
        help="max decisions per rollout forward batch (default: 512 on CUDA, 128 on MPS/CPU)",
    )
    parser.add_argument(
        "--profile", action="store_true",
        help="the workers time their own stages too, in collect_breakdown.worker",
    )
    return parser


def main() -> None:
    args = build_parser().parse_args()
    schedule = args.lr_schedule or ("linear" if args.lr_final is not None else "constant")
    lr_final = args.lr_final if args.lr_final is not None else args.lr

    # A stopped run left `<out>/resume`; this command continues it, and only
    # if it is the same run. `resume.old` is the previous one, kept only
    # while a new one is moved into place (`save_resume`).
    out = Path(args.out)
    identity = resume_identity(args, schedule, lr_final)
    resume_dir, resume, resume_from = out / "resume", None, None
    for candidate in (resume_dir, out / "resume.old"):
        if (candidate / "state.json").exists():
            resume = json.loads((candidate / "state.json").read_text())
            resume_from = candidate
            break
    if resume is not None:
        differ = resume_mismatches(resume["run"], identity)
        if differ:
            raise SystemExit(f"{resume_from} continues a run with other arguments:\n  " + "\n  ".join(differ)
                             + f"\nRun the command that started it to resume, or remove {resume_from} to start over.")
        if resume["done"]:
            print(f"{out} finished at iteration {resume['iteration']}/{args.iterations}; nothing to resume", flush=True)
            return

    device = default_device(args.device)
    configure_torch(device)
    use_compile = should_compile(args.compile, device)
    compute_dtype = resolve_compute_dtype(args.compute, device)
    gpu_lock = threading.Lock() if device.type == "mps" else None
    print(
        f"compact_ppo device={device} compute={compute_dtype} compile={use_compile} "
        f"rust_opponents={args.rust_opponents}",
        flush=True,
    )

    if args.profile:
        os.environ["SYS1_PROFILE"] = "1"
    if args.aux_hidden:
        # The env sends each decision's full-state summary; only the
        # auxiliary head's targets are read from it.
        os.environ["SYS1_PRIVILEGED"] = "1"
    from .env import VectorEnv

    init = Path(args.init)
    config = json.loads((init / "config.json").read_text())
    check_version(config, init)
    init_widths = {"glob": globals_of(config), "option_num": options_of(config), "card_num": cards_of(config)}
    if zones_of(config) not in (V6_ZONES, ZONES):
        raise SystemExit(f"{init} reads {zones_of(config)} zones; train from a compact version 8-{COMPACT_VERSION} checkpoint")
    if (globals_of(config) < GLOBAL_NUMBERS or zones_of(config) < ZONES or options_of(config) < OPTION_NUMBERS
            or cards_of(config) < CARD_NUMBERS or kinds_of(config) < KINDS):
        # Full-model runs widen input layers (`load_widened`) to the current
        # encoding; LoRA adapters stay at their frozen base pack's widths and
        # slice incoming rollout decisions to match.
        if not (config.get("lora") or args.lora):
            config = {**config, "compact_version": COMPACT_VERSION, "globals": GLOBAL_NUMBERS, "zones": ZONES,
                      "options": OPTION_NUMBERS, "card_numbers": CARD_NUMBERS, "kinds": KINDS}
    model_zones = zones_of(config)
    model_globs = globals_of(config)
    model_opts = options_of(config)
    model_card_nums = cards_of(config)
    model_kinds = kinds_of(config)
    if args.aux_hidden:
        config = {**config, "aux": AUX_DIM}
    if "v8-inputs" not in FEATURES:
        config = {**config, "play_payoff": True}
    # A start that reads frozen card vectors keeps reading the same ones.
    card_vectors_np = load_card_vectors(init) if config.get("card_vectors") else None
    model_vocab = load_card_vocab(init, config)

    def build_model() -> CompactScorer:
        return CompactScorer(
            config["cards"],
            config["d"],
            config["layers"],
            config["heads"],
            compute=compute_dtype,
            zones=model_zones,
            aux=config.get("aux", 0),
            globs=model_globs,
            opts=model_opts,
            card_nums=model_card_nums,
            kinds=model_kinds,
            card_vectors=card_vectors_np,
            leader_adaln=bool(config.get("leader_adaln", False)),
            opp_leader_adaln=bool(config.get("opp_leader_adaln", False)),
        )

    model = build_model()
    resumed_lora = config.get("lora")
    if resumed_lora:
        # Continuing a deck adapter: its factors load with its base's weights
        # and stay the only thing that trains. `base` names the pack it goes
        # over (export_adapter), which is no longer this run's start.
        if args.lora and args.lora != resumed_lora["rank"]:
            raise SystemExit(f"{init} carries a rank-{resumed_lora['rank']} adapter, not rank {args.lora}")
        add_lora(model, resumed_lora["rank"], resumed_lora["alpha"])
        config = {**config, "lora": {**resumed_lora, "base": resumed_lora.get("base", config["init"])}}
    # A start without the auxiliary head loads everything else; the new modules start fresh.
    load_widened(model, init / "weights.safetensors", strict=not args.aux_hidden)
    if args.lora and not resumed_lora:
        # A deck adapter: the start's weights frozen, only the low-rank updates train.
        lora_cfg = {"rank": args.lora, "alpha": args.lora_alpha, "base": args.init}
        config = {**config, "lora": lora_cfg}
        adapted = add_lora(model, args.lora, args.lora_alpha)
        trainable_count = sum(p.numel() for p in model.parameters() if p.requires_grad)
        print(f"lora rank {args.lora} on {len(adapted)} layers: {trainable_count / 1e3:.0f}k trainable parameters", flush=True)
    if resume is not None:
        # The model is built as the run built it (widened, adapter, aux head),
        # then takes the weights it had reached, adapter factors included.
        model.load_state_dict(load_safetensors(resume_from / "weights.safetensors"), strict=True)
    model.to(device)

    trainable_params = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(
        trainable_params,
        lr=args.lr,
        weight_decay=0.0,
        fused=(device.type == "cuda"),
    )
    if resume is not None:
        opt_pt = resume_from / "optimizer.pt"
        if not opt_pt.exists():
            raise SystemExit(f"{resume_from} is missing optimizer.pt")
        optimizer.load_state_dict(torch.load(opt_pt, map_location=device, weights_only=True))

    # Build a separate eval-mode behaviour model with identical topology (and
    # LoRA if active). Used for both synchronous top-up collection (after
    # `sync_from`) and overlapped collection during the training update, so its
    # compiled graph warms up synchronously on iter 1 before any overlap.
    behaviour_model = build_model()
    if config.get("lora"):
        add_lora(behaviour_model, config["lora"]["rank"], config["lora"]["alpha"])
    behaviour = LivePolicy(
        behaviour_model,
        device=device,
        compile=use_compile,
        zones=model_zones,
        globs=model_globs,
        opts=model_opts,
        card_nums=model_card_nums,
        play_payoff=bool(config.get("play_payoff", False)),
        card_vocab=model_vocab,
    )
    behaviour.sync_from(model)

    def _loss_step(batch: dict[str, torch.Tensor], ent_w: torch.Tensor):
        return losses(
            model,
            batch,
            ent_w,
            clip=args.clip,
            value_coef=args.value_coef,
            aux_coef=args.aux_hidden,
            kick_coef=1.0 if args.teacher else 0.0,
        )

    loss_fn = torch.compile(_loss_step, dynamic=True) if use_compile else _loss_step

    # Columns `load_widened` added start at zero, and Adam moves a weight by
    # about the learning rate a step whatever its gradient: at a warm start's
    # rate they cannot reach the scale of the columns beside them in one run.
    # `--new-columns-lr` multiplies only their step.
    widths = {"glob": model_globs, "option_num": model_opts, "card_num": model_card_nums}
    new_columns = {} if args.new_columns_lr == 1 or config.get("lora") else {
        name: start for name, start in init_widths.items() if start < widths[name]}
    if new_columns:
        print(f"new input columns at {args.new_columns_lr}x the step: "
              + ", ".join(f"{name}[{start}:{widths[name]}]" for name, start in new_columns.items()), flush=True)

    new_layers: list[tuple[str, nn.Module, float]] = []
    if not config.get("lora") and args.new_layers_lr != 1.0:
        init_tensors = load_safetensors(init / "weights.safetensors")
        for mod_name, mod in model.named_modules():
            # Exclude `.adaln` and `v10_ptr*`: full-norm 256d card embeddings
            # (`||card_vec|| ~ 8.5`) already give dense 256x256 projections ~16-60x
            # natural gain at 1x LR; only zero-init residual outputs (`out`, `ff.layers.2`)
            # on newly inserted blocks get `--new-layers-lr`.
            if not mod_name.startswith("blocks.") or mod_name.endswith(".adaln") or not hasattr(mod, "weight"):
                continue
            w_init = init_tensors.get(f"{mod_name}.weight")
            if w_init is None or float(w_init.abs().max().item()) == 0.0:
                new_layers.append((mod_name, mod, float(args.new_layers_lr)))
    if new_layers:
        print("new zero-init layers: "
              + ", ".join(f"{name}@{mult:g}x" for name, _, mult in new_layers), flush=True)

    def step(corpus: CompactCorpus, indices: np.ndarray, extras: dict, ent_t: torch.Tensor) -> np.ndarray:
        indices = size_order(corpus, indices)
        ctx = gpu_lock if gpu_lock is not None else nullcontext()
        with ctx:
            model.train()
            optimizer.zero_grad(set_to_none=True)
            stats_sum = torch.zeros(7, device=device, dtype=torch.float32)
            for c in range(0, len(indices), args.micro):
                chunk = indices[c : c + args.micro]
                share = len(chunk) / len(indices)
                batch = collate(corpus, chunk, extras, device=device)
                loss, stats = loss_fn(batch, ent_t)
                (loss * share).backward()
                stats_sum.add_(stats, alpha=share)
            torch.nn.utils.clip_grad_norm_(trainable_params, 1.0)
            if new_columns or new_layers:
                with torch.no_grad():
                    before = {name: getattr(model, name).layers[0].weight.detach().clone() for name in new_columns}
                    before_layers = {
                        name: (mod.weight.detach().clone(), mod.bias.detach().clone() if mod.bias is not None else None)
                        for name, mod, _ in new_layers
                    }
                optimizer.step()
                with torch.no_grad():
                    for name, start in new_columns.items():
                        w = getattr(model, name).layers[0].weight
                        w[:, start:].copy_(
                            before[name][:, start:] + args.new_columns_lr * (w[:, start:] - before[name][:, start:])
                        )
                    for name, mod, mult in new_layers:
                        w_prev, b_prev = before_layers[name]
                        mod.weight.copy_(w_prev + mult * (mod.weight - w_prev))
                        if b_prev is not None:
                            mod.bias.copy_(b_prev + mult * (mod.bias - b_prev))
            else:
                optimizer.step()
            return stats_sum.cpu().numpy()

    out.mkdir(parents=True, exist_ok=True)
    history: list[dict] = resume["history"] if resume is not None else []

    def save(directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        save_model_weights(model, directory / "weights.safetensors")
        if card_vectors_np is not None:
            np.save(directory / CARD_VECTORS_FILE, card_vectors_np)
        save_card_vocab(directory, model_vocab)
        (directory / "config.json").write_text(json.dumps({**config, "init": args.init, "compact_ppo": history}))

    rng = np.random.default_rng(1)
    env = VectorEnv(args.workers)
    eval_env = VectorEnv(args.eval_workers) if args.guard_every > 0 else None
    deck_ids, _ = catalog(env)
    league = None
    load_policy = lambda p: CompactPolicy(p, device=device, compile=use_compile)
    start = Path(config["lora"]["base"]) if config.get("lora") else init
    batched_lora: BatchedLoraPolicy | None = None
    batched_used = False
    packed_count = 0
    standalone_count = 0
    if not args.rust_opponents and (args.league > 0 or args.opponent_adapters):
        start_cfg = json.loads((start / "config.json").read_text())
        if not start_cfg.get("lora"):
            batched_lora = BatchedLoraPolicy(start, device=device, compile=use_compile)

    def _load_gpu_opponent(p: Path):
        nonlocal batched_used, packed_count, standalone_count
        if batched_lora is not None and not batched_lora.finalized:
            if p.resolve() == start.resolve():
                batched_used = True
                packed_count += 1
                return BatchedLoraHandle(batched_lora, 0)
            if batched_lora.can_attach(p):
                slot = batched_lora.add_adapter(p)
                batched_used = True
                packed_count += 1
                return BatchedLoraHandle(batched_lora, slot)
        pol = CompactPolicy(p, device=device, compile=False)
        if lora_layers(pol.model):
            merge_lora(pol.model)
            pol.refresh()
        standalone_count += 1
        return pol

    load_opponent = env.load_checkpoint_scorer if args.rust_opponents else _load_gpu_opponent
    league = None
    if args.league > 0:
        league = League(
            np.random.default_rng(2),
            args.league_power,
            size=args.league_size,
            on_evict=env.drop_scorer if args.rust_opponents else None,
        )
        # AlphaStar's league starts from the supervised agent; here, the run's
        # start -- or, for a deck adapter, the base it goes over: the adapter
        # is tuned to its own deck, and as an opponent it would pilot every
        # other deck worse than the generalist does.
        if resume is not None:
            league.restore(resume["league"], load_opponent)
        else:
            league.add("init", load_opponent(start), start)
            for seed_path in map(Path, args.league_seed):
                if seed_path.resolve() == start.resolve():
                    continue
                league.add(f"{seed_path.parent.name}/{seed_path.name}", load_opponent(seed_path), seed_path)
    teacher_pool = TeacherPool(device=device, compile=use_compile) if args.teacher else None
    teachers: dict[str, TeacherEntry] = {}
    leaders = deck_leaders(env) if (args.teacher or args.meta_weights or args.opponent_adapters) else {}
    meta_weights_map: dict[str, float] | None = None
    if args.meta_weights:
        raw_mw = json.loads(Path(args.meta_weights).read_text())
        if isinstance(raw_mw, dict) and "leaders" in raw_mw:
            meta_weights_map = {row["code"]: float(row["playRate"]) for row in raw_mw["leaders"]}
        else:
            meta_weights_map = {k.split("#", 1)[0]: float(v) for k, v in raw_mw.items()}
    for spec in args.teacher:
        key, _, path = spec.partition("=")
        leader_key = key.split("#", 1)[0]
        teachers[leader_key] = teacher_pool.load(Path(path))
    specialists: dict[str, object] = {}
    for leader, ckpt in (json.loads(Path(args.opponent_adapters).read_text()) if args.opponent_adapters else {}).items():
        specialists[leader] = load_opponent(Path(ckpt))
    if batched_lora is not None and batched_used:
        batched_lora.finalize()
    if specialists:
        assert all(spec is not behaviour for spec in specialists.values()), "a specialist became the learner"
        mode = "rust" if args.rust_opponents else f"{device}, {packed_count} packed / {standalone_count} standalone"
        print(f"opponent-adapters ({mode}): {len(specialists)} Leaders -> {sorted(specialists)}", flush=True)
    elif league is not None and not args.rust_opponents:
        print(f"league ({device}): {packed_count} packed / {standalone_count} standalone", flush=True)
    rollouts = Rollouts(env, args.concurrent, args.workers, rng, "cppo",
                        league=league, league_share=args.league, leader=args.leader, deck_ids=deck_ids,
                        mirror=args.mirror, teachers=teachers,
                        specialists=specialists, exploiter_share=args.exploiter_share,
                        variants=deck_variants(env), meta_weights=meta_weights_map,
                        leaders_map=leaders,
                        explore_eps=args.explore_eps,
                        gpu_lock=gpu_lock,
                        rollout_chunk=args.rollout_chunk)

    # Everything that carries from one iteration to the next, so a run that
    # stops and resumes is the run that did not: the weights, the optimizer's
    # moments and step, the iteration (which places the learning-rate and
    # `--kick` schedules and names the snapshots), the log so far, the
    # generator shared by the rollouts' draws and the update's minibatch
    # order, the rollouts' counters and deck statistics, and the league's
    # members, results and generator. Teachers and frozen opponents are
    # checkpoints read from disk and change nothing as they play. Written to
    # `resume.new` and then moved into place, so a process killed while
    # writing leaves the previous one whole.
    def save_resume(iteration: int, done: bool = False) -> None:
        new, old = out / "resume.new", out / "resume.old"
        shutil.rmtree(new, ignore_errors=True)
        new.mkdir()
        save_model_weights(model, new / "weights.safetensors")
        save_card_vocab(new, model_vocab)
        torch.save(optimizer.state_dict(), new / "optimizer.pt")
        (new / "state.json").write_text(json.dumps({
            "iteration": iteration, "done": done, "run": identity, "history": history,
            "rng": rng.bit_generator.state, "rollouts": rollouts.state(),
            "league": league.state() if league else None,
            **({"lr_kl": lr_cur} if args.lr_kl > 0 else {}),
        }))
        shutil.rmtree(old, ignore_errors=True)
        if resume_dir.exists():
            resume_dir.rename(old)
        new.rename(resume_dir)
        shutil.rmtree(old, ignore_errors=True)

    first = 1
    if resume is not None:
        rng.bit_generator.state = resume["rng"]
        rollouts.restore(resume["rollouts"])
        first = resume["iteration"] + 1
        print(f"resumed {out} after iteration {resume['iteration']}/{args.iterations}", flush=True)
    else:
        save(out / "iter-0000")

    # A stop asked for is taken after the iteration in progress, whose games
    # and update are half done. A second signal is not caught, for a stop
    # that cannot wait: the run then resumes from the last iteration saved.
    stop = {"asked": False}

    def ask_stop(signum, frame) -> None:
        stop["asked"] = True
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        signal.signal(signal.SIGINT, signal.default_int_handler)

    signal.signal(signal.SIGTERM, ask_stop)
    signal.signal(signal.SIGINT, ask_stop)

    collector = Collector(device)
    # The trainer yields the GIL during GPU waits and needs it back promptly
    # to enqueue the next step.
    sys.setswitchinterval(0.0005)

    def sync_behaviour():
        ctx = gpu_lock if gpu_lock is not None else nullcontext()
        with ctx:
            behaviour.sync_from(model)
            if device.type == "cuda":
                evt = torch.cuda.Event()
                evt.record()
                return evt
        return None

    def collect(version: int, batch: list[list[dict]], until: threading.Event | None = None, wait_event=None) -> list[list[dict]]:
        collector.submit(lambda: rollouts.collect(behaviour, version, args.decisions, batch, until), wait_event=wait_event)
        return collector.result()

    batch: list[list[dict]] = rollouts.start()
    iteration = first - 1
    # `--lr-kl`: the rate the next iteration uses, moved by the KL the last
    # one measured: scale by (target / measured) ** gain, one step clamped to
    # [0.5, 2] and the rate kept within [lr/3, lr*1.5] of --lr. A resumed run
    # picks the rate up where its last saved iteration left it.
    lr_cur = float(resume.get("lr_kl", args.lr)) if resume is not None and args.lr_kl > 0 else args.lr
    lr_kl_gain, lr_kl_lo, lr_kl_hi = 0.5, args.lr / 3, args.lr * 1.5
    try:
        for iteration in range(first, args.iterations + 1):
            version = iteration - 1
            if args.explore_eps > 0.0 or args.explore_final > 0.0:
                exp_h = max(min(args.explore_horizon, 1.0), 1e-6)
                exp_t = min(1.0, (iteration - 1) / max((args.iterations - 1) * exp_h, 1e-9))
                rollouts.explore_eps = args.explore_eps + (args.explore_final - args.explore_eps) * exp_t
            else:
                rollouts.explore_eps = 0.0
            timers.take()
            t0 = time.perf_counter()
            carried = sum(map(len, batch))
            ready_event = sync_behaviour()
            batch = collect(version, batch, wait_event=ready_event)
            t1 = time.perf_counter()
            collect_breakdown = breakdown(t1 - t0, args.workers)

            records = []
            for traj, steps in enumerate(batch):
                for record in steps:
                    record["traj"] = traj
                    records.append(record)
            batch = []
            # The update's weights are `version` until it ends: `behaviour`
            # already holds them, so games carry on under it while the main
            # thread steps `model`.
            if args.explore_eps > 0.0 or args.explore_final > 0.0:
                exp_h = max(min(args.explore_horizon, 1.0), 1e-6)
                exp_t_next = min(1.0, iteration / max((args.iterations - 1) * exp_h, 1e-9))
                rollouts.explore_eps = args.explore_eps + (args.explore_final - args.explore_eps) * exp_t_next
            until = threading.Event()
            collector.submit(lambda: rollouts.collect(behaviour, version, args.decisions, [], until))
            adv, returns = gae(records, args.lam, args.gamma)
            behind = version - np.array([r["version"] for r in records])
            keep = np.flatnonzero(behind <= MAX_STALENESS)
            records = [records[i] for i in keep]
            adv, returns = adv[keep], returns[keep]
            kick = None
            teacher_s = 0.0
            if args.teacher:
                final_kick = args.kick if args.kick_final is None else args.kick_final
                horizon = max(min(args.kick_horizon, 1.0), 1e-6)
                kick_t = min(1.0, (iteration - 1) / max((args.iterations - 1) * horizon, 1e-9))
                kick = args.kick + (final_kick - args.kick) * kick_t
                if kick > 0:
                    t_teach0 = time.perf_counter()
                    by_teacher: dict[str, tuple[TeacherEntry, list[dict]]] = {}
                    for r in records:
                        dk = r["deck"]
                        teacher = teachers.get(dk) or teachers.get(dk.split("#", 1)[0])
                        if teacher is not None:
                            by_teacher.setdefault(teacher.key, (teacher, []))[1].append(r)
                    ctx = gpu_lock if gpu_lock is not None else nullcontext()
                    for teacher, group in by_teacher.values():
                        with ctx:
                            tprobs, _ = teacher_pool.score(teacher, group, chunk=512)
                        for r, t in zip(group, tprobs):
                            t = t.astype(np.float64)
                            r["probs"] = (t / t.sum()).astype(np.float32)
                    teacher_s = time.perf_counter() - t_teach0
            corpus_records = (
                known_cards(known_options(known_globals(known_zones(records, model_zones), model_globs), model_opts), model_card_nums)
                if (model_zones < ZONES or model_globs < GLOBAL_NUMBERS or model_opts < OPTION_NUMBERS or model_card_nums < CARD_NUMBERS)
                else records
            )
            corpus = CompactCorpus.from_records(corpus_records, card_vocab=model_vocab)
            extras = {
                "chosen": np.array([r["chosen"] for r in records], dtype=np.int64),
                "old_logp": np.array([r["old_logp"] for r in records], dtype=np.float32),
                "advantage": normalised(adv, records, args.deck_norm),
                "returns": returns.astype(np.float32),
                **({"temp_power": np.array([r.get("temp_power", 1.0) for r in records], dtype=np.float32)}
                   if any(r.get("temp_power", 1.0) != 1.0 for r in records) else {}),
                **({"aux_target": np.stack([r["hidden"] for r in records])} if args.aux_hidden else {}),
            }
            if args.teacher:
                kw = np.full(len(records), kick, dtype=np.float32)
                if model_opts > V9_OPTION_NUMBERS and kick and kick > 0:
                    # A teacher whose v10 option columns are absent or zero-widened carries no
                    # modal keyword semantics; release its KL anchor on modal/target resolution.
                    for r_i, rec in enumerate(records):
                        if "probs" not in rec:
                            continue
                        dk = rec.get("deck", "")
                        t_pol = teachers.get(dk) or teachers.get(dk.split("#", 1)[0])
                        if t_pol is None or not getattr(t_pol, "lacks_v10", False):
                            continue
                        opts_rec = rec["compact"]["options"]
                        if len(opts_rec) == 0:
                            continue
                        if any(int(row[0]) == 8 and int(row[1]) in (7, 8) for row in opts_rec):
                            kw[r_i] = 0.0
                            continue
                if args.deck_norm and kick and kick > 0:
                    taught_mask = np.array(["probs" in r for r in records])
                    if taught_mask.any():
                        decks_arr = np.array([r.get("deck", "random") for r in records])
                        taught_decks = [d for d in np.unique(decks_arr[taught_mask]) if d != "random"]
                        if taught_decks:
                            target_per_deck = float(taught_mask.sum()) / len(taught_decks)
                            for d in taught_decks:
                                m = taught_mask & (decks_arr == d)
                                kw[m] *= min(4.0, target_per_deck / max(int(m.sum()), 1))
                extras["kick_w"] = kw
            new_lr = lr_cur if args.lr_kl > 0 else learning_rate(
                schedule, iteration, args.iterations, args.lr, lr_final, args.warmup, args.lr_div)
            for pg in optimizer.param_groups:
                pg["lr"] = new_lr
            ent_final = args.entropy_coef if args.entropy_final is None else args.entropy_final
            ent_cur = args.entropy_coef + (ent_final - args.entropy_coef) * (iteration - 1) / max(args.iterations - 1, 1)
            ent_t = torch.tensor(ent_cur, dtype=torch.float32, device=device)
            sums, n, stopped = np.zeros(7), 0, False
            # One pass over the batch: every decision is one gradient step.
            order = rng.permutation(len(records))
            kls = []
            for s in range(0, len(order) - args.minibatch + 1, args.minibatch):
                values = step(corpus, order[s : s + args.minibatch], extras, ent_t)
                sums += values
                n += 1
                # The KL is read on minibatches the update has not stepped on
                # yet, so it runs ahead of the drift; a short running mean
                # keeps one noisy minibatch from ending the update.
                kls = (kls + [values[3]])[-4:]
                if len(kls) >= 2 and np.mean(kls) > args.target_kl:
                    stopped = True
                    break
            if args.lr_kl > 0:
                measured = float(sums[3] / max(n, 1))
                if measured > 0:
                    lr_cur = min(lr_kl_hi, max(lr_kl_lo,
                                               lr_cur * min(1.5, max(0.5, (args.lr_kl / measured) ** lr_kl_gain))))
            t2 = time.perf_counter()
            until.set()
            batch = collector.result()
            overlap = {"overlap_decisions": sum(map(len, batch)),
                       "overlap_breakdown": breakdown(time.perf_counter() - t1, args.workers)}
            results = rollouts.take_results()
            n = max(n, 1)
            elapsed = time.perf_counter() - t0
            entry = {
                "iteration": iteration, "decisions": len(records), "stale_dropped": int((behind > MAX_STALENESS).sum()),
                **results,
                **({"specialist_win_rate": results["specialist_won"] / max(results["specialist_games"], 1),
                    "specialist_games": results["specialist_games"]} if rollouts.specialists else {}),
                **({"exploiter_win_rate": results["exploiter_won"] / max(results["exploiter_games"], 1),
                    "exploiter_games": results["exploiter_games"]} if rollouts.exploiter_share else {}),
                **({"league_win_rate": results["league_won"] / max(results["league_games"], 1),
                    "league": league.table()} if league else {}),
                "policy_loss": float(sums[0] / n), "value_loss": float(sums[1] / n), "entropy": float(sums[2] / n),
                **({"explore_eps": round(float(rollouts.explore_eps), 5)} if (args.explore_eps > 0.0 or args.explore_final > 0.0) else {}),
                "approx_kl": float(sums[3] / n), "clipped": float(sums[4] / n), "aux_loss": float(sums[5] / n),
                **({"kick_loss": float(sums[6] / n), "kick": kick, "taught": sum("probs" in r for r in records),
                    "teacher_s": round(teacher_s, 1)} if args.teacher else {}),
                "steps": n, "stopped_early": stopped,
                "collect_s": round(t1 - t0, 1), "train_s": round(t2 - t1, 1),
                "iter_s": round(elapsed, 1),
                "decisions_per_s": round(len(records) / max(elapsed, 1e-9)),
                "carried": carried, **overlap,
                "collect_breakdown": collect_breakdown,
                "lr": float(new_lr),
                **({"lr_next": lr_cur} if args.lr_kl > 0 else {}),
            }
            if args.save_every > 0 and iteration % args.save_every == 0:
                save(out / f"iter-{iteration:04d}")
            if league and args.league_every > 0 and iteration % args.league_every == 0:
                member = out / "league" / f"iter-{iteration:04d}"
                save(member)
                league.add(member.name, load_opponent(member), member)
            if args.guard_every > 0 and iteration % args.guard_every == 0:
                checked = out / f"iter-{iteration:04d}"
                save(checked)
                duel = head_to_head(load_policy(checked), load_policy(init), eval_env,
                                    args.guard_games, seed=f"cguard-{iteration}",
                                    deck_filter=DeckFilter.from_files(
                                        args.guard_decks, None, both=bool(args.guard_decks)))
                entry.update({"guard_win_rate": duel["win_rate"], "guard_ci95": duel["ci95"]})
                print(json.dumps({"guard": iteration, "win_rate_vs_init": duel["win_rate"],
                                  "ci95": duel["ci95"]}), flush=True)
                if (duel["win_rate"] < 0.5 - args.guard_drop
                        and duel["win_rate"] + duel["ci95"] < 0.5):
                    print(json.dumps({"stopped": iteration, "guard_win_rate": duel["win_rate"]}),
                          flush=True)
                    break
            history.append(entry)
            print(json.dumps(entry), flush=True)
            (out / "config.json").write_text(json.dumps({**config, "init": args.init, "compact_ppo": history}))
            save_model_weights(model, out / "weights.safetensors")
            save_card_vocab(out, model_vocab)
            if stop["asked"] or iteration % args.resume_every == 0:
                save_resume(iteration)
            if (stop["asked"] or iteration == args.pause_after) and iteration < args.iterations:
                print(f"stopped after iteration {iteration}/{args.iterations}; run the same command again to resume",
                      flush=True)
                return
        # Whatever ended the run, `final` is its last weights; the resume
        # state is marked done, so the same command run again does nothing.
        save(out / "final")
        save_resume(iteration, done=True)
    finally:
        collector.close()
        env.close()
        if eval_env is not None:
            eval_env.close()


if __name__ == "__main__":
    main()
