"""Pure self-play Determinized Rollout / Turn-End MCTS Expert Iteration (ExIt) in PyTorch.

Generates 100%-searched games on the native Rust engine (`RustVectorEnv`) where
eligible decisions for the focus leader run `search_rollout_batch` (default:
all active-player decisions from turn >= 3 with 2..14 unique options across a
2-turn horizon) or `search_turn_batch`. Learner decisions are distilled directly
on the searched replay buffer (zero unsearched PPO dilution), with an anchor-KL
safety guard preventing defense/mulligan drift and PFSP opponent prioritization
across the meta field.

Supports both:
  - Default LoRA mode: preserves `config["lora"]` and updates only LoRA factors.
  - `--unfreeze-trunk`: merges any initial LoRA and trains the full network.

Both output formats are directly compatible with `sys1.eval_states`,
`sys1.piloting`, and `sys1.cycle generalist --teacher <LEADER>=<PATH>`.
"""

from __future__ import annotations

import argparse
import copy
import json
import time
from collections import deque
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from .compact import (
    CARD_VECTORS_FILE,
    CompactCorpus,
    CompactPolicy,
    CompactScorer,
    add_lora,
    cards_of,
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
    load_widened,
    mask_play_payoff,
    merge_lora,
    options_of,
    resolve_compute_dtype,
    save_card_vocab,
    save_model_weights,
    size_order,
    synchronize_device,
    zones_of,
)
from .compact_ppo import LivePolicy, outcome
from .evaluate import catalog, deck_leaders
from .rust_env import RustVectorEnv
from .turn_search import (
    _group_unique_options,
    option_signature,
    search_rollout_batch,
    search_turn_batch,
)


ROUND_DECAYS = (1.0, 0.5, 0.25)
SEARCH_MIN_TURN = 4
SEARCH_MIN_ACTIVE_DON = 4
SEARCH_IMPROVE_GAIN = 0.06
SELF_PLAY_SHARE = 0.30
PFSP_POWER = 1.5
PV_ONEHOT_MIX = 0.85
ANCHOR_KL_LIMIT = 0.035


def _build_model_from_ckpt(
    ckpt: Path,
    *,
    device: torch.device,
    compute_dtype: torch.dtype,
    unfreeze_trunk: bool = False,
) -> tuple[CompactScorer, dict, np.ndarray | None]:
    cfg = json.loads((ckpt / "config.json").read_text())
    card_vectors_np = load_card_vectors(ckpt) if cfg.get("card_vectors") else None
    model = CompactScorer(
        cfg["cards"],
        cfg["d"],
        cfg["layers"],
        cfg["heads"],
        compute=compute_dtype,
        zones=zones_of(cfg),
        aux=cfg.get("aux", 0),
        globs=globals_of(cfg),
        opts=options_of(cfg),
        card_nums=cards_of(cfg),
        kinds=kinds_of(cfg),
        card_vectors=card_vectors_np,
        leader_adaln=bool(cfg.get("leader_adaln", False)),
        opp_leader_adaln=bool(cfg.get("opp_leader_adaln", False)),
    )
    lora_cfg = cfg.get("lora")
    if lora_cfg:
        add_lora(model, lora_cfg["rank"], lora_cfg["alpha"])
    load_widened(model, ckpt / "weights.safetensors", strict=True)
    if unfreeze_trunk:
        if lora_cfg:
            merge_lora(model)
            cfg = {k: v for k, v in cfg.items() if k != "lora"}
        for p in model.parameters():
            p.requires_grad_(True)
    elif not lora_cfg:
        for p in model.parameters():
            p.requires_grad_(True)
    model.to(device)
    return model, cfg, card_vectors_np


def _make_live_policy(
    model: CompactScorer,
    cfg: dict,
    *,
    device: torch.device,
    compile_flag: bool = False,
    merge_clone: bool = False,
    card_vocab: tuple[str, ...] | None = None,
) -> LivePolicy:
    # Always deep-copy before wrapping in `LivePolicy`, because `LivePolicy.__init__`
    # calls `requires_grad_(False)` on its model.
    target = copy.deepcopy(model)
    target.to(device)
    if merge_clone and cfg.get("lora"):
        merge_lora(target)
    return LivePolicy(
        target,
        device=device,
        compile=compile_flag,
        zones=zones_of(cfg),
        globs=globals_of(cfg),
        opts=options_of(cfg),
        card_nums=cards_of(cfg),
        play_payoff=bool(cfg.get("play_payoff", False)),
        card_vocab=card_vocab,
    )


