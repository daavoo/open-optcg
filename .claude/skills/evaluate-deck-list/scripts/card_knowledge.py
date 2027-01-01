"""How much has the model learned each card: how far its card-table row has
moved from the table the compact models started from, against every card's.

    cd ml && .venv/bin/python ../.claude/skills/evaluate-deck-list/scripts/card_knowledge.py \
        checkpoints/v58-ppo/final OP16-069 OP09-119 --start checkpoints/v57-ppo/final [--adapter ...]

A row that has barely moved is a card the model knows only by its start (a
card no training list plays, or one added to a list recently). A deck adapter
trains rows only with `compact_ppo --train-cards`; `--adapter` reads its rows.
"""
import argparse
from pathlib import Path
import numpy as np
from safetensors.numpy import load_file
import sys
sys.path.insert(0, ".")
from sys1.compact import load_card_vectors, load_card_vocab  # noqa: E402

parser = argparse.ArgumentParser()
parser.add_argument("checkpoint")
parser.add_argument("cards", nargs="+")
parser.add_argument("--adapter")
parser.add_argument("--start", required=True, help="the checkpoint to measure movement from (same model width), e.g. the one this run warm-started from")
args = parser.parse_args()


def table(path: str) -> dict[str, np.ndarray]:
    """Card number -> embedding row. A checkpoint trained over card vectors
    has no per-card rows; its table is the projection of those vectors."""
    ckpt = Path(path)
    w = load_file(str(ckpt / "weights.safetensors"))
    if "card.weight" in w:
        rows = w["card.weight"].astype(np.float32)
    elif "card_vec_proj.weight" in w:
        rows = load_card_vectors(ckpt) @ w["card_vec_proj.weight"].astype(np.float32).T + w["card_vec_proj.bias"].astype(np.float32)
    else:
        raise SystemExit(f"{ckpt} holds no card table (an adapter that does not train cards?)")
    return dict(zip(load_card_vocab(ckpt), rows))


start, now = table(args.start), table(args.adapter or args.checkpoint)
cards = sorted(set(start) & set(now))
if len(start[cards[0]]) != len(now[cards[0]]):
    raise SystemExit(f"--start has width {len(start[cards[0]])}, the checkpoint {len(now[cards[0]])}: pick a start of the same model size")
moved = np.array([np.linalg.norm(now[c] - start[c]) for c in cards])
print(f"every card: median moved {np.median(moved):.3f}, 90th percentile {np.percentile(moved, 90):.3f}")
for c in args.cards:
    i = cards.index(c)
    print(f"{c}: moved {moved[i]:.3f} (more than {100 * (moved < moved[i]).mean():.0f}% of cards)")
