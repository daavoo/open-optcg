"""Which build of each Leader plays best in the meta, as a checkpoint pilots it.

    .venv/bin/python -m sys1.best_variants checkpoints/<run>/final \\
        --meta-weights oplay-meta-stats.json --top 20 \\
        --screen-games 2 --finalists 3 --games 12 \\
        --write-defaults ../packages/decks/src/leaders/defaults.json \\
        --out data/best-variants.json --report data/best-variants.md

Every Leader with variants plays its current default (`<LEADER>#<defaultIdx>`)
and each variant against the same opponent field, with the checkpoint on both
seats of every game, so what differs between builds is the 50 cards and nothing
else.

Each (build, opponent) pairing plays `--games` games (`--games / 2` seeds,
each played with the build on p1 and then on p2). Seeds depend on the opponent
and repetition rather than the build, so every build of a Leader plays the exact
same games and a variant's difference from the default cancels shared draw/matchup
variance (`weighted_paired_difference`).

With `--screen-games > 0`, evaluation runs in two stages to control selection
bias: Stage 1 screens all builds on `--seed` for `--screen-games` per pairing,
and Stage 2 confirms only the default plus the top `--finalists` non-default
variants per Leader on a fresh `--confirm-seed` for `--games` per pairing. Final
rankings, `clear` decisions, and `--write-defaults` come exclusively from Stage 2.

With `--meta-weights`, opponent matchups are weighted by each Leader's OPlayTCG
`playRate` and `--top N` selects the top N meta Leaders present in the engine
catalog. Leaders in the field with no variants still serve as opponents.

SIGTERM or Ctrl-C stops the run at the next step and writes what has finished,
marked `partial`; `--write-defaults` never mutates `defaults.json` on a partial
run.
"""

from __future__ import annotations

import argparse
import json
import signal
import time
from pathlib import Path

import numpy as np

from .compact import CompactPolicy
from .env import VectorEnv
from .evaluate import (
    catalog,
    deck_leaders,
    deck_variants,
    play,
    read_deck_list,
    selectable_decks,
)

REPO = Path(__file__).resolve().parents[2]
LEADERS_DIR = REPO / "packages" / "decks" / "src" / "leaders"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("checkpoint", nargs="?", help="the model that pilots both seats of every game")
    parser.add_argument("--games", type=int, default=20,
                        help="Stage-2 (or single-stage) games per (build, opponent) pairing; must be even")
    parser.add_argument("--screen-games", type=int, default=0,
                        help="when > 0 (even), screen all builds for this many games/pairing before confirming finalists")
    parser.add_argument("--finalists", type=int, default=3,
                        help="non-default variants per Leader advanced from Stage 1 to Stage 2")
    parser.add_argument("--field", help="a deck list file: the opponents (default: every selectable deck)")
    parser.add_argument("--decks", help="a deck list file: only these base decks")
    parser.add_argument("--meta-weights", help="OPlayTCG meta stats JSON for playRate weighting and --top ranking")
    parser.add_argument("--top", type=int, default=None,
                        help="limit target base decks and opponent field to top N meta Leaders (requires --meta-weights)")
    parser.add_argument("--no-mirrors", action="store_true",
                        help="exclude a Leader's own default deck from its opponent field")
    parser.add_argument("--min-se", type=float, default=2.0,
                        help="minimum paired diff / SE threshold to mark a variant clear and promote it")
    parser.add_argument("--seed", default="best-variants")
    parser.add_argument("--confirm-seed", default=None,
                        help="fresh seed for Stage 2 confirm (default: <seed>-confirm)")
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--concurrent", type=int, default=320)
    parser.add_argument("--write-defaults", help="path to defaults.json to update with promoted Leaders")
    parser.add_argument("--out", help="write the full result as JSON")
    parser.add_argument("--report", help="write the markdown summary here instead of stdout")
    return parser


