"""Warm-start a `CardTextEncoder` checkpoint from an existing per-card-table
compact checkpoint (`card.weight`).

    .venv/bin/python -m sys1.warmstart_text_encoder \
        checkpoints/v34-ppo/league/iter-0040 \
        checkpoints/gate2-init \
        --exclude-prefix OP18-

Without warm-start, dropping `card.weight` and plugging a randomly initialised
`CardTextEncoder` into a trained `CompactScorer` destroys the policy on
iteration 1 (~1% vs init) and causes the card-facts loss to trip PPO's KL guard
after 2 steps.

This script fits `CardTextEncoder` + `card_facts_head` on the training cards'
`card.weight` rows (and `card_facts`) in ~30 seconds, while keeping any
`--exclude-prefix` cards (e.g. `OP18-` for Gate 2) strictly out of the
regression loss so they remain genuinely unseen. The resulting checkpoint has
no `card.weight` table and starts PPO near full baseline strength.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
import numpy as np

from .card_text_encoder import (
    CardTextEncoder,
    DEFAULT_MAX_LEN,
    encode_card_facts,
    encode_card_table,
)
from .compact import (
    CARD_NUMBERS,
    COMPACT_VERSION,
    DATA,
    GLOBAL_NUMBERS,
    OPTION_NUMBERS,
    ZONES,
    CompactScorer,
    load_widened,
)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", help="source compact checkpoint with card.weight")
    parser.add_argument("out", help="output text-encoder checkpoint")
    parser.add_argument("--layers", type=int, default=2)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--max-len", type=int, default=DEFAULT_MAX_LEN)
    parser.add_argument("--steps", type=int, default=400)
    parser.add_argument("--batch", type=int, default=256)
    parser.add_argument("--lr", type=float, default=1e-3)
    parser.add_argument("--facts-weight", type=float, default=0.5)
    parser.add_argument("--min-norm", type=float, default=0.05,
                        help="skip source card rows whose L2 norm is below this (untrained/grown rows)")
    parser.add_argument("--exclude-prefix", nargs="*", default=[],
                        help="card number prefixes held out from warm-start fitting (e.g. OP18-)")
    parser.add_argument("--seed", type=int, default=0)
    args = parser.parse_args()

    source, out = Path(args.source), Path(args.out)
    config = json.loads((source / "config.json").read_text())
    src_weights = dict(mx.load(str(source / "weights.safetensors")))
    if "card.weight" not in src_weights:
        raise SystemExit(f"{source} has no card.weight")
    target_table = np.array(src_weights["card.weight"], dtype=np.float32)

    cards = sorted(json.loads((DATA / "cards.json").read_text()))
    ids_np, vocab = encode_card_table(DATA / "cards.json", max_len=args.max_len)
    facts_np = encode_card_facts(DATA / "cards.json", DATA / "card-features.json")
    n_cards = len(cards)
    if target_table.shape[0] != n_cards + 1:
        raise SystemExit(f"source card.weight has {target_table.shape[0]} rows; cards.json has {n_cards}")

    norms = np.linalg.norm(target_table[:n_cards], axis=1)
    prefixes = tuple(args.exclude_prefix)
    train_rows = [
        i for i, num in enumerate(cards)
        if norms[i] >= args.min_norm and not (prefixes and num.startswith(prefixes))
    ]
    held_rows = [
        i for i, num in enumerate(cards)
        if norms[i] >= args.min_norm and prefixes and num.startswith(prefixes)
    ]
    print(
        f"warm-starting CardTextEncoder from {source}: "
        f"{len(train_rows)} train cards, {len(held_rows)} held-out cards (prefixes={prefixes})",
        flush=True,
    )

    d = int(config["d"])
    meta = {"vocab": vocab, "d": d, "layers": args.layers, "heads": args.heads, "max_len": args.max_len}
    mx.random.seed(args.seed)
    encoder = CardTextEncoder(vocab=vocab, d=d, layers=args.layers, heads=args.heads, max_len=args.max_len)
    facts_head = nn.Linear(d, facts_np.shape[1])

    class Wrapper(nn.Module):
        def __init__(self):
            super().__init__()
            self.encoder = encoder
            self.facts_head = facts_head

    wrap = Wrapper()
    # Set the unknown vector directly from the source's unknown row.
    encoder.unknown = mx.array(target_table[n_cards])

    schedule = optim.cosine_decay(args.lr, args.steps, args.lr / 20)
    opt = optim.AdamW(learning_rate=schedule, weight_decay=0.01)

    ids_mx = mx.array(ids_np)
    target_mx = mx.array(target_table)
    facts_mx = mx.array(facts_np)

    def loss_fn(m: Wrapper, idx: mx.array):
        pred = m.encoder(ids_mx[idx])
        vec_loss = ((pred - target_mx[idx]) ** 2).mean()
        f_pred = m.facts_head(pred)
        f_loss = ((f_pred - facts_mx[idx]) ** 2).mean()
        return vec_loss + args.facts_weight * f_loss, (vec_loss, f_loss)

    grad_fn = nn.value_and_grad(wrap, loss_fn)
    rng = np.random.default_rng(args.seed)
    train_arr = np.array(train_rows, dtype=np.int32)
    t0 = time.perf_counter()

    for step in range(1, args.steps + 1):
        batch_idx = mx.array(rng.choice(train_arr, size=min(args.batch, len(train_arr)), replace=False))
        (loss, (v_loss, f_loss)), grads = grad_fn(wrap, batch_idx)
        grads, _ = optim.clip_grad_norm(grads, 1.0)
        opt.update(wrap, grads)
        mx.eval(wrap.parameters(), opt.state, loss, v_loss, f_loss)
        if step in (1, 50, 100, 200, 300, args.steps):
            print(
                f"  step {step:4d}/{args.steps}  vec_mse={v_loss.item():.4f}  facts_mse={f_loss.item():.4f}  "
                f"({time.perf_counter() - t0:.1f}s)",
                flush=True,
            )

    # Check cosine similarity on train cards (and held-out cards if source had trained rows for them)
    all_pred = np.array(encoder.encode_all(ids_mx).astype(mx.float32))
    cos = np.sum(all_pred[:n_cards] * target_table[:n_cards], axis=1) / (
        np.linalg.norm(all_pred[:n_cards], axis=1) * np.maximum(norms, 1e-8) + 1e-8
    )
    print(f"train cosine mean={cos[train_arr].mean():.4f}  p10={np.quantile(cos[train_arr], 0.1):.4f}", flush=True)
    if held_rows:
        held_arr = np.array(held_rows, dtype=np.int32)
        print(f"held-out cosine mean={cos[held_arr].mean():.4f}  p10={np.quantile(cos[held_arr], 0.1):.4f}", flush=True)

    # Assemble the full CompactScorer checkpoint with the warm-started encoder.
    new_config = {
        **config,
        "compact_version": COMPACT_VERSION,
        "zones": ZONES,
        "globals": GLOBAL_NUMBERS,
        "options": OPTION_NUMBERS,
        "card_numbers": CARD_NUMBERS,
        "cards": n_cards,
        "text_encoder": meta,
        "card_facts_dim": int(facts_np.shape[1]),
        "warmstart_from": str(source),
        "warmstart_excluded_prefixes": list(prefixes),
    }
    model = CompactScorer(
        n_cards, d, int(config["layers"]), int(config["heads"]),
        aux=int(config.get("aux", 0)), text_encoder=encoder, facts_dim=int(facts_np.shape[1]),
    )
    load_widened(model, source / "weights.safetensors", strict=False)
    model.text_encoder = encoder
    model.card_facts_head.weight = facts_head.weight
    model.card_facts_head.bias = facts_head.bias
    mx.eval(model.parameters())

    out.mkdir(parents=True, exist_ok=True)
    model.save_weights(str(out / "weights.safetensors"))
    np.save(out / "card_text_ids.npy", ids_np)
    (out / "config.json").write_text(json.dumps(new_config, indent=1))
    print(f"wrote {out}", flush=True)


if __name__ == "__main__":
    main()
