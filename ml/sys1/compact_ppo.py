"""Self-play PPO for the small scorer (`compact.py`).

    .venv/bin/python -m sys1.compact_ppo --init checkpoints/compact-bc --out checkpoints/compact-ppo

The text scorer trains on a few hundred decisions a second against a policy
gradient whose noise scale is tens of thousands of decisions; this trainer
exists to spend samples instead. The small model plays both seats of most
games (`--rules` is the share against a rules agent, kept so the evaluations'
opponent stays in the mix), and both seats' decisions are trained on, so a
self-play game gives twice the data of a game against a frozen opponent.

Games are split into two groups that alternate: the GPU scores one group's
decisions while the bridge workers play the other's forward. Each decision
keeps the probability and value of the weights that chose it, so a game can
span an update; decisions more than `MAX_STALENESS` versions old are not
trained on. Rewards are the result alone, +1 or -1: see `outcome`.

Three game kinds share the slots: self-play, `--rules` against a rules agent,
and `--league` against a frozen checkpoint (`League`), the learner's seat
only. `--pilot-decks` narrows the decks the learner is trained piloting while
its opponents keep drawing from the whole pool: see `Rollouts.next_spec`.

A run can be stopped and continued: it writes `<out>/resume` after every
`--resume-every` iterations, and after the iteration in progress when it is
sent SIGTERM or SIGINT, and the same command run again continues from there
(`resume_identity`, `save_resume`).
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import os
import queue
import shutil
import signal
import sys
import threading
import time
from functools import partial
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np
from mlx.utils import tree_flatten, tree_map, tree_unflatten

from .compact import (AUX_DIM, CARD_NUMBERS, CARD_VECTORS_FILE, COMPACT_VERSION, FEATURES, GLOBAL_NUMBERS, HIDDEN_INDICES, KINDS,
                      OPTION_NUMBERS, V2_ZONES, V9_OPTION_NUMBERS, ZONES, CompactCorpus, CompactPolicy, CompactScorer, V6_ZONES, add_lora, cards_of,
                      check_version, collate, globals_of, kinds_of, known_cards, known_globals, known_options, known_zones, load_card_vectors,
                      load_widened, merge_lora, options_of, size_order, zones_of)
from .evaluate import (DeckFilter, catalog, deck_leaders, deck_variants, head_to_head,
                       paired_difference, play_vs_rules, read_deck_list)
from . import timers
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

    def __init__(self, rng, power: float = 2.0, decay: float = 0.995, size: int = 16):
        self.rng, self.power, self.decay, self.size = rng, power, decay, size
        self.members: dict[str, dict] = {}

    def add(self, name: str, policy, path: Path | None = None) -> None:
        # `path`, the member's checkpoint, is what a resumed run reloads it from.
        self.members[name] = {"policy": policy, "path": str(path.resolve()) if path else None, "wins": 0.0, "games": 0.0}
        if len(self.members) > self.size:
            # The one the learner beats most teaches least. The newcomer has
            # only its prior, so it is not the one judged.
            del self.members[max((n for n in self.members if n != name), key=self.win_rate)]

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
    """`CompactPolicy` over a model being trained, rather than one loaded from disk."""

    def __init__(self, model: CompactScorer,
                 zones: int = ZONES, globs: int = GLOBAL_NUMBERS, opts: int = OPTION_NUMBERS, card_nums: int = CARD_NUMBERS,
                 play_payoff: bool = False):
        self.model = model
        self.zones = zones
        self.globs = globs
        self.opts = opts
        self.card_nums = card_nums
        self.play_payoff = play_payoff
        self.render = None
        self.refresh()

    def refresh(self) -> None:
        self._forward = mx.compile(lambda b: self.model(b), inputs=[self.model.state])


def losses(model, batch, ent_w, clip: float, value_coef: float, aux_coef: float = 0.0, kick_coef: float = 0.0):
    if aux_coef:
        logits, values, aux = model(batch, with_aux=True)
        aux_loss = ((aux - batch["aux_target"]) ** 2).mean()
    else:
        logits, values = model(batch)
        aux_loss = mx.array(0.0)
    logp_all = logits - mx.logsumexp(logits, axis=-1, keepdims=True)
    if "temp_power" in batch:
        scaled_logits = mx.where(batch["option_mask"], logits * batch["temp_power"][:, None], logits)
        logp_beh_all = scaled_logits - mx.logsumexp(scaled_logits, axis=-1, keepdims=True)
        logp = mx.take_along_axis(logp_beh_all, batch["chosen"][:, None].astype(mx.int32), axis=-1).squeeze(-1)
    else:
        logp = mx.take_along_axis(logp_all, batch["chosen"][:, None].astype(mx.int32), axis=-1).squeeze(-1)
    log_ratio = logp - batch["old_logp"]
    ratio = mx.exp(log_ratio)
    advantage = batch["advantage"]
    policy_loss = -mx.minimum(ratio * advantage, mx.clip(ratio, 1 - clip, 1 + clip) * advantage).mean()
    value_loss = ((values - batch["returns"]) ** 2).mean()
    probs = mx.exp(logp_all) * batch["option_mask"]
    entropy = -(probs * mx.where(batch["option_mask"], logp_all, 0.0)).sum(axis=-1).mean()
    approx_kl = ((ratio - 1) - log_ratio).mean()
    clipped = (mx.abs(ratio - 1) > clip).mean()
    # Kickstarting (`--teacher`): on a decision whose deck has a specialist,
    # `probs` holds the specialist's policy and the learner is pulled toward
    # it by cross-entropy; every other row's `probs` is zero and adds nothing.
    # Averaged over the whole batch, so each such row weighs what a PPO row does;
    # `kick_w` is this iteration's weight (`--kick` annealed to `--kick-final`).
    kick_rows = -(batch["probs"] * mx.where(batch["option_mask"], logp_all, 0.0)).sum(axis=-1)
    kick_loss = kick_rows.mean()
    kick_term = (batch["kick_w"] * kick_rows).mean() if kick_coef else mx.array(0.0)
    loss = (
        policy_loss
        + value_coef * value_loss
        - ent_w * entropy
        + aux_coef * aux_loss
        + kick_term
    )
    return loss, (policy_loss, value_loss, entropy, approx_kl, clipped, aux_loss, kick_loss)


def load_replay_starts(path: Path) -> list[dict]:
    """Load `TableSnapshot` entries from `midgame-starts.jsonl` (`--replay-starts`)."""
    snapshots: list[dict] = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        snap = row["snapshot"] if isinstance(row, dict) and "snapshot" in row else row
        if isinstance(snap, dict) and "players" in snap:
            snapshots.append(snap)
    return snapshots


META_TEMPER = 0.8
META_FLOOR = 0.05


class Rollouts:
    """`concurrent` games in flight in two alternating groups.

    Each move sent carries the spec of the game to start in its slot should
    the move end the one there (server.ts `step`'s `next`), so no reset is ever
    sent while the other group's step is in flight. A slot whose replacement
    fails to start is relaunched by `relaunch`, once nothing is in flight.

    Both seats draw Leaders symmetrically from `meta_weights` (tempered with
    `META_TEMPER = 0.8` and mixed with `META_FLOOR = 0.05`, or uniform if
    omitted) and pick a variant uniformly at random from that Leader's builds.
    Passing `leader` (as `<LEADER>` or `<LEADER>#<index>`) pins the learner
    seat for single-Leader adapter training.
    """

    def __init__(
        self, env, concurrent: int, workers: int, rules: float, rng, seed: str,
        league: League | None = None, league_share: float = 0.0,
        leader: str | None = None, deck_ids: list[str] | None = None,
        mirror: float = 0.0, matchup_power: float = 0.0,
        teachers: dict[str, object] | None = None,
        specialists: dict[str, object] | None = None, exploiter_share: float = 0.0,
        variants: dict[str, list[str]] | None = None,
        meta_weights: dict[str, float] | None = None,
        leaders_map: dict[str, str] | None = None,
        replay_starts: list[dict] | None = None, replay_prob: float = 0.0,
        explore_eps: float = 0.0,
    ):
        self.env, self.concurrent, self.workers, self.rules, self.rng, self.seed = env, concurrent, workers, rules, rng, seed
        self.explore_eps = float(explore_eps)
        self.league, self.league_share = league, league_share if league else 0.0
        self.deck_ids = list(deck_ids or [])
        self.mirror = mirror
        self.matchup_power = matchup_power
        self.vs_deck: dict[str, list[float]] = {}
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

        self.replayed: set[int] = set()
        self.replay_prob = float(replay_prob) if replay_starts else 0.0
        self.replay_pool: list[tuple[dict, tuple[str, ...]]] = []
        if replay_starts and self.replay_prob > 0.0:
            for snap in replay_starts:
                p1_leader = snap.get("players", {}).get("p1", {}).get("leader", {}).get("cardNumber", "")
                p2_leader = snap.get("players", {}).get("p2", {}).get("leader", {}).get("cardNumber", "")
                if self.pilot_leader:
                    matching = tuple(
                        s for s, ldr in (("p1", p1_leader), ("p2", p2_leader)) if ldr == self.pilot_leader
                    )
                    if matching:
                        self.replay_pool.append((snap, matching))
                else:
                    self.replay_pool.append((snap, ("p1", "p2")))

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
        self.results = {"self_games": 0, "rules_games": 0, "rules_won": 0, "league_games": 0, "league_won": 0,
                        "truncated": 0, "failed": 0, "replay_games": 0,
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
            share = self.rules + self.league_share + self.exploiter_share
            seat = "p1" if self.rng.random() < 0.5 else "p2"
            other = "p2" if seat == "p1" else "p1"
            opponent = None
            if draw < self.rules:
                kind, seats, rules = "rules", {seat}, other
            elif draw < self.rules + self.league_share:
                kind, seats, rules = "league", {seat}, "none"
                opponent = (other, *self.league.pick())
            elif draw < share:
                kind, seats, rules = "exploiter", {seat}, "none"
            else:
                kind, seats, rules = "self", {"p1", "p2"}, "none"

            mine_leader = self.pilot_leader or str(self.rng.choice(self.leaders, p=self.leader_p))
            if kind == "self" and self.pilot_leader:
                their_leader = self.pilot_leader
            elif kind == "exploiter" and self.specialist_leaders:
                pool = self.specialist_leaders
                pw = np.array([self.leader_w[ldr] for ldr in pool], dtype=np.float64)
                if self.matchup_power:
                    pw = pw * np.array([(1 - self.vs_rate(ldr)) ** self.matchup_power for ldr in pool])
                their_leader = str(self.rng.choice(pool, p=pw / pw.sum()))
            elif self.mirror > 0 and self.rng.random() < self.mirror:
                their_leader = mine_leader
            elif self.pilot_leader and kind in ("league", "rules") and self.matchup_power:
                pw = self.leader_p * np.array([(1 - self.vs_rate(ldr)) ** self.matchup_power for ldr in self.leaders])
                their_leader = str(self.rng.choice(self.leaders, p=pw / pw.sum()))
            else:
                their_leader = str(self.rng.choice(self.leaders, p=self.leader_p))

            mine = self.pick_build(mine_leader, self.pilot_exact)
            theirs = self.pick_build(their_leader, self.pilot_exact if (kind == "self" and self.pilot_exact) else None)
            decks = {seat: mine, other: theirs}

            if kind in ("league", "exploiter") and (specialist := self.specialist_for(their_leader)):
                opponent = (other, *specialist)
            spec = {"id": slot, **decks, "rules": rules, "seed": f"{self.seed}-{slot}-{self.generation[slot]}"}
            if (self.replay_pool and self.replay_prob > 0.0 and kind != "exploiter"
                    and self.rng.random() < self.replay_prob):
                snap, matching_seats = self.replay_pool[int(self.rng.integers(len(self.replay_pool)))]
                r_seat = matching_seats[int(self.rng.integers(len(matching_seats)))]
                r_other = "p2" if r_seat == "p1" else "p1"
                if kind == "rules" or (kind == "self" and self.pilot_leader and len(matching_seats) < 2 and not self.league):
                    kind, seats, rules = "rules", {r_seat}, r_other
                elif kind == "league" or (kind == "self" and self.pilot_leader and len(matching_seats) < 2 and self.league):
                    kind, seats, rules = "league", {r_seat}, "none"
                    their_leader = snap["players"][r_other]["leader"]["cardNumber"]
                    opponent = (r_other, *(self.specialist_for(their_leader) or self.league.pick()))
                else:
                    seats = set(matching_seats) if self.pilot_leader else {"p1", "p2"}
                    rules = "none"
                p1_l = snap["players"]["p1"]["leader"]["cardNumber"]
                p2_l = snap["players"]["p2"]["leader"]["cardNumber"]
                spec = {
                    "id": slot,
                    "p1": f"replay:{p1_l}",
                    "p2": f"replay:{p2_l}",
                    "rules": rules,
                    "seed": f"{self.seed}-{slot}-{self.generation[slot]}",
                    "snapshot": snap,
                }
            self.generation[slot] += 1
            self.upcoming[slot] = {"seats": seats, "spec": spec, "kind": kind, "opponent": opponent}
        return self.upcoming[slot]

    def specialist_for(self, key: str) -> tuple[str, object] | None:
        """The opponent seat's policy when its Leader has a specialist
        (`--opponent-adapters`), as `(name, policy)`; `key` is a deck or a Leader."""
        leader = self.leader_of_deck.get(key) or self.leaders_map.get(key) or key.split("#", 1)[0]
        policy = self.specialists.get(leader)
        return (f"specialist:{leader}", policy) if policy is not None else None

    def vs_rate(self, leader: str) -> float:
        wins, games = self.vs_deck.get(leader, (0.0, 0.0))
        return (wins + 1) / (games + 2)

    def vs_table(self) -> dict[str, list[float]]:
        return {d: [round(self.vs_rate(d), 3), round(g[1], 1)] for d, g in sorted(self.vs_deck.items())}

    def begin(self, slot: int) -> None:
        """The slot's upcoming game has started: its seats and trajectories begin."""
        upcoming = self.upcoming.pop(slot)
        self.learner[slot] = upcoming["seats"]
        self.game[slot] = upcoming["spec"]["seed"]
        self.kind[slot] = upcoming["kind"]
        played = {seat: upcoming["spec"][seat] for seat in ("p1", "p2")}
        self.decks[slot] = {
            seat: deck if deck.startswith("replay:") else self.leader_of_deck.get(deck, deck.split("#", 1)[0])
            for seat, deck in played.items()
        }
        if "snapshot" in upcoming["spec"]:
            self.replayed.add(slot)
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
        queue = list(results)
        while queue:
            r = queue.pop()
            if not r["done"]:
                self.open[r["id"]] = r
                continue
            slot = r["id"]
            seats = self.learner.pop(slot, set())
            kind = self.kind.pop(slot, None)
            decks = self.decks.pop(slot, None)
            if slot in self.replayed:
                self.replayed.discard(slot)
                self.results["replay_games"] += 1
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
                        if decks and opponent[0] in decks:
                            entry = self.vs_deck.setdefault(decks[opponent[0]], [0.0, 0.0])
                            entry[0] = entry[0] * 0.995 + won
                            entry[1] = entry[1] * 0.995 + 1
                for seat, steps in zip(seats, trajectories):
                    if steps:
                        steps[-1]["reward"] = outcome(r, seat)
                        finished.append(steps)
            if "next" in r:
                self.begin(slot)
                queue.append(r["next"])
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
        # The learner's decisions in one batch, each frozen opponent's in its own.
        by_policy: dict[int, tuple[object, list[dict]]] = {id(policy): (policy, [])}
        for r in mine:
            opponent = self.opponent.get(r["id"])
            chooser = opponent[2] if opponent and opponent[0] == r["seat"] else policy
            by_policy.setdefault(id(chooser), (chooser, []))[1].append(r)
        actions, nexts = {}, {}
        # Every policy's forward passes queued, then one wait on the GPU: a
        # league member scores a few dozen decisions a group, and waiting on
        # each in turn costs more than computing them.
        choosing = [(chooser, decisions, chooser.dispatch(decisions)) for chooser, decisions in by_policy.values() if decisions]
        with timed("gpu"):
            mx.eval([scoring["arrays"] for *_, scoring in choosing])
        for chooser, decisions, scoring in choosing:
            probs, values = chooser.finish(scoring)
            eps = self.explore_eps if chooser is policy else 0.0
            with timed("sample"):
                # One uniform draw per decision, read against its cumulative
                # probabilities: `rng.choice` per decision costs more than the rest of this loop.
                draws = self.rng.random(len(decisions))
                for r, p, v, u in zip(decisions, probs, values, draws):
                    is_learner = chooser is policy and r["seat"] in self.learner[r["id"]]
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
                    nexts[r["id"]] = self.next_spec(r["id"])["spec"]
                    if is_learner:
                        hidden = {"hidden": np.asarray(r["privileged"], dtype=np.float32)[list(HIDDEN_INDICES)]} if "privileged" in r else {}
                        self.steps[(r["id"], r["seat"])].append({**hidden,
                            "compact": r["compact"], "seat": r["seat"], "game_seed": self.game[r["id"]], "deck": self.decks[r["id"]][r["seat"]], "chosen": action, "old_logp": float(np.log(max(chosen_prob, 1e-12))),
                            "temp_power": float(power),
                            "value": float(v), "reward": 0.0, "version": version,
                        })
        return self.env.send_step(actions, nexts)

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
        return {"generation": self.generation, "results": self.results, "vs_deck": self.vs_deck}

    def restore(self, state: dict) -> None:
        self.generation = list(state["generation"])
        self.results = dict(state["results"])
        self.vs_deck = {d: list(v) for d, v in state.get("vs_deck", {}).items()}


class Collector:
    """Every collection on a thread of its own, so that one can run while the
    main thread trains.

    MLX streams belong to the thread that made them, and so does what a
    compiled forward pass traced on one; every policy that scores rollout
    games (the learner, its snapshot, league members, teachers) is therefore
    only ever called here. The main thread never touches the rollouts while
    a job runs: it waits for `result` before reading them.
    """

    def __init__(self):
        self.jobs: queue.Queue = queue.Queue()
        self.done: queue.Queue = queue.Queue()
        self.thread = threading.Thread(target=self._run, name="collector", daemon=True)
        self.thread.start()

    def _run(self) -> None:
        with mx.stream(mx.new_stream(mx.gpu)):
            while (job := self.jobs.get()) is not None:
                try:
                    self.done.put((job(), None))
                except BaseException as error:  # handed to the main thread, which raises it
                    self.done.put((None, error))

    def submit(self, job) -> None:
        self.jobs.put(job)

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
    parser.add_argument("--replay-starts", help="midgame-starts.jsonl of verified TableSnapshots for branching self-play")
    parser.add_argument("--replay-prob", type=float, default=0.0, help="probability of resetting a slot from --replay-starts")
    parser.add_argument("--lam", type=float, default=0.95)
    parser.add_argument("--target-kl", type=float, default=0.02)
    parser.add_argument(
        "--lr-kl", type=float, default=0.0,
        help="target KL for the learning rate: after each iteration the rate is scaled toward it "
             "(the measured KL over the target, gain 0.5, clamped to [0.5, 2] a step and [lr/10, lr*10] overall); "
             "0: use --lr-schedule. The rate the iteration used is logged as `lr`",
    )
    parser.add_argument("--rules", type=float, default=0.15, help="share of games against a rules agent")
    parser.add_argument("--concurrent", type=int, default=1024)
    parser.add_argument("--workers", type=int, default=14)
    parser.add_argument("--eval-every", type=int, default=10, help="0: no checks, not even the start's")
    parser.add_argument("--eval-games", type=int, default=1240)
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
        "--h2h-back", type=int, default=20,
        help="each check also plays the checkpoint this many iterations older head to head (0: off)",
    )
    parser.add_argument("--h2h-games", type=int, default=2480)
    parser.add_argument(
        "--compute", choices=("bfloat16", "float32"), default="bfloat16",
        help="dtype of the blocks' activations in rollouts and updates; checks score the saved weights in float32",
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
    parser.add_argument(
        "--stop-league-win", type=float, default=None,
        help="end the run once the league win rate over the last --stop-window iterations reaches this "
             "(an exploiter's target: AlphaStar's 70%%)",
    )
    parser.add_argument("--stop-window", type=int, default=5)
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
        "--matchup-power", type=float, default=0.0,
        help="PFSP exponent over opponent Leaders for exploiter and --leader runs: weight *= (1 - win rate) ** this",
    )
    parser.add_argument(
        "--teacher", nargs="*", default=[],
        help="deck=checkpoint or leader=checkpoint (a Leader card number: every build of that Leader): whenever the learner pilots that Leader, pull it toward that specialist's policy (kickstarting)",
    )
    parser.add_argument(
        "--opponent-adapters",
        help="JSON mapping Leader codes to specialist checkpoints: a league opponent plays that specialist when its Leader has one, so the opponent is the model we ship",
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
        "--profile", action="store_true",
        help="the bridge workers time their own stages too (engine, encoding, JSON, idle), in collect_breakdown.worker",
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
    resume_dir, resume = out / "resume", None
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

    # An uncapped buffer cache beside the bridge workers pushes the machine into swap.
    mx.set_cache_limit(8 << 30)
    if args.profile:
        os.environ["SYS1_PROFILE"] = "1"
    if args.aux_hidden:
        # The bridge sends each decision's full-state summary; only the
        # auxiliary head's targets are read from it.
        os.environ["SYS1_PRIVILEGED"] = "1"
    from .env import VectorEnv

    init = Path(args.init)
    config = json.loads((init / "config.json").read_text())
    check_version(config, init)
    init_widths = {"glob": globals_of(config), "option_num": options_of(config), "card_num": cards_of(config)}
    if zones_of(config) not in (V2_ZONES, V6_ZONES, ZONES):
        raise SystemExit(f"{init} reads {zones_of(config)} zones; train from a compact version 2 or {COMPACT_VERSION} checkpoint")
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
    model = CompactScorer(
        config["cards"],
        config["d"],
        config["layers"],
        config["heads"],
        compute=getattr(mx, args.compute),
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
    resumed = config.get("lora")
    if resumed:
        # Continuing a deck adapter: its factors load with its base's weights
        # and stay the only thing that trains. `base` names the pack it goes
        # over (export_adapter), which is no longer this run's start.
        if args.lora and args.lora != resumed["rank"]:
            raise SystemExit(f"{init} carries a rank-{resumed['rank']} adapter, not rank {args.lora}")
        add_lora(model, resumed["rank"], resumed["alpha"])
        config = {**config, "lora": {**resumed, "base": resumed.get("base", config["init"])}}
    # A start without the auxiliary head loads everything else; the new modules start fresh.
    load_widened(model, init / "weights.safetensors", strict=not args.aux_hidden)
    if args.lora and not resumed:
        # A deck adapter: the start's weights frozen, only the low-rank updates train.
        lora_cfg = {"rank": args.lora, "alpha": args.lora_alpha, "base": args.init}
        config = {**config, "lora": lora_cfg}
        adapted = add_lora(model, args.lora, args.lora_alpha)
        trainable = sum(v.size for _, v in tree_flatten(model.trainable_parameters()))
        print(f"lora rank {args.lora} on {len(adapted)} layers: {trainable / 1e3:.0f}k trainable parameters", flush=True)
    if resume is not None:
        # The model is built as the run built it (widened, adapter, aux head),
        # then takes the weights it had reached, adapter factors included.
        model.load_weights(str(resume_from / "weights.safetensors"))
    mx.eval(model.parameters())
    policy = LivePolicy(model, zones=model_zones, globs=model_globs, opts=model_opts, card_nums=model_card_nums,
                        play_payoff=bool(config.get("play_payoff", False)))
    optimizer = optim.AdamW(learning_rate=args.lr, weight_decay=0.0)
    if resume is not None:
        # Before `apply` is compiled below: it captures `optimizer.state` as it
        # is defined. The moments and the step continue where they stopped.
        optimizer.state = tree_unflatten(list(mx.load(str(resume_from / "optimizer.safetensors")).items()))
        mx.eval(optimizer.state)
    grad_fn = nn.value_and_grad(model, partial(losses, clip=args.clip, value_coef=args.value_coef,
                                               aux_coef=args.aux_hidden,
                                               kick_coef=1.0 if args.teacher else 0.0))
    # One optimizer step averages `--minibatch` decisions, taken in chunks of
    # `--micro` in size order: a chunk pads only to its neighbours, where one
    # random minibatch would pad every row to its largest decision.
    @partial(mx.compile, inputs=[model.state], outputs=[model.state])
    def gradient(batch, ent_w):
        (loss, stats), grads = grad_fn(model, batch, ent_w)
        return loss, stats, grads

    state = [model.state, optimizer.state]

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

    new_layers: list[tuple[str, object, float]] = []
    if not config.get("lora") and args.new_layers_lr != 1.0:
        init_tensors = dict(mx.load(str(init / "weights.safetensors")))
        for mod_name, mod in model.named_modules():
            # Exclude `.adaln` and `v10_ptr*`: full-norm 256d card embeddings
            # (`||card_vec|| ~ 8.5`) already give dense 256x256 projections ~16-60x
            # natural gain at 1x LR; only zero-init residual outputs (`out`, `ff.layers.2`)
            # on newly inserted blocks get `--new-layers-lr`.
            if not mod_name.startswith("blocks.") or mod_name.endswith(".adaln") or not hasattr(mod, "weight"):
                continue
            w_init = init_tensors.get(f"{mod_name}.weight")
            if w_init is None or float(mx.max(mx.abs(w_init)).item()) == 0.0:
                new_layers.append((mod_name, mod, float(args.new_layers_lr)))
    if new_layers:
        print("new zero-init layers: "
              + ", ".join(f"{name}@{mult:g}x" for name, _, mult in new_layers), flush=True)

    @partial(mx.compile, inputs=state, outputs=state)
    def apply(grads):
        grads, _ = optim.clip_grad_norm(grads, 1.0)
        before = {name: getattr(model, name).layers[0].weight for name in new_columns}
        before_layers = {name: (mod.weight, mod.bias if "bias" in mod else None) for name, mod, _ in new_layers}
        optimizer.update(model, grads)
        for name, start in new_columns.items():
            layer = getattr(model, name).layers[0]
            boosted = before[name] + args.new_columns_lr * (layer.weight - before[name])
            layer.weight = mx.concatenate([layer.weight[:, :start], boosted[:, start:]], axis=1)
        for name, mod, mult in new_layers:
            w_prev, b_prev = before_layers[name]
            mod.weight = w_prev + mult * (mod.weight - w_prev)
            if b_prev is not None:
                mod.bias = b_prev + mult * (mod.bias - b_prev)

    def step(indices: np.ndarray, extras: dict, ent_w: mx.array) -> np.ndarray:
        indices = size_order(corpus, indices)
        total, stats_sum = None, np.zeros(7)
        for c in range(0, len(indices), args.micro):
            chunk = indices[c : c + args.micro]
            share = len(chunk) / len(indices)
            batch = collate(corpus, chunk, extras)
            _, stats, grads = gradient(batch, ent_w)
            scaled = tree_map(lambda g: g * share, grads)
            total = scaled if total is None else tree_map(mx.add, total, scaled)
            mx.eval(total, stats)
            stats_sum += np.array([x.item() for x in stats]) * share
        apply(total)
        mx.eval(model.parameters(), optimizer.state)
        return stats_sum

    out.mkdir(parents=True, exist_ok=True)
    history: list[dict] = resume["history"] if resume is not None else []

    def save(directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        model.save_weights(str(directory / "weights.safetensors"))
        if card_vectors_np is not None:
            np.save(directory / CARD_VECTORS_FILE, card_vectors_np)
        (directory / "config.json").write_text(json.dumps({**config, "init": args.init, "compact_ppo": history}))

    rng = np.random.default_rng(1)
    env = VectorEnv(args.workers)
    eval_env = VectorEnv(args.eval_workers)
    deck_ids, _ = catalog(env)
    league = None
    if args.league > 0:
        league = League(np.random.default_rng(2), args.league_power, size=args.league_size)
        # AlphaStar's league starts from the supervised agent; here, the run's
        # start -- or, for a deck adapter, the base it goes over: the adapter
        # is tuned to its own deck, and as an opponent it would pilot every
        # other deck worse than the generalist does.
        start = Path(config["lora"]["base"]) if config.get("lora") else init
        if resume is not None:
            league.restore(resume["league"], CompactPolicy)
        else:
            league.add("init", CompactPolicy(start), start)
            for seed_path in map(Path, args.league_seed):
                if seed_path.resolve() == start.resolve():
                    continue
                league.add(f"{seed_path.parent.name}/{seed_path.name}", CompactPolicy(seed_path), seed_path)
    teachers = {}
    leaders = deck_leaders(env) if (args.teacher or args.meta_weights or args.replay_starts or args.opponent_adapters) else {}
    meta_weights_map: dict[str, float] | None = None
    if args.meta_weights:
        raw_mw = json.loads(Path(args.meta_weights).read_text())
        if isinstance(raw_mw, dict) and "leaders" in raw_mw:
            meta_weights_map = {row["code"]: float(row["playRate"]) for row in raw_mw["leaders"]}
        else:
            meta_weights_map = {k.split("#", 1)[0]: float(v) for k, v in raw_mw.items()}
    loaded: dict[str, object] = {}
    for spec in args.teacher:
        key, _, path = spec.partition("=")
        leader_key = key.split("#", 1)[0]
        if path not in loaded:
            teacher_policy = CompactPolicy(Path(path))
            merge_lora(teacher_policy.model)
            mx.eval(teacher_policy.model.parameters())
            opt_w = teacher_policy.model.option_num.layers[0].weight
            teacher_policy.lacks_v10 = (
                getattr(teacher_policy, "opts", 0) <= V9_OPTION_NUMBERS
                or float(mx.max(mx.abs(opt_w[:, V9_OPTION_NUMBERS:])).item()) < 1e-7
            )
            teacher_policy.refresh()
            loaded[path] = teacher_policy
        teachers[leader_key] = loaded[path]
        teachers[f"replay:{leader_key}"] = loaded[path]
    specialists: dict[str, object] = {}
    for leader, ckpt in (json.loads(Path(args.opponent_adapters).read_text()) if args.opponent_adapters else {}).items():
        specialist = CompactPolicy(Path(ckpt))
        if specialist.config.get("lora"):
            merge_lora(specialist.model)
        mx.eval(specialist.model.parameters())
        specialist.refresh()
        specialists[leader] = specialist
    if specialists:
        assert all(spec is not policy for spec in specialists.values()), "a specialist became the learner"
        print(f"opponent-adapters: {len(specialists)} Leaders -> {sorted(specialists)}", flush=True)
    replay_starts = load_replay_starts(Path(args.replay_starts)) if args.replay_starts else None
    if replay_starts is not None:
        print(f"replay-starts: {len(replay_starts)} snapshots from {args.replay_starts} (prob={args.replay_prob})", flush=True)
    rollouts = Rollouts(env, args.concurrent, args.workers, args.rules, rng, "cppo",
                        league=league, league_share=args.league, leader=args.leader, deck_ids=deck_ids,
                        mirror=args.mirror, matchup_power=args.matchup_power, teachers=teachers,
                        specialists=specialists, exploiter_share=args.exploiter_share,
                        variants=deck_variants(env), meta_weights=meta_weights_map,
                        leaders_map=leaders, replay_starts=replay_starts, replay_prob=args.replay_prob,
                        explore_eps=args.explore_eps)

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
        model.save_weights(str(new / "weights.safetensors"))
        mx.save_safetensors(str(new / "optimizer.safetensors"), dict(tree_flatten(optimizer.state)))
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
        if args.eval_every > 0:
            start_eval = play_vs_rules(CompactPolicy(init), eval_env, args.eval_games, seed="ceval-0")
            print(json.dumps({"iteration": 0, "eval_win_rate": start_eval["win_rate"]}), flush=True)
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

    # Every collection runs on the collector's thread: the one that tops the
    # batch up before an update, with the live weights, and the one that plays
    # on through the update with `behaviour`, a snapshot of the weights from
    # before it. A snapshot shares the live model's arrays, which MLX never
    # changes in place, so taking one copies nothing.
    collector = Collector()
    # The trainer gives up the GIL at every GPU wait and needs it back to
    # queue the next step; at the default 5 ms, a collector busy in Python
    # holds it that long each time, and the GPU sits idle meanwhile.
    sys.setswitchinterval(0.0005)
    # (`compute`, an MLX dtype, does not deep-copy; it is shared as it is.)
    behaviour = LivePolicy(
        copy.deepcopy(model, {id(model.compute): model.compute}),
        zones=model_zones,
        globs=model_globs,
        opts=model_opts,
        card_nums=model_card_nums,
        play_payoff=bool(config.get("play_payoff", False)),
    )

    def collect(policy, version: int, batch: list[list[dict]], until: threading.Event | None = None) -> list[list[dict]]:
        collector.submit(lambda: rollouts.collect(policy, version, args.decisions, batch, until))
        return collector.result()

    batch: list[list[dict]] = rollouts.start()
    iteration = first - 1
    # `--lr-kl`: the rate the next iteration uses, moved by the KL the last
    # one measured: scale by (target / measured) ** gain, one step clamped to
    # [0.5, 2] and the rate kept within [lr/10, lr*10] of --lr. A resumed run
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
            batch = collect(policy, version, batch)
            t1 = time.perf_counter()
            collect_breakdown = breakdown(t1 - t0, args.workers)

            records = []
            for traj, steps in enumerate(batch):
                for record in steps:
                    record["traj"] = traj
                    records.append(record)
            batch = []
            # The update's weights are `version` until it ends: the games go on
            # under a snapshot of them, and what they finish is the start of
            # the next batch.
            behaviour.model.update(model.parameters())
            behaviour.refresh()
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
                    by_teacher: dict[int, tuple[object, list[dict]]] = {}
                    for r in records:
                        dk = r["deck"]
                        teacher = teachers.get(dk) or teachers.get(dk.split("#", 1)[0])
                        if teacher is not None:
                            by_teacher.setdefault(id(teacher), (teacher, []))[1].append(r)
                    for teacher, group in by_teacher.values():
                        tprobs, _ = teacher.score(group, chunk=512)
                        for r, t in zip(group, tprobs):
                            t = t.astype(np.float64)
                            r["probs"] = (t / t.sum()).astype(np.float32)
                    teacher_s = time.perf_counter() - t_teach0
            corpus_records = (
                known_cards(known_options(known_globals(known_zones(records, model_zones), model_globs), model_opts), model_card_nums)
                if (model_zones < ZONES or model_globs < GLOBAL_NUMBERS or model_opts < OPTION_NUMBERS or model_card_nums < CARD_NUMBERS)
                else records
            )
            corpus = CompactCorpus.from_records(corpus_records)
            extras = {
                "chosen": np.array([r["chosen"] for r in records], dtype=np.int32),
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
            optimizer.learning_rate = lr_cur if args.lr_kl > 0 else learning_rate(
                schedule, iteration, args.iterations, args.lr, lr_final, args.warmup, args.lr_div)
            ent_final = args.entropy_coef if args.entropy_final is None else args.entropy_final
            ent_cur = args.entropy_coef + (ent_final - args.entropy_coef) * (iteration - 1) / max(args.iterations - 1, 1)
            ent_mx = mx.array(ent_cur, dtype=mx.float32)
            sums, n, stopped = np.zeros(7), 0, False
            # One pass over the batch: every decision is one gradient step.
            order = rng.permutation(len(records))
            kls = []
            for s in range(0, len(order) - args.minibatch + 1, args.minibatch):
                values = step(order[s : s + args.minibatch], extras, ent_mx)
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
                    # The controller trims or nudges the rate; it may not
                    # wander far from --lr. A rate the learner has to be
                    # held at by KL alone still moves the policy further per
                    # update than --lr says (round-2: 0.434 vs its init).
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
                "rules_win_rate": results["rules_won"] / max(results["rules_games"], 1),
                **({"specialist_win_rate": results["specialist_won"] / max(results["specialist_games"], 1),
                    "specialist_games": results["specialist_games"]} if rollouts.specialists else {}),
                **({"exploiter_win_rate": results["exploiter_won"] / max(results["exploiter_games"], 1),
                    "exploiter_games": results["exploiter_games"]} if rollouts.exploiter_share else {}),
                **({"league_win_rate": results["league_won"] / max(results["league_games"], 1),
                    "league": league.table()} if league else {}),
                "policy_loss": sums[0] / n, "value_loss": sums[1] / n, "entropy": sums[2] / n,
                **({"explore_eps": round(float(rollouts.explore_eps), 5)} if (args.explore_eps > 0.0 or args.explore_final > 0.0) else {}),
                "approx_kl": sums[3] / n, "clipped": sums[4] / n, "aux_loss": sums[5] / n,
                **({"kick_loss": sums[6] / n, "kick": kick, "taught": sum("probs" in r for r in records),
                    "teacher_s": round(teacher_s, 1)} if args.teacher else {}),
                **({"vs_deck": rollouts.vs_table()} if args.matchup_power else {}),
                "steps": n, "stopped_early": stopped,
                "collect_s": round(t1 - t0, 1), "train_s": round(t2 - t1, 1),
                "iter_s": round(elapsed, 1),
                "decisions_per_s": round(len(records) / max(elapsed, 1e-9)),
                "carried": carried, **overlap,
                "collect_breakdown": collect_breakdown,
                "lr": float(optimizer.learning_rate.item() if hasattr(optimizer.learning_rate, "item") else optimizer.learning_rate),
                **({"lr_next": lr_cur} if args.lr_kl > 0 else {}),
            }
            if args.eval_every > 0 and iteration % args.eval_every == 0:
                # The pool keeps playing on the bridge workers; evaluations use
                # their own. They read the checkpoint back in float32, as the
                # web pack runs it, whatever `--compute` trained it in.
                seed = f"ceval-{iteration}"
                save(out / f"iter-{iteration:04d}")
                current = CompactPolicy(out / f"iter-{iteration:04d}")
                now = play_vs_rules(current, eval_env, args.eval_games, seed=seed)
                start = play_vs_rules(CompactPolicy(init), eval_env, args.eval_games, seed=seed)
                gain, se, _ = paired_difference(now["outcomes"], start["outcomes"])
                entry.update({"eval_win_rate": now["win_rate"], "start_eval_win_rate": start["win_rate"],
                              "gain_vs_start": gain, "gain_vs_start_se": se})
                if rollouts.pilot_leader:
                    keys = {k for k, deck in now["piloted"].items() if deck.split("#", 1)[0] == rollouts.pilot_leader}
                    mine = {k: now["outcomes"][k] for k in keys}
                    gain, se, _ = paired_difference(mine, {k: start["outcomes"][k] for k in keys & start["outcomes"].keys()})
                    entry.update({"pilot_eval_win_rate": float(np.mean(list(mine.values()))) if mine else None,
                                  "pilot_gain_vs_start": gain, "pilot_gain_vs_start_se": se, "pilot_eval_games": len(mine)})
                # Against the rules agents the gain can level off while the
                # policy keeps improving at what they do not punish: the
                # checkpoint `--h2h-back` iterations older is the other measure.
                older = out / f"iter-{iteration - args.h2h_back:04d}"
                if args.h2h_back > 0 and older.exists():
                    duel = head_to_head(current, CompactPolicy(older), eval_env, args.h2h_games, seed=f"ch2h-{iteration}")
                    entry.update({"h2h_back": older.name, "h2h_back_win_rate": duel["win_rate"], "h2h_back_ci95": duel["ci95"]})
            if args.save_every > 0 and iteration % args.save_every == 0:
                save(out / f"iter-{iteration:04d}")
            if league and args.league_every > 0 and iteration % args.league_every == 0:
                member = out / "league" / f"iter-{iteration:04d}"
                save(member)
                league.add(member.name, CompactPolicy(member), member)
            if args.guard_every > 0 and iteration % args.guard_every == 0:
                # The policy is not drifting away from its start or it is.
                # KL on target cannot tell the two apart: `round-2` sat at
                # 0.02 and was 0.434 against its init by iter 30.
                checked = out / f"iter-{iteration:04d}"
                save(checked)
                duel = head_to_head(CompactPolicy(checked), CompactPolicy(init), eval_env,
                                    args.guard_games, seed=f"cguard-{iteration}",
                                    deck_filter=DeckFilter.from_files(
                                        args.guard_decks, None, both=bool(args.guard_decks)))
                entry.update({"guard_win_rate": duel["win_rate"], "guard_ci95": duel["ci95"]})
                print(json.dumps({"guard": iteration, "win_rate_vs_init": duel["win_rate"],
                                  "ci95": duel["ci95"]}), flush=True)
                # The drop has to be outside the check's own noise: at 500
                # games the CI is +-0.044, twice the threshold, so the
                # interval -- not the point -- is what ends a run.
                if (duel["win_rate"] < 0.5 - args.guard_drop
                        and duel["win_rate"] + duel["ci95"] < 0.5):
                    print(json.dumps({"stopped": iteration, "guard_win_rate": duel["win_rate"]}),
                          flush=True)
                    break
            history.append(entry)
            print(json.dumps(entry), flush=True)
            (out / "config.json").write_text(json.dumps({**config, "init": args.init, "compact_ppo": history}))
            model.save_weights(str(out / "weights.safetensors"))
            if args.stop_league_win is not None and len(history) >= args.stop_window:
                recent = history[-args.stop_window:]
                won, games = sum(e["league_won"] for e in recent), sum(e["league_games"] for e in recent)
                if games and won / games >= args.stop_league_win:
                    print(json.dumps({"stopped": iteration, "league_win_rate": won / games}), flush=True)
                    break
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
        eval_env.close()


if __name__ == "__main__":
    main()
