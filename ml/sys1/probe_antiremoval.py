"""Evaluate anti-removal play probabilities (vs Spandam vs non-removal) and
optionally run the Top-12 meta matchup matrix against `meta_balanced`.
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import time
from pathlib import Path

import numpy as np

ML = Path(__file__).resolve().parents[1]

ANTI_REMOVAL_CARDS = (
    "OP17-095",  # 2c 2k/+2k Zoro
    "OP15-009",  # 1c 2k/+2k Koby
    "OP15-035",  # 1c 2k/+2k Laboon
    "OP15-090",  # 1c 2k/+2k Perona
    "OP15-069",  # 1c 2k/+2k Nola
    "OP15-052",  # 1c 2k/+2k Leo
    "OP17-023",  # 1c 1k/+2k Nami
    "EB05-061",  # 3c 4k/+2k Nami
    "OP17-045",  # 2c 4k/0k Kyo
)

TOP12_LEADERS = [
    "ST38-001", "OP18-060", "OP17-039", "OP18-079", "OP09-042", "OP18-021",
    "EB05-010", "OP14-001", "ST10-002", "OP13-004", "OP13-001", "OP18-022",
]

# MetaBal% from 2026-12-21-v63-meta-analysis.md Section 6 (row beats col, %).
META_BAL_12 = {
    ("ST38-001", "OP18-060"): 0.67, ("ST38-001", "OP17-039"): 0.32, ("ST38-001", "OP18-079"): 0.463,
    ("ST38-001", "OP09-042"): 0.398, ("ST38-001", "OP18-021"): 0.558, ("ST38-001", "EB05-010"): 0.52,
    ("ST38-001", "OP14-001"): 0.53, ("ST38-001", "ST10-002"): 0.48, ("ST38-001", "OP13-004"): 0.48,
    ("ST38-001", "OP13-001"): 0.65, ("ST38-001", "OP18-022"): 0.39,
    ("OP18-060", "OP17-039"): 0.566, ("OP18-060", "OP18-079"): 0.562, ("OP18-060", "OP09-042"): 0.402,
    ("OP18-060", "OP18-021"): 0.446, ("OP18-060", "EB05-010"): 0.48, ("OP18-060", "OP14-001"): 0.506,
    ("OP18-060", "ST10-002"): 0.31, ("OP18-060", "OP13-004"): 0.53, ("OP18-060", "OP13-001"): 0.354,
    ("OP18-060", "OP18-022"): 0.381,
    ("OP17-039", "OP18-079"): 0.560, ("OP17-039", "OP09-042"): 0.485, ("OP17-039", "OP18-021"): 0.575,
    ("OP17-039", "EB05-010"): 0.47, ("OP17-039", "OP14-001"): 0.62, ("OP17-039", "ST10-002"): 0.416,
    ("OP17-039", "OP13-004"): 0.53, ("OP17-039", "OP13-001"): 0.53, ("OP17-039", "OP18-022"): 0.54,
    ("OP18-079", "OP09-042"): 0.312, ("OP18-079", "OP18-021"): 0.654, ("OP18-079", "EB05-010"): 0.408,
    ("OP18-079", "OP14-001"): 0.52, ("OP18-079", "ST10-002"): 0.565, ("OP18-079", "OP13-004"): 0.38,
    ("OP18-079", "OP13-001"): 0.65, ("OP18-079", "OP18-022"): 0.722,
    ("OP09-042", "OP18-021"): 0.373, ("OP09-042", "EB05-010"): 0.438, ("OP09-042", "OP14-001"): 0.46,
    ("OP09-042", "ST10-002"): 0.370, ("OP09-042", "OP13-004"): 0.51, ("OP09-042", "OP13-001"): 0.503,
    ("OP09-042", "OP18-022"): 0.570,
    ("OP18-021", "EB05-010"): 0.54, ("OP18-021", "OP14-001"): 0.552, ("OP18-021", "ST10-002"): 0.46,
    ("OP18-021", "OP13-004"): 0.43, ("OP18-021", "OP13-001"): 0.44, ("OP18-021", "OP18-022"): 0.52,
    ("EB05-010", "OP14-001"): 0.57, ("EB05-010", "ST10-002"): 0.312, ("EB05-010", "OP13-004"): 0.43,
    ("EB05-010", "OP13-001"): 0.33, ("EB05-010", "OP18-022"): 0.454,
    ("OP14-001", "ST10-002"): 0.779, ("OP14-001", "OP13-004"): 0.670, ("OP14-001", "OP13-001"): 0.512,
    ("OP14-001", "OP18-022"): 0.71,
    ("ST10-002", "OP13-004"): 0.63, ("ST10-002", "OP13-001"): 0.643, ("ST10-002", "OP18-022"): 0.30,
    ("OP13-004", "OP13-001"): 0.535, ("OP13-004", "OP18-022"): 0.498,
    ("OP13-001", "OP18-022"): 0.58,
}


def main() -> None:
    parser = argparse.ArgumentParser(description="Probe anti-removal P(play) & DeltaV + Top-12 meta matrix")
    parser.add_argument("--base", required=True)
    parser.add_argument("--adapters", required=True, help="state.json or Leader->checkpoint map")
    parser.add_argument("--starts", default="data/ranked-harvest-all/midgame-starts.jsonl")
    parser.add_argument("--matrix-pairs", type=int, default=15, help="seat-swapped pairs per unordered Top-12 cell (0 skips)")
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument("--concurrent", type=int, default=240)
    parser.add_argument("--seed", default="meta-probe-v1")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    os.environ["SYS1_RENDERS"] = "none"
    os.environ["SYS1_COMPACT"] = "1"
    cards_path = ML / "data" / "cards.json"
    os.environ["SYS1_CARDS"] = str(cards_path)

    import mlx.core as mx
    mx.set_cache_limit(8 << 30)

    from .compact import CompactPolicy, merge_lora
    from .discover_actions import load_card_names, load_snapshots, make_snapshot_spec, resolve_leader_decks
    from .env import VectorEnv
    from .evaluate import play

    def load_pol(p: Path) -> CompactPolicy:
        pol = CompactPolicy(p)
        if pol.config.get("lora"):
            merge_lora(pol.model)
            mx.eval(pol.model.parameters())
            pol.refresh()
        return pol

    base_p = Path(args.base) if Path(args.base).is_absolute() else (ML / args.base).resolve()
    adp_p = Path(args.adapters) if Path(args.adapters).is_absolute() else (ML / args.adapters).resolve()
    raw_map = json.loads(adp_p.read_text())
    if "adapters" in raw_map and isinstance(raw_map["adapters"], dict):
        raw_map = raw_map["adapters"]

    policies: dict[str, CompactPolicy] = {"base": load_pol(base_p)}
    for ldr, entry in sorted(raw_map.items()):
        cp = Path(entry["checkpoint"] if isinstance(entry, dict) else entry)
        if not cp.is_absolute():
            cp = (ML / cp).resolve()
        if cp.exists():
            policies[ldr] = load_pol(cp)
    print(f"loaded base + {len(policies) - 1} specialists", flush=True)

    card_names = load_card_names(cards_path)
    target_cards = set(ANTI_REMOVAL_CARDS)
    starts_p = Path(args.starts) if Path(args.starts).is_absolute() else (ML / args.starts).resolve()
    snaps = load_snapshots([starts_p], None, None, max_turn=9)

    env = VectorEnv(args.workers, tokens=False)
    probe_stats: dict[str, dict] = collections.defaultdict(
        lambda: {"vs_spandam_p": [], "vs_other_p": [], "dv_spandam": [], "dv_other": [], "played_greedy_spandam": 0}
    )
    matrix_out: dict = {}

    try:
        # Part 1: Probe P(play) and 1-step critic DeltaV on real snapshots where card is legal play-card.
        batch_sz = 128
        step_Follow: list[tuple[int, str, bool, float, int]] = []
        for s0 in range(0, min(len(snaps), 1200), batch_sz):
            chunk = snaps[s0 : s0 + batch_sz]
            specs = [make_snapshot_spec(i, sn, f"{args.seed}-pr-{s0 + i}") for i, (_, _, sn) in enumerate(chunk)]
            replies = env.reset(specs)
            by_k: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
            for r in replies:
                if r.get("done") or not r.get("compact"):
                    continue
                i = int(r["id"])
                ml, _, _ = chunk[i]
                by_k[ml if ml in policies else "base"].append((i, r))

            follow_actions: dict[int, int] = {}
            follow_meta: dict[int, tuple[str, str, bool, float]] = {}
            for k, items in by_k.items():
                plist, vlist = policies[k].score([r for _, r in items], chunk=128)
                for (i, r), probs, val in zip(items, plist, vlist):
                    ml, ol, _ = chunk[i]
                    p = np.asarray(probs, dtype=np.float64)
                    g_idx = int(np.argmax(p))
                    comp = r["compact"]
                    c_arr = np.asarray(comp["cards"])
                    o_arr = np.asarray(comp["options"])
                    vs_sp = (ol == "OP18-079")
                    for oi in range(o_arr.shape[0]):
                        if int(o_arr[oi, 0]) != 1:
                            continue
                        ptr1 = int(o_arr[oi, 2])
                        if not (0 <= ptr1 < c_arr.shape[0]):
                            continue
                        crow = int(c_arr[ptr1, 0])
                        if not (0 <= crow < len(card_names)):
                            continue
                        cn = card_names[crow]
                        if cn not in target_cards:
                            continue
                        st = probe_stats[cn]
                        if vs_sp:
                            st["vs_spandam_p"].append(float(p[oi]))
                            if oi == g_idx:
                                st["played_greedy_spandam"] += 1
                        else:
                            st["vs_other_p"].append(float(p[oi]))
                        if i not in follow_actions:
                            follow_actions[i] = oi
                            follow_meta[i] = (ml, cn, vs_sp, float(val))
            if follow_actions:
                next_reps = env.step(follow_actions)
                by_k2: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                for nr in next_reps:
                    sl = int(nr["id"])
                    if nr.get("done") or not nr.get("compact") or sl not in follow_meta:
                        continue
                    ml, _, _, _ = follow_meta[sl]
                    if nr.get("seat") != replies[sl].get("seat"):
                        continue
                    by_k2[ml if ml in policies else "base"].append((sl, nr))
                for k2, items2 in by_k2.items():
                    _, v2list = policies[k2].score([nr for _, nr in items2], chunk=128)
                    for (sl, _), v2 in zip(items2, v2list):
                        _, cn, vs_sp, v1 = follow_meta[sl]
                        dv = float(v2) - v1
                        if vs_sp:
                            probe_stats[cn]["dv_spandam"].append(dv)
                        else:
                            probe_stats[cn]["dv_other"].append(dv)

        # Part 2: Top-12 Meta Matchup Matrix (66 unordered pairs x 2 * matrix_pairs greedy games).
        if args.matrix_pairs > 0:
            t_m0 = time.perf_counter()
            ldecks = resolve_leader_decks(ML, max_variants=1)
            specs_m = []
            pair_cells: list[tuple[str, str]] = []
            for i_a in range(len(TOP12_LEADERS)):
                for i_b in range(i_a + 1, len(TOP12_LEADERS)):
                    la, lb = TOP12_LEADERS[i_a], TOP12_LEADERS[i_b]
                    da, db = ldecks[la][0], ldecks[lb][0]
                    ka = la if la in policies else "base"
                    kb = lb if lb in policies else "base"
                    c_idx = len(pair_cells)
                    pair_cells.append((la, lb))
                    for k in range(args.matrix_pairs):
                        gs = f"{args.seed}-{la}-{lb}-{k}"
                        specs_m.append({
                            "p1": da, "p2": db, "seed": gs, "rules": "none",
                            "startingPlayer": "p1",
                            "seats": {"p1": ka, "p2": kb},
                            "cell": c_idx, "a_first": True,
                        })
                        specs_m.append({
                            "p1": db, "p2": da, "seed": gs, "rules": "none",
                            "startingPlayer": "p1",
                            "seats": {"p1": kb, "p2": ka},
                            "cell": c_idx, "a_first": False,
                        })
            print(f"playing {len(specs_m)} Top-12 matrix games...", flush=True)
            finished = play(env, specs_m, policies, concurrent=args.concurrent)
            cell_wins: dict[int, list[float]] = collections.defaultdict(list)
            ldr_wins: dict[str, list[float]] = collections.defaultdict(list)
            for g in finished:
                if g.get("truncated"):
                    continue
                sp = g["spec"]
                la, lb = pair_cells[sp["cell"]]
                a_seat = "p1" if sp["a_first"] else "p2"
                a_won = 1.0 if g["winner"] == a_seat else 0.0
                cell_wins[sp["cell"]].append(a_won)
                ldr_wins[la].append(a_won)
                ldr_wins[lb].append(1.0 - a_won)

            mod_vec, meta_vec = [], []
            cells_report = []
            for c_idx, (la, lb) in enumerate(pair_cells):
                mw = float(np.mean(cell_wins[c_idx])) if cell_wins[c_idx] else 0.5
                mb = META_BAL_12[(la, lb)]
                mod_vec.append(mw)
                meta_vec.append(mb)
                cells_report.append({
                    "a": la, "b": lb,
                    "model": round(mw, 4), "meta_bal": round(mb, 4),
                    "diff": round(mw - mb, 4),
                    "tier": f"{'adp' if la in raw_map else 'base'}_vs_{'adp' if lb in raw_map else 'base'}",
                })
            r_all = float(np.corrcoef(mod_vec, meta_vec)[0, 1])
            mae_all = float(np.mean(np.abs(np.array(mod_vec) - np.array(meta_vec))))
            matrix_out = {
                "games": len(finished),
                "elapsed_s": round(time.perf_counter() - t_m0, 1),
                "pearson_r": round(r_all, 4),
                "mae": round(mae_all, 4),
                "leaders": {l: round(float(np.mean(ldr_wins[l])), 4) for l in TOP12_LEADERS if ldr_wins[l]},
                "spandam_matchups": [c for c in cells_report if "OP18-079" in (c["a"], c["b"])],
                "cells": cells_report,
            }
    finally:
        env.close()

    cards_summary = {}
    print("\nAnti-Removal Policy & Critic Summary:")
    for cn in ANTI_REMOVAL_CARDS:
        st = probe_stats[cn]
        if not st["vs_spandam_p"] and not st["vs_other_p"]:
            continue
        p_sp = float(np.mean(st["vs_spandam_p"])) if st["vs_spandam_p"] else None
        p_ot = float(np.mean(st["vs_other_p"])) if st["vs_other_p"] else None
        dv_sp = float(np.mean(st["dv_spandam"])) if st["dv_spandam"] else None
        dv_ot = float(np.mean(st["dv_other"])) if st["dv_other"] else None
        cards_summary[cn] = {
            "n_vs_spandam": len(st["vs_spandam_p"]),
            "mean_p_vs_spandam": round(p_sp, 5) if p_sp is not None else None,
            "greedy_plays_vs_spandam": st["played_greedy_spandam"],
            "mean_dv_vs_spandam": round(dv_sp, 4) if dv_sp is not None else None,
            "n_vs_other": len(st["vs_other_p"]),
            "mean_p_vs_other": round(p_ot, 5) if p_ot is not None else None,
            "mean_dv_vs_other": round(dv_ot, 4) if dv_ot is not None else None,
        }
        print(f"  {cn}: vs_Spandam P={p_sp if p_sp is not None else -1:.4f} (n={len(st['vs_spandam_p'])}, dv={dv_sp if dv_sp is not None else 0:+.3f}) | vs_Other P={p_ot if p_ot is not None else -1:.4f} (n={len(st['vs_other_p'])}, dv={dv_ot if dv_ot is not None else 0:+.3f})", flush=True)

    if matrix_out:
        print(f"\nTop-12 Matrix ({matrix_out['games']}g in {matrix_out['elapsed_s']}s): r={matrix_out['pearson_r']:+.3f}, MAE={matrix_out['mae']*100:.1f}pp", flush=True)
        for c in matrix_out["spandam_matchups"]:
            print(f"  {c['a']} vs {c['b']} [{c['tier']}]: model={c['model']*100:.1f}% vs meta={c['meta_bal']*100:.1f}% ({c['diff']*100:+.1f}pp)", flush=True)

    out_p = Path(args.out) if Path(args.out).is_absolute() else (ML / args.out).resolve()
    out_p.parent.mkdir(parents=True, exist_ok=True)
    out_p.write_text(json.dumps({"anti_removal": cards_summary, "top12_matrix": matrix_out}, indent=2) + "\n")


if __name__ == "__main__":
    main()
