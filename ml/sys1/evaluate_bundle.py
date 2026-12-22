"""Paired seat-swapped head-to-head between two full System-1 bundles
(each a base checkpoint plus a `{Leader: adapter_checkpoint}` map).

    .venv/bin/python -m sys1.evaluate_bundle \\
        --base-a checkpoints/cycle/base/round-6/final \\
        --adapters-a checkpoints/cycle/pack/round-6/bundle-adapters.json \\
        --base-b checkpoints/distill-v60/ppo-league/iter-0155 \\
        --adapters-b checkpoints/cycle/pack/v62-adapters.json \\
        --only-decks ranked-meta-decks.txt \\
        --weights oplay-meta-stats.json \\
        --games 2000 --workers 10 --out checkpoints/cycle/pack/round-6/vs-v62-bundle.json

Every drawn `(deck_1, deck_2, seed)` pairing is played twice with seats swapped:
Bundle A pilots `deck_1` on `p1` (using its specialist for `leader(deck_1)` if
present, else `base-a`) against Bundle B piloting `deck_2` on `p2`, and vice versa.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from .compact import CompactPolicy, merge_lora
from .env import VectorEnv
from .evaluate import DeckFilter, deck_leaders, pairings, play, playable_decks, read_deck_list
from .policy import Policy, load_policy


def _load_merged(path: Path) -> Policy:
    pol = load_policy(path)
    if isinstance(pol, CompactPolicy) and pol.config.get("lora"):
        merge_lora(pol.model)
        pol.refresh()
    return pol


def _load_bundle(tag: str, base_path: Path, adapters_json: Path | None) -> tuple[dict[str, Policy], dict[str, str]]:
    policies: dict[str, Policy] = {f"{tag}:base": _load_merged(base_path)}
    by_key: dict[str, str] = {}
    if adapters_json and adapters_json.exists():
        mapping = json.loads(adapters_json.read_text())
        for key, ckpt in mapping.items():
            info_path = Path(ckpt["checkpoint"] if isinstance(ckpt, dict) else ckpt)
            pkey = f"{tag}:{key}"
            policies[pkey] = _load_merged(info_path)
            by_key[key] = pkey
    return policies, by_key


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-a", required=True)
    parser.add_argument("--adapters-a", help="JSON mapping Leader or deck -> checkpoint (or state.json adapters dict)")
    parser.add_argument("--base-b", required=True)
    parser.add_argument("--adapters-b", help="JSON mapping Leader or deck -> checkpoint")
    parser.add_argument("--only-decks", help="deck list file (both seats drawn from this pool)")
    parser.add_argument("--weights", help="optional meta play-rate JSON for meta-weighted pairing draws")
    parser.add_argument("--games", type=int, default=2000)
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument("--concurrent", type=int, default=240)
    parser.add_argument("--seed", default="bundle-h2h")
    parser.add_argument("--out")
    args = parser.parse_args()

    pol_a, map_a = _load_bundle("a", Path(args.base_a), Path(args.adapters_a) if args.adapters_a else None)
    pol_b, map_b = _load_bundle("b", Path(args.base_b), Path(args.adapters_b) if args.adapters_b else None)
    policies = {**pol_a, **pol_b}

    env = VectorEnv(args.workers)
    started = time.perf_counter()
    try:
        leaders = deck_leaders(env)

        def leader_of(d: str) -> str:
            return leaders.get(d) or leaders.get(d.split(" ~ ", 1)[0], "")

        def policy_for(tag: str, mapping: dict[str, str], deck: str) -> str:
            if deck in mapping:
                return mapping[deck]
            ldr = leader_of(deck)
            if ldr in mapping:
                return mapping[ldr]
            return f"{tag}:base"

        if args.weights and args.only_decks:
            pool = sorted(read_deck_list(Path(args.only_decks)))
            playable, _ = playable_decks(env)
            unknown = set(pool) - set(playable)
            if unknown:
                raise SystemExit(f"unknown decks: {sorted(unknown)}")
            raw_w = json.loads(Path(args.weights).read_text())
            w_table = (
                {row["code"]: float(row["playRate"]) for row in raw_w["leaders"]}
                if isinstance(raw_w, dict) and "leaders" in raw_w
                else {k: float(v) for k, v in raw_w.items()}
            )
            counts: dict[str, int] = {}
            for d in pool:
                L = leader_of(d)
                counts[L] = counts.get(L, 0) + 1
            w = np.array([
                w_table[d] if d in w_table else w_table.get(leader_of(d), 0.001) / max(counts.get(leader_of(d), 1), 1)
                for d in pool
            ], dtype=np.float64)
            probs = w / w.sum()
            rng = np.random.default_rng(0)
            n_pairs = args.games // 2
            drawn = []
            for idx in range(n_pairs):
                d1 = str(rng.choice(pool, p=probs))
                d2 = str(rng.choice(pool, p=probs))
                drawn.append((d1, d2, f"{args.seed}-{idx}"))
        else:
            dfilter = DeckFilter.from_files(args.only_decks, None, both=bool(args.only_decks))
            drawn = pairings(env, args.games, args.seed, "all", dfilter)

        specs = []
        for idx, (d1, d2, gseed) in enumerate(drawn):
            specs.append({
                "p1": d1, "p2": d2, "seed": gseed, "rules": "none",
                "seats": {"p1": policy_for("a", map_a, d1), "p2": policy_for("b", map_b, d2)},
                "a_seat": "p1", "pair_id": idx,
            })
            specs.append({
                "p1": d1, "p2": d2, "seed": gseed, "rules": "none",
                "seats": {"p1": policy_for("b", map_b, d1), "p2": policy_for("a", map_a, d2)},
                "a_seat": "p2", "pair_id": idx,
            })
        finished = play(env, specs, policies, concurrent=args.concurrent)
    finally:
        env.close()

    wins = losses = truncated = 0
    by_pair: dict[int, list[int]] = {}
    by_leader: dict[str, list[int]] = {}
    for g in finished:
        if g["truncated"]:
            truncated += 1
            continue
        spec = g["spec"]
        a_seat = spec["a_seat"]
        won = int(g["winner"] == a_seat)
        if won:
            wins += 1
        else:
            losses += 1
        by_pair.setdefault(spec["pair_id"], []).append(won)
        a_deck = spec[a_seat]
        ldr = leaders.get(a_deck) or leaders.get(a_deck.split(" ~ ", 1)[0], a_deck)
        by_leader.setdefault(ldr, []).append(won)

    played = wins + losses
    win_rate = wins / max(1, played)
    pair_means = np.array([np.mean(v) for v in by_pair.values() if len(v) == 2], dtype=np.float64)
    pair_se = float(pair_means.std(ddof=1) / np.sqrt(len(pair_means))) if len(pair_means) > 1 else 0.0
    ci95 = 1.96 * pair_se
    z = (float(pair_means.mean()) - 0.5) / pair_se if pair_se > 0 else 0.0
    elapsed = time.perf_counter() - started

    leader_summary = {
        ldr: {"games": len(v), "win_rate": round(float(np.mean(v)), 4), "has_adapter_a": ldr in map_a}
        for ldr, v in sorted(by_leader.items(), key=lambda kv: -len(kv[1]))
    }
    result = {
        "base_a": args.base_a,
        "adapters_a_count": len(map_a),
        "base_b": args.base_b,
        "adapters_b_count": len(map_b),
        "games": played,
        "wins": wins,
        "win_rate": win_rate,
        "pair_se": pair_se,
        "ci95": ci95,
        "z": z,
        "truncated": truncated,
        "seconds": elapsed,
        "by_leader": leader_summary,
    }
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(result, indent=2) + "\n")
    print(
        f"Bundle A ({len(map_a)} adapters) vs Bundle B ({len(map_b)} adapters): "
        f"{wins}/{played} = {win_rate:.4f} ± {ci95:.4f} (pair z = {z:+.2f}, {elapsed:.0f}s)"
    )


if __name__ == "__main__":
    main()
