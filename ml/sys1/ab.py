"""The A/B: does facing the specialists make a better generalist?

Two arms from the same base, on the same recipe and the same budget. The
treatment seats the specialist of the Leader whose deck the opponent drew
(`--opponent-adapters`, what the cycle's generalist recipe does); the control
seats the base, as the generalist rounds before it did. Each arm is confirmed
against the base it continued from, and the two against each other, on a fresh
seed -- the pair is the claim: a generalist trained against the adapters is
worth more than one trained without them.

    python -m sys1.ab [--dry-run]

Writes `checkpoints/cycle/ab/{treatment,control}` (resumable, one `train.ok`
each) and `ab/summary.json`. Nothing here moves the cycle's base.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import cycle as C

ARMS = ("treatment", "control")
CONFIRM_GAMES = C.GENERALIST_CONFIRM_GAMES


def root() -> Path:
    return C.ROOT / "ab"


def command(arm: str, base: str, out: Path, adapters: Path) -> list:
    """The generalist recipe, with the specialists at the opponent seat in the
    treatment arm and the base there in the control."""
    command = C.py("sys1.compact_ppo", "--init", base, "--out", out,
                   "--league-seed", base,
                   "--deck-weights", C.DECK_WEIGHTS,
                   "--opponent-weights", C.META_STATS,
                   "--replay-starts", C.REPLAY_STARTS)
    if arm == "treatment":
        command += ["--opponent-adapters", adapters]
    return command + C.flags(C.GENERALIST)


def train(arm: str, base: str, adapters: Path, dry_run: bool) -> Path:
    out = root() / arm
    out.mkdir(parents=True, exist_ok=True)
    if not (out / "train.ok").exists():
        C.run(command(arm, base, out, adapters), dry_run)
        if not dry_run:
            (out / "train.ok").touch()
    return out / "final"


def specialist_decks(state: dict) -> Path:
    """Every deck of a Leader that has a specialist: the seats the treatment
    arm's opponent pool changes, so where its gain would be concentrated."""
    leaders = set(state["adapters"])
    mapping = json.loads(C.DECK_LEADERS.read_text())
    decks = sorted(deck for deck, leader in mapping.items() if leader in leaders)
    path = root() / "specialist-decks.txt"
    path.write_text("\n".join(decks) + "\n")
    return path


def duel(left: Path, right: Path, path: Path, seed: str, dry_run: bool,
         only: Path | None = None) -> dict:
    if not path.exists():
        extra = ["--only-decks", only] if only else []
        C.run(C.py("sys1.evaluate", left, "--against", right, "--games", CONFIRM_GAMES,
                   "--workers", 10, "--seed", seed, "--out", path, *extra), dry_run)
    return json.loads(path.read_text()) if path.exists() else {}

def main() -> None:
    parser = argparse.ArgumentParser(description="generalist A/B: adapters at the opponent seat")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    state = C.load_state()
    base = state["base"]
    if not base or not Path(base).exists():
        raise SystemExit("ab: no base to continue from")
    root().mkdir(parents=True, exist_ok=True)
    adapters = C.write_map(C.adapters_map(state), root() / "opponent-adapters.json")
    C.log(f"A/B over {base}, {len(state['adapters'])} specialists, {CONFIRM_GAMES} games a read")

    decks = specialist_decks(state)
    summary = {"base": base, "arms": {}, "treatment_vs_control": {},
               "on_specialist_decks": {}}
    for arm in ARMS:
        final = train(arm, base, adapters, args.dry_run)
        summary["arms"][arm] = duel(final, Path(base), root() / f"{arm}-vs-base.json",
                                    f"ab-{arm}", args.dry_run)
    treatment, control = root() / "treatment" / "final", root() / "control" / "final"
    summary["treatment_vs_control"] = duel(treatment, control,
                                           root() / "treatment-vs-control.json",
                                           "ab-head", args.dry_run)
    summary["on_specialist_decks"] = {
        "treatment_vs_control": duel(treatment, control,
                                     root() / "specialist-treatment-vs-control.json",
                                     "ab-spec", args.dry_run, only=decks)}

    if args.dry_run:
        return
    (root() / "summary.json").write_text(json.dumps(summary, indent=1) + "\n")
    for arm in ARMS:
        read = summary["arms"][arm]
        C.log(f"{arm} vs base: {read.get('win_rate', 0):.4f} +- {read.get('ci95', 0):.4f}")
    head = summary["treatment_vs_control"]
    C.log(f"treatment vs control: {head.get('win_rate', 0):.4f} +- {head.get('ci95', 0):.4f}")
    spec = summary["on_specialist_decks"]["treatment_vs_control"]
    C.log(f"on the specialists' decks: {spec.get('win_rate', 0):.4f} +- {spec.get('ci95', 0):.4f}")


if __name__ == "__main__":
    main()
