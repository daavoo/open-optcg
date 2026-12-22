"""Harvest high-regret and late-turn TableSnapshots across all meta Leaders.

    .venv/bin/python -m sys1.harvest_regret --state checkpoints/cycle/state.json \\
        --decks ranked-meta-decks.txt --deck-leaders meta-deck-leaders.json \\
        --opponent-weights meta-leaders.json --games-per-leader 55 \\
        --out-pool data/ranked-harvest-all/high-regret-starts.jsonl \\
        --out-adapters data/late-adapters

Full-game rollouts spend most decisions in early turns where value variance is
low, and human replay corpora cover only the Leaders played most often in those
logs. This script plays balanced specialist-vs-specialist games across every
meta Leader with `SYS1_SNAPSHOTS=1` so the bridge emits a verified main-phase
`TableSnapshot` at the start of each turn (`turn >= 3`). Once a game finishes,
turns within `--max-tte` of the end or turns followed by a sharp value swing
(`--min-swing` / `--min-drop`) are kept and split deterministically by match ID
into per-Leader adapter start files (`<Leader>-train.jsonl`, `<Leader>-eval.jsonl`)
and a Leader-balanced generalist pool (`--out-pool`).
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import os
import time
from pathlib import Path

import mlx.core as mx
import numpy as np

from .compact import CompactPolicy, merge_lora

ML = Path(__file__).resolve().parents[1]


def held_out(match_id: str) -> bool:
    return int(hashlib.sha1(match_id.encode()).hexdigest()[:8], 16) % 10 < 3


def leader_of_row(row: dict) -> str:
    snap = row.get("snapshot", row)
    seat = snap.get("seat") or snap.get("turnPlayer", "p1")
    return snap.get("players", {}).get(seat, {}).get("leader", {}).get("cardNumber", "")


def opp_leader_of_row(row: dict) -> str:
    snap = row.get("snapshot", row)
    seat = snap.get("seat") or snap.get("turnPlayer", "p1")
    opp = "p2" if seat == "p1" else "p1"
    return snap.get("players", {}).get(opp, {}).get("leader", {}).get("cardNumber", "")


def is_external_row(row: dict) -> bool:
    return str(row.get("runDir", "")) != "selfplay-regret-harvest"


def select_stratified(rows: list[dict], max_count: int, human_share: float) -> list[dict]:
    """Reserve `human_share` of slots for external/human rows balanced round-robin by opponent Leader."""
    if max_count <= 0 or not rows:
        return []
    external = [r for r in rows if is_external_row(r)]
    selfplay = [r for r in rows if not is_external_row(r)]
    selfplay.sort(key=sort_priority)

    # Group external rows by opponent Leader, preferring late turns and higher drops within each bucket.
    buckets: dict[str, list[dict]] = collections.defaultdict(list)
    for r in external:
        buckets[opp_leader_of_row(r) or "unknown"].append(r)
    for opp in buckets:
        buckets[opp].sort(
            key=lambda r: (
                0 if int(r.get("turnsToEnd", 99)) <= 5 else 1,
                int(r.get("turnsToEnd", 99)),
                -float(r.get("valueDrop") or 0.0),
            )
        )
    opp_order = sorted(buckets, key=lambda o: (-len(buckets[o]), o))

    def take_round_robin(limit: int, cursors: dict[str, int]) -> list[dict]:
        picked: list[dict] = []
        while len(picked) < limit:
            progressed = False
            for opp in opp_order:
                idx = cursors[opp]
                if idx < len(buckets[opp]):
                    picked.append(buckets[opp][idx])
                    cursors[opp] = idx + 1
                    progressed = True
                    if len(picked) >= limit:
                        break
            if not progressed:
                break
        return picked

    cursors = {opp: 0 for opp in opp_order}
    ext_quota = min(len(external), int(round(max_count * max(0.0, min(1.0, human_share)))))
    chosen_ext = take_round_robin(ext_quota, cursors)
    sp_slots = max_count - len(chosen_ext)
    chosen_sp = selfplay[:sp_slots]
    if len(chosen_ext) + len(chosen_sp) < max_count:
        chosen_ext.extend(take_round_robin(max_count - len(chosen_ext) - len(chosen_sp), cursors))
    return [*chosen_ext, *chosen_sp]


def row_key(row: dict) -> tuple[str, int, str]:
    return (str(row.get("matchId", "")), int(row.get("turn", 0)), leader_of_row(row))


def load_merged_policy(checkpoint: Path) -> CompactPolicy:
    policy = CompactPolicy(checkpoint)
    if policy.config.get("lora"):
        merge_lora(policy.model)
        mx.eval(policy.model.parameters())
        policy.refresh()
    return policy


def load_jsonl_rows(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out: list[dict] = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        snap = row.get("snapshot")
        if isinstance(snap, dict) and "players" in snap:
            out.append(row)
    return out


def sort_priority(row: dict) -> tuple[int, float, int]:
    """Prefer endgame turns first, then the largest value swings/drops."""
    tte = int(row.get("turnsToEnd", 99))
    swing = max(float(row.get("valueSwing") or 0.0), float(row.get("valueDrop") or 0.0))
    is_late = 0 if tte <= 5 else 1
    return (is_late, -swing, tte)


def main() -> None:
    parser = argparse.ArgumentParser(description="Harvest late-turn and high-regret starts across all meta Leaders")
    parser.add_argument("--state", default="checkpoints/cycle/state.json", help="cycle state.json with base and adapters")
    parser.add_argument("--base", default=None, help="override base checkpoint path")
    parser.add_argument("--decks", default="ranked-meta-decks.txt", help="meta deck list")
    parser.add_argument("--deck-leaders", default="meta-deck-leaders.json", help="deck -> Leader JSON map")
    parser.add_argument("--opponent-weights", default="oplay-meta-stats.json", help="meta Leader play shares")
    parser.add_argument("--games-per-leader", type=int, default=55, help="games initiated per Leader against tempered meta")
    parser.add_argument("--workers", type=int, default=10, help="bridge worker processes")
    parser.add_argument("--concurrent", type=int, default=256, help="concurrent games in flight")
    parser.add_argument("--max-tte", type=int, default=5, help="keep turns with turnsToEnd <= this")
    parser.add_argument("--eval-max-tte", type=int, default=7, help="turnsToEnd ceiling for newly created held-out eval files")
    parser.add_argument("--min-swing", type=float, default=0.35, help="keep turns where |V(t+k) - V(t)| >= this")
    parser.add_argument("--min-drop", type=float, default=0.35, help="keep turns where mover value drops by >= this")
    parser.add_argument("--max-per-leader", type=int, default=300, help="cap rows written to each <Leader>-train.jsonl")
    parser.add_argument("--generalist-per-leader", type=int, default=100, help="cap rows per Leader in generalist --out-pool")
    parser.add_argument("--human-share", type=float, default=0.35,
                        help="fraction of each Leader's pool reserved for external/human starts")
    parser.add_argument("--remerge-only", action="store_true",
                        help="skip GPU self-play harvest and re-merge existing pools with stratified human retention")
    parser.add_argument("--existing-pool", default="data/ranked-harvest-all/midgame-starts.jsonl",
                        help="existing replay pool to merge non-held-out rows from")
    parser.add_argument("--out-pool", default="data/ranked-harvest-all/high-regret-starts.jsonl",
                        help="output balanced generalist replay-starts JSONL")
    parser.add_argument("--out-adapters", default="data/late-adapters",
                        help="directory for <Leader>-train.jsonl and <Leader>-eval.jsonl")
    parser.add_argument("--seed", default="regret-harvest-v1")
    args = parser.parse_args()

    decks_path = ML / args.decks if not Path(args.decks).is_absolute() else Path(args.decks)
    decks = [line.strip() for line in decks_path.read_text().splitlines()
             if line.strip() and not line.startswith("#")]
    leaders_table = json.loads((ML / args.deck_leaders).read_text())

    def deck_leader(d: str) -> str:
        return leaders_table.get(d) or leaders_table.get(d.split(" ~ ", 1)[0], "")

    by_leader: dict[str, list[str]] = collections.defaultdict(list)
    for d in decks:
        ldr = deck_leader(d)
        if ldr:
            by_leader[ldr].append(d)
    leaders = sorted(by_leader)

    rng = np.random.default_rng(abs(hash(args.seed)) % (2**32))
    harvested: list[dict] = []

    if args.remerge_only:
        print(f"remerge-only: skipping self-play harvest across {len(leaders)} Leaders (human_share={args.human_share})",
              flush=True)
    else:
        mx.set_cache_limit(8 << 30)
        os.environ["SYS1_RENDERS"] = "none"
        os.environ["SYS1_COMPACT"] = "1"
        os.environ["SYS1_CARDS"] = str(ML / "data" / "cards.json")
        os.environ["SYS1_SNAPSHOTS"] = "1"

        state_path = ML / args.state if not Path(args.state).is_absolute() else Path(args.state)
        state = json.loads(state_path.read_text())
        base_path = Path(args.base) if args.base else Path(state["base"])
        if not base_path.is_absolute():
            base_path = (ML / base_path).resolve()

        raw_ow = json.loads((ML / args.opponent_weights).read_text())
        play_rates = ({row["code"]: float(row["playRate"]) for row in raw_ow["leaders"]}
                      if isinstance(raw_ow, dict) and "leaders" in raw_ow
                      else {k: float(v) for k, v in raw_ow.items()})
        deck_counts = {ldr: len(ds) for ldr, ds in by_leader.items()}
        raw_w = np.array([
            (play_rates.get(deck_leader(d), 0.1) ** 0.7) / max(deck_counts.get(deck_leader(d), 1), 1)
            for d in decks
        ], dtype=np.float64)
        opp_probs = 0.85 * (raw_w / raw_w.sum()) + 0.15 / len(decks)

        print(f"loading base {base_path} and {len(state.get('adapters', {}))} specialists...", flush=True)
        t0 = time.perf_counter()
        base_policy = load_merged_policy(base_path)
        policies: dict[str, CompactPolicy] = {"base": base_policy}
        for ldr, info in sorted(state.get("adapters", {}).items()):
            ckpt = Path(info["checkpoint"])
            if ckpt.exists():
                policies[ldr] = load_merged_policy(ckpt)
        print(f"loaded {len(policies)} policies in {time.perf_counter() - t0:.1f}s", flush=True)

        schedule_specs: list[dict] = []
        for ldr in leaders:
            own_decks = by_leader[ldr]
            for k in range(args.games_per_leader):
                own_deck = own_decks[k % len(own_decks)]
                opp_deck = str(rng.choice(decks, p=opp_probs))
                if k % 2 == 0:
                    p1, p2 = own_deck, opp_deck
                else:
                    p1, p2 = opp_deck, own_deck
                idx = len(schedule_specs)
                schedule_specs.append({
                    "match_id": f"{args.seed}-{ldr}-{k:03d}-{idx:05d}",
                    "p1": p1,
                    "p2": p2,
                    "p1_leader": deck_leader(p1),
                    "p2_leader": deck_leader(p2),
                    "seed": f"{args.seed}-{idx}",
                })
        rng.shuffle(schedule_specs)
        total_games = len(schedule_specs)
        print(f"playing {total_games} specialist self-play games across {len(leaders)} Leaders...", flush=True)

        from .env import VectorEnv

        env = VectorEnv(args.workers, tokens=False)
        finished_games = 0
        cursor = 0
        active_meta: dict[int, dict] = {}
        active_turns: dict[int, list[dict]] = {}
        open_replies: dict[int, dict] = {}

        try:
            initial_n = min(args.concurrent, total_games)
            reset_batch = []
            for slot in range(initial_n):
                item = schedule_specs[cursor]
                cursor += 1
                active_meta[slot] = item
                active_turns[slot] = []
                reset_batch.append({"id": slot, "p1": item["p1"], "p2": item["p2"], "seed": item["seed"], "rules": "none"})
            for r in env.reset(reset_batch):
                if r.get("done"):
                    active_meta.pop(r["id"], None)
                    active_turns.pop(r["id"], None)
                else:
                    open_replies[r["id"]] = r

            while open_replies:
                by_pol: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                for slot, r in open_replies.items():
                    meta = active_meta[slot]
                    seat = r["seat"]
                    ldr = meta["p1_leader"] if seat == "p1" else meta["p2_leader"]
                    pol_key = ldr if ldr in policies else "base"
                    by_pol[pol_key].append((slot, r))

                actions: dict[int, int] = {}
                for pol_key, items in by_pol.items():
                    probs_list, values = policies[pol_key].score([r for _, r in items], chunk=128)
                    for (slot, r), probs, val in zip(items, probs_list, values):
                        p = np.asarray(probs, dtype=np.float64)
                        p = np.maximum(p, 0.0)
                        s = p.sum()
                        p = p / s if s > 0 else np.full(len(p), 1.0 / len(p))
                        actions[slot] = int(rng.choice(len(p), p=p))
                        snap = r.get("snapshot")
                        if snap is not None and int(r.get("turn", 0)) >= 3:
                            active_turns[slot].append({
                                "turn": int(r["turn"]),
                                "seat": r["seat"],
                                "value": float(val),
                                "snapshot": snap,
                            })

                # Pre-assign replacements lazily after receiving done replies so no spec is wasted.
                step_replies = env.step(actions)
                open_replies.clear()
                to_reset: list[dict] = []

                for r in step_replies:
                    slot = r["id"]
                    if not r.get("done"):
                        open_replies[slot] = r
                        continue
                    meta = active_meta.pop(slot, None)
                    turns = active_turns.pop(slot, [])
                    finished_games += 1
                    winner = r.get("winner")
                    if meta is not None and winner in ("p1", "p2") and not r.get("truncated") and turns:
                        end_turn = int(r.get("turn", turns[-1]["turn"]))
                        term_p1 = 1.0 if winner == "p1" else -1.0
                        p1_series = [(entry["turn"], entry["value"] if entry["seat"] == "p1" else -entry["value"])
                                     for entry in turns]
                        for idx_t, entry in enumerate(turns):
                            t = entry["turn"]
                            mover = entry["seat"]
                            v_mover = entry["value"]
                            v_p1 = v_mover if mover == "p1" else -v_mover
                            ahead = [vp for (t2, vp) in p1_series[idx_t + 1:] if t < t2 <= t + 2]
                            if not ahead or end_turn - t <= 2:
                                ahead = [*ahead, term_p1]
                            swing = max(abs(vp - v_p1) for vp in ahead)
                            sign = 1.0 if mover == "p1" else -1.0
                            drop = v_mover - min(sign * vp for vp in ahead)
                            tte = max(0, end_turn - t)
                            if tte <= args.max_tte or swing >= args.min_swing or drop >= args.min_drop:
                                harvested.append({
                                    "snapshot": entry["snapshot"],
                                    "matchId": meta["match_id"],
                                    "runDir": "selfplay-regret-harvest",
                                    "file": f"{meta['match_id']}.json",
                                    "turn": t,
                                    "endTurn": end_turn,
                                    "turnsToEnd": tte,
                                    "p1Leader": meta["p1_leader"],
                                    "p2Leader": meta["p2_leader"],
                                    "winner": winner,
                                    "valueDrop": round(float(drop), 4),
                                    "valueSwing": round(float(swing), 4),
                                    "oversampled": bool(drop >= args.min_drop or swing >= args.min_swing + 0.10),
                                })
                    if cursor < total_games:
                        item = schedule_specs[cursor]
                        cursor += 1
                        active_meta[slot] = item
                        active_turns[slot] = []
                        to_reset.append({"id": slot, "p1": item["p1"], "p2": item["p2"], "seed": item["seed"], "rules": "none"})

                if to_reset:
                    for r in env.reset(to_reset):
                        if r.get("done"):
                            active_meta.pop(r["id"], None)
                            active_turns.pop(r["id"], None)
                        else:
                            open_replies[r["id"]] = r

                if finished_games % 250 < len(to_reset) or not open_replies:
                    elapsed = time.perf_counter() - t0
                    print(f"  games {finished_games}/{total_games} ({elapsed:.1f}s) -> {len(harvested)} candidate starts",
                          flush=True)
        finally:
            env.close()

    out_adapters = ML / args.out_adapters if not Path(args.out_adapters).is_absolute() else Path(args.out_adapters)
    out_adapters.mkdir(parents=True, exist_ok=True)
    existing_pool_path = ML / args.existing_pool if not Path(args.existing_pool).is_absolute() else Path(args.existing_pool)
    existing_rows = load_jsonl_rows(existing_pool_path)

    by_ldr_existing_train: dict[str, list[dict]] = collections.defaultdict(list)
    seen_keys: set[tuple[str, int, str]] = set()
    for row in existing_rows:
        ldr = leader_of_row(row)
        if not ldr or held_out(str(row.get("matchId", ""))):
            continue
        tte = int(row.get("turnsToEnd", 99))
        drop = float(row.get("valueDrop") or 0.0)
        keep_tte = max(args.max_tte, 8) if is_external_row(row) else args.max_tte
        if tte <= keep_tte or drop >= args.min_drop:
            k = row_key(row)
            if k not in seen_keys:
                seen_keys.add(k)
                by_ldr_existing_train[ldr].append(row)

    # Also read any pre-existing per-Leader train files (e.g. dedicated late harvests) without mutating symlink targets.
    for ldr in leaders:
        cur_train = out_adapters / f"{ldr}-train.jsonl"
        for row in load_jsonl_rows(cur_train):
            if held_out(str(row.get("matchId", ""))):
                continue
            k = row_key(row)
            if k not in seen_keys:
                seen_keys.add(k)
                by_ldr_existing_train[ldr].append(row)

    by_ldr_new_train: dict[str, list[dict]] = collections.defaultdict(list)
    by_ldr_new_eval: dict[str, list[dict]] = collections.defaultdict(list)
    for row in harvested:
        ldr = leader_of_row(row)
        if not ldr:
            continue
        k = row_key(row)
        if k in seen_keys:
            continue
        seen_keys.add(k)
        if held_out(str(row["matchId"])):
            if int(row.get("turnsToEnd", 99)) <= args.eval_max_tte:
                by_ldr_new_eval[ldr].append(row)
        else:
            by_ldr_new_train[ldr].append(row)

    generalist_pool: list[dict] = []
    min_train_count = 10**9
    for ldr in leaders:
        merged_train = [*by_ldr_existing_train[ldr], *by_ldr_new_train[ldr]]
        capped_train = select_stratified(merged_train, args.max_per_leader, args.human_share)
        ext_kept = sum(1 for r in capped_train if is_external_row(r))
        min_train_count = min(min_train_count, len(capped_train))
        train_path = out_adapters / f"{ldr}-train.jsonl"
        if train_path.is_symlink():
            train_path.unlink()
        train_path.write_text("".join(json.dumps(r) + "\n" for r in capped_train))

        eval_path = out_adapters / f"{ldr}-eval.jsonl"
        existing_eval = load_jsonl_rows(eval_path) if not eval_path.is_symlink() else []
        if len(existing_eval) < 20 and by_ldr_new_eval[ldr]:
            eval_rows = [*existing_eval, *sorted(by_ldr_new_eval[ldr], key=sort_priority)]
            if eval_path.is_symlink():
                eval_path.unlink()
            eval_path.write_text("".join(json.dumps(r) + "\n" for r in eval_rows[:150]))

        generalist_pool.extend(select_stratified(capped_train, args.generalist_per_leader, args.human_share))
        print(f"  {ldr}: train={len(capped_train)} (ext={ext_kept}, existing={len(by_ldr_existing_train[ldr])}, "
              f"new={len(by_ldr_new_train[ldr])})", flush=True)

    rng.shuffle(generalist_pool)
    out_pool = ML / args.out_pool if not Path(args.out_pool).is_absolute() else Path(args.out_pool)
    out_pool.parent.mkdir(parents=True, exist_ok=True)
    out_pool.write_text("".join(json.dumps(r) + "\n" for r in generalist_pool))
    print(f"wrote {len(generalist_pool)} balanced generalist starts to {out_pool} "
          f"(min Leader train starts = {min_train_count})", flush=True)


if __name__ == "__main__":
    main()
