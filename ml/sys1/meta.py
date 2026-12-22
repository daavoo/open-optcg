"""The OPlayTCG meta, read from the site's own page.

`https://oplaytcg.com/en/meta-stats` is a Next.js app whose flight payload
carries the whole table, so one GET gives the numbers the page draws -- with a
browser user-agent: the site answers 403 to anything else. Nothing here
invents a figure. `playRate` is the Leader's games over twice the matches in
the window, which is what the site's own share column is.

    python -m sys1.meta              refresh ml/oplay-meta-stats.json
    python -m sys1.meta --top 20     ... and print the Leaders the cycle trains

`--top` is the adapter queue: the Leaders the cycle covers first.
"""

from __future__ import annotations
import argparse
import json
import re
import urllib.request
from datetime import date
from pathlib import Path

ML = Path(__file__).resolve().parents[1]
STATS = ML / "oplay-meta-stats.json"
PAGE = "https://oplaytcg.com/en/meta-stats"
AGENT = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
         "(KHTML, like Gecko) Chrome/120 Safari/537.36")


def fetch(url: str = PAGE) -> str:
    request = urllib.request.Request(url, headers={"User-Agent": AGENT})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read().decode("utf-8", "ignore")


def payload(html: str) -> dict:
    """The meta object inside the flight payload: the one carrying `leaders`.

    The chunks are escaped JSON strings pushed by the app; unescaping them and
    walking back from `"leaders"` to the enclosing `{` finds the object
    without depending on the chunk order.
    """
    chunks = re.findall(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)', html, re.S)
    blob = "".join(chunk.encode().decode("unicode_escape", "ignore") for chunk in chunks)
    index = blob.find('"leaders"')
    if index < 0:
        raise SystemExit("meta: no `leaders` in the page payload -- the page changed shape")
    depth, start = 0, index
    while start > 0:
        char = blob[start]
        if char == "}":
            depth += 1
        elif char == "{":
            if depth == 0:
                break
            depth -= 1
        start -= 1
    obj, _ = json.JSONDecoder().raw_decode(blob[start:])
    if "leaders" not in obj or "n" not in obj:
        raise SystemExit("meta: the payload is not the meta table")
    return obj


def stats(obj: dict, names: dict | None = None, retrieved: str | None = None) -> dict:
    """The payload as `oplay-meta-stats.json`: one row per Leader, ranked by
    games, `playRate` over twice the matches in the window."""
    matches = int(obj["n"])
    rows = []
    for entry in obj["leaders"]:
        games = int(entry["g"])
        wins = int(entry.get("w", 0))
        rows.append({
            "code": entry["l"],
            "name": (names or {}).get(entry["l"], ""),
            "games": games,
            "winRate": round(wins / games, 3) if games else 0.0,
            "adjWinRate": round(wins / games, 3) if games else 0.0,
            "playRate": round(games / (2 * matches), 4) if matches else 0.0,
        })
    rows.sort(key=lambda row: -row["games"])
    for rank, row in enumerate(rows, 1):
        row["rank"] = rank
    return {
        "source": PAGE,
        "mode": "Ranked",
        "window": "7d",
        "format": "OP18",
        "retrievedAt": retrieved or date.today().isoformat(),
        "gamesAnalyzed": matches,
        "leaders": rows,
    }


def load(path: Path = STATS) -> dict:
    return json.loads(Path(path).read_text())


def ranked(stats_obj: dict | None = None) -> list[dict]:
    """Leaders by play rate, the order the cycle covers them in."""
    rows = (stats_obj or load())["leaders"]
    return sorted(rows, key=lambda row: -row["playRate"])


def top_leaders(count: int = 20, stats_obj: dict | None = None) -> list[str]:
    return [row["code"] for row in ranked(stats_obj)[:count]]


# The site's own lists, in the order a Leader's most played build is preferred.
POPULAR = (" ~ OPlayTCG OP18 Popular 1 (Dec 2026)", " ~ OPlayTCG OP18 Average (Dec 2026)")


