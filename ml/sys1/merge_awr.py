"""Merge one or more `sys1.discover_actions` output directories into a single
`global-awr.npz` corpus and inject `discovered-starts.jsonl` into per-Leader
`late-adapters/<Leader>-train.jsonl` (never touching `*-eval.jsonl`) and the
generalist `high-regret-starts.jsonl` pool.
"""

from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path

import numpy as np

from .compact import COMPACT_VERSION, CompactCorpus
from .discover_actions import snapshot_fingerprint

ML = Path(__file__).resolve().parents[1]


def leader_of_snap(snap: dict) -> str:
    seat = snap.get("seat") or snap.get("turnPlayer", "p1")
    return snap.get("players", {}).get(seat, {}).get("leader", {}).get("cardNumber", "")


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge AWR discovery directories and inject post-action starts")
    parser.add_argument("dirs", nargs="+", help="discover_actions output directories")
    parser.add_argument("--out-npz", default="data/discovered/global-awr.npz", help="merged AWR npz path")
    parser.add_argument("--late-dir", default="data/late-adapters", help="per-Leader late-starts directory")
    parser.add_argument("--pool", default="data/ranked-harvest-all/high-regret-starts.jsonl",
                        help="generalist replay-starts pool")
    parser.add_argument("--max-inject-leader", type=int, default=60,
                        help="max discovered starts injected per <Leader>-train.jsonl")
    parser.add_argument("--max-inject-pool", type=int, default=25,
                        help="max discovered starts injected per Leader into generalist pool")
    args = parser.parse_args()

    npz_paths: list[Path] = []
    chosen_parts: list[np.ndarray] = []
    weight_parts: list[np.ndarray] = []
    q_parts: list[np.ndarray] = []
    vonly_parts: list[np.ndarray] = []
    ldr_parts: list[np.ndarray] = []
    opp_parts: list[np.ndarray] = []
    card_parts: list[np.ndarray] = []
    starts_by_ldr: dict[str, list[dict]] = collections.defaultdict(list)
    seen_fps: set[str] = set()

    for d_raw in args.dirs:
        d = Path(d_raw) if Path(d_raw).is_absolute() else (ML / d_raw).resolve()
        npz_p = d / "awr-corpus.npz"
        if npz_p.exists():
            part = np.load(npz_p)
            if "glob" in part and len(part["glob"]) > 0:
                npz_paths.append(npz_p)
                chosen_parts.append(np.asarray(part["chosen"], dtype=np.int32))
                weight_parts.append(np.asarray(part["awr_weight"], dtype=np.float32))
                q_parts.append(np.asarray(part["awr_q"], dtype=np.float32))
                vonly_parts.append(
                    np.asarray(part["awr_value_only"], dtype=np.int32)
                    if "awr_value_only" in part
                    else np.zeros(len(part["chosen"]), dtype=np.int32)
                )
                ldr_parts.append(np.asarray(part["leaders"]).astype(str))
                opp_parts.append(np.asarray(part["opponents"]).astype(str))
                card_parts.append(np.asarray(part["cards"]).astype(str))
        starts_p = d / "discovered-starts.jsonl"
        if starts_p.exists():
            for line in starts_p.read_text().splitlines():
                line = line.strip()
                if not line:
                    continue
                row = json.loads(line)
                snap = row.get("snapshot")
                if not isinstance(snap, dict) or "players" not in snap:
                    continue
                fp = snapshot_fingerprint(snap)
                if fp in seen_fps:
                    continue
                seen_fps.add(fp)
                ldr = leader_of_snap(snap)
                # Also index for both p1Leader and p2Leader since Rollouts matches either seat!
                p1_l = snap["players"]["p1"]["leader"]["cardNumber"]
                p2_l = snap["players"]["p2"]["leader"]["cardNumber"]
                for target_l in {ldr, p1_l, p2_l}:
                    if target_l:
                        starts_by_ldr[target_l].append(row)

    out_npz = Path(args.out_npz) if Path(args.out_npz).is_absolute() else (ML / args.out_npz).resolve()
    out_npz.parent.mkdir(parents=True, exist_ok=True)
    if npz_paths:
        corpus = CompactCorpus.load(npz_paths)
        leaders_arr = np.concatenate(ldr_parts)
        vonly_arr = np.concatenate(vonly_parts)
        np.savez(
            out_npz,
            version=np.array(COMPACT_VERSION),
            **{f: getattr(corpus, f) for f in corpus.__dataclass_fields__},
            chosen=np.concatenate(chosen_parts),
            awr_weight=np.concatenate(weight_parts),
            awr_q=np.concatenate(q_parts),
            awr_value_only=vonly_arr,
            leaders=leaders_arr,
            opponents=np.concatenate(opp_parts),
            cards=np.concatenate(card_parts),
        )
        per_ldr = collections.Counter(leaders_arr[vonly_arr == 0].tolist())
        print(
            f"wrote {len(corpus)} AWR rows ({int((vonly_arr == 0).sum())} policy + {int((vonly_arr == 1).sum())} post-value) "
            f"to {out_npz}: {dict(sorted(per_ldr.items()))}",
            flush=True,
        )
    else:
        print("no non-empty awr-corpus.npz files found to merge", flush=True)

    late_dir = Path(args.late_dir) if Path(args.late_dir).is_absolute() else (ML / args.late_dir).resolve()
    if late_dir.exists() and starts_by_ldr:
        injected_total = 0
        for ldr, new_rows in sorted(starts_by_ldr.items()):
            train_p = late_dir / f"{ldr}-train.jsonl"
            existing = []
            existing_fps: set[str] = set()
            if train_p.exists():
                for line in train_p.read_text().splitlines():
                    if not line.strip():
                        continue
                    r = json.loads(line)
                    if r.get("runDir") == "awr-discovery":
                        continue
                    existing.append(r)
                    s = r.get("snapshot")
                    if isinstance(s, dict):
                        existing_fps.add(snapshot_fingerprint(s))
            added = []
            for r in sorted(new_rows, key=lambda x: -float(x.get("valueSwing", 0.0))):
                fp = snapshot_fingerprint(r["snapshot"])
                if fp not in existing_fps:
                    existing_fps.add(fp)
                    added.append(r)
                    if len(added) >= args.max_inject_leader:
                        break
            if added:
                merged = added + existing
                train_p.write_text("".join(json.dumps(r) + "\n" for r in merged))
                injected_total += len(added)
        print(f"injected {injected_total} post-action starts across {late_dir}/*-train.jsonl", flush=True)

    pool_p = Path(args.pool) if Path(args.pool).is_absolute() else (ML / args.pool).resolve()
    if pool_p.exists() and starts_by_ldr:
        existing_pool = []
        pool_fps: set[str] = set()
        for line in pool_p.read_text().splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            if r.get("runDir") == "awr-discovery":
                continue
            existing_pool.append(r)
            s = r.get("snapshot")
            if isinstance(s, dict):
                pool_fps.add(snapshot_fingerprint(s))
        pool_added = []
        for ldr, new_rows in sorted(starts_by_ldr.items()):
            cnt = 0
            for r in sorted(new_rows, key=lambda x: -float(x.get("valueSwing", 0.0))):
                fp = snapshot_fingerprint(r["snapshot"])
                if fp not in pool_fps:
                    pool_fps.add(fp)
                    pool_added.append(r)
                    cnt += 1
                    if cnt >= args.max_inject_pool:
                        break
        if pool_added:
            pool_p.write_text("".join(json.dumps(r) + "\n" for r in (pool_added + existing_pool)))
            print(f"injected {len(pool_added)} post-action starts into {pool_p}", flush=True)


if __name__ == "__main__":
    main()