def _load_merged_policy(
    ckpt: Path,
    *,
    device: torch.device,
    compile_flag: bool = False,
) -> LivePolicy:
    pol = CompactPolicy(ckpt, device=device, compile=compile_flag)
    if pol.config.get("lora"):
        merge_lora(pol.model)
    return LivePolicy(
        pol.model,
        device=device,
        compile=compile_flag,
        zones=pol.zones,
        globs=pol.globs,
        opts=pol.opts,
        card_nums=pol.card_nums,
        play_payoff=pol.play_payoff,
        card_vocab=pol.card_vocab,
    )


def _save_checkpoint(
    directory: Path,
    model: CompactScorer,
    cfg: dict,
    card_vectors_np: np.ndarray | None,
    history: list[dict],
    card_vocab: tuple[str, ...] | None = None,
) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    save_model_weights(model, directory / "weights.safetensors")
    if card_vectors_np is not None:
        np.save(directory / CARD_VECTORS_FILE, card_vectors_np)
    if card_vocab is not None:
        save_card_vocab(directory, card_vocab)
    (directory / "config.json").write_text(json.dumps({**cfg, "exit_train": history}, indent=1))


def _load_meta_weights(path: Path | None, all_decks: list[str], leaders: dict[str, str]) -> dict[str, float]:
    by_ldr: dict[str, list[str]] = {}
    for d in all_decks:
        by_ldr.setdefault(leaders.get(d, d.split("#", 1)[0]), []).append(d)
    if path is None or not path.exists():
        return {d: 1.0 / max(len(all_decks), 1) for d in all_decks}
    raw = json.loads(path.read_text())
    if isinstance(raw, dict) and "leaders" in raw:
        ldr_w = {row["code"]: float(row["playRate"]) for row in raw["leaders"]}
    else:
        ldr_w = {k: float(v) for k, v in raw.items()}
    weights: dict[str, float] = {}
    for d in all_decks:
        ldr = leaders.get(d, d.split("#", 1)[0])
        if d in ldr_w:
            weights[d] = max(ldr_w[d], 0.0)
        elif ldr in ldr_w:
            weights[d] = max(ldr_w[ldr], 0.0) / max(len(by_ldr[ldr]), 1)
    if not weights or sum(weights.values()) <= 0:
        return {d: 1.0 / max(len(all_decks), 1) for d in all_decks}
    return weights


def _prepare_records(records: list[dict], cfg: dict) -> list[dict]:
    if not bool(cfg.get("play_payoff", False)):
        records = mask_play_payoff(records)
    return known_cards(
        known_options(
            known_globals(known_zones(records, zones_of(cfg)), globals_of(cfg)),
            options_of(cfg),
        ),
        cards_of(cfg),
    )


def _exit_loss(model: CompactScorer, batch: dict[str, torch.Tensor]):
    logits, values = model(batch)
    mask = batch["option_mask"]
    logp = F.log_softmax(logits.float(), dim=-1)
    logp_safe = torch.where(mask, logp, torch.zeros_like(logp))
    probs = torch.exp(logp) * mask
    row_w = batch["row_w"]
    ce_per = -(batch["probs"] * logp_safe).sum(dim=-1)
    policy_ce = (row_w * ce_per).sum() / torch.clamp(row_w.sum(), min=1e-6)
    value_mse = ((values.float() - batch["outcome"]) ** 2).mean()
    entropy = -(probs * logp_safe).sum(dim=-1).mean()
    # Optimize policy cross-entropy only during small-batch ExIt; the value head
    # is kept unperturbed here and re-calibrated by Rust PPO across full rollouts.
    return policy_ce, (policy_ce.detach(), value_mse.detach(), entropy.detach())


def _anchor_kl(
    model: CompactScorer,
    corpus: CompactCorpus,
    indices: np.ndarray,
    prev_probs_list: list[np.ndarray],
    micro: int,
    device: torch.device,
) -> float:
    if len(indices) == 0:
        return 0.0
    was_training = model.training
    model.eval()
    total_kl = 0.0
    total_n = 0
    try:
        with torch.no_grad():
            for s in range(0, len(indices), micro):
                chunk = indices[s : s + micro]
                batch = collate(corpus, chunk, device=device)
                logits, _ = model(batch)
                lp_np = F.log_softmax(logits.float(), dim=-1).cpu().numpy()
                for bi, d in enumerate(chunk):
                    p_prev = prev_probs_list[int(d)]
                    k = len(p_prev)
                    if k <= 1:
                        continue
                    p_safe = np.maximum(p_prev, 1e-8)
                    kl = float(np.sum(p_safe * (np.log(p_safe) - lp_np[bi, :k])))
                    total_kl += max(0.0, kl)
                    total_n += 1
    finally:
        if was_training:
            model.train()
    return total_kl / max(total_n, 1)


