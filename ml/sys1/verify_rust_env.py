"""Side-by-side parity verifier for RustVectorEnv vs Node VectorEnv.

Runs identical game specs through both environments and checks that metadata,
compact v10 tensors, and optional privileged features match within tolerance
at every decision. Supports real MLX checkpoints (`--policy model`) as well as
deterministic random/first-legal stress policies.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[2]


def _order_training_decks_by_leader(
    training_ids: list[str],
    decks: dict[str, dict],
) -> list[str]:
    """Round-robin decks across distinct leaders so short sweeps cover every leader."""
    buckets: dict[str, list[str]] = {}
    for deck_id in training_ids:
        entry = decks.get(deck_id)
        if not entry:
            continue
        buckets.setdefault(entry["leader"], []).append(deck_id)
    leaders = sorted(buckets)
    ordered: list[str] = []
    idx = 0
    while True:
        added = False
        for leader in leaders:
            items = buckets[leader]
            if idx < len(items):
                ordered.append(items[idx])
                added = True
        if not added:
            break
        idx += 1
    return ordered


def _clamp_for_model(decision: dict, max_cards: int) -> dict:
    """Clamp card IDs >= checkpoint vocab to 0 on a shallow copy for inference only."""
    comp = decision["compact"]
    cards = comp["cards"]
    options = comp["options"]
    cards_need = cards.size > 0 and bool((cards[:, 0] >= max_cards).any())
    opt_col = 5 + 22
    opts_need = (
        options.size > 0
        and options.shape[1] > opt_col
        and bool((options[:, opt_col] >= max_cards).any())
    )
    if not cards_need and not opts_need:
        return decision
    if cards_need:
        cards = cards.copy()
        cards[cards[:, 0] >= max_cards, 0] = 0
    if opts_need:
        options = options.copy()
        options[options[:, opt_col] >= max_cards, opt_col] = 0
    return {**decision, "compact": {**comp, "cards": cards, "options": options}}


def _check_array(
    name: str,
    rust_arr: np.ndarray,
    node_arr: np.ndarray,
    tol: float,
) -> tuple[float, str | None]:
    if rust_arr.shape != node_arr.shape:
        return float("inf"), f"{name} shape mismatch: rust={rust_arr.shape} vs node={node_arr.shape}"
    if rust_arr.size == 0:
        return 0.0, None
    if not np.isfinite(rust_arr).all() or not np.isfinite(node_arr).all():
        return float("inf"), f"{name} contains NaN/Inf"
    diff = np.abs(rust_arr.astype(np.float64) - node_arr.astype(np.float64))
    max_d = float(diff.max())
    if max_d > tol:
        idx = np.unravel_index(int(diff.argmax()), diff.shape)
        return max_d, (
            f"{name}{idx}: rust={float(rust_arr[idx])} vs node={float(node_arr[idx])} (diff={max_d:.3e})"
        )
    return max_d, None


def _compare_entry(
    rust_r: dict,
    node_r: dict,
    privileged: bool,
    tol: float,
    max_diffs: dict[str, float],
) -> str | None:
    if ("failed" in rust_r) != ("failed" in node_r):
        return f"failed mismatch: rust={rust_r.get('failed')} node={node_r.get('failed')}"
    if "failed" in rust_r:
        return f"both failed: {rust_r['failed']}"
    for key in ("done", "turn", "seat", "winner", "starting", "truncated", "capped", "p1", "p2"):
        if rust_r.get(key) != node_r.get(key):
            return f"{key} mismatch: rust={rust_r.get(key)!r} vs node={node_r.get(key)!r}"
    if rust_r["done"]:
        return None
    if ("compact" in rust_r) != ("compact" in node_r):
        return f"compact presence mismatch: rust={'compact' in rust_r} vs node={'compact' in node_r}"
    if "compact" in rust_r:
        for field in ("global", "cards", "options"):
            d, err = _check_array(field, rust_r["compact"][field], node_r["compact"][field], tol)
            if d < float("inf") and d > max_diffs[field]:
                max_diffs[field] = d
            if err:
                return err
    if privileged:
        if ("privileged" in rust_r) != ("privileged" in node_r):
            return f"privileged presence mismatch: rust={'privileged' in rust_r} vs node={'privileged' in node_r}"
        if "privileged" in rust_r:
            d, err = _check_array("privileged", rust_r["privileged"], node_r["privileged"], tol)
            if d < float("inf") and d > max_diffs["privileged"]:
                max_diffs["privileged"] = d
            if err:
                return err
    return None


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify RustVectorEnv vs Node VectorEnv parity.")
    parser.add_argument("--games", type=int, default=64)
    parser.add_argument("--batch", type=int, default=32)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--policy", choices=("model", "random", "first"), default="random")
    parser.add_argument("--checkpoint", type=str, default="")
    parser.add_argument(
        "--pool",
        choices=("selectable", "training", "all-decks", "random"),
        default="training",
    )
    parser.add_argument("--starting-player", choices=("p1", "random"), default="random")
    parser.add_argument("--privileged", dest="privileged", action="store_true", default=True)
    parser.add_argument("--no-privileged", dest="privileged", action="store_false")
    parser.add_argument("--features", type=str, default="")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--tol", type=float, default=1e-5)
    parser.add_argument("--time-limit", type=int, default=20)
    parser.add_argument("--assets", type=str, default=str(REPO / "dist" / "compact-assets.json"))
    parser.add_argument("--continue-on-error", action="store_true")
    args = parser.parse_args()

    if args.policy == "model" and not args.checkpoint:
        parser.error("--checkpoint is required when --policy model")

    # Configure feature flags and privileged mode before importing env modules.
    os.environ["SYS1_PRIVILEGED"] = "1" if args.privileged else "0"
    os.environ["SYS1_COMPACT_FEATURES"] = args.features

    from .env import VectorEnv
    from .rust_env import RustVectorEnv

    assets = json.loads(Path(args.assets).read_text())
    decks: dict[str, dict] = assets["decks"]
    selectable_ids: list[str] = assets["selectableDeckIds"]
    training_ids: list[str] = assets["trainingDeckIds"]

    if args.pool == "selectable":
        deck_pool = selectable_ids
    elif args.pool == "training":
        deck_pool = _order_training_decks_by_leader(training_ids, decks)
    elif args.pool == "all-decks":
        deck_pool = sorted(decks.keys())
    else:
        deck_pool = []

    specs: list[dict] = []
    for i in range(args.games):
        if args.pool == "random":
            p1, p2 = "random", "random"
        elif args.pool == "all-decks":
            p1 = deck_pool[(2 * i) % len(deck_pool)]
            p2 = deck_pool[(2 * i + 1) % len(deck_pool)]
        else:
            p1 = deck_pool[i % len(deck_pool)]
            p2 = deck_pool[(i * 7 + 1) % len(deck_pool)]
            if p2 == p1 and len(deck_pool) > 1:
                p2 = deck_pool[(i + 2) % len(deck_pool)]
        specs.append(
            {
                "id": i,
                "p1": p1,
                "p2": p2,
                "seed": f"verify-env-{args.seed}-{args.pool}-{args.policy}-{i}",
                "startingPlayer": args.starting_player,
                "timeLimit": args.time_limit,
            }
        )

    policy = None
    max_cards = 0
    if args.policy == "model":
        from .compact import CompactPolicy

        policy = CompactPolicy(Path(args.checkpoint))
        max_cards = int(policy.config["cards"])
        print(
            f"Loaded model checkpoint {args.checkpoint} "
            f"(v={policy.config.get('compact_version')}, cards={max_cards}, "
            f"d={policy.config.get('d')}, L={policy.config.get('layers')})"
        )

    rng = np.random.default_rng(args.seed)
    node_env = object.__new__(VectorEnv)
    VectorEnv.__init__(node_env, args.workers)
    rust_env = RustVectorEnv(
        workers=args.workers,
        privileged=args.privileged,
        features=args.features,
    )

    max_diffs = {"global": 0.0, "cards": 0.0, "options": 0.0, "privileged": 0.0}
    total_decisions = 0
    passed_games = 0
    failed_games = 0
    seen_decks: set[str] = set()
    seen_leaders: set[str] = set()
    seen_starting: dict[str, int] = {"p1": 0, "p2": 0}
    started = time.perf_counter()

    def _record_meta(r: dict) -> None:
        st = r.get("starting")
        if st in seen_starting:
            seen_starting[st] += 1
        for k in ("p1", "p2"):
            did = r.get(k)
            if isinstance(did, str) and did in decks:
                seen_decks.add(did)
                seen_leaders.add(decks[did]["leader"])

    try:
        pending_idx = 0
        active: dict[int, tuple[dict, dict]] = {}
        game_specs = {s["id"]: s for s in specs}

        init_batch = specs[: args.batch]
        pending_idx = len(init_batch)
        if init_batch:
            r_list = {r["id"]: r for r in rust_env.reset(init_batch)}
            n_list = {r["id"]: r for r in node_env.reset(init_batch)}
            for spec in init_batch:
                gid = spec["id"]
                rr, nr = r_list[gid], n_list[gid]
                _record_meta(rr)
                err = _compare_entry(rr, nr, args.privileged, args.tol, max_diffs)
                if err:
                    failed_games += 1
                    print(
                        f"MISMATCH game {gid} ({rr.get('p1')} vs {rr.get('p2')}) at reset: {err}",
                        file=sys.stderr,
                    )
                    if not args.continue_on_error:
                        sys.exit(1)
                elif rr["done"]:
                    passed_games += 1
                else:
                    active[gid] = (rr, nr)

        while active:
            gids = sorted(active)
            # Filter to games that actually need a decision.
            to_score = [active[g][0] for g in gids]
            actions: dict[int, int] = {}
            if args.policy == "model" and policy is not None:
                scoring_input = [_clamp_for_model(d, max_cards) for d in to_score]
                probs_list, _ = policy.score(scoring_input)
                for gid, probs in zip(gids, probs_list, strict=True):
                    if args.temperature <= 0.0 or len(probs) <= 1:
                        actions[gid] = int(np.argmax(probs))
                    else:
                        p = np.asarray(probs, dtype=np.float64)
                        logits = np.log(np.maximum(p, 1e-12)) / args.temperature
                        logits -= logits.max()
                        w = np.exp(logits)
                        w /= w.sum()
                        actions[gid] = int(rng.choice(len(w), p=w))
            elif args.policy == "random":
                for gid, d in zip(gids, to_score, strict=True):
                    n_opts = int(d["compact"]["options"].shape[0])
                    actions[gid] = int(rng.integers(n_opts))
            else:
                for gid in gids:
                    actions[gid] = 0

            total_decisions += len(actions)
            r_map = {r["id"]: r for r in rust_env.step(actions)}
            n_map = {r["id"]: r for r in node_env.step(actions)}

            next_specs: list[dict] = []
            for gid in gids:
                rr, nr = r_map[gid], n_map[gid]
                err = _compare_entry(rr, nr, args.privileged, args.tol, max_diffs)
                if err:
                    failed_games += 1
                    sp = game_specs[gid]
                    print(
                        f"MISMATCH game {gid} ({rr.get('p1', sp['p1'])} vs {rr.get('p2', sp['p2'])}) "
                        f"turn={rr.get('turn')} seat={rr.get('seat')} action={actions[gid]}: {err}",
                        file=sys.stderr,
                    )
                    del active[gid]
                    if not args.continue_on_error:
                        sys.exit(1)
                    if pending_idx < len(specs):
                        next_specs.append(specs[pending_idx])
                        pending_idx += 1
                elif rr["done"]:
                    passed_games += 1
                    del active[gid]
                    if pending_idx < len(specs):
                        next_specs.append(specs[pending_idx])
                        pending_idx += 1
                else:
                    active[gid] = (rr, nr)

            if next_specs:
                r_next = {r["id"]: r for r in rust_env.reset(next_specs)}
                n_next = {r["id"]: r for r in node_env.reset(next_specs)}
                for sp in next_specs:
                    gid = sp["id"]
                    rr, nr = r_next[gid], n_next[gid]
                    _record_meta(rr)
                    err = _compare_entry(rr, nr, args.privileged, args.tol, max_diffs)
                    if err:
                        failed_games += 1
                        print(
                            f"MISMATCH game {gid} ({rr.get('p1')} vs {rr.get('p2')}) at reset: {err}",
                            file=sys.stderr,
                        )
                        if not args.continue_on_error:
                            sys.exit(1)
                    elif rr["done"]:
                        passed_games += 1
                    else:
                        active[gid] = (rr, nr)
    finally:
        node_env.close()
        rust_env.close()

    elapsed = time.perf_counter() - started
    print(
        f"Summary: passed={passed_games}/{args.games} failed={failed_games} "
        f"decisions={total_decisions} decks={len(seen_decks)} leaders={len(seen_leaders)} "
        f"starting={seen_starting} features='{args.features}' "
        f"max_diffs={ {k: round(v, 8) for k, v in max_diffs.items()} } "
        f"elapsed={elapsed:.2f}s"
    )
    if failed_games > 0:
        sys.exit(1)


if __name__ == "__main__":
    main()
