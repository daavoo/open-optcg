"""Balanced self-play matchup matrix for a full System-1 bundle (base + Leader
adapters) compared against OPlayTCG Top 20% human matchup stats.

Run a fresh sweep:

    cd ml && .venv/bin/python -u -m sys1.matchup_matrix \\
        --meta /Users/davidd/Downloads/oplaytcg-meta-stats-d30-top20-2026-12-22.json \\
        --top 14 \\
        --base checkpoints/cycle/base/round-6/final \\
        --adapters checkpoints/cycle/pack/round-6/r6d-18-adapters-map.json \\
        --decks-json /tmp/top14-decks.json \\
        --games-per-pair 40 --workers 10 \\
        --out-json checkpoints/cycle/pack/round-6/matchup-matrix-top14.json \\
        --out-md notes/2026-12-22-v65-top14-matrix.md

Or render a Markdown report directly from a saved JSON:

    cd ml && .venv/bin/python -m sys1.matchup_matrix \\
        --from-json checkpoints/cycle/pack/round-6/matchup-matrix-top14.json \\
        --out-md notes/2026-12-22-v65-top14-matrix.md
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from .env import VectorEnv
from .evaluate import deck_leaders, play, playable_decks
from .evaluate_bundle import _load_bundle


def _empty_cell() -> dict[str, int]:
    return {"games": 0, "wins": 0, "firstGames": 0, "firstWins": 0}


def _extract_human_matrix(meta: dict, codes: list[str]) -> list[list[dict[str, int]]]:
    n = len(codes)
    idx_by_code = {c: i for i, c in enumerate(codes)}
    matrix = [[_empty_cell() for _ in range(n)] for _ in range(n)]
    for entry in meta.get("slice", {}).get("leaders", []):
        row_code = entry.get("l")
        if row_code not in idx_by_code:
            continue
        i = idx_by_code[row_code]
        for cell in entry.get("m", []):
            opp_code = cell.get("o")
            if opp_code not in idx_by_code:
                continue
            j = idx_by_code[opp_code]
            matrix[i][j] = {
                "games": int(cell.get("g", 0)),
                "wins": int(cell.get("w", 0)),
                "firstGames": int(cell.get("gf", 0)),
                "firstWins": int(cell.get("wf", 0)),
            }
    return matrix


def _alignment_metrics(
    leaders: list[dict],
    model: list[list[dict[str, int]]],
    human: list[list[dict[str, int]]],
    exclude: set[str] | None = None,
) -> dict[str, float | int]:
    n = len(leaders)
    m_vals, h_vals, weights = [], [], []
    for i in range(n):
        if exclude and leaders[i]["code"] in exclude:
            continue
        for j in range(i + 1, n):
            if exclude and leaders[j]["code"] in exclude:
                continue
            mg = model[i][j]["games"]
            hg = human[i][j]["games"]
            if mg <= 0 or hg <= 0:
                continue
            m_vals.append(model[i][j]["wins"] / mg)
            h_vals.append(human[i][j]["wins"] / hg)
            weights.append(leaders[i]["playRate"] * leaders[j]["playRate"])
    if not m_vals:
        return {"pairs": 0, "mae": 0.0, "weighted_mae": 0.0, "r": 0.0, "sign_agree": 0.0, "within_10": 0.0, "within_15": 0.0}
    m_arr = np.array(m_vals, dtype=np.float64)
    h_arr = np.array(h_vals, dtype=np.float64)
    w_arr = np.array(weights, dtype=np.float64)
    diff = np.abs(m_arr - h_arr)
    corr = float(np.corrcoef(m_arr, h_arr)[0, 1]) if len(m_arr) > 1 else 0.0
    return {
        "pairs": len(m_vals),
        "mae": float(diff.mean()),
        "weighted_mae": float(np.sum(w_arr * diff) / np.sum(w_arr)) if w_arr.sum() > 0 else float(diff.mean()),
        "r": corr,
        "sign_agree": float(np.mean((m_arr > 0.5) == (h_arr > 0.5))),
        "within_10": float(np.mean(diff <= 0.10)),
        "within_15": float(np.mean(diff <= 0.15)),
    }


def _short_label(leader: dict) -> str:
    return leader["code"]


def _format_grid(
    leaders: list[dict],
    model: list[list[dict[str, int]]],
    human: list[list[dict[str, int]]],
    mode: str,
) -> list[str]:
    n = len(leaders)
    header = "| Row \\ Col | " + " | ".join(_short_label(l) for l in leaders) + " |"
    sep = "|---|" + "|".join("---:" for _ in leaders) + "|"
    lines = [header, sep]
    for i in range(n):
        cells = []
        for j in range(n):
            if i == j:
                cells.append("—")
                continue
            mg, hg = model[i][j]["games"], human[i][j]["games"]
            mw = model[i][j]["wins"] / mg if mg else 0.0
            hw = human[i][j]["wins"] / hg if hg else 0.0
            if mode == "model":
                cells.append(f"{mw * 100:.0f}%")
            elif mode == "human":
                cells.append(f"{hw * 100:.0f}%")
            else:
                d = (mw - hw) * 100
                cells.append(f"{d:+.0f}")
        lines.append(f"| #{leaders[i]['rank']} {leaders[i]['code']} | " + " | ".join(cells) + " |")
    return lines


def _render_markdown(payload: dict) -> str:
    leaders = payload["leaders"]
    model = payload["model"]
    human = payload["human"]
    n = len(leaders)

    overall = _alignment_metrics(leaders, model, human)
    # Identify the 3 leaders with the largest negative meta-weighted delta vs human.
    leader_rows = []
    for i in range(n):
        ws = sum(leaders[j]["playRate"] for j in range(n) if j != i)
        m_w = sum(leaders[j]["playRate"] * (model[i][j]["wins"] / model[i][j]["games"]) for j in range(n) if j != i and model[i][j]["games"]) / ws
        h_w = sum(leaders[j]["playRate"] * (human[i][j]["wins"] / human[i][j]["games"]) for j in range(n) if j != i and human[i][j]["games"]) / ws
        m_fg = sum(model[i][j]["firstGames"] for j in range(n) if j != i)
        m_fw = sum(model[i][j]["firstWins"] for j in range(n) if j != i)
        m_sg = sum(model[i][j]["games"] - model[i][j]["firstGames"] for j in range(n) if j != i)
        m_sw = sum(model[i][j]["wins"] - model[i][j]["firstWins"] for j in range(n) if j != i)
        h_fg = sum(human[i][j]["firstGames"] for j in range(n) if j != i)
        h_fw = sum(human[i][j]["firstWins"] for j in range(n) if j != i)
        h_sg = sum(human[i][j]["games"] - human[i][j]["firstGames"] for j in range(n) if j != i)
        h_sw = sum(human[i][j]["wins"] - human[i][j]["firstWins"] for j in range(n) if j != i)
        leader_rows.append({
            "idx": i,
            "code": leaders[i]["code"],
            "name": leaders[i]["name"],
            "rank": leaders[i]["rank"],
            "playRate": leaders[i]["playRate"],
            "m_w": m_w,
            "h_w": h_w,
            "delta": m_w - h_w,
            "m_1st": m_fw / m_fg if m_fg else 0.0,
            "m_2nd": m_sw / m_sg if m_sg else 0.0,
            "h_1st": h_fw / h_fg if h_fg else 0.0,
            "h_2nd": h_sw / h_sg if h_sg else 0.0,
        })

    weakest_3 = {r["code"] for r in sorted(leader_rows, key=lambda x: x["delta"])[:3]}
    ex_weak = _alignment_metrics(leaders, model, human, exclude=weakest_3)

    lines = [
        f"# Top {n}×{n} Matchup Matrix: `{payload['modelTag']}` vs OPlayTCG {payload['humanMode']} {payload['humanWindow']}",
        "",
        f"- **Model games:** {payload['modelGames']:,} ({payload['gamesPerPair']}/pair, balanced 1st/2nd, {payload.get('truncated', 0)} truncated)",
        f"- **Human reference:** {payload['humanMode']} {payload['humanWindow']} ({payload['humanGamesAnalyzed']:,} matches, generated `{payload.get('humanGeneratedAt', '')}`)",
        f"- **Generated:** `{payload.get('modelGeneratedAt', '')}`",
        "",
        "## Alignment Metrics",
        "",
        "| Slice | Pairs | MAE | Play-Weighted MAE | Pearson r | Sign Agree | ≤10pt | ≤15pt |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
        f"| All Top {n} | {overall['pairs']} | {overall['mae']*100:.1f}pt | {overall['weighted_mae']*100:.1f}pt | {overall['r']:.3f} | {overall['sign_agree']:.1%} | {overall['within_10']:.1%} | {overall['within_15']:.1%} |",
        f"| Excl. weakest 3 ({', '.join(sorted(weakest_3))}) | {ex_weak['pairs']} | {ex_weak['mae']*100:.1f}pt | {ex_weak['weighted_mae']*100:.1f}pt | {ex_weak['r']:.3f} | {ex_weak['sign_agree']:.1%} | {ex_weak['within_10']:.1%} | {ex_weak['within_15']:.1%} |",
        "",
        "## Per-Leader Summary (meta-weighted across other Top Leaders)",
        "",
        "| # | Code | Leader | Play% | Model WR (1st / 2nd) | Human WR (1st / 2nd) | Δ |",
        "|---:|---|---|---:|---:|---:|---:|",
    ]
    for r in leader_rows:
        lines.append(
            f"| {r['rank']} | {r['code']} | {r['name']} | {r['playRate']*100:.2f}% | "
            f"{r['m_w']*100:.1f}% ({r['m_1st']*100:.1f}% / {r['m_2nd']*100:.1f}%) | "
            f"{r['h_w']*100:.1f}% ({r['h_1st']*100:.1f}% / {r['h_2nd']*100:.1f}%) | "
            f"{r['delta']*100:+.1f}pt |"
        )

    lines += ["", "## Model − Human Δ Matrix (percentage points, row − col)", ""]
    lines += _format_grid(leaders, model, human, "delta")

    lines += ["", "## Model Win Rate Matrix (row beats col)", ""]
    lines += _format_grid(leaders, model, human, "model")

    lines += ["", "## Human Win Rate Matrix (row beats col)", ""]
    lines += _format_grid(leaders, model, human, "human")

    pairs = []
    for i in range(n):
        for j in range(i + 1, n):
            mg, hg = model[i][j]["games"], human[i][j]["games"]
            if mg <= 0 or hg <= 0:
                continue
            mw = model[i][j]["wins"] / mg
            hw = human[i][j]["wins"] / hg
            pairs.append((mw - hw, i, j, mw, hw, model[i][j]["wins"], mg, hg))
    pairs.sort(key=lambda x: -abs(x[0]))

    lines += [
        "",
        "## Top 15 Largest Cell Divergences (oriented so model favors Row)",
        "",
        "| Row vs Col | Model WR | Human WR (g) | Δ |",
        "|---|---:|---:|---:|",
    ]
    for delta, i, j, mw, hw, mw_cnt, mg, hg in pairs[:15]:
        if delta < 0:
            delta, i, j, mw, hw, mw_cnt = -delta, j, i, 1 - mw, 1 - hw, mg - mw_cnt
        lines.append(
            f"| {leaders[i]['code']} {leaders[i]['name']} vs {leaders[j]['code']} {leaders[j]['name']} | "
            f"{mw*100:.1f}% ({mw_cnt}/{mg}) | {hw*100:.1f}% ({hg:,}) | +{delta*100:.1f}pt |"
        )

    spandam_idx = next((i for i, l in enumerate(leaders) if l["code"] == "OP18-079"), None)
    if spandam_idx is not None:
        lines += [
            "",
            "## Spandam (`OP18-079`) Full Matchup Breakdown",
            "",
            "| Opponent | Model WR | Human WR (g) | Δ |",
            "|---|---:|---:|---:|",
        ]
        for j in range(n):
            if j == spandam_idx:
                continue
            mg, hg = model[spandam_idx][j]["games"], human[spandam_idx][j]["games"]
            mw = model[spandam_idx][j]["wins"] / mg if mg else 0.0
            hw = human[spandam_idx][j]["wins"] / hg if hg else 0.0
            lines.append(
                f"| {leaders[j]['code']} {leaders[j]['name']} | "
                f"{mw*100:.1f}% ({model[spandam_idx][j]['wins']}/{mg}) | "
                f"{hw*100:.1f}% ({hg:,}) | {(mw-hw)*100:+.1f}pt |"
            )

    return "\n".join(lines) + "\n"


def _write_md(out_md: Path, payload: dict) -> None:
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_md.write_text(_render_markdown(payload))


def main() -> None:
    parser = argparse.ArgumentParser(description="run or format a Top NxN balanced matchup matrix")
    parser.add_argument("--from-json", help="render Markdown report from an existing JSON result without re-running games")
    parser.add_argument("--meta")
    parser.add_argument("--top", type=int, default=14)
    parser.add_argument("--base")
    parser.add_argument("--adapters")
    parser.add_argument("--decks-json")
    parser.add_argument("--games-per-pair", type=int, default=40)
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument("--concurrent", type=int, default=240)
    parser.add_argument("--seed", default="matrix-top14-v65")
    parser.add_argument("--model-tag", default="model-v65-ppo")
    parser.add_argument("--out-json")
    parser.add_argument("--out-md")
    args = parser.parse_args()

    if args.from_json:
        payload = json.loads(Path(args.from_json).read_text())
        if args.out_md:
            _write_md(Path(args.out_md), payload)
            print(f"Wrote Markdown report -> {args.out_md}")
        else:
            print(_render_markdown(payload))
        return

    for req in ("meta", "base", "adapters", "decks_json", "out_json"):
        if not getattr(args, req):
            raise SystemExit(f"--{req.replace('_', '-')} is required unless --from-json is given")

    meta = json.loads(Path(args.meta).read_text())
    top_rows = list(meta["leaders"][: args.top])
    codes = [row["code"] for row in top_rows]
    decks_map = json.loads(Path(args.decks_json).read_text())

    policies, adapter_map = _load_bundle("m", Path(args.base), Path(args.adapters))
    missing_adapters = [c for c in codes if c not in adapter_map]
    if missing_adapters:
        print(f"warning: no adapter for {missing_adapters}; using base model")

    ml_decks = [decks_map[c]["mlDeckId"] for c in codes]
    web_decks = [decks_map[c]["webDeckId"] for c in codes]

    half = args.games_per_pair // 2
    if half < 1:
        raise SystemExit("--games-per-pair must be >= 2")

    specs = []
    n = len(codes)
    for i in range(n):
        pol_i = adapter_map.get(codes[i], "m:base")
        for j in range(i + 1, n):
            pol_j = adapter_map.get(codes[j], "m:base")
            for k in range(half):
                gseed = f"{args.seed}-{i}-{j}-{k}"
                specs.append({
                    "p1": ml_decks[i],
                    "p2": ml_decks[j],
                    "seed": gseed,
                    "rules": "none",
                    "startingPlayer": "p1",
                    "seats": {"p1": pol_i, "p2": pol_j},
                    "i": i,
                    "j": j,
                    "mirror": False,
                })
                specs.append({
                    "p1": ml_decks[i],
                    "p2": ml_decks[j],
                    "seed": f"{gseed}-s2",
                    "rules": "none",
                    "startingPlayer": "p2",
                    "seats": {"p1": pol_i, "p2": pol_j},
                    "i": i,
                    "j": j,
                    "mirror": False,
                })
        for k in range(half):
            specs.append({
                "p1": ml_decks[i],
                "p2": ml_decks[i],
                "seed": f"{args.seed}-mirror-{i}-{k}",
                "rules": "none",
                "startingPlayer": "p1",
                "seats": {"p1": pol_i, "p2": pol_i},
                "i": i,
                "j": i,
                "mirror": True,
            })

    print(f"Starting {len(specs):,} games ({n}x{n}, {args.games_per_pair}/pair, {half} mirror) with {args.workers} workers...")
    started = time.perf_counter()
    env = VectorEnv(args.workers)
    try:
        playable, _ = playable_decks(env)
        unknown = set(ml_decks) - set(playable)
        if unknown:
            raise SystemExit(f"unknown ML decks in VectorEnv: {sorted(unknown)}")
        _ = deck_leaders(env)
        finished = play(env, specs, policies, concurrent=args.concurrent)
    finally:
        env.close()

    model = [[_empty_cell() for _ in range(n)] for _ in range(n)]
    truncated = 0
    played = 0
    for g in finished:
        if g["truncated"]:
            truncated += 1
            continue
        played += 1
        spec = g["spec"]
        i, j = spec["i"], spec["j"]
        starting = g.get("starting") or spec["startingPlayer"]
        p1_won = int(g["winner"] == "p1")
        if spec["mirror"]:
            cell = model[i][i]
            cell["games"] += 2
            cell["wins"] += 1
            cell["firstGames"] += 1
            cell["firstWins"] += p1_won
        else:
            p1_first = int(starting == "p1")
            c_ij = model[i][j]
            c_ij["games"] += 1
            c_ij["wins"] += p1_won
            c_ij["firstGames"] += p1_first
            c_ij["firstWins"] += p1_won if p1_first else 0

            p2_first = int(starting == "p2")
            p2_won = 1 - p1_won
            c_ji = model[j][i]
            c_ji["games"] += 1
            c_ji["wins"] += p2_won
            c_ji["firstGames"] += p2_first
            c_ji["firstWins"] += p2_won if p2_first else 0

    elapsed = time.perf_counter() - started
    human = _extract_human_matrix(meta, codes)

    leaders_out = []
    for idx, row in enumerate(top_rows):
        leaders_out.append({
            "rank": int(row["rank"]),
            "code": row["code"],
            "name": row["name"],
            "colors": list(row.get("colors", meta.get("cards", {}).get(row["code"], {}).get("c", []))),
            "playRate": float(row["playRate"]),
            "deckId": web_decks[idx],
            "humanWinRate": float(row["winRate"]),
            "humanGames": int(row["games"]),
            "hasAdapter": row["code"] in adapter_map,
        })

    payload = {
        "modelTag": args.model_tag,
        "modelGames": played,
        "gamesPerPair": half * 2,
        "modelGeneratedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "humanSource": meta.get("source", "https://oplaytcg.com/en/meta-stats"),
        "humanWindow": meta.get("window", "30d"),
        "humanMode": meta.get("mode", "Top 20%"),
        "humanGamesAnalyzed": int(meta.get("gamesAnalyzed", 0)),
        "humanGeneratedAt": meta.get("generatedAt", ""),
        "leaders": leaders_out,
        "model": model,
        "human": human,
        "truncated": truncated,
        "seconds": round(elapsed, 1),
    }

    out_json = Path(args.out_json)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(payload, indent=2) + "\n")
    if args.out_md:
        _write_md(Path(args.out_md), payload)

    print(f"Finished {played:,} games ({truncated} truncated) in {elapsed:.1f}s -> {out_json}")


if __name__ == "__main__":
    main()
