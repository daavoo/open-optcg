"""Function-preserving depth growth and Leader AdaLN-Zero upgrade for CompactScorer.

    .venv/bin/python -m sys1.grow_model checkpoints/cycle/base/round-3/final \\
        checkpoints/cycle/base/round-3-6l-adaln --insert-after 1 3 \\
        --leader-adaln --samples data/distill-v3

Inserts new residual transformer blocks initialized as exact identities at
step 0: each inserted block copies its LayerNorms and first projections (`qkv`,
`ff.layers.0`) from the preceding block with a small symmetry-breaking
perturbation so step-1 backward gradients into the residual output weights are
non-zero and non-collinear, while zeroing `out.{weight,bias}` and
`ff.layers.2.{weight,bias}` so the residual branch adds identically zero at
initialization. When `--leader-adaln` is enabled, every block also receives a
zero-initialized `adaln` projection (`d -> 4 * d`) conditioned on the self
Leader's card embedding.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np
from safetensors.numpy import load_file, save_file

from .compact import (
    CARD_NUMBERS,
    CARD_VECTORS_FILE,
    CARD_VOCAB_FILE,
    COMPACT_VERSION,
    GLOBAL_NUMBERS,
    KINDS,
    OPTION_NUMBERS,
    V9_OPTION_NUMBERS,
    ZONES,
    CompactCorpus,
    CompactPolicy,
)
from .export_compact import samples


def copy_sidecar(src: Path, dst: Path, name: str) -> None:
    p = src / name
    if p.exists():
        shutil.copy2(p, dst / name)


def main() -> None:
    parser = argparse.ArgumentParser(description="Function-preserving CompactScorer growth + Leader AdaLN-Zero")
    parser.add_argument("src", help="source checkpoint directory")
    parser.add_argument("out", help="output checkpoint directory")
    parser.add_argument("--insert-after", type=int, nargs="*", default=[1, 3],
                        help="0-based source block indices after which an identity-residual block is inserted")
    parser.add_argument("--leader-adaln", action="store_true", default=True,
                        help="attach zero-initialized Leader AdaLN-Zero modulation to every block")
    parser.add_argument("--no-leader-adaln", dest="leader_adaln", action="store_false")
    parser.add_argument("--opp-leader-adaln", action="store_true", default=False,
                        help="widen AdaLN-Zero input to concat([my_leader, opp_leader]) with zero-padded opp columns")
    parser.add_argument("--widen-inputs", action="store_true", default=True,
                        help="zero-pad input projections (glob, option_num, card_num) to current COMPACT_VERSION")
    parser.add_argument("--no-widen-inputs", dest="widen_inputs", action="store_false")
    parser.add_argument("--noise", type=float, default=0.02,
                        help="relative std perturbation on inserted blocks' inner projections to break symmetry")
    parser.add_argument("--seed", type=int, default=17)
    parser.add_argument("--samples", default=None, help="optional compact corpus dir to verify step-0 parity")
    parser.add_argument("--count", type=int, default=64)
    args = parser.parse_args()

    src = Path(args.src).resolve()
    out = Path(args.out).resolve()
    config = json.loads((src / "config.json").read_text())
    if config.get("lora"):
        raise SystemExit(f"{src} is a LoRA adapter; grow a base checkpoint instead")

    old_layers = int(config["layers"])
    d = int(config["d"])
    for idx in args.insert_after:
        if idx < 0 or idx >= old_layers:
            raise SystemExit(f"--insert-after {idx} out of range for {old_layers}-layer checkpoint")

    weights = {k: np.asarray(v, dtype=np.float32) for k, v in load_file(str(src / "weights.safetensors")).items()}
    rng = np.random.default_rng(args.seed)

    new_weights: dict[str, np.ndarray] = {
        k: v for k, v in weights.items() if not k.startswith("blocks.")
    }
    if args.widen_inputs:
        for key, target_in in (
            ("glob.layers.0.weight", GLOBAL_NUMBERS),
            ("option_num.layers.0.weight", OPTION_NUMBERS),
            ("card_num.layers.0.weight", CARD_NUMBERS),
        ):
            have = new_weights[key]
            if have.shape[1] < target_in:
                pad = np.zeros((have.shape[0], target_in - have.shape[1]), dtype=np.float32)
                new_weights[key] = np.concatenate([have, pad], axis=1)
        if OPTION_NUMBERS > V9_OPTION_NUMBERS:
            for mod_name in ("v10_ptr1", "v10_ptr2", "v10_searched"):
                if f"{mod_name}.weight" not in new_weights:
                    new_weights[f"{mod_name}.weight"] = np.zeros((d, d), dtype=np.float32)
                    new_weights[f"{mod_name}.bias"] = np.zeros((d,), dtype=np.float32)

    inserts_by_idx: dict[int, int] = {}
    for idx in args.insert_after:
        inserts_by_idx[idx] = inserts_by_idx.get(idx, 0) + 1

    block_suffixes = (
        "norm1.weight", "norm1.bias",
        "qkv.weight", "qkv.bias",
        "out.weight", "out.bias",
        "norm2.weight", "norm2.bias",
        "ff.layers.0.weight", "ff.layers.0.bias",
        "ff.layers.2.weight", "ff.layers.2.bias",
    )

    use_adaln = bool(args.leader_adaln or args.opp_leader_adaln)
    adaln_in = 2 * d if args.opp_leader_adaln else d

    dst_l = 0
    layout: list[str] = []
    for src_l in range(old_layers):
        for suf in block_suffixes:
            new_weights[f"blocks.{dst_l}.{suf}"] = weights[f"blocks.{src_l}.{suf}"].copy()
        if use_adaln:
            src_adaln_w = weights.get(f"blocks.{src_l}.adaln.weight")
            src_adaln_b = weights.get(f"blocks.{src_l}.adaln.bias")
            if src_adaln_w is None:
                dst_adaln_w = np.zeros((4 * d, adaln_in), dtype=np.float32)
            elif args.opp_leader_adaln and src_adaln_w.shape[1] == d:
                dst_adaln_w = np.concatenate(
                    [src_adaln_w, np.zeros((4 * d, d), dtype=np.float32)], axis=1
                )
            else:
                dst_adaln_w = src_adaln_w.copy()
            new_weights[f"blocks.{dst_l}.adaln.weight"] = dst_adaln_w
            new_weights[f"blocks.{dst_l}.adaln.bias"] = (
                src_adaln_b.copy() if src_adaln_b is not None else np.zeros((4 * d,), dtype=np.float32)
            )
        layout.append(f"copy({src_l})")
        dst_l += 1

        for copy_k in range(inserts_by_idx.get(src_l, 0)):
            for suf in ("norm1.weight", "norm1.bias", "norm2.weight", "norm2.bias", "qkv.bias", "ff.layers.0.bias"):
                new_weights[f"blocks.{dst_l}.{suf}"] = weights[f"blocks.{src_l}.{suf}"].copy()
            for suf in ("qkv.weight", "ff.layers.0.weight"):
                base_w = weights[f"blocks.{src_l}.{suf}"]
                scale = float(np.std(base_w)) * args.noise
                noise = rng.normal(0.0, scale, size=base_w.shape).astype(np.float32) if scale > 0 else 0.0
                new_weights[f"blocks.{dst_l}.{suf}"] = (base_w + noise).astype(np.float32)
            new_weights[f"blocks.{dst_l}.out.weight"] = np.zeros((d, d), dtype=np.float32)
            new_weights[f"blocks.{dst_l}.out.bias"] = np.zeros((d,), dtype=np.float32)
            new_weights[f"blocks.{dst_l}.ff.layers.2.weight"] = np.zeros((d, 4 * d), dtype=np.float32)
            new_weights[f"blocks.{dst_l}.ff.layers.2.bias"] = np.zeros((d,), dtype=np.float32)
            if use_adaln:
                new_weights[f"blocks.{dst_l}.adaln.weight"] = np.zeros((4 * d, adaln_in), dtype=np.float32)
                new_weights[f"blocks.{dst_l}.adaln.bias"] = np.zeros((4 * d,), dtype=np.float32)
            layout.append(f"zero_res({src_l}#{copy_k})")
            dst_l += 1

    out.mkdir(parents=True, exist_ok=True)
    save_file({k: np.ascontiguousarray(v, dtype=np.float32) for k, v in new_weights.items()}, str(out / "weights.safetensors"))
    copy_sidecar(src, out, "card_text_ids.npy")
    copy_sidecar(src, out, CARD_VECTORS_FILE)
    copy_sidecar(src, out, CARD_VOCAB_FILE)

    new_config = {
        **config,
        **(
            {}
            if not args.widen_inputs
            else {
                "compact_version": COMPACT_VERSION,
                "globals": GLOBAL_NUMBERS,
                "options": OPTION_NUMBERS,
                "card_numbers": CARD_NUMBERS,
                "zones": ZONES,
                "kinds": KINDS,
            }
        ),
        "layers": dst_l,
        "leader_adaln": use_adaln,
        **({"opp_leader_adaln": True} if args.opp_leader_adaln else {}),
        "init": str(src),
        "grown_from": {"source": str(src), "old_layers": old_layers, "new_layers": dst_l, "layout": layout},
    }
    (out / "config.json").write_text(json.dumps(new_config, indent=1) + "\n")
    total_params = sum(v.size for v in new_weights.values())
    print(f"wrote {out}: {old_layers}L -> {dst_l}L (leader_adaln={use_adaln}, opp_leader_adaln={args.opp_leader_adaln}), "
          f"{total_params / 1e6:.2f}M parameters, layout={layout}", flush=True)

    if args.samples:
        corpus = CompactCorpus.load(sorted(Path(args.samples).glob("shard-*.npz"))[:1])
        src_policy = CompactPolicy(src)
        out_policy = CompactPolicy(out)
        ref_rows = samples(src_policy, corpus, args.count)
        decisions = [{"compact": row["decision"]} for row in ref_rows]
        probs_src, vals_src = src_policy.score(decisions)
        probs_new, vals_new = out_policy.score(decisions)
        max_p = max(float(np.max(np.abs(p - ps))) for p, ps in zip(probs_new, probs_src))
        max_v = max(abs(float(v) - float(vs)) for v, vs in zip(vals_new, vals_src))
        print(f"step-0 function preservation across {len(ref_rows)} decisions: "
              f"max_prob_diff={max_p:.2e}, max_val_diff={max_v:.2e}", flush=True)
        if max_p > 1e-6 or max_v > 1e-6:
            raise SystemExit(f"function-preserving growth check failed: max_p={max_p}, max_v={max_v}")


if __name__ == "__main__":
    main()
