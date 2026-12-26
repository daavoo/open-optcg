"""Autonomous zero-target-card 2-ply intra-turn Gumbel AlphaZero policy improvement.

Unlike `discover_actions.py` (which scans a human-chosen `--target-cards` allowlist),
this script explores ALL legal action types (`play-card`, `activate-main`,
`attach-don`, `attack`, `block`, `counter`, `counter-event`, `resolve-effect`,
`resolve-trigger`, `pass`) via Gumbel-Top-k sampling + Sequential Halving
(Danihelka et al., ICLR 2022) and adds a 2-ply intra-turn Bellman max-backup
for `play-card` / `activate-main` / `resolve-effect` root actions so multi-step
combos (`A -> B`) surface automatically even when `pi(B) ~ 1e-5`.

Outputs:
  - `gumbel-corpus.npz`: `CompactCorpus` with `probs = pi_imp` (completed-Q
    Gumbel improved policy), `gumbel_v` (root value target), `gumbel_weight`,
    `leaders`, `opponents`, `action_tags`.
  - `search-starts.jsonl`: root snapshots for high-gap positions (`--replay-starts`).
  - `summary.json`: autonomous discovery report grouped by action type & card.
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import json
import math
import os
import time
from pathlib import Path

import numpy as np

ML = Path(__file__).resolve().parents[1]
OPTION_INDEX = 5
OPTION_ROW_COLUMN = 22
OPTION_TYPES = (
    "mulligan",
    "play",
    "don",
    "atk",
    "block",
    "ctr",
    "ctr-ev",
    "act",
    "res-eff",
    "res-trg",
    "pass",
)
# Intra-turn main-phase / immediate modal decision types eligible for 2-ply expansion
TWO_PLY_ROOT_TYPES = frozenset({1, 7, 8})
INTRA_TURN_TYPES = frozenset({1, 2, 3, 7, 8})


def load_card_names(cards_path: Path) -> list[str]:
    raw = json.loads(cards_path.read_text())
    return sorted(raw.keys()) if isinstance(raw, dict) else sorted(c["cardNumber"] for c in raw)


def snapshot_fingerprint(snap: dict) -> str:
    seat = snap.get("seat") or snap.get("turnPlayer", "p1")
    turn = snap.get("turn", 0)
    p1_b = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get("p1", {}).get("board", []))
    p2_b = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get("p2", {}).get("board", []))
    hand = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get(seat, {}).get("hand", []))
    key = f"{turn}:{seat}:{','.join(p1_b)}|{','.join(p2_b)}|{','.join(hand)}"
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def option_tag(opts_arr: np.ndarray, cards_arr: np.ndarray, oi: int, card_names: list[str]) -> tuple[int, str, str]:
    otype = int(round(float(opts_arr[oi, 0])))
    tname = OPTION_TYPES[otype] if 0 <= otype < len(OPTION_TYPES) else f"t{otype}"
    p1_ptr = int(round(float(opts_arr[oi, 2])))
    opt_row = int(round(float(opts_arr[oi, OPTION_INDEX + OPTION_ROW_COLUMN])))
    code = ""
    if 0 <= opt_row < len(card_names):
        code = card_names[opt_row]
    elif 0 <= p1_ptr < len(cards_arr):
        cr = int(round(float(cards_arr[p1_ptr, 0])))
        if 0 <= cr < len(card_names):
            code = card_names[cr]
    label = f"{tname}:{code}" if code else tname
    return otype, code, label


def load_snapshots(
    paths: list[Path],
    pilot_leaders: set[str] | None,
    opponent_leaders: set[str] | None,
    min_turn: int,
    max_turn: int,
) -> list[tuple[str, str, dict]]:
    out: list[tuple[str, str, dict]] = []
    seen_fp: set[str] = set()
    for path in paths:
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            snap = row.get("snapshot", row)
            if not isinstance(snap, dict) or "players" not in snap:
                continue
            turn = int(snap.get("turn", row.get("turn", 99)))
            if turn < min_turn or turn > max_turn:
                continue
            seat = snap.get("seat") or snap.get("turnPlayer")
            if seat not in ("p1", "p2"):
                continue
            opp = "p2" if seat == "p1" else "p1"
            my_ldr = snap["players"][seat].get("leader", {}).get("cardNumber", "")
            opp_ldr = snap["players"][opp].get("leader", {}).get("cardNumber", "")
            if pilot_leaders and my_ldr not in pilot_leaders:
                continue
            if opponent_leaders and opp_ldr not in opponent_leaders:
                continue
            fp = snapshot_fingerprint(snap)
            if fp in seen_fp:
                continue
            seen_fp.add(fp)
            out.append((my_ldr, opp_ldr, snap))
    return out


def resolve_leader_decks(ml_dir: Path, max_variants: int) -> dict[str, list[str]]:
    by_ldr: dict[str, list[str]] = collections.defaultdict(list)
    ll_path = ml_dir / "meta-leader-lists.json"
    if ll_path.exists():
        raw = json.loads(ll_path.read_text())
        for ldr, lists in raw.items():
            if lists:
                by_ldr[ldr].extend(lists[:max_variants] if max_variants > 0 else lists)
    dl_path = ml_dir / "meta-deck-leaders.json"
    meta_path = ml_dir / "ranked-meta-decks.txt"
    if dl_path.exists() and meta_path.exists():
        dl = json.loads(dl_path.read_text())
        for line in meta_path.read_text().splitlines():
            d = line.strip()
            if not d or d.startswith("#"):
                continue
            ldr = dl.get(d) or dl.get(d.split(" ~ ", 1)[0], "")
            if ldr and d not in by_ldr[ldr]:
                if max_variants <= 0 or len(by_ldr[ldr]) < max_variants:
                    by_ldr[ldr].append(d)
    return dict(by_ldr)


def make_snapshot_spec(slot: int, snap: dict, seed: str) -> dict:
    p1_l = snap["players"]["p1"]["leader"]["cardNumber"]
    p2_l = snap["players"]["p2"]["leader"]["cardNumber"]
    return {
        "id": slot,
        "p1": f"replay:{p1_l}",
        "p2": f"replay:{p2_l}",
        "rules": "none",
        "seed": seed,
        "snapshot": snap,
    }


def make_prefix_spec(slot: int, p1_deck: str, p2_deck: str, orig_seed: str) -> dict:
    return {
        "id": slot,
        "p1": p1_deck,
        "p2": p2_deck,
        "rules": "none",
        "seed": orig_seed,
    }


def step_uniform(seed_tag: str, root_id: int, rollout: int, post_step: int) -> float:
    h = hashlib.blake2b(f"{seed_tag}:{root_id}:{rollout}:{post_step}".encode(), digest_size=8).digest()
    return (int.from_bytes(h, "little") + 0.5) / float(1 << 64)


def sample_with_u(probs: np.ndarray, u: float) -> int:
    p = np.maximum(np.asarray(probs, dtype=np.float64), 0.0)
    s = float(p.sum())
    if s <= 0.0:
        return min(int(u * len(p)), max(len(p) - 1, 0))
    cdf = np.cumsum(p / s)
    return min(int(np.searchsorted(cdf, u, side="right")), len(p) - 1)


def softmax(x: np.ndarray) -> np.ndarray:
    z = x - np.max(x)
    e = np.exp(z)
    return e / np.maximum(e.sum(), 1e-12)


def gumbel_select(
    probs: np.ndarray,
    comp: dict,
    card_names: list[str],
    k_top: int,
    k_tail: int,
    rng: np.random.Generator,
    prefer_types: frozenset[int] | None = None,
) -> tuple[list[int], np.ndarray]:
    """Select top-`k_top` policy actions + `k_tail` diverse Gumbel-sampled tail actions."""
    p = np.maximum(np.asarray(probs, dtype=np.float64), 0.0)
    p = p / max(float(p.sum()), 1e-12)
    K = len(p)
    order = list(np.argsort(-p, kind="stable"))
    selected: list[int] = [int(i) for i in order[: min(k_top, K)]]
    selected_set = set(selected)
    u = np.clip(rng.uniform(0.0, 1.0, size=K), 1e-10, 1.0 - 1e-10)
    gumbel = -np.log(-np.log(u))
    if len(selected) >= K or k_tail <= 0:
        return selected, gumbel

    opts_arr = np.asarray(comp["options"])
    cards_arr = np.asarray(comp["cards"])
    mix = 0.5 * p + 0.5 / K
    scores = np.log(np.clip(mix, 1e-12, 1.0)) + gumbel
    rem = [i for i in range(K) if i not in selected_set]
    rem.sort(key=lambda i: float(scores[i]), reverse=True)

    seen_keys: set[tuple[int, str]] = set()
    for i in selected:
        ot, code, _ = option_tag(opts_arr, cards_arr, i, card_names)
        seen_keys.add((ot, code))

    picked_tail: list[int] = []
    # First pass: prioritize preferred types (e.g. play/activate/effect) with unseen (type, card)
    if prefer_types is not None:
        for i in rem:
            if len(picked_tail) >= k_tail:
                break
            ot, code, _ = option_tag(opts_arr, cards_arr, i, card_names)
            if ot in prefer_types and (ot, code) not in seen_keys:
                seen_keys.add((ot, code))
                picked_tail.append(i)
    # Second pass: any unseen (type, card) across ALL action types
    for i in rem:
        if len(picked_tail) >= k_tail:
            break
        if i in picked_tail:
            continue
        ot, code, _ = option_tag(opts_arr, cards_arr, i, card_names)
        if (ot, code) not in seen_keys:
            seen_keys.add((ot, code))
            picked_tail.append(i)
    # Third pass: fill remaining slots by Gumbel score
    for i in rem:
        if len(picked_tail) >= k_tail:
            break
        if i not in picked_tail:
            picked_tail.append(i)
    return selected + picked_tail, gumbel


def completed_q_improved_policy(
    probs: np.ndarray,
    visited_q: dict[int, float],
    visited_n: dict[int, int],
    c_visit: float = 24.0,
    c_scale: float = 0.25,
) -> tuple[np.ndarray, float]:
    """Danihelka et al. (ICLR 2022) completed-Q Gumbel policy improvement."""
    p = np.maximum(np.asarray(probs, dtype=np.float64), 1e-12)
    p = p / p.sum()
    logits = np.log(p)
    if not visited_q:
        return p.astype(np.float32), 0.0
    total_n = sum(visited_n.get(a, 1) for a in visited_q)
    max_n = max(visited_n.get(a, 1) for a in visited_q)
    # Probability-weighted mixed value for unvisited actions (fallback to simple mean if weight tiny)
    w_sum = sum(p[a] for a in visited_q)
    if w_sum > 1e-4:
        v_mix = sum(p[a] * visited_q[a] for a in visited_q) / w_sum
    else:
        v_mix = float(np.mean(list(visited_q.values())))
    q_comp = np.full(len(p), v_mix, dtype=np.float64)
    for a, q in visited_q.items():
        q_comp[a] = float(q)
    # Center around v_mix so unvisited logit shifts cancel cleanly
    sigma_scale = (c_visit + max_n) * c_scale
    pi_imp = softmax(logits + sigma_scale * (q_comp - v_mix))
    return pi_imp.astype(np.float32), float(v_mix)


def main() -> None:
    ap = argparse.ArgumentParser(description="Zero-target-card 2-ply Gumbel AlphaZero policy improvement")
    ap.add_argument("--base", required=True)
    ap.add_argument("--adapters", default=None)
    ap.add_argument("--pilot-leader", required=True)
    ap.add_argument("--pilot-decks-file", default=None)
    ap.add_argument("--opponent-leaders", nargs="*", default=None)
    ap.add_argument("--starts", nargs="*", default=["data/ranked-harvest-all/midgame-starts.jsonl", "data/ranked-harvest-all/high-regret-starts.jsonl"])
    ap.add_argument("--fresh-games", type=int, default=6, help="fresh openings per opponent for early/mid turns")
    ap.add_argument("--max-variants", type=int, default=2)
    ap.add_argument("--min-turn", type=int, default=2)
    ap.add_argument("--max-turn", type=int, default=14)
    ap.add_argument("--max-roots", type=int, default=110)
    ap.add_argument("--top-actions", type=int, default=4)
    ap.add_argument("--tail-actions", type=int, default=5)
    ap.add_argument("--two-ply-roots", type=int, default=3, help="max non-greedy root actions expanded to ply 2")
    ap.add_argument("--two-ply-actions", type=int, default=4, help="follow-up actions expanded per ply-2 child")
    ap.add_argument("--screen-rollouts", type=int, default=6)
    ap.add_argument("--rollouts", type=int, default=20)
    ap.add_argument("--survivors", type=int, default=4)
    ap.add_argument("--min-gap", type=float, default=0.075, help="min Q_best - Q_greedy (in win-rate [0,1]) to keep root")
    ap.add_argument("--c-visit", type=float, default=24.0)
    ap.add_argument("--c-scale", type=float, default=0.25)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--concurrent", type=int, default=192)
    ap.add_argument("--chunk", type=int, default=128)
    ap.add_argument("--seed", default="gumbel-v1")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    os.environ["SYS1_RENDERS"] = "none"
    os.environ["SYS1_COMPACT"] = "1"
    cards_path = ML / "data" / "cards.json"
    os.environ["SYS1_CARDS"] = str(cards_path)
    os.environ["SYS1_SNAPSHOTS"] = "1"

    import mlx.core as mx
    mx.set_cache_limit(8 << 30)

    from .compact import COMPACT_VERSION, CompactCorpus, CompactPolicy, merge_lora
    from .env import VectorEnv

    def load_pol(ckpt: Path) -> CompactPolicy:
        pol = CompactPolicy(ckpt)
        if pol.config.get("lora"):
            merge_lora(pol.model)
            mx.eval(pol.model.parameters())
            pol.refresh()
        return pol

    base_path = Path(args.base) if Path(args.base).is_absolute() else (ML / args.base).resolve()
    out_dir = Path(args.out) if Path(args.out).is_absolute() else (ML / args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    starts_paths = [Path(p) if Path(p).is_absolute() else (ML / p).resolve() for p in args.starts]
    opp_set = set(args.opponent_leaders) if args.opponent_leaders else None
    card_names = load_card_names(cards_path)

    policies: dict[str, CompactPolicy] = {"base": load_pol(base_path)}
    if args.adapters:
        ap_path = Path(args.adapters) if Path(args.adapters).is_absolute() else (ML / args.adapters).resolve()
        amap = json.loads(ap_path.read_text())
        if isinstance(amap.get("adapters"), dict):
            amap = amap["adapters"]
        for ldr, raw in sorted(amap.items()):
            ck = Path(raw) if isinstance(raw, str) else Path(raw["checkpoint"])
            if not ck.is_absolute():
                ck = (ML / ck).resolve()
            if ck.exists():
                policies[ldr] = load_pol(ck)
    print(f"loaded {len(policies)} policies; pilot={args.pilot_leader}", flush=True)

    rng = np.random.default_rng(abs(hash(args.seed)) % (2**32))
    raw_snaps = load_snapshots(starts_paths, {args.pilot_leader}, opp_set, args.min_turn, args.max_turn)
    rng.shuffle(raw_snaps)
    print(f"loaded {len(raw_snaps)} deduplicated snapshots from {len(starts_paths)} files", flush=True)

    env = VectorEnv(args.workers, tokens=False)
    t0 = time.perf_counter()
    roots: list[dict] = []
    seen_root_fp: set[str] = set()

    def try_add_root(
        my_ldr: str,
        opp_ldr: str,
        seat: str,
        turn: int,
        comp: dict,
        probs: np.ndarray,
        val: float,
        snap: dict | None,
        prefix_spec: dict | None,
    ) -> bool:
        if len(roots) >= args.max_roots:
            return False
        p_arr = np.asarray(probs, dtype=np.float64)
        if len(p_arr) < 3:
            return False
        if snap is not None:
            fp = snapshot_fingerprint(snap)
            if fp in seen_root_fp:
                return False
            seen_root_fp.add(fp)
        cands, gumbel = gumbel_select(p_arr, comp, card_names, args.top_actions, args.tail_actions, rng)
        if len(cands) < 2:
            return False
        roots.append({
            "root_id": len(roots),
            "leader": my_ldr,
            "opp_leader": opp_ldr,
            "seat": seat,
            "turn": turn,
            "compact": comp,
            "probs": p_arr.astype(np.float32),
            "v_init": float(val),
            "greedy": int(np.argmax(p_arr)),
            "cands": cands,
            "gumbel": gumbel,
            "snapshot": snap,
            "prefix_spec": prefix_spec,
        })
        return True

    try:
        # Stage 0: optional fresh openings to harvest Turn 2..max_turn roots across all phases (incl. defense/counter)
        if args.fresh_games > 0:
            leader_decks = resolve_leader_decks(ML, args.max_variants)
            if args.pilot_decks_file:
                pd_p = Path(args.pilot_decks_file)
                if not pd_p.is_absolute():
                    pd_p = (ML / pd_p).resolve()
                custom = [ln.strip() for ln in pd_p.read_text().splitlines() if ln.strip() and not ln.strip().startswith("#")]
                if custom:
                    leader_decks[args.pilot_leader] = custom
            pilot_decks = leader_decks.get(args.pilot_leader, [])
            opp_ldrs = sorted(opp_set) if opp_set else sorted(l for l in leader_decks if l != args.pilot_leader)
            f_specs = []
            for ol in opp_ldrs:
                odecks = leader_decks.get(ol, [])
                if not odecks or not pilot_decks:
                    continue
                for g in range(args.fresh_games):
                    pd = pilot_decks[g % len(pilot_decks)]
                    od = odecks[g % len(odecks)]
                    if g % 2 == 0:
                        f_specs.append({"p1": pd, "p2": od, "p1_l": args.pilot_leader, "p2_l": ol, "seed": f"{args.seed}-f-{ol}-{g}"})
                    else:
                        f_specs.append({"p1": od, "p2": pd, "p1_l": ol, "p2_l": args.pilot_leader, "seed": f"{args.seed}-f-{ol}-{g}"})
            rng.shuffle(f_specs)
            fresh_slots = min(args.concurrent // 2, len(f_specs), 64)
            f_cur = 0
            f_act: dict[int, dict] = {}
            f_open: dict[int, dict] = {}
            fresh_budget = max(0, args.max_roots // 2)

            def enq_fresh(slots: list[int]) -> list[dict]:
                nonlocal f_cur
                batch = []
                for sl in slots:
                    if f_cur >= len(f_specs):
                        break
                    sp = f_specs[f_cur]
                    f_cur += 1
                    f_act[sl] = {**sp, "prefix": []}
                    batch.append(make_prefix_spec(sl, sp["p1"], sp["p2"], sp["seed"]))
                return batch

            if fresh_slots > 0:
                for r in env.reset(enq_fresh(list(range(fresh_slots)))):
                    if r.get("done"):
                        f_act.pop(int(r["id"]), None)
                    else:
                        f_open[int(r["id"])] = r
                while f_open and len(roots) < fresh_budget:
                    actions: dict[int, int] = {}
                    by_pol: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                    for sl, r in f_open.items():
                        st = f_act[sl]
                        ldr = st["p1_l"] if r["seat"] == "p1" else st["p2_l"]
                        by_pol[ldr if ldr in policies else "base"].append((sl, r))
                    for key, items in by_pol.items():
                        ps, vs = policies[key].score([r for _, r in items], chunk=args.chunk)
                        for (sl, r), probs, val in zip(items, ps, vs):
                            st = f_act[sl]
                            seat = r["seat"]
                            my_l = st["p1_l"] if seat == "p1" else st["p2_l"]
                            op_l = st["p2_l"] if seat == "p1" else st["p1_l"]
                            turn = int(r.get("turn", 0))
                            snap = r.get("snapshot") if isinstance(r.get("snapshot"), dict) and "players" in r.get("snapshot") else None
                            if (
                                len(roots) < fresh_budget
                                and my_l == args.pilot_leader
                                and args.min_turn <= turn <= args.max_turn
                                and len(probs) >= 3
                                and rng.random() < (0.35 if snap is not None else 0.14)
                            ):
                                pspec = None if snap is not None else {
                                    "p1": st["p1"], "p2": st["p2"], "seed": st["seed"], "prefix": list(st["prefix"])
                                }
                                try_add_root(my_l, op_l, seat, turn, r["compact"], probs, val, snap, pspec)
                            u = rng.random()
                            act = sample_with_u(probs, u)
                            st["prefix"].append(act)
                            actions[sl] = act
                    replies = env.step(actions)
                    f_open.clear()
                    freed = []
                    for r in replies:
                        sl = int(r["id"])
                        if r.get("done") or int(r.get("turn", 0)) > args.max_turn:
                            f_act.pop(sl, None)
                            freed.append(sl)
                        else:
                            f_open[sl] = r
                    if freed and f_cur < len(f_specs) and len(roots) < fresh_budget:
                        for r in env.reset(enq_fresh(freed)):
                            if r.get("done"):
                                f_act.pop(int(r["id"]), None)
                            else:
                                f_open[int(r["id"])] = r
            print(f"harvested {len(roots)} fresh roots (incl. non-snapshot counters/attacks) in {time.perf_counter()-t0:.1f}s", flush=True)

        # Fill remaining root slots from snapshot pool
        snap_cursor = 0
        while len(roots) < args.max_roots and snap_cursor < len(raw_snaps):
            batch_n = min(args.concurrent, len(raw_snaps) - snap_cursor, args.max_roots - len(roots) + 16)
            chunk = raw_snaps[snap_cursor : snap_cursor + batch_n]
            snap_cursor += len(chunk)
            specs = [make_snapshot_spec(i, s, f"{args.seed}-init-{snap_cursor}-{i}") for i, (_, _, s) in enumerate(chunk)]
            replies = [r for r in env.reset(specs) if not r.get("done")]
            by_pol: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
            for r in replies:
                idx = int(r["id"])
                my_l = chunk[idx][0]
                by_pol[my_l if my_l in policies else "base"].append((idx, r))
            for key, items in by_pol.items():
                ps, vs = policies[key].score([r for _, r in items], chunk=args.chunk)
                for (idx, r), probs, val in zip(items, ps, vs):
                    my_l, op_l, snap = chunk[idx]
                    try_add_root(my_l, op_l, r["seat"], int(r.get("turn", snap.get("turn", 0))), r["compact"], probs, val, snap, None)

        print(f"total roots: {len(roots)} (avg {np.mean([len(rt['cands']) for rt in roots]):.1f} actions/root)", flush=True)
        if not roots:
            raise SystemExit("no roots collected")

        # Helper: execute a batch of rollout jobs starting from root (+ optional 1 or 2 forced actions)
        def run_jobs(jobs: list[dict], label: str) -> dict[int, float]:
            if not jobs:
                return {}
            res: dict[int, float] = {}
            concurrent = min(args.concurrent, len(jobs))
            cursor = 0
            active: dict[int, dict] = {}
            open_r: dict[int, dict] = {}

            def enq(slots: list[int]) -> list[dict]:
                nonlocal cursor
                specs = []
                for sl in slots:
                    if cursor >= len(jobs):
                        break
                    job = jobs[cursor]
                    cursor += 1
                    rt = roots[job["root_id"]]
                    job["p_pos"] = 0
                    job["f_pos"] = 0
                    job["post_step"] = 0
                    active[sl] = job
                    if rt["snapshot"] is not None:
                        specs.append(make_snapshot_spec(sl, rt["snapshot"], job["seed"]))
                    else:
                        ps = rt["prefix_spec"]
                        specs.append(make_prefix_spec(sl, ps["p1"], ps["p2"], ps["seed"]))
                return specs

            for r in env.reset(enq(list(range(concurrent)))):
                if r.get("done"):
                    active.pop(int(r["id"]), None)
                else:
                    open_r[int(r["id"])] = r
            done_n = 0
            last_rep = 0
            while open_r:
                actions: dict[int, int] = {}
                by_pol: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                for sl, r in open_r.items():
                    job = active[sl]
                    rt = roots[job["root_id"]]
                    prefix = rt["prefix_spec"]["prefix"] if rt["prefix_spec"] is not None else ()
                    if job["p_pos"] < len(prefix):
                        actions[sl] = int(prefix[job["p_pos"]])
                        job["p_pos"] += 1
                    elif job["f_pos"] < len(job["forced"]):
                        idx = int(job["forced"][job["f_pos"]])
                        job["f_pos"] += 1
                        actions[sl] = min(idx, max(len(r["compact"]["options"]) - 1, 0))
                    else:
                        ldr = rt["leader"] if r["seat"] == rt["seat"] else rt["opp_leader"]
                        by_pol[ldr if ldr in policies else "base"].append((sl, r))
                for key, items in by_pol.items():
                    ps, _ = policies[key].score([r for _, r in items], chunk=args.chunk)
                    for (sl, _), probs in zip(items, ps):
                        job = active[sl]
                        u = step_uniform(args.seed, job["root_id"], job["k"], job["post_step"])
                        job["post_step"] += 1
                        actions[sl] = sample_with_u(probs, u)
                replies = env.step(actions)
                open_r.clear()
                freed = []
                for r in replies:
                    sl = int(r["id"])
                    if not r.get("done"):
                        open_r[sl] = r
                        continue
                    job = active.pop(sl)
                    rt = roots[job["root_id"]]
                    w = r.get("winner")
                    res[job["job_id"]] = 1.0 if w == rt["seat"] else (0.0 if w in ("p1", "p2") else 0.5)
                    done_n += 1
                    freed.append(sl)
                if freed and cursor < len(jobs):
                    for r in env.reset(enq(freed)):
                        if r.get("done"):
                            active.pop(int(r["id"]), None)
                        else:
                            open_r[int(r["id"])] = r
                rep_ev = max(64, len(jobs) // 4)
                if done_n - last_rep >= rep_ev or not open_r:
                    last_rep = done_n
                    print(f"  [{label}] {done_n}/{len(jobs)} ({time.perf_counter()-t0:.1f}s)", flush=True)
            return res

        # Stage 1: 1-ply CRN screen across ALL selected root candidates (zero target cards)
        s1_jobs = []
        s1_meta = []
        for rt in roots:
            rid = rt["root_id"]
            for a in rt["cands"]:
                for k in range(args.screen_rollouts):
                    jid = len(s1_jobs)
                    sh_seed = rt["prefix_spec"]["seed"] if rt["prefix_spec"] is not None else f"{args.seed}-rt{rid}-k{k}"
                    s1_jobs.append({"job_id": jid, "root_id": rid, "forced": [a], "k": k, "seed": sh_seed})
                    s1_meta.append((rid, a, k))
        s1_res = run_jobs(s1_jobs, f"stage-1 1-ply ({args.screen_rollouts}r)")

        # Aggregate Stage-1 win rates per (rid, a)
        rt_action_wins: dict[tuple[int, int], list[float]] = collections.defaultdict(list)
        for jid, (rid, a, _k) in enumerate(s1_meta):
            if jid in s1_res:
                rt_action_wins[(rid, a)].append(s1_res[jid])

        # Stage 1b: 2-ply intra-turn expansion on top non-greedy play/activate/effect actions + greedy
        children: dict[tuple[int, int], dict] = {}
        if args.two_ply_roots > 0 and args.two_ply_actions > 0:
            probe_pairs: list[tuple[int, int]] = []
            for rt in roots:
                rid = rt["root_id"]
                opts_arr = np.asarray(rt["compact"]["options"])
                c_eligible = []
                for a in rt["cands"]:
                    ot = int(round(float(opts_arr[a, 0])))
                    if a == rt["greedy"]:
                        probe_pairs.append((rid, a))
                    elif ot in TWO_PLY_ROOT_TYPES:
                        sc = float(np.mean(rt_action_wins[(rid, a)])) if rt_action_wins[(rid, a)] else 0.5
                        c_eligible.append((sc, a))
                c_eligible.sort(reverse=True)
                for _, a in c_eligible[: args.two_ply_roots]:
                    probe_pairs.append((rid, a))

            # Capture exact child decision s_1 deterministically using k=0 seed
            active_c: dict[int, tuple[int, int, str, int]] = {}
            open_c: dict[int, dict] = {}
            c_cur = 0
            raw_children: list[tuple[int, int, str, dict]] = []
            while c_cur < len(probe_pairs):
                chunk_p = probe_pairs[c_cur : c_cur + args.concurrent]
                c_cur += len(chunk_p)
                specs = []
                for sl, (rid, a) in enumerate(chunk_p):
                    rt = roots[rid]
                    sd = rt["prefix_spec"]["seed"] if rt["prefix_spec"] is not None else f"{args.seed}-rt{rid}-k0"
                    active_c[sl] = (rid, a, sd, 0)
                    if rt["snapshot"] is not None:
                        specs.append(make_snapshot_spec(sl, rt["snapshot"], sd))
                    else:
                        ps = rt["prefix_spec"]
                        specs.append(make_prefix_spec(sl, ps["p1"], ps["p2"], ps["seed"]))
                open_c = {int(r["id"]): r for r in env.reset(specs) if not r.get("done")}
                while open_c:
                    acts = {}
                    nxt_active = {}
                    for sl, r in open_c.items():
                        rid, a, sd, pos = active_c[sl]
                        rt = roots[rid]
                        pref = rt["prefix_spec"]["prefix"] if rt["prefix_spec"] is not None else ()
                        if pos < len(pref):
                            acts[sl] = int(pref[pos])
                            nxt_active[sl] = (rid, a, sd, pos + 1)
                        elif pos == len(pref):
                            acts[sl] = int(a)
                            nxt_active[sl] = (rid, a, sd, pos + 1)
                        else:
                            # We are at s_1 right after action `a`!
                            if r["seat"] == rt["seat"] and len(r["compact"]["options"]) >= 2:
                                opts1 = np.asarray(r["compact"]["options"])
                                ot1 = {int(round(float(opts1[j, 0]))) for j in range(len(opts1))}
                                if ot1 & INTRA_TURN_TYPES:
                                    raw_children.append((rid, a, sd, r))
                    if not acts:
                        break
                    active_c = nxt_active
                    open_c = {int(r["id"]): r for r in env.step(acts) if not r.get("done") and int(r["id"]) in active_c}

            print(f"ply-2 expansion: {len(raw_children)}/{len(probe_pairs)} intra-turn child states found", flush=True)
            # Score children and pick follow-up actions b (top-2 + 2 diverse tail favoring play/activate)
            s2_jobs = []
            s2_meta = []
            child_by_pol: dict[str, list[tuple[int, int, str, dict]]] = collections.defaultdict(list)
            for item in raw_children:
                rid = item[0]
                ldr = roots[rid]["leader"]
                child_by_pol[ldr if ldr in policies else "base"].append(item)
            for key, items in child_by_pol.items():
                ps, vs = policies[key].score([it[3] for it in items], chunk=args.chunk)
                for (rid, a, sd, r1), probs1, val1 in zip(items, ps, vs):
                    p1 = np.asarray(probs1, dtype=np.float64)
                    b_cands, _ = gumbel_select(
                        p1, r1["compact"], card_names, 2, max(0, args.two_ply_actions - 2), rng, prefer_types=TWO_PLY_ROOT_TYPES
                    )
                    children[(rid, a)] = {
                        "compact": r1["compact"],
                        "probs": p1.astype(np.float32),
                        "v_init": float(val1),
                        "greedy_b": int(np.argmax(p1)),
                        "b_cands": b_cands,
                        "seed": sd,
                        "wins": collections.defaultdict(list),
                    }
                    for b in b_cands:
                        for k in range(args.screen_rollouts):
                            jid = len(s2_jobs)
                            s2_jobs.append({"job_id": jid, "root_id": rid, "forced": [a, b], "k": k, "seed": sd})
                            s2_meta.append((rid, a, b, k))

            s2_res = run_jobs(s2_jobs, f"stage-1b 2-ply ({args.screen_rollouts}r)")
            for jid, (rid, a, b, _k) in enumerate(s2_meta):
                if jid in s2_res:
                    children[(rid, a)]["wins"][b].append(s2_res[jid])

        # Stage 2: Sequential Halving confirmation (`args.rollouts` total CRN rollouts on top `args.survivors` root actions)
        survivors: dict[int, list[tuple[int, int | None]]] = {}
        for rt in roots:
            rid = rt["root_id"]
            p = np.asarray(rt["probs"], dtype=np.float64)
            logits = np.log(np.clip(p, 1e-12, 1.0))
            scored = []
            for a in rt["cands"]:
                w1 = rt_action_wins.get((rid, a), [])
                q1 = (2.0 * float(np.mean(w1)) - 1.0) if w1 else 0.0
                best_b = None
                q_use = q1
                ch = children.get((rid, a))
                if ch and ch["wins"]:
                    b_means = [(float(np.mean(ws)), b) for b, ws in ch["wins"].items() if ws]
                    if b_means:
                        best_wr2, best_b2 = max(b_means)
                        q2 = 2.0 * best_wr2 - 1.0
                        if q2 > q1 + 0.04:
                            q_use = q2
                            best_b = best_b2
                sh_score = float(rt["gumbel"][a]) + float(logits[a]) + (args.c_visit + args.screen_rollouts) * args.c_scale * q_use
                scored.append((sh_score, a, best_b))
            scored.sort(reverse=True)
            keep = [(a, b) for _, a, b in scored[: args.survivors]]
            if not any(a == rt["greedy"] for a, _ in keep):
                keep.append((rt["greedy"], None))
            survivors[rid] = keep

        s2c_jobs = []
        s2c_meta = []
        combo_seeds: dict[int, str] = {}
        for rt in roots:
            rid = rt["root_id"]
            for a, b_opt in survivors[rid]:
                ch = children.get((rid, a))
                if b_opt is not None and ch is not None and rid not in combo_seeds:
                    combo_seeds[rid] = ch["seed"]
        for rt in roots:
            rid = rt["root_id"]
            shared_combo_sd = combo_seeds.get(rid)
            for a, b_opt in survivors[rid]:
                forced = [a] if b_opt is None else [a, b_opt]
                # Pair survivors on the exact same deck shuffle seed when a 2-ply combo is present
                # so (a, b*) and greedy share identical hidden cards (strict CRN).
                for k in range(args.screen_rollouts, args.rollouts):
                    jid = len(s2c_jobs)
                    sh_seed = (
                        rt["prefix_spec"]["seed"]
                        if rt["prefix_spec"] is not None
                        else (shared_combo_sd if shared_combo_sd is not None else f"{args.seed}-rt{rid}-k{k}")
                    )
                    s2c_jobs.append({"job_id": jid, "root_id": rid, "forced": forced, "k": k, "seed": sh_seed})
                    s2c_meta.append((rid, a, b_opt, k))
        s2c_res = run_jobs(s2c_jobs, f"stage-2 confirm ({args.rollouts}r)")

        final_wins: dict[tuple[int, int], list[float]] = collections.defaultdict(list)
        best_b_map: dict[tuple[int, int], int | None] = {}
        for rt in roots:
            rid = rt["root_id"]
            for a, b_opt in survivors[rid]:
                best_b_map[(rid, a)] = b_opt
                # When a 2-ply combo is confirmed on a shared seed, rely on fresh Stage-2
                # rollouts only so winner's curse from Stage-1b selection cannot bias Q.
                if rid not in combo_seeds and b_opt is None:
                    final_wins[(rid, a)].extend(rt_action_wins.get((rid, a), []))
        for jid, (rid, a, _b_opt, _k) in enumerate(s2c_meta):
            if jid in s2c_res:
                final_wins[(rid, a)].append(s2c_res[jid])
    finally:
        env.close()

    # Build completed-Q Gumbel improved policy corpus
    kept_records: list[dict] = []
    kept_v: list[float] = []
    kept_w: list[float] = []
    kept_leaders: list[str] = []
    kept_opps: list[str] = []
    kept_tags: list[str] = []
    search_starts: list[dict] = []
    tag_stats: dict[str, list[float]] = collections.defaultdict(list)
    n_roots_kept = 0
    n_ply2_kept = 0

    for rt in roots:
        rid = rt["root_id"]
        visited_q: dict[int, float] = {}
        visited_n: dict[int, int] = {}
        for a in rt["cands"]:
            ws = final_wins.get((rid, a)) or rt_action_wins.get((rid, a)) or []
            if ws:
                visited_q[a] = 2.0 * float(np.mean(ws)) - 1.0
                visited_n[a] = len(ws)
        if not visited_q:
            continue
        q_grd = visited_q.get(rt["greedy"], float(np.mean(list(visited_q.values()))))
        best_a = max(visited_q, key=lambda x: visited_q[x])
        gap_wr = 0.5 * (visited_q[best_a] - q_grd)  # in win-rate [0, 1]
        if gap_wr < args.min_gap:
            continue
        pi_imp, v_mix = completed_q_improved_policy(rt["probs"], visited_q, visited_n, args.c_visit, args.c_scale)
        opts_arr = np.asarray(rt["compact"]["options"])
        cards_arr = np.asarray(rt["compact"]["cards"])
        _, _, tag_best = option_tag(opts_arr, cards_arr, best_a, card_names)
        _, _, tag_grd = option_tag(opts_arr, cards_arr, rt["greedy"], card_names)
        b_follow = best_b_map.get((rid, best_a))
        full_tag = f"{tag_best}->{option_tag(np.asarray(children[(rid, best_a)]['compact']['options']), np.asarray(children[(rid, best_a)]['compact']['cards']), b_follow, card_names)[2]}" if b_follow is not None and (rid, best_a) in children else tag_best
        tag_stats[full_tag].append(gap_wr)

        kept_records.append({"compact": rt["compact"], "probs": pi_imp})
        kept_v.append(float(max(q_grd, v_mix)))
        kept_w.append(float(np.clip(gap_wr * 2.0, 0.15, 1.0)))
        kept_leaders.append(rt["leader"])
        kept_opps.append(rt["opp_leader"])
        kept_tags.append(full_tag)
        n_roots_kept += 1

        if rt["snapshot"] is not None:
            pre_s = rt["snapshot"]
            search_starts.append({
                "snapshot": pre_s,
                "matchId": f"{args.seed}-r{rid}",
                "runDir": "gumbel-search",
                "file": f"{args.seed}-r{rid}.json",
                "turn": int(pre_s.get("turn", rt["turn"])),
                "endTurn": int(pre_s.get("turn", rt["turn"])) + 4,
                "turnsToEnd": 4,
                "p1Leader": pre_s["players"]["p1"]["leader"]["cardNumber"],
                "p2Leader": pre_s["players"]["p2"]["leader"]["cardNumber"],
                "valueDrop": round(gap_wr, 4),
                "valueSwing": round(gap_wr, 4),
                "oversampled": True,
            })

        # Also emit any high-gap ply-2 child decision `s_1`!
        for a, _b_opt in survivors[rid]:
            ch = children.get((rid, a))
            if not ch or not ch["wins"]:
                continue
            vq1 = {b: 2.0 * float(np.mean(ws)) - 1.0 for b, ws in ch["wins"].items() if ws}
            vn1 = {b: len(ws) for b, ws in ch["wins"].items() if ws}
            if len(vq1) < 2:
                continue
            qg1 = vq1.get(ch["greedy_b"], float(np.mean(list(vq1.values()))))
            bb = max(vq1, key=lambda x: vq1[x])
            g1 = 0.5 * (vq1[bb] - qg1)
            if g1 >= args.min_gap:
                pi1, v1 = completed_q_improved_policy(ch["probs"], vq1, vn1, args.c_visit, args.c_scale)
                _, _, tb = option_tag(np.asarray(ch["compact"]["options"]), np.asarray(ch["compact"]["cards"]), bb, card_names)
                t1 = f"ply2:{tb}"
                tag_stats[t1].append(g1)
                kept_records.append({"compact": ch["compact"], "probs": pi1})
                kept_v.append(float(max(qg1, v1)))
                kept_w.append(float(np.clip(g1 * 2.0, 0.15, 1.0)))
                kept_leaders.append(rt["leader"])
                kept_opps.append(rt["opp_leader"])
                kept_tags.append(t1)
                n_ply2_kept += 1

    if kept_records:
        corpus = CompactCorpus.from_records(kept_records)
        np.savez(
            out_dir / "gumbel-corpus.npz",
            version=np.array(COMPACT_VERSION),
            **{f: getattr(corpus, f) for f in corpus.__dataclass_fields__},
            gumbel_v=np.asarray(kept_v, dtype=np.float32),
            gumbel_weight=np.asarray(kept_w, dtype=np.float32),
            leaders=np.asarray(kept_leaders),
            opponents=np.asarray(kept_opps),
            action_tags=np.asarray(kept_tags),
        )
    else:
        np.savez(out_dir / "gumbel-corpus.npz", version=np.array(COMPACT_VERSION), gumbel_v=np.zeros(0, dtype=np.float32), gumbel_weight=np.zeros(0, dtype=np.float32))

    (out_dir / "search-starts.jsonl").write_text("".join(json.dumps(r) + "\n" for r in search_starts))
    top_discoveries = sorted(
        [{"tag": k, "count": len(v), "mean_gap": round(float(np.mean(v)), 4)} for k, v in tag_stats.items()],
        key=lambda x: (-x["count"], -x["mean_gap"]),
    )
    summary = {
        "pilot_leader": args.pilot_leader,
        "roots_searched": len(roots),
        "roots_kept": n_roots_kept,
        "ply2_kept": n_ply2_kept,
        "total_rows": len(kept_records),
        "search_starts": len(search_starts),
        "elapsed_s": round(time.perf_counter() - t0, 1),
        "top_discoveries": top_discoveries[:40],
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(f"gumbel complete ({summary['elapsed_s']}s): {n_roots_kept}/{len(roots)} roots + {n_ply2_kept} ply-2 states -> {out_dir}", flush=True)
    for d in top_discoveries[:20]:
        print(f"  {d['tag']:38s}: n={d['count']:2d} mean_gap={d['mean_gap']:+.3f}", flush=True)


if __name__ == "__main__":
    main()
