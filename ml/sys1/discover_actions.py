"""Self-play counterfactual discovery of dormant high-value actions.

Scans both fresh Turn 1..max_turn self-play openings (capturing Turn 1-4 curve
plays, mulligans, and early counter-preservation choices absent from midgame
logs) and recorded `TableSnapshot` pools for legal options whose current policy
probability sits below `--max-prob`, evaluates candidates via two-stage paired
common-random-number rollouts (`--screen-rollouts` -> `--rollouts`), and writes
verified positive-lift pre-action + post-action Bellman-calibrated rows to
`awr-corpus.npz` alongside `discovered-starts.jsonl`.

    .venv/bin/python -m sys1.discover_actions \\
        --base checkpoints/cycle/base/round-6/final \\
        --adapters checkpoints/cycle/pack/round-6/r6-full-adapters-map.json \\
        --pilot-leaders ST38-001 OP17-039 OP18-021 OP14-001 \\
        --opponent-leaders OP18-079 \\
        --fresh-games 36 --screen-rollouts 6 --rollouts 24 \\
        --out data/discovered/anti-spandam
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
OPTION_TYPE_MULLIGAN = 0
OPTION_TYPE_PLAY_CARD = 1
OPTION_TYPE_COUNTER = 5
OPTION_TYPE_ACTIVATE_MAIN = 7
OPTION_TYPE_PASS = 10
OPTION_PAYOFF_START = 36
OPTION_PAYOFF_END = 52


def load_card_names(cards_path: Path) -> list[str]:
    raw = json.loads(cards_path.read_text())
    if isinstance(raw, dict):
        return sorted(raw.keys())
    return sorted(c["cardNumber"] for c in raw)


def snapshot_fingerprint(snap: dict) -> str:
    seat = snap.get("seat") or snap.get("turnPlayer", "p1")
    turn = snap.get("turn", 0)
    p1_b = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get("p1", {}).get("board", []))
    p2_b = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get("p2", {}).get("board", []))
    hand = sorted(c.get("cardNumber", "") for c in snap.get("players", {}).get(seat, {}).get("hand", []))
    key = f"{turn}:{seat}:{','.join(p1_b)}|{','.join(p2_b)}|{','.join(hand)}"
    return hashlib.sha1(key.encode()).hexdigest()[:16]


def load_snapshots(
    paths: list[Path],
    pilot_leaders: set[str] | None,
    opponent_leaders: set[str] | None,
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
            if turn > max_turn:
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


def step_uniform(seed_tag: str, probe_id: int, rollout: int, post_step: int) -> float:
    h = hashlib.blake2b(f"{seed_tag}:{probe_id}:{rollout}:{post_step}".encode(), digest_size=8).digest()
    return (int.from_bytes(h, "little") + 0.5) / float(1 << 64)


def sample_with_u(probs: np.ndarray, u: float) -> int:
    p = np.maximum(np.asarray(probs, dtype=np.float64), 0.0)
    s = float(p.sum())
    if s <= 0.0:
        return min(int(u * len(p)), max(len(p) - 1, 0))
    cdf = np.cumsum(p / s)
    idx = int(np.searchsorted(cdf, u, side="right"))
    return min(idx, len(p) - 1)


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


def extract_dormant_candidates(
    comp: dict,
    probs: np.ndarray,
    card_names: list[str],
    max_prob: float,
    include_early_defensive: bool,
    max_prob_defensive: float,
    turn: int,
    include_activate_main: bool = False,
    target_cards: set[str] | None = None,
    require_payoff: bool = False,
    forbid_payoff: bool = False,
) -> list[tuple[int, str, str]]:
    """Return `(alt_idx, label, kind_tag)` for dormant candidate actions at this decision."""
    p = np.asarray(probs, dtype=np.float64)
    if len(p) <= 1:
        return []
    greedy_idx = int(np.argmax(p))
    cards_arr = np.asarray(comp["cards"])
    opts_arr = np.asarray(comp["options"])
    results: list[tuple[int, str, str]] = []
    seen_keys: set[tuple[str, str]] = set()

    opt_types = [int(opts_arr[i, 0]) for i in range(opts_arr.shape[0])]
    has_counter = any(t == OPTION_TYPE_COUNTER for t in opt_types)
    num_counters = sum(1 for t in opt_types if t == OPTION_TYPE_COUNTER)

    for oi in range(opts_arr.shape[0]):
        if oi == greedy_idx:
            continue
        otype = int(opts_arr[oi, 0])
        prob = float(p[oi])

        if otype == OPTION_TYPE_PLAY_CARD:
            if prob >= max_prob:
                continue
            ptr1 = int(opts_arr[oi, 2])
            if not (0 <= ptr1 < cards_arr.shape[0]):
                continue
            c_row = int(cards_arr[ptr1, 0])
            if not (0 <= c_row < len(card_names)):
                continue
            label = card_names[c_row]
            if target_cards is not None and label not in target_cards:
                continue
            if require_payoff or forbid_payoff:
                has_payoff = float(opts_arr[oi, OPTION_PAYOFF_START:OPTION_PAYOFF_END].sum()) > 0.0
                if (require_payoff and not has_payoff) or (forbid_payoff and has_payoff):
                    continue
            key = ("play", label)
            if key not in seen_keys:
                seen_keys.add(key)
                results.append((oi, label, "play-card"))

        elif include_activate_main and otype == OPTION_TYPE_ACTIVATE_MAIN:
            if prob >= max_prob:
                continue
            ptr1 = int(opts_arr[oi, 2])
            if not (0 <= ptr1 < cards_arr.shape[0]):
                continue
            c_row = int(cards_arr[ptr1, 0])
            if not (0 <= c_row < len(card_names)):
                continue
            card = card_names[c_row]
            if target_cards is not None and card not in target_cards:
                continue
            label = f"activate:{card}"
            key = ("activate", card)
            if key not in seen_keys:
                seen_keys.add(key)
                results.append((oi, label, "activate-main"))

        elif include_early_defensive and turn <= 4 and otype == OPTION_TYPE_MULLIGAN:
            if prob >= max_prob_defensive:
                continue
            hand_cards = []
            for ci_idx in range(cards_arr.shape[0]):
                if int(cards_arr[ci_idx, 1]) == 1:  # zone 1 == my-hand
                    cr = int(cards_arr[ci_idx, 0])
                    if 0 <= cr < len(card_names):
                        hand_cards.append(card_names[cr])
            keep_flag = "keep" if len(opts_arr[oi]) > 5 and float(opts_arr[oi, 5]) > 0.5 else f"mull-{oi}"
            label = f"mulligan:{keep_flag}"
            key = ("mulligan", label)
            if key not in seen_keys:
                seen_keys.add(key)
                results.append((oi, label, "mulligan"))

        elif include_early_defensive and turn <= 4 and has_counter and num_counters >= 2:
            if otype not in (OPTION_TYPE_COUNTER, OPTION_TYPE_PASS):
                continue
            if prob >= max_prob_defensive:
                continue
            if otype == OPTION_TYPE_PASS:
                label = "counter:pass"
            else:
                ptr1 = int(opts_arr[oi, 2])
                if not (0 <= ptr1 < cards_arr.shape[0]):
                    continue
                c_row = int(cards_arr[ptr1, 0])
                if not (0 <= c_row < len(card_names)):
                    continue
                label = f"counter:{card_names[c_row]}"
            key = ("counter", label)
            if key not in seen_keys:
                seen_keys.add(key)
                results.append((oi, label, "counter"))

    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Discover dormant high-value actions via two-stage paired-seed rollouts")
    parser.add_argument("--base", required=True, help="base checkpoint directory")
    parser.add_argument("--out", required=True, help="output directory for awr-corpus.npz, discovered-starts.jsonl, summary.json")
    parser.add_argument("--pilot-leader", default=None, help="single mover Leader filter")
    parser.add_argument("--pilot-leaders", nargs="*", default=None, help="multiple mover Leaders to probe")
    parser.add_argument("--pilot-decks-file", default=None, help="optional text file of pilot deck IDs (overrides meta-leader-lists for --pilot-leader)")
    parser.add_argument("--opponent-leader", default=None, help="single opponent Leader filter")
    parser.add_argument("--opponent-leaders", nargs="*", default=None, help="multiple opponent Leaders to probe")
    parser.add_argument("--adapters", default=None, help="JSON mapping Leader code -> adapter checkpoint path")
    parser.add_argument("--starts", nargs="*", default=["data/ranked-harvest-all/midgame-starts.jsonl"],
                        help="input TableSnapshot JSONL paths")
    parser.add_argument("--fresh-games", type=int, default=0,
                        help="fresh Turn 1..max_turn opening games per (pilot, opponent) pair to capture early turns")
    parser.add_argument("--max-variants", type=int, default=4,
                        help="curated lists per Leader from meta-leader-lists.json used in --fresh-games")
    parser.add_argument("--include-early-defensive", action="store_true",
                        help="also probe Turn 1 mulligans and Turn 1-4 multi-option counter choices in fresh games")
    parser.add_argument("--include-activate-main", action="store_true",
                        help="also probe dormant [Activate: Main] options with prob < --max-prob")
    parser.add_argument("--target-cards", nargs="*", default=None,
                        help="optional allowlist of card numbers to restrict play-card and activate-main probes")
    parser.add_argument("--max-prob-defensive", type=float, default=0.12,
                        help="probability ceiling for dormant early mulligan/counter options")
    parser.add_argument("--max-prefix", type=int, default=14,
                        help="max decision prefix length for non-snapshot early defensive probes")
    parser.add_argument("--min-turn", type=int, default=0, help="only probe turns >= this")
    parser.add_argument("--max-turn", type=int, default=8, help="only probe turns <= this")
    parser.add_argument("--require-payoff", action="store_true",
                        help="for play-card probes, require nonzero engine playPayoff vector")
    parser.add_argument("--forbid-payoff", action="store_true",
                        help="for play-card probes, require all-zero engine playPayoff vector (contrastive off-condition anchors)")
    parser.add_argument("--max-prob", type=float, default=0.025, help="play-card probability ceiling to consider dormant")
    parser.add_argument("--max-probes", type=int, default=320, help="max total (state, dormant_action) pairs to evaluate")
    parser.add_argument("--max-probes-per-leader", type=int, default=120, help="cap probes per mover Leader")
    parser.add_argument("--screen-rollouts", type=int, default=6, help="Stage-1 paired rollouts per probe (0 disables stage 1)")
    parser.add_argument("--screen-min-lift", type=float, default=0.08, help="Stage-1 lift threshold to advance to Stage 2")
    parser.add_argument("--rollouts", type=int, default=24, help="total paired-seed rollouts for Stage-2 confirmation")
    parser.add_argument("--min-lift", type=float, default=0.125, help="minimum confirmed mean(win_alt - win_greedy) to keep")
    parser.add_argument("--min-z", type=float, default=1.15, help="minimum paired z-score across confirmed rollouts")
    parser.add_argument("--keep-negatives", action="store_true",
                        help="also screen and keep confirmed negative-lift contrastive rows (awr_weight < 0)")
    parser.add_argument("--neg-min-drop", type=float, default=0.125,
                        help="minimum equity drop mean(win_greedy - win_alt) to keep a negative contrastive row")
    parser.add_argument("--save-pre-starts", action="store_true",
                        help="also save pre-decision snapshots to discovered-starts.jsonl for on-policy PPO practice")
    parser.add_argument("--workers", type=int, default=8, help="VectorEnv bridge worker count")
    parser.add_argument("--concurrent", type=int, default=192, help="concurrent rollout slots in flight")
    parser.add_argument("--chunk", type=int, default=128, help="scoring batch chunk size")
    parser.add_argument("--seed", default="discover-v2")
    parser.add_argument("--cpu", action="store_true", help="force MLX CPU device (safe alongside active GPU training)")
    args = parser.parse_args()

    os.environ["SYS1_RENDERS"] = "none"
    os.environ["SYS1_COMPACT"] = "1"
    cards_path = ML / "data" / "cards.json"
    os.environ["SYS1_CARDS"] = str(cards_path)
    os.environ["SYS1_SNAPSHOTS"] = "1"

    import mlx.core as mx

    if args.cpu:
        mx.set_default_device(mx.cpu)
    else:
        mx.set_cache_limit(8 << 30)

    from .compact import COMPACT_VERSION, CompactCorpus, CompactPolicy, merge_lora
    from .env import VectorEnv

    def load_policy(ckpt: Path) -> CompactPolicy:
        pol = CompactPolicy(ckpt)
        if pol.config.get("lora"):
            merge_lora(pol.model)
            mx.eval(pol.model.parameters())
            pol.refresh()
        if args.cpu:
            pol._forward = lambda b: pol.model(b)
        return pol

    base_path = Path(args.base)
    if not base_path.is_absolute():
        base_path = (ML / base_path).resolve()
    starts_paths = [(Path(p) if Path(p).is_absolute() else (ML / p).resolve()) for p in (args.starts or [])]
    out_dir = Path(args.out)
    if not out_dir.is_absolute():
        out_dir = (ML / out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    pilot_set: set[str] = set()
    if args.pilot_leader:
        pilot_set.add(args.pilot_leader)
    if args.pilot_leaders:
        pilot_set.update(args.pilot_leaders)
    opp_set: set[str] = set()
    if args.opponent_leader:
        opp_set.add(args.opponent_leader)
    if args.opponent_leaders:
        opp_set.update(args.opponent_leaders)
    target_cards_set = set(args.target_cards) if args.target_cards else None
    probe_fresh_prefix = args.include_early_defensive or args.include_activate_main or bool(target_cards_set)

    card_names = load_card_names(cards_path)
    candidates_raw = load_snapshots(
        starts_paths,
        pilot_set or None,
        opp_set or None,
        args.max_turn,
    )
    print(f"loaded {len(candidates_raw)} deduplicated snapshots from {len(starts_paths)} file(s)", flush=True)

    policies: dict[str, CompactPolicy] = {"base": load_policy(base_path)}
    if args.adapters:
        adapters_path = Path(args.adapters)
        if not adapters_path.is_absolute():
            adapters_path = (ML / adapters_path).resolve()
        adapter_map = json.loads(adapters_path.read_text())
        if "adapters" in adapter_map and isinstance(adapter_map["adapters"], dict):
            adapter_map = adapter_map["adapters"]
        for ldr, ckpt_raw in sorted(adapter_map.items()):
            ckpt = Path(ckpt_raw) if isinstance(ckpt_raw, str) else Path(ckpt_raw["checkpoint"])
            if not ckpt.is_absolute():
                ckpt = (ML / ckpt).resolve()
            if ckpt.exists():
                policies[ldr] = load_policy(ckpt)
    print(f"loaded {len(policies)} policies ({'cpu' if args.cpu else 'gpu'})", flush=True)

    rng = np.random.default_rng(abs(hash(args.seed)) % (2**32))
    rng.shuffle(candidates_raw)
    env = VectorEnv(args.workers, tokens=False)
    t0 = time.perf_counter()
    probes: list[dict] = []
    probes_by_ldr: dict[str, int] = collections.Counter()

    def can_add_probe(ldr: str) -> bool:
        return len(probes) < args.max_probes and probes_by_ldr[ldr] < args.max_probes_per_leader

    try:
        # Stage 0 (optional): play fresh Turn 1..max_turn openings across curated variants.
        fresh_snapshots: list[tuple[str, str, dict]] = []
        seen_fresh_fp: set[str] = set()
        if args.fresh_games > 0:
            leader_decks = resolve_leader_decks(ML, args.max_variants)
            if args.pilot_decks_file and args.pilot_leader:
                pd_path = Path(args.pilot_decks_file)
                if not pd_path.is_absolute():
                    pd_path = (ML / pd_path).resolve()
                custom_lists = [ln.strip() for ln in pd_path.read_text().splitlines() if ln.strip() and not ln.strip().startswith("#")]
                if custom_lists:
                    leader_decks[args.pilot_leader] = custom_lists
            pilots = sorted(pilot_set) if pilot_set else sorted(leader_decks)
            opps = sorted(opp_set) if opp_set else sorted(leader_decks)[:12]
            fresh_specs: list[dict] = []
            for p_ldr in pilots:
                p_lists = leader_decks.get(p_ldr, [])
                if not p_lists:
                    continue
                for o_ldr in opps:
                    o_lists = leader_decks.get(o_ldr, [])
                    if not o_lists:
                        continue
                    for g_i in range(args.fresh_games):
                        pd = p_lists[g_i % len(p_lists)]
                        od = o_lists[(g_i // max(len(p_lists), 1)) % len(o_lists)]
                        p1_d, p2_d = (pd, od) if (g_i % 2 == 0) else (od, pd)
                        p1_l, p2_l = (p_ldr, o_ldr) if (g_i % 2 == 0) else (o_ldr, p_ldr)
                        idx = len(fresh_specs)
                        fresh_specs.append({
                            "p1": p1_d,
                            "p2": p2_d,
                            "p1_l": p1_l,
                            "p2_l": p2_l,
                            "seed": f"{args.seed}-fresh-{p_ldr}-{o_ldr}-{g_i}",
                        })
            rng.shuffle(fresh_specs)
            print(f"playing {len(fresh_specs)} fresh openings up to turn {args.max_turn}...", flush=True)
            f_conc = min(args.concurrent, max(len(fresh_specs), 1))
            f_cursor = 0
            f_active: dict[int, dict] = {}
            f_open: dict[int, dict] = {}

            def enqueue_fresh(slots: list[int]) -> list[dict]:
                nonlocal f_cursor
                batch_specs = []
                for sl in slots:
                    if f_cursor >= len(fresh_specs):
                        break
                    sp = fresh_specs[f_cursor]
                    f_cursor += 1
                    f_active[sl] = {**sp, "prefix": [], "last_turn_snapshot": None}
                    batch_specs.append(make_prefix_spec(sl, sp["p1"], sp["p2"], sp["seed"]))
                return batch_specs

            if fresh_specs:
                for r in env.reset(enqueue_fresh(list(range(f_conc)))):
                    if not r.get("done"):
                        f_open[int(r["id"])] = r
                    else:
                        f_active.pop(int(r["id"]), None)

            while f_open:
                by_pol_f: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                retire_slots: list[int] = []
                for sl, r in list(f_open.items()):
                    st = f_active[sl]
                    turn = int(r.get("turn", 0))
                    if turn > args.max_turn:
                        retire_slots.append(sl)
                        continue
                    seat = r["seat"]
                    my_l = st["p1_l"] if seat == "p1" else st["p2_l"]
                    op_l = st["p2_l"] if seat == "p1" else st["p1_l"]
                    snap = r.get("snapshot")
                    if isinstance(snap, dict) and "players" in snap:
                        st["last_turn_snapshot"] = snap
                        if (not pilot_set or my_l in pilot_set) and (not opp_set or op_l in opp_set):
                            fp = snapshot_fingerprint(snap)
                            if fp not in seen_fresh_fp:
                                seen_fresh_fp.add(fp)
                                fresh_snapshots.append((my_l, op_l, snap))
                    key = my_l if my_l in policies else "base"
                    by_pol_f[key].append((sl, r))

                for sl in retire_slots:
                    f_open.pop(sl, None)
                    f_active.pop(sl, None)

                f_actions: dict[int, int] = {}
                for key, items in by_pol_f.items():
                    probs_list, vals = policies[key].score([r for _, r in items], chunk=args.chunk)
                    for (sl, r), probs, val in zip(items, probs_list, vals):
                        st = f_active[sl]
                        seat = r["seat"]
                        my_l = st["p1_l"] if seat == "p1" else st["p2_l"]
                        op_l = st["p2_l"] if seat == "p1" else st["p1_l"]
                        turn = int(r.get("turn", 0))
                        # Check non-snapshot early defensive/mid-turn combo probes via deterministic prefix.
                        if (
                            probe_fresh_prefix
                            and turn >= args.min_turn
                            and len(st["prefix"]) <= args.max_prefix
                            and (not pilot_set or my_l in pilot_set)
                            and (not opp_set or op_l in opp_set)
                            and can_add_probe(my_l)
                        ):
                            cands = extract_dormant_candidates(
                                r["compact"],
                                probs,
                                card_names,
                                max_prob=args.max_prob if (r.get("snapshot") is None or args.include_activate_main or target_cards_set) else 0.0,
                                include_early_defensive=args.include_early_defensive,
                                max_prob_defensive=args.max_prob_defensive,
                                turn=turn,
                                include_activate_main=args.include_activate_main,
                                target_cards=target_cards_set,
                                require_payoff=args.require_payoff,
                                forbid_payoff=args.forbid_payoff,
                            )
                            p_arr = np.asarray(probs, dtype=np.float64)
                            g_idx = int(np.argmax(p_arr))
                            for alt_idx, label, kind_tag in cands:
                                if not can_add_probe(my_l):
                                    break
                                probes_by_ldr[my_l] += 1
                                probes.append({
                                    "probe_id": len(probes),
                                    "leader": my_l,
                                    "opp_leader": op_l,
                                    "seat": seat,
                                    "turn": turn,
                                    "card_number": label,
                                    "kind": kind_tag,
                                    "alt_idx": alt_idx,
                                    "greedy_idx": g_idx,
                                    "alt_prob": float(p_arr[alt_idx]),
                                    "greedy_prob": float(p_arr[g_idx]),
                                    "v_init": float(val),
                                    "compact": r["compact"],
                                    "snapshot": r.get("snapshot") if isinstance(r.get("snapshot"), dict) and "players" in r.get("snapshot") else st.get("last_turn_snapshot"),
                                    "prefix_spec": {
                                        "p1": st["p1"],
                                        "p2": st["p2"],
                                        "seed": st["seed"],
                                        "prefix": list(st["prefix"]),
                                    },
                                })
                        act_idx = sample_with_u(probs, float(rng.random()))
                        st["prefix"].append(act_idx)
                        f_actions[sl] = act_idx

                freed = list(retire_slots)
                if f_actions:
                    replies = env.step(f_actions)
                    f_open.clear()
                    for r in replies:
                        sl = int(r["id"])
                        if r.get("done") or int(r.get("turn", 0)) > args.max_turn:
                            f_active.pop(sl, None)
                            freed.append(sl)
                        else:
                            f_open[sl] = r
                if freed and f_cursor < len(fresh_specs):
                    for r in env.reset(enqueue_fresh(freed)):
                        sl = int(r["id"])
                        if r.get("done"):
                            f_active.pop(sl, None)
                        else:
                            f_open[sl] = r

            print(
                f"harvested {len(fresh_snapshots)} fresh Turn 1..{args.max_turn} snapshots "
                f"and {len(probes)} prefix probes in {time.perf_counter() - t0:.1f}s",
                flush=True,
            )

        # Interleave fresh early-turn snapshots ahead of midgame snapshots so Turns 1-4 are prioritized.
        rng.shuffle(fresh_snapshots)
        all_snapshots = fresh_snapshots + candidates_raw

        # Stage 1: scan snapshots for dormant legal play-card options.
        scan_batch_size = min(args.concurrent, max(args.workers * 8, 16))
        for start in range(0, len(all_snapshots), scan_batch_size):
            if len(probes) >= args.max_probes:
                break
            chunk = [row for row in all_snapshots[start : start + scan_batch_size] if can_add_probe(row[0])]
            if not chunk:
                continue
            specs = [make_snapshot_spec(i, snap, f"{args.seed}-scan-{start + i}") for i, (_, _, snap) in enumerate(chunk)]
            replies = env.reset(specs)
            by_pol: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
            for r in replies:
                if r.get("done") or not r.get("compact"):
                    continue
                idx = int(r["id"])
                my_ldr, _, _ = chunk[idx]
                key = my_ldr if my_ldr in policies else "base"
                by_pol[key].append((idx, r))

            for key, items in by_pol.items():
                probs_list, vals = policies[key].score([r for _, r in items], chunk=args.chunk)
                for (idx, r), probs, val in zip(items, probs_list, vals):
                    my_ldr, opp_ldr, snap = chunk[idx]
                    turn = int(r.get("turn", snap.get("turn", 0)))
                    if turn < args.min_turn:
                        continue
                    if not can_add_probe(my_ldr):
                        continue
                    cands = extract_dormant_candidates(
                        r["compact"],
                        probs,
                        card_names,
                        max_prob=args.max_prob,
                        include_early_defensive=False,
                        max_prob_defensive=0.0,
                        turn=turn,
                        include_activate_main=args.include_activate_main,
                        target_cards=target_cards_set,
                        require_payoff=args.require_payoff,
                        forbid_payoff=args.forbid_payoff,
                    )
                    p_arr = np.asarray(probs, dtype=np.float64)
                    greedy_idx = int(np.argmax(p_arr))
                    for alt_idx, label, kind_tag in cands:
                        if not can_add_probe(my_ldr):
                            break
                        probes_by_ldr[my_ldr] += 1
                        probes.append({
                            "probe_id": len(probes),
                            "leader": my_ldr,
                            "opp_leader": opp_ldr,
                            "seat": r["seat"],
                            "turn": int(r.get("turn", snap.get("turn", 0))),
                            "card_number": label,
                            "kind": kind_tag,
                            "alt_idx": alt_idx,
                            "greedy_idx": greedy_idx,
                            "alt_prob": float(p_arr[alt_idx]),
                            "greedy_prob": float(p_arr[greedy_idx]),
                            "v_init": float(val),
                            "compact": r["compact"],
                            "snapshot": snap,
                            "prefix_spec": None,
                        })

        print(f"found {len(probes)} total dormant probes across {dict(probes_by_ldr)} in {time.perf_counter() - t0:.1f}s", flush=True)

        outcomes: dict[tuple[int, int, str], float] = {}
        post_snaps: dict[int, dict] = {}
        post_compacts: dict[int, dict] = {}

        def run_rollout_stage(probe_ids: list[int], r_start: int, r_end: int, stage_label: str) -> None:
            jobs: list[dict] = []
            for pid in probe_ids:
                pr = probes[pid]
                for k in range(r_start, r_end):
                    shared_seed = f"{args.seed}-p{pid}-r{k}"
                    jobs.append({"probe_id": pid, "rollout": k, "branch": "alt", "first_action": pr["alt_idx"], "seed": shared_seed})
                    jobs.append({"probe_id": pid, "rollout": k, "branch": "greedy", "first_action": pr["greedy_idx"], "seed": shared_seed})
            if not jobs:
                return
            concurrent = min(args.concurrent, len(jobs))
            cursor = 0
            active: dict[int, dict] = {}
            open_replies: dict[int, dict] = {}

            def enqueue_slots(slots: list[int]) -> list[dict]:
                nonlocal cursor
                to_reset: list[dict] = []
                for slot in slots:
                    if cursor >= len(jobs):
                        break
                    job = jobs[cursor]
                    cursor += 1
                    pr = probes[job["probe_id"]]
                    job["prefix_pos"] = 0
                    job["forced"] = False
                    job["just_forced"] = False
                    job["captured_snap"] = False
                    job["post_step"] = 0
                    active[slot] = job
                    if pr["snapshot"] is not None and not pr["prefix_spec"]:
                        to_reset.append(make_snapshot_spec(slot, pr["snapshot"], job["seed"]))
                    elif pr["prefix_spec"] is not None:
                        ps = pr["prefix_spec"]
                        to_reset.append(make_prefix_spec(slot, ps["p1"], ps["p2"], ps["seed"]))
                    else:
                        to_reset.append(make_snapshot_spec(slot, pr["snapshot"], job["seed"]))
                return to_reset

            for r in env.reset(enqueue_slots(list(range(concurrent)))):
                if r.get("done"):
                    active.pop(int(r["id"]), None)
                else:
                    open_replies[int(r["id"])] = r

            finished_jobs = 0
            last_report = 0
            while open_replies:
                actions: dict[int, int] = {}
                by_pol_step: dict[str, list[tuple[int, dict]]] = collections.defaultdict(list)
                for slot, r in open_replies.items():
                    job = active[slot]
                    pr = probes[job["probe_id"]]
                    ps = pr["prefix_spec"]
                    prefix = ps["prefix"] if ps is not None else ()
                    if job["prefix_pos"] < len(prefix):
                        actions[slot] = int(prefix[job["prefix_pos"]])
                        job["prefix_pos"] += 1
                    elif not job["forced"]:
                        job["forced"] = True
                        job["just_forced"] = True
                        actions[slot] = int(job["first_action"])
                    else:
                        if job["just_forced"]:
                            job["just_forced"] = False
                            if (
                                job["branch"] == "alt"
                                and pr["probe_id"] not in post_compacts
                                and r.get("seat") == pr["seat"]
                                and r.get("compact") is not None
                            ):
                                post_compacts[pr["probe_id"]] = r["compact"]
                        if job["branch"] == "alt" and not job["captured_snap"] and r.get("snapshot") is not None:
                            job["captured_snap"] = True
                            post_snaps.setdefault(pr["probe_id"], r["snapshot"])
                        seat = r["seat"]
                        ldr = pr["leader"] if seat == pr["seat"] else pr["opp_leader"]
                        key = ldr if ldr in policies else "base"
                        by_pol_step[key].append((slot, r))

                for key, items in by_pol_step.items():
                    probs_list, _ = policies[key].score([r for _, r in items], chunk=args.chunk)
                    for (slot, _), probs in zip(items, probs_list):
                        job = active[slot]
                        u = step_uniform(args.seed, job["probe_id"], job["rollout"], job["post_step"])
                        job["post_step"] += 1
                        actions[slot] = sample_with_u(probs, u)

                replies = env.step(actions)
                open_replies.clear()
                freed_slots: list[int] = []
                for r in replies:
                    slot = int(r["id"])
                    if not r.get("done"):
                        open_replies[slot] = r
                        continue
                    job = active.pop(slot)
                    pr = probes[job["probe_id"]]
                    winner = r.get("winner")
                    win = 1.0 if winner == pr["seat"] else (0.0 if winner in ("p1", "p2") else 0.5)
                    outcomes[(job["probe_id"], job["rollout"], job["branch"])] = win
                    finished_jobs += 1
                    freed_slots.append(slot)

                if freed_slots and cursor < len(jobs):
                    for r in env.reset(enqueue_slots(freed_slots)):
                        if r.get("done"):
                            active.pop(int(r["id"]), None)
                        else:
                            open_replies[int(r["id"])] = r

                report_every = max(16, len(jobs) // 5)
                if finished_jobs - last_report >= report_every or not open_replies:
                    last_report = finished_jobs
                    print(f"  [{stage_label}] rollouts {finished_jobs}/{len(jobs)} ({time.perf_counter() - t0:.1f}s)", flush=True)

        all_pids = [pr["probe_id"] for pr in probes]
        screen_n = min(args.screen_rollouts, args.rollouts) if args.screen_rollouts > 0 else args.rollouts
        run_rollout_stage(all_pids, 0, screen_n, f"stage-1 ({screen_n} pairs)")

        if screen_n < args.rollouts:
            survivors: list[int] = []
            for pid in all_pids:
                diffs = [
                    outcomes[(pid, k, "alt")] - outcomes[(pid, k, "greedy")]
                    for k in range(screen_n)
                    if (pid, k, "alt") in outcomes and (pid, k, "greedy") in outcomes
                ]
                if diffs:
                    m_diff = float(np.mean(diffs))
                    if m_diff >= args.screen_min_lift or (args.keep_negatives and m_diff <= -args.screen_min_lift):
                        survivors.append(pid)
            print(
                f"stage-1 screened {len(all_pids)} -> {len(survivors)} probes with |lift| >= {args.screen_min_lift:.3f}",
                flush=True,
            )
            run_rollout_stage(survivors, screen_n, args.rollouts, f"stage-2 ({args.rollouts} pairs)")
        else:
            survivors = all_pids
    finally:
        env.close()

    # Stage 3: aggregate paired lifts + z-scores and write Bellman-calibrated AWR corpus + starts.
    kept_records: list[dict] = []
    kept_chosen: list[int] = []
    kept_weight: list[float] = []
    kept_q: list[float] = []
    kept_value_only: list[int] = []
    kept_leaders: list[str] = []
    kept_opponents: list[str] = []
    kept_cards: list[str] = []
    discovered_starts: list[dict] = []
    grouped: dict[tuple[str, str, str], dict] = collections.defaultdict(
        lambda: {"probed": 0, "screened": 0, "kept": 0, "kept_neg": 0, "lifts": [], "q_alts": []}
    )
    survivor_set = set(survivors)

    for pr in probes:
        pid = pr["probe_id"]
        n_eval = args.rollouts if pid in survivor_set else screen_n
        alt_wins = []
        grd_wins = []
        for k in range(n_eval):
            a = outcomes.get((pid, k, "alt"))
            g = outcomes.get((pid, k, "greedy"))
            if a is not None and g is not None:
                alt_wins.append(a)
                grd_wins.append(g)
        if not alt_wins:
            continue
        diffs = np.asarray(alt_wins, dtype=np.float64) - np.asarray(grd_wins, dtype=np.float64)
        mean_alt = float(np.mean(alt_wins))
        mean_grd = float(np.mean(grd_wins))
        lift = float(np.mean(diffs))
        se = float(diffs.std(ddof=1) / math.sqrt(len(diffs))) if len(diffs) > 1 else 0.0
        z = (lift / se) if se > 1e-6 else (99.0 if lift > 0 else (-99.0 if lift < 0 else 0.0))
        q_alt = 2.0 * mean_alt - 1.0
        q_grd = 2.0 * mean_grd - 1.0
        gkey = (pr["leader"], pr["opp_leader"], pr["card_number"])
        grouped[gkey]["probed"] += 1
        if pid in survivor_set:
            grouped[gkey]["screened"] += 1
        grouped[gkey]["lifts"].append(lift)
        grouped[gkey]["q_alts"].append(q_alt)

        confirmed_ok = (
            pid in survivor_set
            and lift >= args.min_lift
            and (len(diffs) < 8 or z >= args.min_z)
        )
        confirmed_neg = (
            args.keep_negatives
            and pid in survivor_set
            and lift <= -args.neg_min_drop
            and (len(diffs) < 8 or z <= -args.min_z)
        )
        if confirmed_ok:
            grouped[gkey]["kept"] += 1
            # Pre-action row: policy NLL active + midpoint Q target so V(s_post) - V(s_pre) = +lift > 0.
            kept_records.append({"compact": pr["compact"]})
            kept_chosen.append(int(pr["alt_idx"]))
            kept_weight.append(float(lift))
            kept_q.append(float(0.5 * (q_grd + q_alt)))
            kept_value_only.append(0)
            kept_leaders.append(pr["leader"])
            kept_opponents.append(pr["opp_leader"])
            kept_cards.append(pr["card_number"])

            # Post-action row: value-only calibration right after `alt_idx` lands on board.
            p_comp = post_compacts.get(pid)
            if p_comp is not None:
                kept_records.append({"compact": p_comp})
                kept_chosen.append(0)
                kept_weight.append(0.0)
                kept_q.append(float(q_alt))
                kept_value_only.append(1)
                kept_leaders.append(pr["leader"])
                kept_opponents.append(pr["opp_leader"])
                kept_cards.append(f"post:{pr['card_number']}")

            if args.save_pre_starts and pr["snapshot"] is not None:
                pre_s = pr["snapshot"]
                discovered_starts.append({
                    "snapshot": pre_s,
                    "matchId": f"{args.seed}-pre-p{pid}",
                    "runDir": "awr-discovery-pre",
                    "file": f"{args.seed}-pre-p{pid}.json",
                    "turn": int(pre_s.get("turn", pr["turn"])),
                    "endTurn": int(pre_s.get("turn", pr["turn"])) + 4,
                    "turnsToEnd": 4,
                    "p1Leader": pre_s["players"]["p1"]["leader"]["cardNumber"],
                    "p2Leader": pre_s["players"]["p2"]["leader"]["cardNumber"],
                    "valueDrop": round(lift, 4),
                    "valueSwing": round(lift, 4),
                    "oversampled": True,
                })

            post_snap = post_snaps.get(pid)
            if post_snap is not None:
                discovered_starts.append({
                    "snapshot": post_snap,
                    "matchId": f"{args.seed}-p{pid}",
                    "runDir": "awr-discovery",
                    "file": f"{args.seed}-p{pid}.json",
                    "turn": int(post_snap.get("turn", pr["turn"])),
                    "endTurn": int(post_snap.get("turn", pr["turn"])) + 4,
                    "turnsToEnd": 4,
                    "p1Leader": post_snap["players"]["p1"]["leader"]["cardNumber"],
                    "p2Leader": post_snap["players"]["p2"]["leader"]["cardNumber"],
                    "valueDrop": round(lift, 4),
                    "valueSwing": round(lift, 4),
                    "oversampled": True,
                })
        elif confirmed_neg:
            grouped[gkey]["kept_neg"] += 1
            kept_records.append({"compact": pr["compact"]})
            kept_chosen.append(int(pr["alt_idx"]))
            kept_weight.append(float(lift))
            kept_q.append(float(q_grd))
            kept_value_only.append(0)
            kept_leaders.append(pr["leader"])
            kept_opponents.append(pr["opp_leader"])
            kept_cards.append(f"neg:{pr['card_number']}")
            if args.save_pre_starts and pr["snapshot"] is not None:
                pre_s = pr["snapshot"]
                discovered_starts.append({
                    "snapshot": pre_s,
                    "matchId": f"{args.seed}-neg-p{pid}",
                    "runDir": "awr-discovery-neg",
                    "file": f"{args.seed}-neg-p{pid}.json",
                    "turn": int(pre_s.get("turn", pr["turn"])),
                    "endTurn": int(pre_s.get("turn", pr["turn"])) + 4,
                    "turnsToEnd": 4,
                    "p1Leader": pre_s["players"]["p1"]["leader"]["cardNumber"],
                    "p2Leader": pre_s["players"]["p2"]["leader"]["cardNumber"],
                    "valueDrop": round(lift, 4),
                    "valueSwing": round(abs(lift), 4),
                    "oversampled": True,
                })

    if kept_records:
        corpus = CompactCorpus.from_records(kept_records)
        np.savez(
            out_dir / "awr-corpus.npz",
            version=np.array(COMPACT_VERSION),
            **{f: getattr(corpus, f) for f in corpus.__dataclass_fields__},
            chosen=np.asarray(kept_chosen, dtype=np.int32),
            awr_weight=np.asarray(kept_weight, dtype=np.float32),
            awr_q=np.asarray(kept_q, dtype=np.float32),
            awr_value_only=np.asarray(kept_value_only, dtype=np.int32),
            leaders=np.asarray(kept_leaders),
            opponents=np.asarray(kept_opponents),
            cards=np.asarray(kept_cards),
        )
    else:
        np.savez(
            out_dir / "awr-corpus.npz",
            version=np.array(COMPACT_VERSION),
            chosen=np.zeros(0, dtype=np.int32),
            awr_weight=np.zeros(0, dtype=np.float32),
            awr_q=np.zeros(0, dtype=np.float32),
            awr_value_only=np.zeros(0, dtype=np.int32),
            leaders=np.zeros(0, dtype="<U16"),
            opponents=np.zeros(0, dtype="<U16"),
            cards=np.zeros(0, dtype="<U24"),
        )

    starts_out = out_dir / "discovered-starts.jsonl"
    starts_out.write_text("".join(json.dumps(r) + "\n" for r in discovered_starts))

    summary_rows = []
    for (ldr, opp, card), st in sorted(grouped.items(), key=lambda kv: (-kv[1]["kept"], -float(np.mean(kv[1]["lifts"])))):
        summary_rows.append({
            "leader": ldr,
            "opponent": opp,
            "card": card,
            "probed": st["probed"],
            "screened": st["screened"],
            "kept": st["kept"],
            "kept_neg": st["kept_neg"],
            "mean_lift": round(float(np.mean(st["lifts"])), 4),
            "mean_q_alt": round(float(np.mean(st["q_alts"])), 4),
        })
    n_pos_kept = sum(1 for v, w in zip(kept_value_only, kept_weight) if v == 0 and w > 0)
    n_neg_kept = sum(1 for v, w in zip(kept_value_only, kept_weight) if v == 0 and w < 0)
    n_policy_kept = n_pos_kept + n_neg_kept
    n_post_kept = sum(1 for v in kept_value_only if v == 1)
    summary = {
        "base": str(base_path),
        "probes": len(probes),
        "screened": len(survivors),
        "kept_actions": n_policy_kept,
        "kept_pos_actions": n_pos_kept,
        "kept_neg_actions": n_neg_kept,
        "kept_post_value_rows": n_post_kept,
        "kept_total_rows": len(kept_records),
        "discovered_starts": len(discovered_starts),
        "min_lift": args.min_lift,
        "min_z": args.min_z,
        "screen_rollouts": screen_n,
        "rollouts": args.rollouts,
        "groups": summary_rows,
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(
        f"discovered {n_policy_kept}/{len(probes)} confirmed actions "
        f"(+{n_post_kept} post-action critic rows, {len(discovered_starts)} post-action starts) -> {out_dir}",
        flush=True,
    )
    for row in summary_rows[:25]:
        if row["kept"] > 0 or row["probed"] >= 3:
            print(
                f"  {row['leader']} vs {row['opponent']} | {row['card']}: "
                f"probed={row['probed']} scr={row['screened']} kept={row['kept']} "
                f"mean_lift={row['mean_lift']:+.3f} q={row['mean_q_alt']:+.3f}",
                flush=True,
            )


if __name__ == "__main__":
    main()
