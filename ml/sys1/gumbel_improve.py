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
NON_MAIN_BINARY_TYPES = frozenset({4, 5, 6, 8, 9})
KW_SHORT_NAMES = ("Blk", "Rush", "RushC", "Banish", "Unblk", "DblAtk")
OPTION_V10_KW_COL = 5 + 72
OPTION_V10_INERT_COL = 5 + 129
KIND_SKIP = 3
KIND_MODE = 7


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
    knd = int(round(float(opts_arr[oi, 1])))
    tname = OPTION_TYPES[otype] if 0 <= otype < len(OPTION_TYPES) else f"t{otype}"
    p1_ptr = int(round(float(opts_arr[oi, 2])))
    p2_ptr = int(round(float(opts_arr[oi, 3])))
    src_row = int(round(float(opts_arr[oi, 4])))
    opt_row = int(round(float(opts_arr[oi, OPTION_INDEX + OPTION_ROW_COLUMN])))
    code = ""
    if 0 <= opt_row < len(card_names):
        code = card_names[opt_row]
    elif 0 <= p1_ptr < len(cards_arr):
        cr = int(round(float(cards_arr[p1_ptr, 0])))
        if 0 <= cr < len(card_names):
            code = card_names[cr]
    elif 0 <= src_row < len(card_names):
        code = card_names[src_row]
    extras: list[str] = []
    if otype == 8:
        if knd == KIND_SKIP:
            extras.append("skip")
        elif 0 <= p2_ptr < len(cards_arr):
            cr2 = int(round(float(cards_arr[p2_ptr, 0])))
            if 0 <= cr2 < len(card_names) and card_names[cr2] != code:
                extras.append(f"->{card_names[cr2]}")
    if opts_arr.shape[1] > OPTION_V10_INERT_COL:
        if otype == 8:
            kws = [
                KW_SHORT_NAMES[k]
                for k in range(len(KW_SHORT_NAMES))
                if float(opts_arr[oi, OPTION_V10_KW_COL + k]) > 0.5
            ]
            if kws:
                extras.append("[" + "+".join(kws) + "]")
        if float(opts_arr[oi, OPTION_V10_INERT_COL]) > 0.5:
            extras.append("inert")
    if extras:
        code = f"{code}{''.join(extras)}" if code else "".join(extras)
    label = f"{tname}:{code}" if code else tname
    return otype, code, label


