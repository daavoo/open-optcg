"""Paired head-to-head evaluation between two checkpoints across the catalog.

    .venv/bin/python -m sys1.evaluate checkpoints/new --against checkpoints/old --games 620 --workers 12

Every game pairs two distinct selectable decks. Each pairing is played twice
on the same seed with the seats swapped -- each checkpoint pilots p1 in one
and p2 in the other -- so deck strength and the first-player edge cancel and
the number measures piloting. The pairings and seeds are fixed, so comparisons
run on identical games.

`--exclude-decks FILE` plays only pairings with neither deck in the file,
`--only-decks FILE` only those with at least one: with `heldout-decks.txt`,
the decks a model was trained without and the rest.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path

import mlx.core as mx
import numpy as np

from .compact import CompactPolicy
from .env import VectorEnv
from .traces import rank, write_trace


def catalog(env: VectorEnv) -> tuple[list[str], dict[str, str]]:
    """The selectable decks, and each one's division ("featured" or "starter")."""
    reply = env.decks_info()
    return reply["decks"], reply["divisions"]


def selectable_decks(env: VectorEnv) -> list[str]:
    """The decks a player can pick in the app: `catalog` without the
    training-only lists and scratch variants, in the app's order."""
    return env.decks_info()["selectable"]


def deck_variants(env: VectorEnv) -> dict[str, list[str]]:
    """Variant ids by base deck (`bridge/deck-variants.ts`): other builds of a
    training deck, resolvable by id but never in the catalog on their own."""
    return env.decks_info().get("variants", {})


def deck_leaders(env: VectorEnv) -> dict[str, str]:
    """Each training deck's Leader card number."""
    return env.decks_info().get("leaders", {})


def playable_decks(env: VectorEnv) -> tuple[list[str], dict[str, str]]:
    """Every deck the engine can play: the catalog and the builds of its decks
    (`deck_variants`). A build plays in its base's division, so a pairing kind
    ("featured", "starter", "cross") reads the same for both.

    This is the pool a head-to-head draws from: a Leader's most played list is
    a build, not a selectable deck, and a read on the meta has to play the
    lists the ladder plays."""
    decks, divisions = catalog(env)
    out = list(decks)
    by_deck = dict(divisions)
    for base, builds in deck_variants(env).items():
        for build in builds:
            if build in by_deck:
                continue
            out.append(build)
            by_deck[build] = divisions.get(base, "featured")
    return out, by_deck


def kind(p1: str, p2: str, divisions: dict[str, str]) -> str:
    """A pairing's kind: featured vs featured, starter vs starter, or cross."""
    a, b = divisions[p1], divisions[p2]
    return "cross" if a != b else ("featured" if a == "featured" else "starter")


def read_deck_list(path: Path) -> frozenset[str]:
    """Deck ids, one a line; `#` starts a comment line."""
    lines = (line.strip() for line in Path(path).read_text().splitlines())
    return frozenset(line for line in lines if line and not line.startswith("#"))


@dataclass(frozen=True)
class DeckFilter:
    """Which pairings to play: `only` keeps those with at least one of its
    decks -- or, with `both`, those where the two decks are both in it, which
    is what a meta read wants: the ladder is the meta against itself. `exclude`
    drops those with any of its decks."""

    only: frozenset[str] | None = None
    exclude: frozenset[str] = frozenset()
    both: bool = False

    @classmethod
    def from_files(cls, only: str | None, exclude: str | None, both: bool = False) -> "DeckFilter":
        return cls(read_deck_list(Path(only)) if only else None,
                   read_deck_list(Path(exclude)) if exclude else frozenset(), both)

    def check(self, deck_ids: list[str]) -> None:
        unknown = ((self.only or frozenset()) | self.exclude) - set(deck_ids)
        if unknown:
            raise SystemExit(f"not decks the engine can play: {sorted(unknown)}")

    def keeps(self, p1: str, p2: str) -> bool:
        if p1 in self.exclude or p2 in self.exclude:
            return False
        if self.only is None:
            return True
        return (p1 in self.only and p2 in self.only) if self.both else (p1 in self.only or p2 in self.only)