def _leader_of(deck_id: str, leaders_by_deck: dict[str, str] | None = None) -> str:
    if leaders_by_deck and deck_id in leaders_by_deck:
        return leaders_by_deck[deck_id]
    return deck_id.split(" ~ ", 1)[0].split("#", 1)[0]


def _parse_leader_index(deck_id: str) -> tuple[str, int] | None:
    if "#" not in deck_id:
        return None
    leader, idx_str = deck_id.rsplit("#", 1)
    if not leader or not idx_str.isdigit():
        return None
    return leader, int(idx_str)


def _format_build_label(build: str, shipped: bool) -> str:
    if shipped:
        return "(default)"
    if " ~ " in build:
        return build.split(" ~ ", 1)[-1]
    parsed = _parse_leader_index(build)
    if parsed is not None:
        return f"#{parsed[1]}"
    return build


def load_meta_rows(meta_weights_path: Path) -> list[dict]:
    data = json.loads(Path(meta_weights_path).read_text())
    return sorted(data["leaders"], key=lambda row: -float(row.get("playRate", 0.0)))


def load_opponent_weights(
    meta_weights_path: Path | None,
    pool: list[str],
    leaders_by_deck: dict[str, str] | None = None,
) -> dict[str, float]:
    """Map each deck id in `pool` to its Leader's meta `playRate` (or 1.0 if unweighted)."""
    if meta_weights_path is None:
        return {deck: 1.0 for deck in pool}
    rows = load_meta_rows(meta_weights_path)
    by_code = {row["code"]: float(row.get("playRate", 0.0)) for row in rows}
    positive = [v for v in by_code.values() if v > 0]
    fallback = min(positive) if positive else 1.0
    weights: dict[str, float] = {}
    for deck in pool:
        leader = _leader_of(deck, leaders_by_deck)
        w = by_code.get(leader, 0.0)
        weights[deck] = w if w > 0 else fallback
    return weights