def non_inert_effect_indices(opts_arr: np.ndarray, include_skip: bool = False) -> list[int]:
    """Indices of options in a `resolve-effect` prompt that actually execute a non-inert effect."""
    has_inert_col = opts_arr.shape[1] > OPTION_V10_INERT_COL
    out: list[int] = []
    for j in range(len(opts_arr)):
        knd = int(round(float(opts_arr[j, 1])))
        if not include_skip and knd == KIND_SKIP:
            continue
        if has_inert_col and float(opts_arr[j, OPTION_V10_INERT_COL]) > 0.5:
            continue
        out.append(j)
    return out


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
    """Danihelka et al. (ICLR 2022) completed-Q Gumbel policy improvement.

    Floors the prior ONLY for visited actions that strictly beat greedy (`qa > q_grd`)
    so confirmed dead-action discoveries (`p ~ 1e-9`) can overtake greedy without
    leaking uniform probability mass onto unvisited or losing moves."""
    p = np.maximum(np.asarray(probs, dtype=np.float64), 1e-12)
    p = p / p.sum()
    if not visited_q:
        return p.astype(np.float32), 0.0
    K = max(len(p), 1)
    greedy = int(np.argmax(p))
    q_grd = visited_q.get(greedy, float(np.mean(list(visited_q.values()))))
    p_prior = p.copy()
    floor_val = 0.20 / K
    for a, qa in visited_q.items():
        if qa > q_grd + 1e-6 and p_prior[a] < floor_val:
            p_prior[a] = floor_val
    p_prior = p_prior / p_prior.sum()
    logits = np.log(np.maximum(p_prior, 1e-12))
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
    ap.add_argument("--two-ply-roots", type=int, default=3, help="max non-greedy root actions expanded to ply 2+")
    ap.add_argument("--two-ply-actions", type=int, default=4, help="follow-up actions expanded per child state")
    ap.add_argument("--macro-depth", type=int, default=5,
                    help="max intra-turn macro-chain plies (play/activate -> resolve-effect* -> follow-up)")
    ap.add_argument("--macro-beam", type=int, default=2,
                    help="top beams retained per (root, action) at each macro depth >= 3")
    ap.add_argument("--max-main-anchors", type=int, default=24,
                    help="max contrastive main-phase anchor roots retained when greedy decisively wins")
    ap.add_argument("--effect-chain-depth", type=int, default=4,
                    help="max forced single-branch resolve-effect steps traversed to reach real modal/target choices")
    ap.add_argument("--opponent-weights", default="oplay-meta-stats.json",
                    help="optional meta stats JSON to weight fresh-game opponent matchups by ladder playRate")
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
        opts_arr = np.asarray(comp["options"])
        cards_arr = np.asarray(comp["cards"])
        otypes = {int(round(float(opts_arr[j, 0]))) for j in range(len(opts_arr))}
        min_opts = 2 if (otypes & NON_MAIN_BINARY_TYPES) else 3
        if len(p_arr) < min_opts:
            return False
        # Skip fizzled resolve-effect decisions where <=1 non-inert option exists (e.g. targetless modal prompt).
        if otypes == {8} and opts_arr.shape[1] > OPTION_V10_INERT_COL:
            live_eff = non_inert_effect_indices(opts_arr, include_skip=True)
            if len(live_eff) < 2 or len(non_inert_effect_indices(opts_arr, include_skip=False)) == 0:
                return False
        has_prefix = prefix_spec is not None and len(prefix_spec.get("prefix", ())) > 0
        if snap is not None and not has_prefix:
            fp = snapshot_fingerprint(snap)
        else:
            tags_sig = "|".join(option_tag(opts_arr, cards_arr, j, card_names)[2] for j in range(min(len(opts_arr), 8)))
            fp = hashlib.sha1(f"ns:{turn}:{seat}:{opp_ldr}:{len(opts_arr)}:{tags_sig}".encode()).hexdigest()[:16]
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
            opp_play_rates: dict[str, float] = {}
            if args.opponent_weights:
                ow_p = Path(args.opponent_weights)
                if not ow_p.is_absolute():
                    ow_p = (ML / ow_p).resolve()
                if ow_p.exists():
                    raw_ow = json.loads(ow_p.read_text())
                    if isinstance(raw_ow, dict) and "leaders" in raw_ow:
                        opp_play_rates = {row["code"]: float(row["playRate"]) for row in raw_ow["leaders"]}
            f_specs = []
            valid_opps = [ol for ol in opp_ldrs if leader_decks.get(ol) and pilot_decks]
            if valid_opps:
                total_games = args.fresh_games * len(valid_opps)
                weights = np.array([max(opp_play_rates.get(ol, 0.005), 0.002) ** 0.7 for ol in valid_opps], dtype=np.float64)
                weights = weights / weights.sum()
                per_opp = np.maximum(2, np.round(weights * total_games).astype(int))
                for ol, n_g in zip(valid_opps, per_opp):
                    odecks = leader_decks[ol]
                    for g in range(int(n_g)):
                        pd = pilot_decks[g % len(pilot_decks)]
                        od = odecks[g % len(odecks)]
                        if g % 2 == 0:
                            f_specs.append({"p1": pd, "p2": od, "p1_l": args.pilot_leader, "p2_l": ol, "seed": f"{args.seed}-f-{ol}-{g}"})
                        else:
                            f_specs.append({"p1": od, "p2": pd, "p1_l": ol, "p2_l": args.pilot_leader, "seed": f"{args.seed}-f-{ol}-{g}"})
            rng.shuffle(f_specs)
            fresh_slots = min(args.concurrent // 2, len(f_specs), 32)
            f_cur = 0
            f_act: dict[int, dict] = {}
            f_open: dict[int, dict] = {}
            mode_reserved = max(6, args.max_roots // 4)
            fresh_budget = max(0, (args.max_roots - mode_reserved) // 2)
            main_early_cap = max(2, fresh_budget // 4)
            main_mid_cap = max(4, (fresh_budget * 3) // 5)
            n_early_main = 0
            n_total_main = 0
            n_mode_roots = 0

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
                while f_open and (len(roots) < fresh_budget or n_mode_roots < mode_reserved):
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
                            opts_r = np.asarray(r["compact"]["options"])
                            otypes_r = {int(round(float(opts_r[j, 0]))) for j in range(len(opts_r))}
                            has_mode = any(int(round(float(opts_r[j, 0]))) == 8 and int(round(float(opts_r[j, 1]))) == KIND_MODE for j in range(len(opts_r)))
                            is_non_main = bool(otypes_r & NON_MAIN_BINARY_TYPES)
                            non_mode_count = len(roots) - n_mode_roots
                            if has_mode:
                                harvest_p = 1.0 if n_mode_roots < mode_reserved else (0.5 if non_mode_count < fresh_budget else 0.0)
                            elif non_mode_count >= fresh_budget:
                                harvest_p = 0.0
                            elif 8 in otypes_r:
                                harvest_p = 0.35
                            elif is_non_main:
                                harvest_p = 0.20 if turn >= 5 else 0.06
                            elif turn >= 7:
                                harvest_p = 0.14 if n_total_main < main_mid_cap else 0.0
                            else:
                                harvest_p = 0.04 if (n_early_main < main_early_cap and n_total_main < main_mid_cap) else 0.0
                            min_len = 2 if is_non_main else 3
                            if (
                                len(roots) < (fresh_budget + mode_reserved)
                                and my_l == args.pilot_leader
                                and args.min_turn <= turn <= args.max_turn
                                and len(probs) >= min_len
                                and harvest_p > 0.0
                                and rng.random() < harvest_p
                            ):
                                pspec = None if snap is not None else {
                                    "p1": st["p1"], "p2": st["p2"], "seed": st["seed"], "prefix": list(st["prefix"])
                                }
                                if try_add_root(my_l, op_l, seat, turn, r["compact"], probs, val, snap, pspec):
                                    if has_mode:
                                        n_mode_roots += 1
                                    elif not is_non_main:
                                        n_total_main += 1
                                        if turn < 7:
                                            n_early_main += 1
                            # 20% exploratory play/activate/effect sampling for the pilot seat so fresh games visit multi-card combo states
                            exp_cands = [
                                j for j in range(len(opts_r))
                                if int(round(float(opts_r[j, 0]))) in TWO_PLY_ROOT_TYPES
                                and (opts_r.shape[1] <= OPTION_V10_INERT_COL or float(opts_r[j, OPTION_V10_INERT_COL]) < 0.5)
                            ] if my_l == args.pilot_leader else []
                            if exp_cands and rng.random() < 0.20:
                                act = int(exp_cands[int(rng.integers(0, len(exp_cands)))])
                            else:
                                act = sample_with_u(probs, rng.random())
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
                    if freed and f_cur < len(f_specs) and (len(roots) < fresh_budget or n_mode_roots < mode_reserved):
                        for r in env.reset(enq_fresh(freed)):
                            if r.get("done"):
                                f_act.pop(int(r["id"]), None)
                            else:
                                f_open[int(r["id"])] = r
            print(f"harvested {len(roots)} fresh roots ({n_mode_roots} KIND_MODE modal roots) in {time.perf_counter()-t0:.1f}s", flush=True)

        # Stage 0b: step mid/late-game snapshots (`turn >= 6`) forward up to 12 micro-steps with
        # exploratory play/activate sampling to harvest live Turn 6..14 `resolve-effect` modal & target roots!
        modal_budget = min(args.max_roots - len(roots), max(6, args.max_roots // 4))
        late_snaps = [(ml, ol, s) for (ml, ol, s) in raw_snaps if int(s.get("turn", 0)) >= 6][:64]
        if modal_budget > 0 and late_snaps:
            before_modal = len(roots)
            m_specs = []
            m_act: dict[int, dict] = {}
            for sl, (ml, ol, s) in enumerate(late_snaps):
                sd = f"{args.seed}-msnap-{sl}"
                m_act[sl] = {"my_l": ml, "op_l": ol, "snap": s, "seed": sd, "prefix": []}
                m_specs.append(make_snapshot_spec(sl, s, sd))
            m_open = {int(r["id"]): r for r in env.reset(m_specs) if not r.get("done")}
            for _step_m in range(14):
                if not m_open or (len(roots) - before_modal) >= modal_budget:
                    break
                m_actions: dict[int, int] = {}
                by_pol_m: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                for sl, r in m_open.items():
                    st = m_act[sl]
                    seat = r["seat"]
                    p_seat_l = st["snap"]["players"][seat]["leader"]["cardNumber"]
                    by_pol_m[p_seat_l if p_seat_l in policies else "base"].append((sl, r))
                for key, items in by_pol_m.items():
                    ps, vs = policies[key].score([r for _, r in items], chunk=args.chunk)
                    for (sl, r), probs, val in zip(items, ps, vs):
                        st = m_act[sl]
                        seat = r["seat"]
                        p_seat_l = st["snap"]["players"][seat]["leader"]["cardNumber"]
                        opts_r = np.asarray(r["compact"]["options"])
                        has_eff = any(int(round(float(opts_r[j, 0]))) == 8 for j in range(len(opts_r)))
                        has_mode = any(int(round(float(opts_r[j, 0]))) == 8 and int(round(float(opts_r[j, 1]))) == KIND_MODE for j in range(len(opts_r)))
                        if (
                            (len(roots) - before_modal) < modal_budget
                            and p_seat_l == args.pilot_leader
                            and len(st["prefix"]) > 0
                            and has_eff
                            and len(probs) >= 2
                            and rng.random() < (1.0 if has_mode else 0.45)
                        ):
                            try_add_root(
                                st["my_l"], st["op_l"], seat, int(r.get("turn", st["snap"].get("turn", 0))),
                                r["compact"], probs, val, st["snap"],
                                {"seed": st["seed"], "prefix": list(st["prefix"])},
                            )
                        exp_c = [
                            j for j in range(len(opts_r))
                            if int(round(float(opts_r[j, 0]))) in TWO_PLY_ROOT_TYPES
                            and (opts_r.shape[1] <= OPTION_V10_INERT_COL or float(opts_r[j, OPTION_V10_INERT_COL]) < 0.5)
                        ] if p_seat_l == args.pilot_leader else []
                        if exp_c and rng.random() < 0.40:
                            act = int(exp_c[int(rng.integers(0, len(exp_c)))])
                        else:
                            act = sample_with_u(probs, rng.random())
                        st["prefix"].append(act)
                        m_actions[sl] = act
                m_open = {int(r["id"]): r for r in env.step(m_actions) if not r.get("done") and int(r["id"]) in m_act}
            print(f"harvested {len(roots) - before_modal} mid/late pending-effect roots from snapshots in {time.perf_counter()-t0:.1f}s", flush=True)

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
                        if r["seat"] != rt["seat"]:
                            job["f_pos"] = len(job["forced"])
                            ldr = rt["opp_leader"]
                            by_pol[ldr if ldr in policies else "base"].append((sl, r))
                        else:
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

            # Capture exact child decision s_1 (and fast-forward through single-branch resolve-effect links
            # up to --effect-chain-depth so `activate -> confirm -> single-target -> mode` lands directly on `mode`!)
            active_c: dict[int, dict] = {}
            open_c: dict[int, dict] = {}
            c_cur = 0
            raw_children: list[tuple[int, int, str, list[int], list[tuple[dict, int]], dict]] = []
            while c_cur < len(probe_pairs):
                chunk_p = probe_pairs[c_cur : c_cur + args.concurrent]
                c_cur += len(chunk_p)
                specs = []
                for sl, (rid, a) in enumerate(chunk_p):
                    rt = roots[rid]
                    sd = rt["prefix_spec"]["seed"] if rt["prefix_spec"] is not None else f"{args.seed}-rt{rid}-k0"
                    active_c[sl] = {"rid": rid, "a": a, "sd": sd, "pos": 0, "chain": [int(a)], "links": []}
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
                        st_c = active_c[sl]
                        rid, a, sd, pos = st_c["rid"], st_c["a"], st_c["sd"], st_c["pos"]
                        rt = roots[rid]
                        pref = rt["prefix_spec"]["prefix"] if rt["prefix_spec"] is not None else ()
                        if pos < len(pref):
                            acts[sl] = int(pref[pos])
                            nxt_active[sl] = {**st_c, "pos": pos + 1}
                        elif pos == len(pref):
                            acts[sl] = int(a)
                            nxt_active[sl] = {**st_c, "pos": pos + 1}
                        else:
                            opts1 = np.asarray(r["compact"]["options"])
                            ot1 = {int(round(float(opts1[j, 0]))) for j in range(len(opts1))}
                            # If we are inside an intra-turn resolve-effect step with exactly 1 non-skip/non-inert
                            # continuation, step through it automatically toward the real modal/target choice!
                            if (
                                r["seat"] == rt["seat"]
                                and ot1 == {8}
                                and len(st_c["chain"]) < max(1, args.effect_chain_depth)
                            ):
                                live_links = non_inert_effect_indices(opts1, include_skip=False)
                                if len(live_links) == 1:
                                    only_idx = int(live_links[0])
                                    acts[sl] = only_idx
                                    nxt_active[sl] = {
                                        **st_c,
                                        "pos": pos + 1,
                                        "chain": [*st_c["chain"], only_idx],
                                        "links": [*st_c["links"], (r["compact"], only_idx)],
                                    }
                                    continue
                            if r["seat"] == rt["seat"] and len(opts1) >= 2 and (ot1 & INTRA_TURN_TYPES):
                                if ot1 == {8} and opts1.shape[1] > OPTION_V10_INERT_COL:
                                    if len(non_inert_effect_indices(opts1, include_skip=False)) == 0:
                                        continue
                                raw_children.append((rid, a, sd, st_c["chain"], st_c["links"], r))
                    if not acts:
                        break
                    active_c = nxt_active
                    open_c = {int(r["id"]): r for r in env.step(acts) if not r.get("done") and int(r["id"]) in active_c}

            print(f"ply-2+ chain expansion: {len(raw_children)}/{len(probe_pairs)} intra-turn/modal child states found", flush=True)
            # Score children and pick follow-up actions b (covering all non-inert modal branches when <= two_ply_actions)
            s2_jobs = []
            s2_meta = []
            child_by_pol: dict[str, list[tuple[int, int, str, list[int], list[tuple[dict, int]], dict]]] = collections.defaultdict(list)
            for item in raw_children:
                rid = item[0]
                ldr = roots[rid]["leader"]
                child_by_pol[ldr if ldr in policies else "base"].append(item)
            for key, items in child_by_pol.items():
                ps, vs = policies[key].score([it[5] for it in items], chunk=args.chunk)
                for (rid, a, sd, chain_pref, chain_links, r1), probs1, val1 in zip(items, ps, vs):
                    p1 = np.asarray(probs1, dtype=np.float64)
                    opts1 = np.asarray(r1["compact"]["options"])
                    ot1 = {int(round(float(opts1[j, 0]))) for j in range(len(opts1))}
                    if ot1 == {8}:
                        live_b = non_inert_effect_indices(opts1, include_skip=True)
                        if 2 <= len(live_b) <= args.two_ply_actions:
                            b_cands = live_b
                        else:
                            b_cands, _ = gumbel_select(
                                p1, r1["compact"], card_names, 2, max(0, args.two_ply_actions - 2), rng, prefer_types=TWO_PLY_ROOT_TYPES
                            )
                    else:
                        b_cands, _ = gumbel_select(
                            p1, r1["compact"], card_names, 2, max(0, args.two_ply_actions - 2), rng, prefer_types=TWO_PLY_ROOT_TYPES
                        )
                    greedy_b = int(np.argmax(p1))
                    if greedy_b not in b_cands:
                        b_cands = [greedy_b, *b_cands[: max(1, args.two_ply_actions - 1)]]
                    children[(rid, a)] = {
                        "compact": r1["compact"],
                        "probs": p1.astype(np.float32),
                        "v_init": float(val1),
                        "greedy_b": greedy_b,
                        "b_cands": b_cands,
                        "chain_prefix": chain_pref,
                        "chain_links": chain_links,
                        "seed": sd,
                        "wins": collections.defaultdict(list),
                    }
                    for b in b_cands:
                        for k in range(args.screen_rollouts):
                            jid = len(s2_jobs)
                            s2_jobs.append({"job_id": jid, "root_id": rid, "forced": [*chain_pref, b], "k": k, "seed": sd})
                            s2_meta.append((rid, a, b, k))

            s2_res = run_jobs(s2_jobs, f"stage-1b 2-ply ({args.screen_rollouts}r)")
            for jid, (rid, a, b, _k) in enumerate(s2_meta):
                if jid in s2_res:
                    children[(rid, a)]["wins"][b].append(s2_res[jid])

        # Stage 1c: Deeper intra-turn macro-chain beam expansion (plies 3..macro_depth)
        best_macro: dict[tuple[int, int], dict] = {}
        active_beams: list[dict] = []
        for (rid, a), ch in children.items():
            if not ch["wins"]:
                continue
            opts1 = np.asarray(ch["compact"]["options"])
            cards1 = np.asarray(ch["compact"]["cards"])
            ot1_is_eff = all(int(round(float(opts1[j, 0]))) == 8 for j in range(len(opts1)))
            base_links = [
                (lc, li, np.full(len(lc["options"]), 1.0 / max(len(lc["options"]), 1), dtype=np.float32))
                for lc, li in ch.get("chain_links", ())
            ]
            b_scored = sorted(
                [(float(np.mean(ws)), b) for b, ws in ch["wins"].items() if ws],
                reverse=True,
            )
            if not b_scored:
                continue
            top_wr, top_b = b_scored[0]
            _, _, tb0 = option_tag(opts1, cards1, top_b, card_names)
            best_macro[(rid, a)] = {
                "forced": [*ch["chain_prefix"], top_b],
                "links": [*base_links, (ch["compact"], top_b, ch["probs"])],
                "q": 2.0 * top_wr - 1.0,
                "seed": ch["seed"],
                "tags": [tb0],
                "b0": top_b,
            }
            if args.macro_depth >= 3:
                for wr_b, b in b_scored[: max(1, args.macro_beam)]:
                    b_otype = int(round(float(opts1[b, 0])))
                    # Stop expanding once an attack (3) or pass (10) was chosen in main phase
                    if b_otype in (3, 10):
                        continue
                    _, _, tb = option_tag(opts1, cards1, b, card_names)
                    active_beams.append({
                        "rid": rid,
                        "a": a,
                        "seed": ch["seed"],
                        "forced": [*ch["chain_prefix"], b],
                        "links": [*base_links, (ch["compact"], b, ch["probs"])],
                        "q": 2.0 * wr_b - 1.0,
                        "in_effect": ot1_is_eff,
                        "tags": [tb],
                        "b0": b,
                    })

        for depth in range(3, args.macro_depth + 1):
            if not active_beams:
                break
            # Advance active beams to their next intra-turn pilot decision state
            raw_d: list[tuple[dict, list[int], list[tuple[dict, int, np.ndarray]], dict]] = []
            b_cur = 0
            while b_cur < len(active_beams):
                chunk_b = active_beams[b_cur : b_cur + args.concurrent]
                b_cur += len(chunk_b)
                act_map: dict[int, dict] = {}
                specs = []
                for sl, bm in enumerate(chunk_b):
                    rt = roots[bm["rid"]]
                    act_map[sl] = {
                        "bm": bm,
                        "pos": 0,
                        "chain": list(bm["forced"]),
                        "links": list(bm["links"]),
                        "auto_steps": 0,
                    }
                    if rt["snapshot"] is not None:
                        specs.append(make_snapshot_spec(sl, rt["snapshot"], bm["seed"]))
                    else:
                        ps = rt["prefix_spec"]
                        specs.append(make_prefix_spec(sl, ps["p1"], ps["p2"], ps["seed"]))
                open_d = {int(r["id"]): r for r in env.reset(specs) if not r.get("done")}
                while open_d:
                    acts = {}
                    nxt_map = {}
                    for sl, r in open_d.items():
                        st_d = act_map[sl]
                        bm = st_d["bm"]
                        rt = roots[bm["rid"]]
                        pref = rt["prefix_spec"]["prefix"] if rt["prefix_spec"] is not None else ()
                        pos = st_d["pos"]
                        total_pre = len(pref) + len(st_d["chain"])
                        if pos < len(pref):
                            acts[sl] = int(pref[pos])
                            nxt_map[sl] = {**st_d, "pos": pos + 1}
                        elif pos < total_pre:
                            if r["seat"] != rt["seat"]:
                                continue
                            f_idx = int(st_d["chain"][pos - len(pref)])
                            acts[sl] = min(f_idx, max(len(r["compact"]["options"]) - 1, 0))
                            nxt_map[sl] = {**st_d, "pos": pos + 1}
                        else:
                            if r["seat"] != rt["seat"]:
                                continue
                            opts_d = np.asarray(r["compact"]["options"])
                            ot_d = {int(round(float(opts_d[j, 0]))) for j in range(len(opts_d))}
                            if ot_d == {8} and st_d["auto_steps"] < max(1, args.effect_chain_depth):
                                live_links = non_inert_effect_indices(opts_d, include_skip=False)
                                if len(live_links) == 1:
                                    only_i = int(live_links[0])
                                    p_uni = np.full(len(opts_d), 1.0 / max(len(opts_d), 1), dtype=np.float32)
                                    acts[sl] = only_i
                                    nxt_map[sl] = {
                                        **st_d,
                                        "pos": pos + 1,
                                        "auto_steps": st_d["auto_steps"] + 1,
                                        "chain": [*st_d["chain"], only_i],
                                        "links": [*st_d["links"], (r["compact"], only_i, p_uni)],
                                    }
                                    continue
                            if len(opts_d) >= 2 and (ot_d & INTRA_TURN_TYPES):
                                if ot_d == {8} and opts_d.shape[1] > OPTION_V10_INERT_COL:
                                    if len(non_inert_effect_indices(opts_d, include_skip=False)) == 0:
                                        continue
                                raw_d.append((bm, st_d["chain"], st_d["links"], r))
                    if not acts:
                        break
                    act_map = nxt_map
                    open_d = {int(r["id"]): r for r in env.step(acts) if not r.get("done") and int(r["id"]) in act_map}

            if not raw_d:
                break
            d_jobs = []
            d_meta: list[tuple[dict, list[int], list[tuple[dict, int, np.ndarray]], dict, np.ndarray, int, bool]] = []
            by_pol_d: dict[str, list[tuple[dict, list[int], list[tuple[dict, int, np.ndarray]], dict]]] = collections.defaultdict(list)
            for tup in raw_d:
                ldr = roots[tup[0]["rid"]]["leader"]
                by_pol_d[ldr if ldr in policies else "base"].append(tup)

            for key, items in by_pol_d.items():
                ps_d, _ = policies[key].score([it[3] for it in items], chunk=args.chunk)
                for (bm, ch_pref, ch_links, r_d), pr_d in zip(items, ps_d):
                    pd = np.asarray(pr_d, dtype=np.float64)
                    opts_d = np.asarray(r_d["compact"]["options"])
                    crds_d = np.asarray(r_d["compact"]["cards"])
                    ot_d = {int(round(float(opts_d[j, 0]))) for j in range(len(opts_d))}
                    is_eff_d = (ot_d == {8})
                    if is_eff_d:
                        live_c = non_inert_effect_indices(opts_d, include_skip=True)
                        if 2 <= len(live_c) <= args.two_ply_actions:
                            c_cands = live_c
                        else:
                            # Prioritize highest-power active my-board targets + Gumbel
                            scored_t = []
                            for j in live_c:
                                t_ptr = int(round(float(opts_d[j, 2])))
                                pwr_t = float(crds_d[t_ptr, 2]) if (0 <= t_ptr < len(crds_d) and int(crds_d[t_ptr, 1]) == 2) else 0.0
                                scored_t.append((pwr_t, float(pd[j]), j))
                            scored_t.sort(reverse=True)
                            c_cands = [j for _, _, j in scored_t[: args.two_ply_actions]]
                    else:
                        # Main-phase follow-up: prioritize keyword-buffed leader swings + play/activate + greedy
                        c_cands, _ = gumbel_select(
                            pd, r_d["compact"], card_names, 2, max(0, args.two_ply_actions - 2), rng,
                            prefer_types=frozenset({1, 3, 7}),
                        )
                        opp_ldr_slot = next((idx for idx, c in enumerate(crds_d) if int(c[1]) == 4), -1)
                        if opp_ldr_slot >= 0 and crds_d.shape[1] >= 22:
                            kw_atks = [
                                j for j in range(len(opts_d))
                                if int(round(float(opts_d[j, 0]))) == 3
                                and int(round(float(opts_d[j, 3]))) == opp_ldr_slot
                                and 0 <= int(round(float(opts_d[j, 2]))) < len(crds_d)
                                and any(float(crds_d[int(round(float(opts_d[j, 2]))), kw_c]) > 0.5 for kw_c in (17, 19, 20, 21))
                            ]
                            for ka in kw_atks:
                                if ka not in c_cands:
                                    c_cands = [ka, *c_cands[: max(1, args.two_ply_actions - 1)]]
                    grd_c = int(np.argmax(pd))
                    if grd_c not in c_cands:
                        c_cands = [grd_c, *c_cands[: max(1, args.two_ply_actions - 1)]]
                    for c_act in c_cands:
                        midx = len(d_meta)
                        d_meta.append((bm, ch_pref, ch_links, r_d["compact"], pd.astype(np.float32), c_act, is_eff_d))
                        for k in range(args.screen_rollouts):
                            jid = len(d_jobs)
                            d_jobs.append({"job_id": jid, "root_id": bm["rid"], "forced": [*ch_pref, c_act], "k": k, "seed": bm["seed"]})

            if not d_jobs:
                break
            d_res = run_jobs(d_jobs, f"stage-1c {depth}-ply ({args.screen_rollouts}r)")
            d_wins: dict[int, list[float]] = collections.defaultdict(list)
            for jid in range(len(d_jobs)):
                if jid in d_res:
                    d_wins[jid // args.screen_rollouts].append(d_res[jid])

            by_ra_next: dict[tuple[int, int], list[tuple[float, dict]]] = collections.defaultdict(list)
            for midx, (bm, ch_pref, ch_links, comp_d, probs_d, c_act, is_eff_d) in enumerate(d_meta):
                ws = d_wins.get(midx, [])
                if not ws:
                    continue
                qd = 2.0 * float(np.mean(ws)) - 1.0
                opts_d = np.asarray(comp_d["options"])
                crds_d = np.asarray(comp_d["cards"])
                _, _, tc = option_tag(opts_d, crds_d, c_act, card_names)
                c_otype = int(round(float(opts_d[c_act, 0])))
                new_bm = {
                    "rid": bm["rid"],
                    "a": bm["a"],
                    "seed": bm["seed"],
                    "forced": [*ch_pref, c_act],
                    "links": [*ch_links, (comp_d, c_act, probs_d)],
                    "q": qd,
                    "in_effect": is_eff_d,
                    "tags": [*bm["tags"], tc],
                    "b0": bm["b0"],
                }
                cur_best = best_macro.get((bm["rid"], bm["a"]))
                if cur_best is None or qd > cur_best["q"] + (0.0 if bm["in_effect"] else 0.02):
                    best_macro[(bm["rid"], bm["a"])] = new_bm
                if c_otype not in (3, 10) and (is_eff_d or qd >= bm["q"] - 0.05):
                    by_ra_next[(bm["rid"], bm["a"])].append((qd, new_bm))

            active_beams = []
            for _ra, cands_bm in by_ra_next.items():
                cands_bm.sort(key=lambda x: x[0], reverse=True)
                for _, nbm in cands_bm[: max(1, args.macro_beam)]:
                    active_beams.append(nbm)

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
                mc = best_macro.get((rid, a))
                if mc is not None and mc["q"] > q1 + 0.04:
                    q_use = mc["q"]
                    best_b = int(mc["b0"])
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
                mc = best_macro.get((rid, a))
                if b_opt is not None and mc is not None and rid not in combo_seeds:
                    combo_seeds[rid] = mc["seed"]
        for rt in roots:
            rid = rt["root_id"]
            shared_combo_sd = combo_seeds.get(rid)
            for a, b_opt in survivors[rid]:
                mc_a = best_macro.get((rid, a))
                forced = [a] if (b_opt is None or mc_a is None) else list(mc_a["forced"])
                # Pair survivors on the exact same deck shuffle seed when a multi-ply combo is present
                # so the macro-chain and greedy share identical hidden cards (strict CRN).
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
    n_main_anchors = 0

    def sharpen_link_probs(prior: np.ndarray, target_idx: int, mass: float = 0.88) -> np.ndarray:
        n_l = len(prior)
        if n_l <= 1:
            return np.ones(n_l, dtype=np.float32)
        rem = np.maximum(np.asarray(prior, dtype=np.float64).copy(), 0.0)
        rem[target_idx] = 0.0
        rs = float(rem.sum())
        out = (rem / rs * (1.0 - mass)) if rs > 1e-9 else np.full(n_l, (1.0 - mass) / (n_l - 1), dtype=np.float64)
        out[target_idx] = mass
        return out.astype(np.float32)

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
        opts_arr = np.asarray(rt["compact"]["options"])
        cards_arr = np.asarray(rt["compact"]["cards"])
        is_mode_root = any(
            int(round(float(opts_arr[j, 0]))) == 8 and int(round(float(opts_arr[j, 1]))) == KIND_MODE
            for j in range(len(opts_arr))
        )
        tested_non_greedy_play_act = any(
            a != rt["greedy"] and int(round(float(opts_arr[a, 0]))) in (1, 7)
            for a in visited_q
        )
        is_contrastive_anchor = False
        if gap_wr < args.min_gap:
            # Keep contrastive KIND_MODE anchors and bounded main-phase non-spam anchors
            # where greedy decisively beats tested play/activate alternatives!
            other_qs = [qa for a, qa in visited_q.items() if a != rt["greedy"]]
            if other_qs:
                anchor_margin = 0.5 * (q_grd - max(other_qs))
                if anchor_margin >= args.min_gap:
                    if is_mode_root:
                        is_contrastive_anchor = True
                        gap_wr = anchor_margin
                    elif tested_non_greedy_play_act and n_main_anchors < args.max_main_anchors:
                        is_contrastive_anchor = True
                        gap_wr = anchor_margin
                        n_main_anchors += 1
            if not is_contrastive_anchor:
                continue
        pi_imp, v_mix = completed_q_improved_policy(rt["probs"], visited_q, visited_n, args.c_visit, args.c_scale)
        _, _, tag_best = option_tag(opts_arr, cards_arr, best_a, card_names)
        _, _, tag_grd = option_tag(opts_arr, cards_arr, rt["greedy"], card_names)
        b_follow = best_b_map.get((rid, best_a))
        mc_best = best_macro.get((rid, best_a)) if b_follow is not None else None
        if is_contrastive_anchor:
            full_tag = f"anchor:{tag_grd}"
        elif mc_best is not None and mc_best.get("tags"):
            full_tag = "->".join([tag_best, *mc_best["tags"]])
        else:
            full_tag = f"{tag_best}->{option_tag(np.asarray(children[(rid, best_a)]['compact']['options']), np.asarray(children[(rid, best_a)]['compact']['cards']), b_follow, card_names)[2]}" if b_follow is not None and (rid, best_a) in children else tag_best
        tag_stats[full_tag].append(gap_wr)

        kept_records.append({"compact": rt["compact"], "probs": pi_imp})
        kept_v.append(float(max(q_grd, v_mix)))
        w_val = float(np.clip(gap_wr * (1.2 if is_contrastive_anchor else 2.0), 0.15, 0.55 if is_contrastive_anchor else 1.0))
        kept_w.append(w_val)
        kept_leaders.append(rt["leader"])
        kept_opps.append(rt["opp_leader"])
        kept_tags.append(full_tag)
        n_roots_kept += 1

        # Emit every intermediate state along a confirmed winning multi-ply macro-chain!
        if not is_contrastive_anchor and mc_best is not None:
            v_best_confirmed = float(visited_q[best_a])
            for link_comp, link_idx, link_prior in mc_best.get("links", ()):
                n_l = len(link_comp["options"])
                if n_l >= 2 and 0 <= link_idx < n_l:
                    pi_link = sharpen_link_probs(link_prior, link_idx, mass=0.88)
                    _, _, t_lnk = option_tag(np.asarray(link_comp["options"]), np.asarray(link_comp["cards"]), link_idx, card_names)
                    kept_records.append({"compact": link_comp, "probs": pi_link})
                    kept_v.append(max(q_grd, v_best_confirmed))
                    kept_w.append(float(np.clip(gap_wr * 1.75, 0.15, 0.85)))
                    kept_leaders.append(rt["leader"])
                    kept_opps.append(rt["opp_leader"])
                    kept_tags.append(f"macro:{t_lnk}")
                    n_ply2_kept += 1

        if rt["snapshot"] is not None and (rt["prefix_spec"] is None or len(rt["prefix_spec"].get("prefix", ())) == 0):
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
                # Also emit intermediate single-choice effect links (`confirm -> accept`, `choose -> target`)
                # so the policy executes the full resolved chain without dropping out mid-effect.
                for link_comp, link_idx in ch.get("chain_links", ()):
                    n_l = len(link_comp["options"])
                    if n_l >= 2 and 0 <= link_idx < n_l:
                        pi_link = np.full(n_l, 0.08 / max(n_l - 1, 1), dtype=np.float32)
                        pi_link[link_idx] = 0.92
                        kept_records.append({"compact": link_comp, "probs": pi_link})
                        kept_v.append(float(max(qg1, v1)))
                        kept_w.append(float(np.clip(g1 * 1.5, 0.15, 0.75)))
                        kept_leaders.append(rt["leader"])
                        kept_opps.append(rt["opp_leader"])
                        kept_tags.append(f"chain:{tb}")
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