def deck_list(stats_obj: dict | None = None, top: int = 20, tail: float = 0.004) -> list[str]:
    """One deck per Leader the meta is played with: the site's own popular
    build where the engine carries it, else its average build, else the base
    list. The first `top` Leaders are the ones the cycle gives an adapter;
    every Leader still at or over `tail` play rate is kept after them, which
    is what leaves the off-meta seats in the pool."""
    from .env import VectorEnv
    from .evaluate import catalog, deck_leaders, deck_variants

    env = VectorEnv(2)
    try:
        decks, _ = catalog(env)
        leaders = deck_leaders(env)
        variants = deck_variants(env)
    finally:
        env.close()
    names = list(decks)
    for extra in variants.values():
        names += [name for name in extra if name not in names]

    def leader_of(deck: str) -> str:
        return leaders.get(deck) or leaders.get(deck.split(" ~ ", 1)[0], "")

    picked: list[str] = []
    for rank, row in enumerate(ranked(stats_obj)):
        if rank >= top and row["playRate"] < tail:
            break
        hits = [name for name in names if leader_of(name) == row["code"]]
        if not hits:
            continue
        pick = next((h for suffix in POPULAR for h in hits if h.endswith(suffix)), hits[0])
        picked.append(pick)
    return picked


def write_deck_list(path: Path, stats_obj: dict | None = None, top: int = 20,
                    tail: float = 0.004) -> int:
    stats_obj = stats_obj or load()
    decks = deck_list(stats_obj, top=top, tail=tail)
    header = (
        f"# OPlayTCG Ranked opponent pool (ml/oplay-meta-stats.json, "
        f"{stats_obj['gamesAnalyzed']:,} matches, {stats_obj['window']}, "
        f"retrieved {stats_obj['retrievedAt']}).\n"
        f"# The {top} most played Leaders first -- the cycle's adapter queue -- then every\n"
        f"# Leader still at or over {tail:.1%} play rate: the off-meta seats.\n"
    )
    Path(path).write_text(header + "\n".join(decks) + "\n")
    return len(decks)


def deck_weights(stats_obj: dict | None = None, floor: float = 0.008,
                 temper: float = 0.5, meta_floor: float = 0.06) -> dict[str, float]:
    """The learner's own deck draw: each Leader's primary meta base deck gets
    its tempered play rate (`playRate ** temper + meta_floor`) so top-share
    Leaders receive extra training without starving mid-table meta Leaders that
    whole-format gates weight equally, while non-primary catalog decks stay at
    `floor`. Scaled to mean 1."""
    from .env import VectorEnv
    from .evaluate import catalog, deck_leaders, deck_variants

    env = VectorEnv(2)
    try:
        decks, _ = catalog(env)
        leaders = deck_leaders(env)
        variants = deck_variants(env)
    finally:
        env.close()
    names = list(decks)
    for extra in variants.values():
        names += [name for name in extra if name not in names]

    def leader_of(deck: str) -> str:
        return leaders.get(deck) or leaders.get(deck.split(" ~ ", 1)[0], "")

    play = {row["code"]: row["playRate"] for row in ranked(stats_obj)}
    primary: dict[str, str] = {}
    for code, rate in play.items():
        if rate <= 0:
            continue
        hits = [name for name in names if leader_of(name) == code]
        if hits:
            pick = next((h for suffix in POPULAR for h in hits if h.endswith(suffix)), hits[0])
            primary[code] = pick.split(" ~ ", 1)[0]
    weights = {}
    for deck in decks:
        code = leaders.get(deck, "")
        if primary.get(code) == deck and play.get(code, 0.0) >= 0.004:
            weights[deck] = (play[code] ** temper) + meta_floor
        else:
            weights[deck] = floor
    mean = sum(weights.values()) / max(len(weights), 1)
    return {deck: round(weight / mean, 4) for deck, weight in weights.items()}


def write_deck_weights(path: Path, stats_obj: dict | None = None, floor: float = 0.002) -> int:
    weights = deck_weights(stats_obj, floor)
    Path(path).write_text(json.dumps(weights, indent=1) + "\n")
    return len(weights)