def plan(base_decks: list[str], variants: dict[str, list[str]], field: dict[str, list[str]], games: int,
         seed: str) -> list[dict]:
    """Every game, ordered so that a run cut short has played every build of
    every base deck about as often: repetition by repetition, and within one
    the builds of a Leader side by side on the same seed."""
    specs = []
    for rep in range(games // 2):
        for base in base_decks:
            for opponent in field[base]:
                game_seed = f"{seed}-{opponent}-{rep}"
                for build in [base, *variants[base]]:
                    for order in ("p1", "p2"):
                        p1, p2 = (build, opponent) if order == "p1" else (opponent, build)
                        specs.append({
                            "p1": p1, "p2": p2, "seed": game_seed, "rules": "none",
                            "seats": {"p1": "model", "p2": "model"},
                            "base": base, "build": build, "opponent": opponent, "order": order, "rep": rep,
                        })
    return specs


def outcomes_by_build(games: list[dict]) -> tuple[dict[str, dict[str, int]], int]:
    """Per build, per game "<opponent>|<rep>|<seat>": 1 if the build won.
    Truncated games are left out."""
    by_build: dict[str, dict[str, int]] = {}
    truncated = 0
    for game in games:
        spec = game["spec"]
        if game["truncated"]:
            truncated += 1
            continue
        key = f'{spec["opponent"]}|{spec["rep"]}|{spec["order"]}'
        by_build.setdefault(spec["build"], {})[key] = int(game["winner"] == spec["order"])
    return by_build, truncated


def _group_pairs_by_opponent(values_by_game: dict[str, float]) -> dict[str, list[float]]:
    pairs: dict[str, list[float]] = {}
    for key, val in values_by_game.items():
        pairs.setdefault(key.rsplit("|", 1)[0], []).append(val)
    by_opp: dict[str, list[float]] = {}
    for pair_key, vals in pairs.items():
        opponent = pair_key.split("|", 1)[0]
        by_opp.setdefault(opponent, []).append(float(np.mean(vals)))
    return by_opp


def _weighted_mean_and_se(
    by_opp: dict[str, list[float]],
    opponent_weights: dict[str, float] | None = None,
) -> tuple[float, float, int]:
    """Meta-weighted mean and SE across seat-swapped pairs grouped by opponent.

    Uses stratified variance when every present opponent has >= 2 pairs, and
    falls back to unstratified weighted-pair variance otherwise (e.g. Stage 1
    screening with 1 pair per opponent, or a partial stop).
    """
    if not by_opp:
        return 0.0, float("inf"), 0
    raw_w = {
        opp: (float(opponent_weights.get(opp, 1.0)) if opponent_weights else 1.0)
        for opp in by_opp
    }
    total_w = sum(w if w > 0 else 1.0 for w in raw_w.values())
    norm_w = {opp: (w if w > 0 else 1.0) / total_w for opp, w in raw_w.items()}
    total_pairs = sum(len(v) for v in by_opp.values())
    mean = sum(norm_w[opp] * float(np.mean(vals)) for opp, vals in by_opp.items())
    if all(len(vals) >= 2 for vals in by_opp.values()):
        var = sum(
            (norm_w[opp] ** 2) * float(np.var(vals, ddof=1)) / len(vals)
            for opp, vals in by_opp.items()
        )
        return float(mean), float(np.sqrt(max(0.0, var))), total_pairs
    if total_pairs < 2:
        return float(mean), float("inf"), total_pairs
    var = 0.0
    for opp, vals in by_opp.items():
        pair_w = norm_w[opp] / len(vals)
        for val in vals:
            var += (pair_w ** 2) * ((val - mean) ** 2)
    var *= total_pairs / (total_pairs - 1)
    return float(mean), float(np.sqrt(max(0.0, var))), total_pairs


def weighted_paired_difference(
    a: dict[str, int],
    b: dict[str, int],
    opponent_weights: dict[str, float] | None = None,
) -> tuple[float, float, int]:
    """Meta-weighted paired difference `a - b` over shared seat-swapped pairs."""
    shared = {key: float(a[key] - b[key]) for key in a.keys() & b.keys()}
    return _weighted_mean_and_se(_group_pairs_by_opponent(shared), opponent_weights)


def weighted_win_rate(
    outcomes: dict[str, int],
    opponent_weights: dict[str, float] | None = None,
) -> dict:
    """Meta-weighted win rate with a 95% interval over seat-swapped pairs."""
    float_outcomes = {key: float(val) for key, val in outcomes.items()}
    by_opp = _group_pairs_by_opponent(float_outcomes)
    rate, se, pairs = _weighted_mean_and_se(by_opp, opponent_weights)
    return {"games": len(outcomes), "pairs": pairs, "win_rate": rate, "ci95": 1.96 * se}


def per_opponent(outcomes: dict[str, int]) -> dict[str, float]:
    by: dict[str, list[int]] = {}
    for key, won in outcomes.items():
        by.setdefault(key.split("|", 1)[0], []).append(won)
    return {opponent: float(np.mean(r)) for opponent, r in sorted(by.items())}


def summarise(
    base_decks: list[str],
    variants: dict[str, list[str]],
    games: list[dict],
    shippable_bases: set[str],
    opponent_weights: dict[str, float] | None = None,
    min_se: float = 2.0,
) -> tuple[list[dict], int]:
    by_build, truncated = outcomes_by_build(games)
    decks = []
    for base in base_decks:
        shipped = by_build.get(base, {})
        builds = []
        for build in [base, *variants[base]]:
            outcomes = by_build.get(build, {})
            entry = {
                "build": build,
                "shipped": build == base,
                **weighted_win_rate(outcomes, opponent_weights),
                "per_opponent": per_opponent(outcomes),
            }
            if build == base:
                entry.update(diff=0.0, diff_se=0.0, diff_pairs=entry["pairs"])
            else:
                diff, se, n = weighted_paired_difference(outcomes, shipped, opponent_weights)
                entry.update(diff=diff, diff_se=se, diff_pairs=n)
            builds.append(entry)
        best = max(builds, key=lambda b: (b["diff"], b["shipped"]))
        shippable = base in shippable_bases
        clear = (
            shippable
            and not best["shipped"]
            and best["diff_pairs"] >= 2
            and best["diff"] > min_se * best["diff_se"]
        )
        decks.append({
            "base": base,
            "builds": sorted(builds, key=lambda b: (-b["diff"], not b["shipped"])),
            "best": best["build"],
            "shippable": shippable,
            "clear": clear,
        })
    return decks, truncated


def select_finalists(stage1_decks: list[dict], k: int) -> dict[str, list[str]]:
    """Pick the top `k` non-default variants per Leader by Stage-1 meta-weighted diff."""
    finalists: dict[str, list[str]] = {}
    for entry in stage1_decks:
        non_default = [b["build"] for b in entry["builds"] if not b["shipped"]]
        finalists[entry["base"]] = non_default[: max(0, k)]
    return finalists


def apply_defaults_update(
    defaults_path: Path,
    decks: list[dict],
    partial: bool = False,
) -> dict[str, list[int]]:
    """Update `defaults.json` with Leaders whose winning variant cleared confirm.

    Returns `{leader: [old_idx, new_idx]}` for every changed entry.
    Never modifies the file on a partial run.
    """
    if partial:
        return {}
    defaults = json.loads(defaults_path.read_text()) if defaults_path.exists() else {}
    changed: dict[str, list[int]] = {}
    for d in decks:
        if not d.get("clear"):
            continue
        parsed = _parse_leader_index(d["best"])
        if parsed is None:
            continue
        leader, new_idx = parsed
        old_idx = int(defaults.get(leader, 0))
        if old_idx != new_idx:
            defaults[leader] = new_idx
            changed[leader] = [old_idx, new_idx]
    if changed:
        defaults_path.write_text(json.dumps(defaults, indent=2, sort_keys=True) + "\n")
    return changed


def _deck_card_diff(old_id: str, new_id: str, leaders_dir: Path = LEADERS_DIR) -> str:
    old_parsed = _parse_leader_index(old_id)
    new_parsed = _parse_leader_index(new_id)
    if old_parsed is None or new_parsed is None or old_parsed[0] != new_parsed[0]:
        return ""
    leader, old_idx = old_parsed
    _, new_idx = new_parsed
    path = leaders_dir / f"{leader}.json"
    if not path.exists():
        return ""
    try:
        data = json.loads(path.read_text())
        old_cards: dict[str, int] = data["decks"][old_idx]
        new_cards: dict[str, int] = data["decks"][new_idx]
    except (KeyError, IndexError, TypeError, json.JSONDecodeError):
        return ""
    deltas: list[tuple[int, str]] = []
    for card in sorted(old_cards.keys() | new_cards.keys()):
        delta = int(new_cards.get(card, 0)) - int(old_cards.get(card, 0))
        if delta != 0:
            deltas.append((delta, card))
    if not deltas:
        return ""
    deltas.sort(key=lambda item: (-item[0], item[1]))
    shown = deltas[:10]
    text = ", ".join(f"{d:+d} {c}" for d, c in shown)
    if len(deltas) > len(shown):
        text += f" (+{len(deltas) - len(shown)} more)"
    return text


def markdown(result: dict) -> str:
    decks = result["decks"]
    clear = [d for d in decks if d["clear"]]
    held = [
        d for d in decks
        if not d["shippable"]
        and not d["builds"][0]["shipped"]
        and d["builds"][0]["diff_pairs"] >= 2
        and d["builds"][0]["diff"] > result.get("min_se", 2.0) * d["builds"][0]["diff_se"]
    ]
    weighted = "meta-weighted by playRate" if result.get("meta_weights") else "uniform opponent weight"
    if result.get("stage1"):
        s1 = result["stage1"]
        header_detail = (
            f'2-stage ({weighted}): Stage 1 screened {s1["games_played"]}/{s1["games_planned"]} games '
            f'({s1["games_per_pairing"]}/pairing, seed `{s1["seed"]}`), '
            f'Stage 2 confirmed {result["games_played"]}/{result["games_planned"]} games '
            f'({result["games_per_pairing"]}/pairing, top {result.get("finalists")} finalists, '
            f'seed `{result["seed"]}`)'
        )
    else:
        header_detail = (
            f'{result["games_played"]} of {result["games_planned"]} games '
            f'({result["games_per_pairing"]} per build and opponent, {weighted}), seed `{result["seed"]}`'
        )
    lines = [
        "# Best list per Leader",
        "",
        f'Checkpoint `{result["checkpoint"]}`, {header_detail}'
        + (", **partial: stopped early**" if result["partial"] else "") + ".",
        "",
        f"## Promote a variant: {len(clear)} of {len(decks)} Leaders (>{result.get('min_se', 2.0):.1f} SE)",
        "",
    ]
    if clear:
        lines += [
            "| Leader (default) | default WR | best variant | variant WR | paired diff ± SE | card diff |",
            "| --- | ---: | --- | ---: | ---: | --- |",
        ]
        for d in sorted(clear, key=lambda d: -d["builds"][0]["diff"]):
            best = d["builds"][0]
            shipped = next(b for b in d["builds"] if b["shipped"])
            cdiff = _deck_card_diff(d["base"], best["build"])
            lines.append(
                f'| {d["base"]} | {shipped["win_rate"]:.3f} | {_format_build_label(best["build"], False)} '
                f'| {best["win_rate"]:.3f} | {best["diff"]:+.3f} ± {best["diff_se"]:.3f} '
                f'| {cdiff or "—"} |'
            )
    else:
        lines.append(f"No variant beats its default list by more than {result.get('min_se', 2.0):.1f} SE.")
    if held:
        lines += [
            "",
            f"{len(held)} more beat their base past the threshold, but on a list the app does not offer "
            f"(`{'`, `'.join(d['base'] for d in held)}`): nothing ships from those.",
        ]
    lines += [
        "",
        "## Every Leader",
        "",
        "| Leader (default) | default ± 95% | best build | paired diff ± SE | confirmed |",
        "| --- | ---: | --- | ---: | ---: |",
    ]
    for d in decks:
        best = d["builds"][0]
        shipped = next(b for b in d["builds"] if b["shipped"])
        name = _format_build_label(best["build"], best["shipped"])
        lines.append(
            f'| {d["base"]} | {shipped["win_rate"]:.3f} ± {shipped["ci95"]:.3f} | {name} '
            f'| {best["diff"]:+.3f} ± {best["diff_se"]:.3f}{" **clear**" if d["clear"] else ""} '
            f'| {len(d["builds"])} |'
        )
    return "\n".join(lines) + "\n"


def _resolve_pool_and_bases(
    deck_ids: list[str],
    leaders_by_deck: dict[str, str],
    variants: dict[str, list[str]],
    args: argparse.Namespace,
) -> tuple[list[str], list[str], dict[str, list[str]]]:
    if args.top is not None and not args.meta_weights:
        raise SystemExit("--top requires --meta-weights")

    top_pool: list[str] | None = None
    if args.top is not None:
        by_leader = {_leader_of(d, leaders_by_deck): d for d in deck_ids}
        top_pool = []
        for row in load_meta_rows(Path(args.meta_weights)):
            if len(top_pool) >= args.top:
                break
            if row["code"] in by_leader:
                top_pool.append(by_leader[row["code"]])

    if args.decks:
        wanted = read_deck_list(Path(args.decks))
        if unknown := wanted - set(deck_ids):
            raise SystemExit(f"not selectable decks: {sorted(unknown)}")
        base_decks = [d for d in deck_ids if d in variants and d in wanted]
    elif top_pool is not None:
        base_decks = [d for d in top_pool if d in variants]
    else:
        base_decks = [d for d in deck_ids if d in variants]

    if args.field:
        pool = sorted(read_deck_list(Path(args.field)))
        if unknown := set(pool) - set(deck_ids):
            raise SystemExit(f"not selectable decks: {sorted(unknown)}")
    elif top_pool is not None:
        pool = list(top_pool)
    else:
        pool = list(deck_ids)

    field = {
        base: [d for d in pool if (not args.no_mirrors or d != base)]
        for base in base_decks
    }
    return base_decks, pool, field


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    if not args.checkpoint:
        parser.error("the following arguments are required: checkpoint")
    if args.games < 2 or args.games % 2:
        raise SystemExit("--games must be even: each seed is played from both seats")
    if args.screen_games < 0 or (args.screen_games > 0 and args.screen_games % 2):
        raise SystemExit("--screen-games must be 0 or an even positive integer")

    env = VectorEnv(args.workers)
    deck_ids, _ = catalog(env)
    leaders_by_deck = deck_leaders(env)
    variants = {base: list(v) for base, v in deck_variants(env).items() if v}
    orphans = []
    for deck in deck_ids:
        if " ~ " in deck:
            base, _, _ = deck.partition(" ~ ")
            if base in deck_ids:
                variants.setdefault(base, []).append(deck)
            else:
                orphans.append(deck)
    shippable_bases = set(selectable_decks(env))
    base_decks, pool, field = _resolve_pool_and_bases(deck_ids, leaders_by_deck, variants, args)
    if orphans:
        print(f"{len(orphans)} variants of a base this tree does not have, not measured: "
              f"{', '.join(sorted(orphans))}", flush=True)

    meta_weights_path = Path(args.meta_weights) if args.meta_weights else None
    opponent_weights = load_opponent_weights(meta_weights_path, pool, leaders_by_deck)
    policy = CompactPolicy(Path(args.checkpoint))
    stop = {"asked": False}

    def ask_stop(signum, frame) -> None:
        stop["asked"] = True
        print("stopping: writing the games finished so far", flush=True)
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        signal.signal(signal.SIGINT, signal.default_int_handler)

    signal.signal(signal.SIGTERM, ask_stop)
    signal.signal(signal.SIGINT, ask_stop)

    stage1_result: dict | None = None
    partial = False
    try:
        if args.screen_games > 0:
            s1_specs = plan(base_decks, variants, field, args.screen_games, args.seed)
            s1_builds = sum(1 + len(variants[b]) for b in base_decks)
            print(
                f"Stage 1 (screen): {len(s1_specs)} games planned: {len(base_decks)} Leaders, "
                f"{s1_builds} builds, {len(pool)}-deck field, {args.screen_games}/pairing",
                flush=True,
            )
            t0 = time.perf_counter()
            s1_games = play(env, s1_specs, {"model": policy}, concurrent=args.concurrent, stop=lambda: stop["asked"])
            s1_seconds = time.perf_counter() - t0
            s1_decks, s1_truncated = summarise(
                base_decks, variants, s1_games, shippable_bases, opponent_weights, min_se=args.min_se,
            )
            s1_partial = len(s1_games) < len(s1_specs) or stop["asked"]
            finalists = select_finalists(s1_decks, args.finalists)
            stage1_result = {
                "seed": args.seed,
                "games_per_pairing": args.screen_games,
                "games_planned": len(s1_specs),
                "games_played": len(s1_games),
                "truncated": s1_truncated,
                "partial": s1_partial,
                "seconds": s1_seconds,
                "games_per_second": len(s1_games) / s1_seconds if s1_seconds else 0.0,
                "finalists": finalists,
                "decks": [
                    {
                        "base": d["base"],
                        "builds": [
                            {k: b[k] for k in ("build", "shipped", "games", "win_rate", "diff", "diff_se", "diff_pairs")}
                            for b in d["builds"][: max(5, args.finalists + 2)]
                        ],
                    }
                    for d in s1_decks
                ],
            }
            print(
                f"Stage 1 done: {len(s1_games)} games in {s1_seconds:.0f}s "
                f"({stage1_result['games_per_second']:.1f}/s), {s1_truncated} truncated",
                flush=True,
            )
            if s1_partial:
                partial = True
                decks = s1_decks
                games = s1_games
                specs = s1_specs
                truncated = s1_truncated
                seconds = s1_seconds
                run_seed = args.seed
            else:
                confirm_seed = args.confirm_seed or f"{args.seed}-confirm"
                s2_specs = plan(base_decks, finalists, field, args.games, confirm_seed)
                s2_builds = sum(1 + len(finalists[b]) for b in base_decks)
                print(
                    f"Stage 2 (confirm): {len(s2_specs)} games planned: {len(base_decks)} Leaders, "
                    f"{s2_builds} builds (top {args.finalists} finalists + default), "
                    f"{len(pool)}-deck field, {args.games}/pairing, seed={confirm_seed}",
                    flush=True,
                )
                t1 = time.perf_counter()
                games = play(env, s2_specs, {"model": policy}, concurrent=args.concurrent, stop=lambda: stop["asked"])
                seconds = time.perf_counter() - t1
                decks, truncated = summarise(
                    base_decks, finalists, games, shippable_bases, opponent_weights, min_se=args.min_se,
                )
                specs = s2_specs
                partial = len(games) < len(s2_specs)
                run_seed = confirm_seed
        else:
            specs = plan(base_decks, variants, field, args.games, args.seed)
            builds = sum(1 + len(variants[b]) for b in base_decks)
            print(
                f"{len(specs)} games planned: {len(base_decks)} Leaders, {builds} builds, "
                f"{len(pool)}-deck field, {args.games} per pairing",
                flush=True,
            )
            started = time.perf_counter()
            games = play(env, specs, {"model": policy}, concurrent=args.concurrent, stop=lambda: stop["asked"])
            seconds = time.perf_counter() - started
            decks, truncated = summarise(
                base_decks, variants, games, shippable_bases, opponent_weights, min_se=args.min_se,
            )
            partial = len(games) < len(specs)
            run_seed = args.seed
    finally:
        env.close()

    result = {
        "checkpoint": args.checkpoint,
        "seed": run_seed,
        "games_per_pairing": args.games if not (stage1_result and stage1_result["partial"]) else args.screen_games,
        "finalists": args.finalists if args.screen_games > 0 else None,
        "min_se": args.min_se,
        "meta_weights": str(meta_weights_path) if meta_weights_path else None,
        "opponent_weights": opponent_weights,
        "field": pool,
        "games_planned": len(specs),
        "games_played": len(games),
        "truncated": truncated,
        "partial": partial,
        "seconds": seconds,
        "games_per_second": len(games) / seconds if seconds else 0.0,
        "stage1": stage1_result,
        "decks": decks,
    }

    if args.write_defaults:
        changed = apply_defaults_update(Path(args.write_defaults), decks, partial=partial)
        result["defaults_changed"] = changed
        if partial:
            print("partial run: defaults.json not updated", flush=True)
        elif changed:
            print(f"updated {args.write_defaults}:", flush=True)
            for d in decks:
                parsed = _parse_leader_index(d["base"])
                if parsed and parsed[0] in changed:
                    old_i, new_i = changed[parsed[0]]
                    best = d["builds"][0]
                    cdiff = _deck_card_diff(d["base"], best["build"])
                    print(
                        f"  {parsed[0]}: #{old_i} -> #{new_i} "
                        f"({best['diff']:+.3f} ± {best['diff_se']:.3f})"
                        + (f" [{cdiff}]" if cdiff else ""),
                        flush=True,
                    )
        else:
            print(f"no changes to {args.write_defaults}", flush=True)

    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(result, indent=1) + "\n")
    print(f"{len(games)} games in {seconds:.0f}s ({result['games_per_second']:.1f}/s), "
          f"{truncated} truncated", flush=True)
    text = markdown(result)
    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(text)
    else:
        print(text)


if __name__ == "__main__":
    main()