def generate_searched_round(
    env: RustVectorEnv,
    focus_leader: str,
    focus_decks: list[str],
    meta_decks: list[str],
    meta_base_w: dict[str, float],
    leaders: dict[str, str],
    search_pol: LivePolicy,
    opp_policies: dict[str, LivePolicy],
    base_policy: LivePolicy,
    past_self_policies: list[LivePolicy],
    pfsp_stats: dict[str, list[float]],
    *,
    games: int,
    concurrent: int,
    sims: int,
    dets: int,
    wave_size: int,
    prior_weight: float,
    prior_floor: float,
    q_beta: float,
    min_gain: float,
    search_mode: str,
    horizon_turns: int,
    seed_prefix: str,
    rng: np.random.Generator,
) -> tuple[list[dict], dict]:
    t0 = time.perf_counter()

    def _opp_policy_for(deck_id: str, is_self_play: bool) -> LivePolicy:
        if is_self_play:
            if past_self_policies:
                idx = int(rng.integers(0, len(past_self_policies)))
                return past_self_policies[idx]
            return search_pol
        ldr = leaders.get(deck_id, deck_id.split("#", 1)[0])
        return opp_policies.get(ldr) or opp_policies.get(deck_id) or base_policy

    def _pfsp_wr(ldr: str) -> float:
        wins, cnt = pfsp_stats.get(ldr, [1.0, 2.0])
        return wins / max(cnt, 1.0)

    def _sample_meta_deck() -> str:
        ws = np.array(
            [
                meta_base_w.get(d, 0.0)
                * ((1.0 - _pfsp_wr(leaders.get(d, d.split("#", 1)[0]))) ** PFSP_POWER + 0.05)
                for d in meta_decks
            ],
            dtype=np.float64,
        )
        ws /= ws.sum()
        return meta_decks[int(rng.choice(len(meta_decks), p=ws))]

    next_gid = 0
    started = 0
    finished = 0
    active: dict[int, dict] = {}
    pending_search: dict[int, dict] = {}
    finished_records: list[dict] = []

    wins_total = 0
    wins_meta = 0
    games_meta = 0
    wins_sp = 0
    games_sp = 0
    opp_wr: dict[str, list[int]] = {}
    n_roots = 0
    n_improved = 0
    q_gain_sum = 0.0
    n_pv_steps = 0
    n_anchor = 0

    def _spawn_specs(count: int) -> list[dict]:
        nonlocal next_gid, started
        specs = []
        for _ in range(count):
            if started >= games:
                break
            gid = next_gid
            next_gid += 1
            started += 1
            f_deck = focus_decks[int(rng.integers(0, len(focus_decks)))]
            is_sp = rng.random() < SELF_PLAY_SHARE
            o_deck = focus_decks[int(rng.integers(0, len(focus_decks)))] if is_sp else _sample_meta_deck()
            o_ldr = leaders.get(o_deck, o_deck.split("#", 1)[0])
            f_seat = "p1" if (started % 2 == 1) else "p2"
            p1_d, p2_d = (f_deck, o_deck) if f_seat == "p1" else (o_deck, f_deck)
            active[gid] = {
                "gid": gid,
                "focus_seat": f_seat,
                "opp_leader": o_ldr,
                "opp_deck": o_deck,
                "is_sp": is_sp,
                "opp_pol": _opp_policy_for(o_deck, is_sp),
                "turn_plan": None,
                "searched_turns": {},
                "records": [],
                "entry": None,
            }
            specs.append({
                "id": gid,
                "p1": p1_d,
                "p2": p2_d,
                "seed": f"{seed_prefix}-g{gid}",
                "noShuffle": False,
                "starting": "p1" if ((gid // 2) % 2 == 0) else "p2",
            })
        return specs

    def _finish_game(gid: int, res: dict) -> None:
        nonlocal finished, wins_total, wins_meta, games_meta, wins_sp, games_sp
        meta = active.pop(gid)
        pending_search.pop(gid, None)
        f_seat = meta["focus_seat"]
        z = outcome(res, f_seat)
        won = z > 0
        finished += 1
        wins_total += int(won)
        if meta["is_sp"]:
            games_sp += 1
            wins_sp += int(won)
        else:
            games_meta += 1
            wins_meta += int(won)
            o_ldr = meta["opp_leader"]
            ow = opp_wr.setdefault(o_ldr, [0, 0])
            ow[0] += int(won)
            ow[1] += 1
            ps = pfsp_stats.setdefault(o_ldr, [1.0, 2.0])
            ps[0] = ps[0] * 0.99 + float(won)
            ps[1] = ps[1] * 0.99 + 1.0
        for rec in meta["records"]:
            rec["outcome"] = float(z)
            rec["game"] = gid
            finished_records.append(rec)

    def _route_entries(entries: list[dict]) -> None:
        for ent in entries:
            gid = int(ent["id"])
            if gid not in active:
                continue
            if ent.get("failed"):
                active.pop(gid, None)
                pending_search.pop(gid, None)
                continue
            if ent["done"]:
                _finish_game(gid, ent)
            else:
                active[gid]["entry"] = ent

    init_specs = _spawn_specs(min(concurrent, games))
    if init_specs:
        _route_entries(env.reset(init_specs))

    search_seq = 0
    while active or started < games:
        if len(active) < concurrent and started < games:
            new_specs = _spawn_specs(min(concurrent - len(active), games - started))
            if new_specs:
                _route_entries(env.reset(new_specs))

        if not active:
            break

        step_actions: dict[int, int] = {}
        by_pol: dict[int, tuple[LivePolicy, list[tuple[int, dict, bool]]]] = {}

        for gid, meta in active.items():
            if gid in pending_search:
                continue
            ent = meta["entry"]
            if ent is None:
                continue
            is_learner = ent["seat"] == meta["focus_seat"]
            pol = search_pol if is_learner else meta["opp_pol"]
            by_pol.setdefault(id(pol), (pol, []))[1].append((gid, ent, is_learner))

        if by_pol:
            dispatched = [
                (pol, items, pol.dispatch([it[1] for it in items], chunk=512))
                for pol, items in by_pol.values()
            ]
            seen_devices: set[torch.device] = set()
            for pol, _, _ in dispatched:
                if pol.device not in seen_devices:
                    synchronize_device(pol.device)
                    seen_devices.add(pol.device)
            for pol, items, sc in dispatched:
                probs_list, _ = pol.finish(sc)
                for (gid, ent, is_learner), probs in zip(items, probs_list):
                    k = len(probs)
                    if k == 0:
                        step_actions[gid] = 0
                        continue
                    p64 = np.asarray(probs, dtype=np.float64)
                    p64 /= max(float(p64.sum()), 1e-12)
                    if not is_learner:
                        meta = active[gid]
                        plan = meta["turn_plan"]
                        if plan is not None and int(ent["turn"]) > plan[0]:
                            meta["turn_plan"] = None
                        if rng.random() < 0.85:
                            step_actions[gid] = int(np.argmax(p64))
                        else:
                            cum = np.cumsum(p64, dtype=np.float64)
                            step_actions[gid] = min(
                                int(np.searchsorted(cum, rng.random() * cum[-1], side="right")),
                                k - 1,
                            )
                        continue

                    meta = active[gid]
                    cur_turn = int(ent["turn"])
                    plan = meta["turn_plan"]
                    if plan is not None and cur_turn > plan[0]:
                        plan = (cur_turn, plan[1], plan[2])
                        meta["turn_plan"] = plan

                    if k == 1:
                        step_actions[gid] = 0
                        continue

                    if plan is not None and plan[1]:
                        sig = plan[1].pop(0)
                        found = None
                        for cand_i in range(k):
                            if option_signature(ent["compact"], cand_i) == sig:
                                found = cand_i
                                break
                        if found is not None:
                            oh = np.zeros(k, dtype=np.float32)
                            oh[found] = 1.0
                            tgt = PV_ONEHOT_MIX * oh + (1.0 - PV_ONEHOT_MIX) * p64.astype(np.float32)
                            tgt /= max(float(tgt.sum()), 1e-12)
                            root_qg = float(plan[2])
                            meta["records"].append({
                                "compact": ent["compact"],
                                "probs": tgt,
                                "prev_probs": p64.astype(np.float32),
                                "row_w": float(2.0 + min(2.0, 2.5 * root_qg)),
                                "kind": "pv_step",
                            })
                            n_pv_steps += 1
                            step_actions[gid] = found
                            if not plan[1]:
                                meta["turn_plan"] = None
                            continue
                        meta["turn_plan"] = None

                    if search_mode == "rollout":
                        if cur_turn >= 3 and 2 <= len(_group_unique_options(ent["compact"])) <= 14:
                            pending_search[gid] = {"entry": ent, "prev_probs": p64.astype(np.float32)}
                            continue
                    else:
                        turn_searches = meta["searched_turns"].get(cur_turn, 0)
                        if (
                            ent.get("inMainRoot", True)
                            and cur_turn >= SEARCH_MIN_TURN
                            and int(ent.get("activeDon", SEARCH_MIN_ACTIVE_DON)) >= SEARCH_MIN_ACTIVE_DON
                            and turn_searches == 0
                            and len(_group_unique_options(ent["compact"])) >= 2
                        ):
                            pending_search[gid] = {"entry": ent, "prev_probs": p64.astype(np.float32)}
                            continue

                    if rng.random() < 0.85:
                        act = int(np.argmax(p64))
                    else:
                        cum = np.cumsum(p64, dtype=np.float64)
                        act = min(
                            int(np.searchsorted(cum, rng.random() * cum[-1], side="right")),
                            k - 1,
                        )
                    meta["records"].append({
                        "compact": ent["compact"],
                        "probs": p64.astype(np.float32),
                        "prev_probs": p64.astype(np.float32),
                        "row_w": 0.6 if search_mode == "rollout" else 0.8,
                        "kind": "anchor",
                    })
                    n_anchor += 1
                    step_actions[gid] = act

        flush_at = max(24, concurrent // 2) if search_mode == "rollout" else 16
        if pending_search and (len(pending_search) >= flush_at or not step_actions):
            batch_gids = list(pending_search.keys())
            batch_entries = [pending_search[g]["entry"] for g in batch_gids]
            batch_prev = [pending_search[g]["prev_probs"] for g in batch_gids]
            search_seq += 1
            if search_mode == "rollout":
                srs = search_rollout_batch(
                    env,
                    search_pol,
                    batch_entries,
                    opponent_for=lambda sid, st: (
                        search_pol if sid in active and st == active[sid]["focus_seat"] else base_policy
                    ),
                    determinizations=dets,
                    horizon_turns=horizon_turns,
                    max_steps=56,
                    q_beta=q_beta,
                    prior_floor=prior_floor,
                    prior_weight=prior_weight,
                    seed_prefix=f"{seed_prefix}-r{search_seq}",
                    slot_base=1_500_000,
                )
            else:
                srs = search_turn_batch(
                    env,
                    search_pol,
                    batch_entries,
                    opponent_for=lambda sid, st: (
                        search_pol if sid in active and st == active[sid]["focus_seat"] else base_policy
                    ),
                    determinizations=dets,
                    simulations=sims,
                    wave_size=wave_size,
                    q_beta=q_beta,
                    prior_floor=prior_floor,
                    prior_weight=prior_weight,
                    seed_prefix=f"{seed_prefix}-s{search_seq}",
                    slot_base=1_000_000,
                )
            for gid, ent, p_prev, sr in zip(batch_gids, batch_entries, batch_prev, srs):
                pending_search.pop(gid, None)
                meta = active.get(gid)
                if meta is None:
                    continue
                cur_t = int(ent["turn"])
                meta["searched_turns"][cur_t] = meta["searched_turns"].get(cur_t, 0) + 1
                pi_t = np.asarray(sr["pi_target"], dtype=np.float32)
                pi_t /= max(float(pi_t.sum()), 1e-12)
                qg = float(sr.get("q_gain", 0.0))
                n_roots += 1
                if qg >= min_gain:
                    n_improved += 1
                    q_gain_sum += qg
                    act = int(sr["action"])
                    pv_sigs = list(sr.get("pv_sigs", ()))
                    if search_mode != "rollout" and pv_sigs:
                        meta["turn_plan"] = (int(ent["turn"]), pv_sigs, qg)
                    oh = np.zeros(len(p_prev), dtype=np.float32)
                    oh[act] = 1.0
                    distill_probs = PV_ONEHOT_MIX * oh + (1.0 - PV_ONEHOT_MIX) * p_prev
                    distill_probs /= max(float(distill_probs.sum()), 1e-12)
                    w = (
                        float(2.5 + min(3.5, 4.0 * qg))
                        if search_mode == "rollout"
                        else float(2.5 + min(2.5, 3.0 * qg))
                    )
                    kind = "search_improve"
                else:
                    meta["turn_plan"] = None
                    sample_from = p_prev if search_mode == "rollout" else pi_t
                    if rng.random() < 0.90:
                        act = int(np.argmax(sample_from))
                    else:
                        p_t64 = np.asarray(sample_from, dtype=np.float64)
                        cum = np.cumsum(p_t64, dtype=np.float64)
                        act = min(
                            int(np.searchsorted(cum, rng.random() * cum[-1], side="right")),
                            len(p_t64) - 1,
                        )
                    distill_probs = p_prev
                    w = 0.6 if search_mode == "rollout" else 0.5
                    kind = "search_flat"
                meta["records"].append({
                    "compact": ent["compact"],
                    "probs": distill_probs,
                    "prev_probs": p_prev,
                    "row_w": w,
                    "kind": kind,
                })
                step_actions[gid] = act

        if step_actions:
            _route_entries(env.step(step_actions))

    elapsed = time.perf_counter() - t0
    top_opps = {
        ldr: round(w / max(c, 1), 3)
        for ldr, (w, c) in sorted(opp_wr.items(), key=lambda kv: -kv[1][1])[:8]
    }
    stats = {
        "games": finished,
        "elapsed_s": round(elapsed, 1),
        "games_per_min": round(finished / max(elapsed / 60.0, 1e-6), 2),
        "search_wr": round(wins_total / max(finished, 1), 4),
        "meta_wr": round(wins_meta / max(games_meta, 1), 4),
        "meta_games": games_meta,
        "sp_wr": round(wins_sp / max(games_sp, 1), 4),
        "sp_games": games_sp,
        "opp_wr_top": top_opps,
        "n_roots": n_roots,
        "n_improved": n_improved,
        "mean_q_gain": round(q_gain_sum / max(n_improved, 1), 4),
        "n_pv_steps": n_pv_steps,
        "n_anchor": n_anchor,
        "n_records": len(finished_records),
    }
    return finished_records, stats


def distill_round(
    model: CompactScorer,
    cfg: dict,
    optimizer: torch.optim.Optimizer,
    trainable_params: list[torch.nn.Parameter],
    replay_window: deque[list[dict]],
    *,
    device: torch.device,
    lr_peak: float,
    epochs: int,
    minibatch: int,
    micro: int,
    rng: np.random.Generator,
    card_vocab: tuple[str, ...] | None = None,
) -> dict:
    combined: list[dict] = []
    row_weights: list[float] = []
    anchor_flags: list[bool] = []
    prev_probs_all: list[np.ndarray] = []

    n_win = len(replay_window)
    for offset, rnd_recs in enumerate(reversed(replay_window)):
        decay = ROUND_DECAYS[offset] if offset < len(ROUND_DECAYS) else ROUND_DECAYS[-1]
        for r in rnd_recs:
            combined.append(r)
            row_weights.append(float(r["row_w"]) * decay)
            anchor_flags.append(offset == 0 and r["kind"] == "anchor")
            prev_probs_all.append(r["prev_probs"])

    prepared = _prepare_records(combined, cfg)
    corpus = CompactCorpus.from_records(prepared, card_vocab=card_vocab)
    row_w_arr = np.asarray(row_weights, dtype=np.float32)
    anchor_idx = np.flatnonzero(np.asarray(anchor_flags, dtype=bool))
    if len(anchor_idx) > 1024:
        anchor_idx = rng.choice(anchor_idx, size=1024, replace=False)

    all_idx = np.arange(len(corpus))
    ep_stats = []
    stopped_early = False
    model.train()
    for ep in range(1, epochs + 1):
        t_ep = (ep - 1) / max(epochs - 1, 1)
        lr_cur = lr_peak * (1.0 - 0.70 * t_ep)
        for pg in optimizer.param_groups:
            pg["lr"] = lr_cur
        order = rng.permutation(all_idx)
        ce_sum = val_sum = ent_sum = 0.0
        for s in range(0, len(order), minibatch):
            mb = order[s : s + minibatch]
            if len(mb) == 0:
                continue
            ordered_mb = size_order(corpus, mb)
            optimizer.zero_grad(set_to_none=True)
            mb_total = float(len(ordered_mb))
            for c_start in range(0, len(ordered_mb), micro):
                chunk = ordered_mb[c_start : c_start + micro]
                share = float(len(chunk)) / mb_total
                batch = collate(corpus, chunk, extras={"row_w": row_w_arr}, device=device)
                loss, (ce, vm, ent) = _exit_loss(model, batch)
                (loss * share).backward()
                cw = float(len(chunk))
                ce_sum += float(ce.item()) * cw
                val_sum += float(vm.item()) * cw
                ent_sum += float(ent.item()) * cw
            torch.nn.utils.clip_grad_norm_(trainable_params, 1.0)
            optimizer.step()

        denom_all = max(len(order), 1)
        akl = _anchor_kl(model, corpus, anchor_idx, prev_probs_all, micro=micro, device=device)
        ep_info = {
            "epoch": ep,
            "lr": round(lr_cur, 7),
            "policy_ce": round(ce_sum / denom_all, 5),
            "value_mse": round(val_sum / denom_all, 5),
            "entropy": round(ent_sum / denom_all, 5),
            "anchor_kl": round(akl, 5),
        }
        ep_stats.append(ep_info)
        if akl > ANCHOR_KL_LIMIT:
            stopped_early = True
            break

    return {
        "window_rounds": n_win,
        "window_records": len(combined),
        "epochs_run": len(ep_stats),
        "stopped_kl": stopped_early,
        "final": ep_stats[-1] if ep_stats else {},
        "epochs": ep_stats,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--leader", required=True)
    parser.add_argument("--init", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--rounds", type=int, default=8)
    parser.add_argument("--games-per-round", type=int, default=256)
    parser.add_argument("--concurrent", type=int, default=48)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--sims", type=int, default=64)
    parser.add_argument("--dets", type=int, default=6)
    parser.add_argument("--search-mode", choices=("tree", "rollout"), default="rollout")
    parser.add_argument("--horizon-turns", type=int, default=2)
    parser.add_argument("--prior-weight", type=float, default=0.50)
    parser.add_argument("--prior-floor", type=float, default=0.01)
    parser.add_argument("--q-beta", type=float, default=16.0)
    parser.add_argument("--min-gain", type=float, default=0.08)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--minibatch", type=int, default=512)
    parser.add_argument("--micro", type=int, default=128)
    parser.add_argument("--lr", type=float, default=None)
    parser.add_argument("--meta-weights", default="oplay-meta-stats.json")
    parser.add_argument("--opponent-adapters")
    parser.add_argument("--base-checkpoint", help="fallback opponent policy when leader has no adapter")
    parser.add_argument("--unfreeze-trunk", action="store_true")
    parser.add_argument("--device", default=None, help="torch device: cuda, mps, or cpu (default: auto)")
    parser.add_argument(
        "--compute",
        choices=("bfloat16", "float32"),
        default="bfloat16",
        help="dtype of the blocks' activations",
    )
    parser.add_argument(
        "--compile",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="enable torch.compile for inference scoring (default: off)",
    )
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    device = default_device(args.device)
    configure_torch(device)
    compute_dtype = resolve_compute_dtype(args.compute, device)
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    init_path = Path(args.init)
    out_path = Path(args.out)
    out_path.mkdir(parents=True, exist_ok=True)

    model, cfg, card_vectors_np = _build_model_from_ckpt(
        init_path,
        device=device,
        compute_dtype=compute_dtype,
        unfreeze_trunk=args.unfreeze_trunk,
    )
    model_vocab = load_card_vocab(init_path, cfg)
    trainable_params = [p for p in model.parameters() if p.requires_grad]
    trainable = sum(p.numel() for p in trainable_params)
    print(
        f"exit_train leader={args.leader} init={init_path} device={device} "
        f"dtype={args.compute} compile={args.compile} unfreeze={args.unfreeze_trunk} "
        f"mode={args.search_mode} trainable={trainable / 1e3:.0f}k",
        flush=True,
    )

    lr_peak = args.lr if args.lr is not None else (1e-5 if args.unfreeze_trunk else 6e-5)
    optimizer = torch.optim.AdamW(
        trainable_params,
        lr=lr_peak,
        weight_decay=0.0,
        fused=(device.type == "cuda"),
    )

    env = RustVectorEnv(workers=args.workers)
    try:
        all_decks, _ = catalog(env)
        leaders = deck_leaders(env)
        focus_decks = [d for d in all_decks if leaders.get(d, d.split("#", 1)[0]) == args.leader]
        if not focus_decks:
            raise SystemExit(f"no catalog decks found for leader {args.leader}")
        meta_base_w = _load_meta_weights(Path(args.meta_weights) if args.meta_weights else None, all_decks, leaders)
        meta_decks = [d for d in all_decks if meta_base_w.get(d, 0.0) > 0.0]

        base_ckpt = Path(args.base_checkpoint) if args.base_checkpoint else (
            Path(cfg["lora"]["base"]) if cfg.get("lora") and cfg["lora"].get("base") else init_path
        )
        if not args.base_checkpoint and args.unfreeze_trunk:
            raw_init_cfg = json.loads((init_path / "config.json").read_text())
            if raw_init_cfg.get("lora", {}).get("base"):
                base_ckpt = Path(raw_init_cfg["lora"]["base"])
        base_policy = _load_merged_policy(base_ckpt, device=device, compile_flag=args.compile)

        opp_policies: dict[str, LivePolicy] = {}
        if args.opponent_adapters:
            raw_ad = json.loads(Path(args.opponent_adapters).read_text())
            for k, p_str in raw_ad.items():
                if k == args.leader:
                    continue
                p_path = Path(p_str)
                if p_path.exists():
                    opp_policies[k] = _load_merged_policy(p_path, device=device, compile_flag=args.compile)
        print(f"loaded {len(opp_policies)} opponent adapters, {len(meta_decks)} meta decks, focus={focus_decks}", flush=True)

        replay_window: deque[list[dict]] = deque(maxlen=len(ROUND_DECAYS))
        past_self_policies: deque[LivePolicy] = deque(maxlen=4)
        history: list[dict] = []
        pfsp_stats: dict[str, list[float]] = {}

        # Maintain one reusable eval clone when unfrozen to avoid deepcopy every round.
        reusable_search_pol: LivePolicy | None = (
            None
            if cfg.get("lora")
            else _make_live_policy(
                model, cfg, device=device, compile_flag=args.compile, merge_clone=False, card_vocab=model_vocab
            )
        )

        for rnd in range(1, args.rounds + 1):
            if reusable_search_pol is not None:
                reusable_search_pol.sync_from(model)
                search_pol = reusable_search_pol
                if rnd == 1:
                    past_self_policies.append(
                        _make_live_policy(
                            model, cfg, device=device, compile_flag=args.compile, merge_clone=False, card_vocab=model_vocab
                        )
                    )
            else:
                search_pol = _make_live_policy(
                    model,
                    cfg,
                    device=device,
                    compile_flag=args.compile,
                    merge_clone=True,
                    card_vocab=model_vocab,
                )
                if rnd == 1:
                    past_self_policies.append(search_pol)

            rnd_recs, gen_stats = generate_searched_round(
                env,
                args.leader,
                focus_decks,
                meta_decks,
                meta_base_w,
                leaders,
                search_pol,
                opp_policies,
                base_policy,
                list(past_self_policies),
                pfsp_stats,
                games=args.games_per_round,
                concurrent=args.concurrent,
                sims=args.sims,
                dets=args.dets,
                wave_size=max(16, args.sims // 4),
                prior_weight=args.prior_weight,
                prior_floor=args.prior_floor,
                q_beta=args.q_beta,
                min_gain=args.min_gain,
                search_mode=args.search_mode,
                horizon_turns=args.horizon_turns,
                seed_prefix=f"exit-{args.leader}-s{args.seed}-r{rnd}",
                rng=rng,
            )
            replay_window.append(rnd_recs)
            dist_stats = distill_round(
                model,
                cfg,
                optimizer,
                trainable_params,
                replay_window,
                device=device,
                lr_peak=lr_peak,
                epochs=args.epochs,
                minibatch=args.minibatch,
                micro=args.micro,
                rng=rng,
                card_vocab=model_vocab,
            )
            rec = {"round": rnd, "gen": gen_stats, "distill": dist_stats}
            history.append(rec)
            _save_checkpoint(out_path / f"round-{rnd:02d}", model, cfg, card_vectors_np, history, card_vocab=model_vocab)
            _save_checkpoint(out_path / "final", model, cfg, card_vectors_np, history, card_vocab=model_vocab)
            (out_path / "metrics.json").write_text(json.dumps(history, indent=2) + "\n")

            if rnd < args.rounds:
                past_self_policies.append(
                    _make_live_policy(
                        model,
                        cfg,
                        device=device,
                        compile_flag=args.compile,
                        merge_clone=bool(cfg.get("lora")),
                        card_vocab=model_vocab,
                    )
                )

            df = dist_stats["final"]
            print(
                f"[round {rnd:02d}/{args.rounds}] games={gen_stats['games']} ({gen_stats['games_per_min']:.1f}/m) "
                f"wr={gen_stats['search_wr']:.3f} meta={gen_stats['meta_wr']:.3f} sp={gen_stats['sp_wr']:.3f} "
                f"roots={gen_stats['n_roots']} imp={gen_stats['n_improved']} qg={gen_stats['mean_q_gain']:.3f} "
                f"pv={gen_stats['n_pv_steps']} | ce={df.get('policy_ce', 0):.4f} vmse={df.get('value_mse', 0):.4f} "
                f"ent={df.get('entropy', 0):.3f} akl={df.get('anchor_kl', 0):.4f}"
                + (" [KL-STOP]" if dist_stats["stopped_kl"] else ""),
                flush=True,
            )
            print(f"  top_opps: {gen_stats['opp_wr_top']}", flush=True)
    finally:
        env.close()


if __name__ == "__main__":
    main()