def write_deck_leaders(path: Path) -> int:
    """The Leader of every catalog deck, as the engine knows them: the cycle
    orders Leaders by the meta table without starting the engine itself."""
    from .env import VectorEnv
    from .evaluate import deck_leaders

    env = VectorEnv(2)
    try:
        leaders = deck_leaders(env)
    finally:
        env.close()
    Path(path).write_text(json.dumps(leaders, indent=1, sort_keys=True) + "\n")
    return len(leaders)


def write_leader_lists(path: Path, stats_obj: dict | None = None, top: int = 10,
                       per: int = 5) -> int:
    """The lists the site publishes for each of the most played Leaders -- its
    Popular 1-4 and its Average build, as the engine names them. An adapter
    pilots these, so it covers the Leader's decks and not one list of it."""
    from .env import VectorEnv
    from .evaluate import catalog, deck_leaders, deck_variants

    env = VectorEnv(2)
    try:
        decks, _ = catalog(env)
        leaders = deck_leaders(env)
        variants = deck_variants(env)
    finally:
        env.close()
    names = list(decks)
    for extra in variants.values():
        names += [name for name in extra if name not in names]

    def leader_of(deck: str) -> str:
        return leaders.get(deck) or leaders.get(deck.split(" ~ ", 1)[0], "")

    suffixes = [f" ~ OPlayTCG OP18 Popular {i} (Dec 2026)" for i in range(1, 5)]
    suffixes.append(" ~ OPlayTCG OP18 Average (Dec 2026)")
    out: dict[str, list[str]] = {}
    for row in ranked(stats_obj)[:top]:
        hits = [name for name in names if leader_of(name) == row["code"]]
        picks = [hit for suffix in suffixes if (hit := next((h for h in hits if h.endswith(suffix)), None))]
        if picks:
            out[row["code"]] = picks[:per]
    Path(path).write_text(json.dumps(out, indent=1) + "\n")
    return len(out)



def main() -> None:
    parser = argparse.ArgumentParser(description="refresh the OPlayTCG meta table")
    parser.add_argument("--top", type=int, default=20, help="how many Leaders the cycle covers")
    parser.add_argument("--out", default=str(STATS))
    parser.add_argument("--decks", default=None,
                        help="also write the meta opponent pool (a deck list file) for these stats")
    parser.add_argument("--tail", type=float, default=0.004,
                        help="play rate a Leader outside --top must still hold to stay in the pool")
    parser.add_argument("--weights", default=None,
                        help="also write the learner's deck draw weights for these stats")
    parser.add_argument("--leaders", default=None,
                        help="also write the Leader of every catalog deck, as the engine knows them")
    parser.add_argument("--leader-lists", default=None,
                        help="also write, per top Leader, the lists the site publishes for it")
    args = parser.parse_args()

    previous = {}
    if Path(args.out).exists():
        previous = {row["code"]: row.get("name", "") for row in load(args.out)["leaders"]}
    fresh = stats(payload(fetch()), names=previous)
    Path(args.out).write_text(json.dumps(fresh, indent=1) + "\n")
    print(f"{args.out}: {fresh['gamesAnalyzed']:,} matches, {len(fresh['leaders'])} Leaders, "
          f"retrieved {fresh['retrievedAt']}")
    for rank, row in enumerate(ranked(fresh)[:args.top], 1):
        print(f"  {rank:2d}. {row['code']:<10} {row['name']:<20} {row['playRate']:6.2%}  "
              f"win {row['winRate']:.3f}  {row['games']:,} games")
    if args.decks:
        count = write_deck_list(Path(args.decks), fresh, top=args.top, tail=args.tail)
        print(f"{args.decks}: {count} decks (the {args.top} most played Leaders first)")
    if args.weights:
        count = write_deck_weights(Path(args.weights), fresh)
        print(f"{args.weights}: {count} deck weights (play rate + 0.2pp floor)")
    if args.leaders:
        count = write_deck_leaders(Path(args.leaders))
        print(f"{args.leaders}: {count} decks with their Leader")
    if args.leader_lists:
        count = write_leader_lists(Path(args.leader_lists), fresh, top=args.top)
        print(f"{args.leader_lists}: {count} Leaders with their published lists")


if __name__ == "__main__":
    main()
