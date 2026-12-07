"""How often the experimental compact inputs are active in ordinary games.

Run with every feature enabled so one v49 pass can census all of them. The old
checkpoint drops the added columns and zones, so the probe does not alter play.

  SYS1_COMPACT_FEATURES=next-don,life-order,replacements \
    .venv/bin/python -m sys1.encoding_probe checkpoints/v49-teacher-ppo/league/iter-0010
"""

import argparse
import json
from pathlib import Path

from .compact import CARD_INDEX, V8_CARD_NUMBERS, CompactPolicy
from .env import VectorEnv
from .evaluate import play_vs_rules


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint")
    parser.add_argument("--games", type=int, default=160)
    parser.add_argument("--seed", default="v7-encoding-census")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--concurrent", type=int, default=96)
    parser.add_argument("--out")
    args = parser.parse_args()

    counts = {
        "decisions": 0,
        "rest_lock": 0,
        "refresh_lock": 0,
        "next_don": 0,
        "replacements": 0,
        "face_up_life": 0,
        "multiple_face_up_life": 0,
    }

    def census(results, _actions) -> None:
        for result in results:
            compact = result["compact"]
            cards = compact["cards"]
            glob = compact["global"]
            counts["decisions"] += 1
            counts["rest_lock"] += int((cards[:, CARD_INDEX + V8_CARD_NUMBERS - 2] != 0).any())
            counts["refresh_lock"] += int((cards[:, CARD_INDEX + V8_CARD_NUMBERS - 1] != 0).any())
            counts["next_don"] += int((glob[45:47] != 0).any())
            counts["replacements"] += int((glob[47:49] != 0).any())
            ordered = cards[(cards[:, 1] == 28) | (cards[:, 1] == 29)]
            counts["face_up_life"] += int(len(ordered) > 0)
            counts["multiple_face_up_life"] += int(len(ordered) > 2)

    env = VectorEnv(args.workers)
    try:
        result = play_vs_rules(
            CompactPolicy(Path(args.checkpoint)),
            env,
            games=args.games,
            seed=args.seed,
            concurrent=args.concurrent,
            on_decision=census,
        )
    finally:
        env.close()
    n = counts["decisions"]
    report = {
        **result,
        "activation": counts,
        "rates": {k: v / n for k, v in counts.items() if k != "decisions"},
    }
    print(json.dumps(report, indent=1))
    if args.out:
        Path(args.out).write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