def pairings(
    env: VectorEnv, games: int, seed: str, decks: str = "all", deck_filter: DeckFilter = DeckFilter()
) -> list[tuple[str, str, str]]:
    """`games // 2` (p1 deck, p2 deck, seed) triples, each to be played twice.

    `decks` is "all" or one kind of pairing ("featured", "starter", "cross"),
    and `deck_filter` narrows the decks further. The pairs are shuffled once
    with a fixed seed, so every checkpoint plays the same ones.
    """
    deck_ids, divisions = playable_decks(env)
    deck_filter.check(deck_ids)
    # `--only-decks --both-decks` is a read inside one pool (the meta against
    # itself): draw the pairs from that pool alone instead of filtering all
    # of them, which is both the same set and far smaller to build.
    if deck_filter.only is not None and deck_filter.both:
        deck_ids = [deck for deck in deck_ids if deck in deck_filter.only]
    pairs = [pair for pair in itertools.permutations(deck_ids, 2) if deck_filter.keeps(*pair)]
    if decks != "all":
        pairs = [pair for pair in pairs if kind(*pair, divisions) == decks]
    np.random.default_rng(0).shuffle(pairs)
    return [(*pairs[index % len(pairs)], f"{seed}-{index}") for index in range(games // 2)]


def play(
    env: VectorEnv,
    specs: list[dict],
    policies: dict[str, CompactPolicy],
    sample: bool = False,
    concurrent: int = 240,
    on_decision=None,
    enough=None,
    stop=None,
    rust_frozen: bool | None = None,
) -> list[dict]:
    """Plays every spec to the end; returns one {spec, winner, truncated} each.

    `enough`, if given, is asked after every step with the finished games in
    spec order up to the first unfinished one; when it answers true the rest
    are abandoned. Only an unbroken prefix counts, because the games that end
    first are the short ones, and a test stopped on them would be judged on a
    biased sample.

    `stop`, if given, is asked after every step; when it answers true, the
    games finished so far come back, in the order they ended, and the rest
    are abandoned. It is for cutting a long run short, not for a test.

    A spec is {p1, p2, seed, rules, seats}, where `seats` names the entry of
    `policies` that plays each seat. Each step scores every open decision with
    the policy of the seat to move.

    A spec with `record` comes back with `trace` (the bridge's action log) and
    `notes`: the probabilities and value the policy gave each of its own
    decisions, in play order, for `write_trace`.
    """
    use_rust_frozen = (
        os.environ.get("SYS1_RUST_FROZEN") == "1"
        if rust_frozen is None
        else rust_frozen
    )
    if (
        use_rust_frozen
        and on_decision is None
        and hasattr(env, "load_policy")
        and not any(s.get("record") for s in specs)
        and not any(s.get("rules", "none") not in (None, "", "none") for s in specs)
    ):
        scorer_ids: dict[str, int] = {}
        try:
            for name, pol in policies.items():
                scorer_ids[name] = env.load_policy(pol)
            finished_all: list[dict] = []
            for start in range(0, len(specs), max(1, concurrent)):
                chunk = specs[start : start + max(1, concurrent)]
                batch = []
                for offset, spec in enumerate(chunk):
                    gid = start + offset
                    seats = spec["seats"]
                    batch.append({
                        "id": gid,
                        **{k: spec[k] for k in ("p1", "p2", "seed", "rules", "startingPlayer", "snapshot") if k in spec},
                        "frozen": {
                            "p1": {"scorerId": scorer_ids[seats["p1"]], "sample": sample},
                            "p2": {"scorerId": scorer_ids[seats["p2"]], "sample": sample},
                        },
                    })
                replies = env.reset(batch)
                by_id = {int(r["id"]): r for r in replies}
                for offset, spec in enumerate(chunk):
                    result = by_id[start + offset]
                    finished_all.append({
                        "spec": spec,
                        "winner": result["winner"],
                        "truncated": result["truncated"] or result["winner"] is None,
                        "starting": result.get("starting"),
                        "turn": result.get("turn"),
                    })
                if enough and enough(finished_all):
                    return finished_all
                if stop and stop():
                    return finished_all
            return finished_all
        finally:
            for sid in scorer_ids.values():
                env.drop_scorer(sid)

    rng = np.random.default_rng(0)
    queue = list(enumerate(specs))
    live: dict[int, dict] = {}
    finished: list[dict] = []
    done_by_id: dict[int, dict] = {}
    notes: dict[int, list[dict]] = {}
    prefix = 0

    def launch(count: int) -> list[dict]:
        batch = []
        while queue and count > 0:
            gid, spec = queue.pop(0)
            live[gid] = spec
            batch.append({"id": gid, **{k: spec[k] for k in ("p1", "p2", "seed", "rules", "record", "startingPlayer", "snapshot", "lookahead") if k in spec}})
            count -= 1
        return env.reset(batch) if batch else []

    pending = launch(concurrent)
    while pending:
        open_: list[dict] = []
        while pending:
            result = pending.pop()
            if not result["done"]:
                open_.append(result)
                continue
            game = {
                "spec": live.pop(result["id"]),
                "winner": result["winner"],
                "truncated": result["truncated"] or result["winner"] is None,
                # Who took turn 1 (the engine's roll when the spec asked for
                # "random") and the turn the game ended on, for the analyses
                # that split by turn order.
                "starting": result.get("starting"),
                "turn": result.get("turn"),
            }
            if "cliffs" in result:
                game["cliffs"] = result["cliffs"]
            if "trace" in result:
                game["trace"] = result["trace"]
                game["notes"] = notes.pop(result["id"], [])
            finished.append(game)
            done_by_id[result["id"]] = game
            pending.extend(launch(1))
        if enough:
            while prefix in done_by_id:
                prefix += 1
            if enough([done_by_id[i] for i in range(prefix)]):
                return [done_by_id[i] for i in range(prefix)]
        if stop and stop():
            return finished
        if not open_:
            break
        by_policy: dict[str, list[dict]] = {}
        for r in open_:
            by_policy.setdefault(live[r["id"]]["seats"][r["seat"]], []).append(r)
        actions: dict[int, int] = {}
        for name, group in by_policy.items():
            probs, values = policies[name].score(group)
            for r, p, v in zip(group, probs, values):
                actions[r["id"]] = int(rng.choice(len(p), p=p / p.sum())) if sample else int(np.argmax(p))
                if live[r["id"]].get("record"):
                    notes.setdefault(r["id"], []).append({"seat": r["seat"], "probs": p.tolist(), "value": float(v)})
        if on_decision:
            on_decision(open_, actions)
        pending = env.step(actions)
    return finished


def sprt(wins: int, losses: int, p0: float, p1: float, alpha: float = 0.05, beta: float = 0.05) -> str | None:
    """Wald's sequential test of win rate p0 against p1: "p0", "p1" or None (go on)."""
    llr = wins * np.log(p1 / p0) + losses * np.log((1 - p1) / (1 - p0))
    if llr >= np.log((1 - beta) / alpha):
        return "p1"
    if llr <= np.log(beta / (1 - alpha)):
        return "p0"
    return None


def paired_difference(a: dict[str, int], b: dict[str, int]) -> tuple[float, float, int]:
    """How much more often `a` won than `b` on the same games, from two outcome
    maps keyed `"<pair seed>|<seat>"`: the mean difference, its standard error,
    and the pairs it was read from.

    Both played the same seats of the same seeded games, so a game the decks
    decide comes out the same for both and cancels; what is left is the
    pilots. The unit is the seat-swapped pair, whose two games are not
    independent: the standard error is taken over pairs.
    """
    pairs: dict[str, list[int]] = {}
    for key in a.keys() & b.keys():
        pairs.setdefault(key.rsplit("|", 1)[0], []).append(a[key] - b[key])
    diffs = np.array([np.mean(d) for d in pairs.values()])
    if len(diffs) < 2:
        return 0.0, float("inf"), len(diffs)
    return float(diffs.mean()), float(diffs.std(ddof=1) / np.sqrt(len(diffs))), len(diffs)


def head_to_head(
    a: CompactPolicy,
    b: CompactPolicy,
    env: VectorEnv,
    games: int = 620,
    seed: str = "h2h",
    concurrent: int = 240,
    gate: float | None = None,
    margin: float = 0.05,
    decks: str = "all",
    deck_filter: DeckFilter = DeckFilter(),
    rust_frozen: bool | None = None,
    sample: bool = False,
    traces: Path | None = None,
    trace_games: str = "losses",
    checkpoint: str | None = None,
) -> dict:
    """Paired games between two checkpoints: `a`'s win rate against `b`.

    Each pairing and seed is played twice, `a` on p1's deck and seat and then
    on p2's, so deck strength and the first-player edge cancel. When `sample`
    is False (default), both play greedily, so a checkpoint against itself
    scores exactly 0.5.

    With `traces`, games `a` lost (or all, with `trace_games="all"`) are
    written there as traces the app replays, with `index.json` listing each
    game's steepest drops in `a`'s win estimate: see `traces.py`. Recording
    traces forces Python-stepped scoring so per-decision `notes` are captured.

    With `gate`, the question is only whether `a` clears it, and the games
    stop as soon as a sequential test between `gate - margin` and `gate +
    margin` decides (`passed`); a clear result takes a fraction of `games`.
    One that is still open at `games` is decided on the rate against `gate`.
    The test treats games as independent, which the seat-swapped pairs are
    not quite: it errs slightly towards stopping early.

    `decks` limits the games to one kind of pairing (`all`, `featured`,
    `starter`, or `cross`). Within a division fewer pairs split 1-1 on deck
    strength alone, so the same number of games says more about which
    checkpoint plays better.
    """
    specs = []
    for p1, p2, game_seed in pairings(env, games, seed, decks, deck_filter):
        for seats in ({"p1": "a", "p2": "b"}, {"p1": "b", "p2": "a"}):
            specs.append({
                "p1": p1, "p2": p2, "seed": game_seed, "rules": "none", "seats": seats,
                **({"record": True} if traces else {}),
            })
    started = time.perf_counter()

    def tally(finished: list[dict]) -> tuple[int, int, int]:
        wins = losses = truncated = 0
        for game in finished:
            if game["truncated"]:
                truncated += 1
            elif game["spec"]["seats"][game["winner"]] == "a":
                wins += 1
            else:
                losses += 1
        return wins, losses, truncated

    def enough(finished: list[dict]) -> bool:
        wins, losses, _ = tally(finished)
        return sprt(wins, losses, gate - margin, gate + margin) is not None

    finished = play(
        env, specs, {"a": a, "b": b}, sample=sample, concurrent=concurrent,
        enough=enough if gate is not None else None,
        rust_frozen=False if traces else rust_frozen,
    )
    if traces:
        traces.mkdir(parents=True, exist_ok=True)
        written: list[dict] = []
        for game in finished:
            if game["truncated"] or "trace" not in game:
                continue
            seats = game["spec"]["seats"]
            seat = "p1" if seats["p1"] == "a" else "p2"
            other = "p2" if seat == "p1" else "p1"
            won = game["winner"] == seat
            if trace_games == "all" or not won:
                name = f'{game["spec"]["seed"]}-{seat}.jsonl'
                written.append({
                    "file": name,
                    "deck": game["spec"][seat],
                    "opponent": game["spec"][other],
                    "decisions": write_trace(game, traces / name, checkpoint),
                })
        (traces / "index.json").write_text(json.dumps(rank(written), indent=1))
    wins, losses, truncated = tally(finished)
    # `a`'s record by the deck it piloted: whether it holds its own on every
    # deck, not only on average.
    per_deck: dict[str, list[int]] = {}
    for game in finished:
        if not game["truncated"]:
            seats = game["spec"]["seats"]
            seat = "p1" if seats["p1"] == "a" else "p2"
            per_deck.setdefault(game["spec"][seat], []).append(int(game["winner"] == seat))
    played = wins + losses
    rate = wins / max(1, played)
    extra = {}
    if gate is not None:
        verdict = sprt(wins, losses, gate - margin, gate + margin)
        extra["passed"] = verdict == "p1" if verdict else rate >= gate
    return {
        **extra,
        "games": played,
        "wins": wins,
        "win_rate": rate,
        "ci95": 1.96 * (rate * (1 - rate) / max(1, played)) ** 0.5,
        "truncated": truncated,
        "seconds": time.perf_counter() - started,
        "per_deck": {deck: float(np.mean(r)) for deck, r in per_deck.items()},
        "per_deck_n": {deck: len(r) for deck, r in per_deck.items()},
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint")
    parser.add_argument("--against", required=True, help="a second checkpoint for paired head-to-head")
    parser.add_argument("--games", type=int, default=620)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--concurrent", type=int, default=240)
    parser.add_argument("--sample", action="store_true", help="sample instead of argmax")
    parser.add_argument("--seed", default="eval")
    parser.add_argument(
        "--decks", choices=["all", "featured", "starter", "cross"], default="all",
        help="play every pairing, or only one kind: featured vs featured, starter vs starter, or cross",
    )
    parser.add_argument("--only-decks", help="a deck list file: only pairings with at least one of its decks")
    parser.add_argument("--exclude-decks", help="a deck list file: only pairings with none of its decks")
    parser.add_argument("--both-decks", action="store_true",
                        help="with --only-decks: both decks of the pairing have to be in the list")
    parser.add_argument("--out", help="write the full result as JSON")
    parser.add_argument("--traces", help="a directory: write the games lost as traces the app replays")
    parser.add_argument("--trace-games", choices=["losses", "all"], default="losses")
    parser.add_argument(
        "--rust-frozen", action="store_true",
        help="run model-vs-model head-to-head games purely inside Rust worker threads (0 Python step round-trips)",
    )
    args = parser.parse_args()
    deck_filter = DeckFilter.from_files(args.only_decks, args.exclude_decks, args.both_decks)
    rust_frozen = bool(args.rust_frozen or os.environ.get("SYS1_RUST_FROZEN") == "1")

    policy = CompactPolicy(Path(args.checkpoint))
    other = CompactPolicy(Path(args.against))
    env = VectorEnv(args.workers)
    try:
        result = head_to_head(
            policy, other, env, args.games, args.seed, args.concurrent, decks=args.decks,
            deck_filter=deck_filter, rust_frozen=rust_frozen, sample=args.sample,
            traces=Path(args.traces) if args.traces else None, trace_games=args.trace_games,
            checkpoint=args.checkpoint,
        )
    finally:
        env.close()
    if args.out:
        Path(args.out).write_text(
            json.dumps({"checkpoint": args.checkpoint, "against": args.against, **result}, indent=1)
        )
    print(
        f"{result['games']} paired games: {args.checkpoint} won {result['wins']}, win rate "
        f"{result['win_rate']:.3f} ± {result['ci95']:.3f} against {args.against} "
        f"({result['truncated']} truncated, {result['seconds']:.0f}s)"
    )


if __name__ == "__main__":
    main()
