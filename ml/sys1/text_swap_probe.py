"""Text-swap sensitivity probe (Gate 1 of TEXT-ENCODER-PLAN.md).

    .venv/bin/python -m sys1.text_swap_probe checkpoints/<run>/iter-0010 --card OP18-004

Verifies that a `CardTextEncoder`-backed compact checkpoint actually reads a
card's printed text rather than memorising its row ID:
  1. Scores a real decision containing `--card` in hand under its normal text.
  2. Replaces *only* that card's tokenised text with a vanilla text (same stats,
     no effect text) and with an explicit Rush text, and re-scores the exact
     same decision without changing any other input or weight.
  3. Reports the probability delta on playing `--card` and the L1 policy shift.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import mlx.core as mx
import numpy as np

from .compact import CompactPolicy, DATA
from .text import DEFAULT_PACK, card_text, load_card_table, load_printed_text, tokenizer


def encode_one(text: str, max_len: int) -> np.ndarray:
    tok = tokenizer()
    ids = np.zeros((max_len,), dtype=np.int32)
    seq = tok.encode(text, add_special_tokens=False).ids[:max_len]
    if seq:
        ids[: len(seq)] = seq
    return ids


def score_with_override(policy: CompactPolicy, decision: dict, card_row: int, token_ids: np.ndarray) -> tuple[np.ndarray, float]:
    base_ids = np.array(policy.card_ids)
    swapped = base_ids.copy()
    swapped[card_row] = token_ids
    policy.model.refresh_card_cache(mx.array(swapped))
    policy._forward = mx.compile(lambda b: policy.model(b), inputs=[policy.model.state])
    (probs,), (value,) = policy.score([decision])
    # Restore original cache.
    policy.model.refresh_card_cache(policy.card_ids)
    policy._forward = mx.compile(lambda b: policy.model(b), inputs=[policy.model.state])
    return probs, float(value)


def make_synthetic_decision(card_row: int) -> dict:
    """Minimal valid compact decision with `card_row` in hand (zone 2) and two
    options: pass (type 0) vs play that card (type 1, ptr1 -> card 0)."""
    from .compact import CARD_NUMBERS, GLOBAL_NUMBERS, OPTION_NUMBERS

    glob = np.zeros((GLOBAL_NUMBERS,), dtype=np.float32)
    glob[0] = 0.5  # turn progress
    glob[1] = 0.5  # active DON!!
    card = np.zeros((2 + CARD_NUMBERS,), dtype=np.float32)
    card[0] = card_row
    card[1] = 2  # my-hand
    opt_pass = np.zeros((5 + OPTION_NUMBERS,), dtype=np.float32)
    opt_pass[0] = 0
    opt_pass[1] = 0
    opt_pass[2:5] = -1
    opt_play = np.zeros((5 + OPTION_NUMBERS,), dtype=np.float32)
    opt_play[0] = 1
    opt_play[1] = 1
    opt_play[2] = 0  # ptr1 -> card 0
    opt_play[3] = -1
    opt_play[4] = card_row
    return {"compact": {"global": glob, "cards": np.stack([card]), "options": np.stack([opt_pass, opt_play])}}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("checkpoint")
    parser.add_argument("--card", default="OP18-004", help="card number whose text is swapped")
    args = parser.parse_args()

    policy = CompactPolicy(Path(args.checkpoint))
    if policy.model.text_encoder is None or policy.card_ids is None:
        raise SystemExit(f"{args.checkpoint} does not use CardTextEncoder")

    facts = load_card_table(DATA / "cards.json")
    printed = load_printed_text(DEFAULT_PACK)
    numbers = sorted(facts)
    if args.card not in facts:
        raise SystemExit(f"{args.card} not found in {DATA / 'cards.json'}")
    row = numbers.index(args.card)
    max_len = policy.model.text_encoder.max_len

    original_text = card_text(args.card, facts[args.card], printed)
    vanilla_text = card_text(args.card, facts[args.card], {})
    rush_text = vanilla_text + "\n[Rush] (This card can attack on the turn in which it is played.)"

    decision = make_synthetic_decision(row)
    p_orig, v_orig = score_with_override(policy, decision, row, encode_one(original_text, max_len))
    p_van, v_van = score_with_override(policy, decision, row, encode_one(vanilla_text, max_len))
    p_rush, v_rush = score_with_override(policy, decision, row, encode_one(rush_text, max_len))

    l1_van = float(np.abs(p_orig - p_van).sum())
    l1_rush = float(np.abs(p_van - p_rush).sum())
    print(f"card={args.card} (row {row})")
    print(f"  original : play={p_orig[1]:.4f}  value={v_orig:+.4f}")
    print(f"  vanilla  : play={p_van[1]:.4f}  value={v_van:+.4f}  (L1 vs orig={l1_van:.4f})")
    print(f"  +rush    : play={p_rush[1]:.4f}  value={v_rush:+.4f}  (L1 vs van ={l1_rush:.4f})")
    if l1_van == 0.0 and l1_rush == 0.0:
        raise SystemExit("FAIL: policy output is invariant to card text swap")
    print("PASS: policy output responds to card text swap")


if __name__ == "__main__":
    main()
