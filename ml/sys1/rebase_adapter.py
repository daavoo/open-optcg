"""Rank-preserving LoRA warm-rebase onto a new generalist base.

    .venv/bin/python -m sys1.rebase_adapter checkpoints/cycle/adapters/round-6/ST37-001/adapter/final \\
        --new-base checkpoints/cycle/base/round-7/final \\
        --out checkpoints/cycle/adapters/round-7/ST37-001/rebased

When the generalist trunk advances from `W_old` to `W_new` within the same
architecture, resetting every specialist's LoRA to `B = 0` discards the
specialist residual `Delta_spec = scale_old * B_old @ A_old` that the generalist
has not yet absorbed. Subtracting `W_new - W_old` directly (`W_spec - W_new`)
would project `-Delta_gen` into the LoRA and erase new generalist capabilities
orthogonal to `Delta_spec` (such as newly activated input features). Instead, we
subtract only the positive scalar projection of `Delta_gen = W_new - W_old` onto
`Delta_spec`:

    absorbed = clip(<Delta_gen, Delta_spec> / ||Delta_spec||_F^2, 0, 1)
    Delta    = damping * (1 - absorbed) * Delta_spec

When the target rank matches `old_rank`, rescaling `(A_old, B_old)` by
`sqrt(damping * (1 - absorbed) * scale_old / scale_new)` preserves the exact
low-rank subspace with zero erasure of `W_new`; when ranks differ, truncated
rank-`r` SVD factors `Delta / scale_new`.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import mlx.core as mx
import numpy as np

from .compact import CARD_VECTORS_FILE, lora_target


def same_architecture(old_base_cfg: dict, new_base_cfg: dict) -> bool:
    keys = ("d", "layers", "heads", "cards")
    return (
        all(old_base_cfg.get(k) == new_base_cfg.get(k) for k in keys)
        and bool(old_base_cfg.get("leader_adaln", False)) == bool(new_base_cfg.get("leader_adaln", False))
        and bool(old_base_cfg.get("opp_leader_adaln", False)) == bool(new_base_cfg.get("opp_leader_adaln", False))
    )


def rebase_lora(
    old_adapter: Path,
    new_base: Path,
    out: Path,
    rank: int | None = None,
    alpha: float | None = None,
    damping: float = 0.95,
    lora_inputs: bool | None = None,
) -> bool:
    """Write a warm-rebased LoRA checkpoint to `out` if `old_adapter`'s base and
    `new_base` share architecture; return False when architectures differ so the
    caller can fall back to on-policy teacher warm-distillation."""
    old_adapter = old_adapter.resolve()
    new_base = new_base.resolve()
    adapter_cfg = json.loads((old_adapter / "config.json").read_text())
    lora_meta = adapter_cfg.get("lora")
    if not lora_meta:
        return False

    new_cfg = json.loads((new_base / "config.json").read_text())
    if new_cfg.get("lora"):
        raise ValueError(f"new_base {new_base} is a LoRA checkpoint, expected base trunk")

    old_base_path = Path(lora_meta.get("base", adapter_cfg.get("init", "")))
    if not old_base_path.is_absolute():
        ml_dir = Path(__file__).resolve().parents[1]
        old_base_path = (ml_dir / old_base_path).resolve()
    if old_base_path.exists():
        old_base_cfg = json.loads((old_base_path / "config.json").read_text())
        if not same_architecture(old_base_cfg, new_cfg):
            return False
    elif not same_architecture(adapter_cfg, new_cfg):
        return False

    r = int(rank if rank is not None else lora_meta["rank"])
    a_val = float(alpha if alpha is not None else lora_meta["alpha"])
    old_rank = int(lora_meta["rank"])
    old_scale = float(lora_meta["alpha"]) / max(old_rank, 1)
    new_scale = a_val / max(r, 1)

    adapter_w = {k: np.array(v.astype(mx.float32))
                 for k, v in dict(mx.load(str(old_adapter / "weights.safetensors"))).items()}
    new_w = {k: np.array(v.astype(mx.float32))
             for k, v in dict(mx.load(str(new_base / "weights.safetensors"))).items()}

    out_weights: dict[str, np.ndarray] = dict(new_w)
    rng = np.random.default_rng(0)
    rebased_layers = 0
    absorbed_vals: list[float] = []

    include_inputs = bool(lora_meta.get("inputs", False)) if lora_inputs is None else bool(lora_inputs)

    for key, w_new in list(new_w.items()):
        if not (key.endswith(".weight") and w_new.ndim == 2):
            continue
        module = key[: -len(".weight")]
        if module in ("card", "zone", "type", "kind") or not lora_target(module, include_inputs=include_inputs):
            continue
        out_dim, in_dim = w_new.shape
        a_key, b_key = f"{module}.lora_a", f"{module}.lora_b"
        w_old = adapter_w.get(key)
        a_old = adapter_w.get(a_key)
        b_old = adapter_w.get(b_key)
        if w_old is not None and w_old.shape[0] == out_dim and w_old.shape[1] < in_dim:
            w_old = np.concatenate(
                [w_old, np.zeros((out_dim, in_dim - w_old.shape[1]), dtype=np.float32)], axis=1
            )
        if a_old is not None and a_old.shape[1] < in_dim:
            a_old = np.concatenate(
                [a_old, np.zeros((a_old.shape[0], in_dim - a_old.shape[1]), dtype=np.float32)], axis=1
            )
        if (w_old is not None and a_old is not None and b_old is not None
                and w_old.shape == w_new.shape):
            d_spec = old_scale * (b_old @ a_old)
            spec_sq = float(np.sum(d_spec * d_spec))
            if spec_sq > 1e-16:
                d_gen = w_new - w_old
                absorbed = float(np.clip(np.sum(d_gen * d_spec) / spec_sq, 0.0, 1.0))
                absorbed_vals.append(absorbed)
                scale_factor = damping * (1.0 - absorbed) * (old_scale / new_scale)
                if scale_factor > 1e-8:
                    if a_old.shape == (r, in_dim) and b_old.shape == (out_dim, r):
                        root_f = np.float32(np.sqrt(scale_factor))
                        out_weights[a_key] = (a_old * root_f).astype(np.float32)
                        out_weights[b_key] = (b_old * root_f).astype(np.float32)
                    else:
                        delta = damping * (1.0 - absorbed) * d_spec
                        u, s, vt = np.linalg.svd(delta / new_scale, full_matrices=False)
                        k = min(r, len(s))
                        root_s = np.sqrt(np.maximum(s[:k], 0.0)).astype(np.float32)
                        b_new = np.zeros((out_dim, r), dtype=np.float32)
                        a_new = (rng.normal(0.0, in_dim ** -0.5, size=(r, in_dim))).astype(np.float32)
                        b_new[:, :k] = u[:, :k].astype(np.float32) * root_s[None, :]
                        a_new[:k, :] = root_s[:, None] * vt[:k, :].astype(np.float32)
                        out_weights[a_key] = a_new
                        out_weights[b_key] = b_new
                    rebased_layers += 1
                    continue
        out_weights[a_key] = (rng.normal(0.0, in_dim ** -0.5, size=(r, in_dim))).astype(np.float32)
        out_weights[b_key] = np.zeros((out_dim, r), dtype=np.float32)

    out.mkdir(parents=True, exist_ok=True)
    mx.save_safetensors(str(out / "weights.safetensors"), {k: mx.array(v) for k, v in out_weights.items()})
    for sidecar in ("card_text_ids.npy", CARD_VECTORS_FILE):
        if (new_base / sidecar).exists():
            shutil.copy2(new_base / sidecar, out / sidecar)

    mean_absorbed = round(float(np.mean(absorbed_vals)) if absorbed_vals else 0.0, 4)
    out_cfg = {
        **new_cfg,
        "init": str(new_base),
        "lora": {
            "rank": r,
            "alpha": a_val,
            "base": str(new_base),
            **({"inputs": True} if include_inputs else {}),
        },
        "rebased_from": {
            "adapter": str(old_adapter),
            "damping": damping,
            "layers": rebased_layers,
            "mean_absorbed": mean_absorbed,
        },
    }
    (out / "config.json").write_text(json.dumps(out_cfg, indent=1) + "\n")
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="Truncated-SVD LoRA warm-rebase onto a new generalist base")
    parser.add_argument("old_adapter", help="existing specialist LoRA checkpoint")
    parser.add_argument("--new-base", required=True, help="new generalist base checkpoint")
    parser.add_argument("--out", required=True, help="output rebased LoRA checkpoint")
    parser.add_argument("--rank", type=int, default=None)
    parser.add_argument("--alpha", type=float, default=None)
    parser.add_argument("--damping", type=float, default=0.95)
    parser.add_argument("--lora-inputs", action="store_true", default=None,
                        help="force include_inputs=True when rebasing onto new base")
    args = parser.parse_args()

    ok = rebase_lora(
        Path(args.old_adapter),
        Path(args.new_base),
        Path(args.out),
        rank=args.rank,
        alpha=args.alpha,
        damping=args.damping,
        lora_inputs=args.lora_inputs,
    )
    if not ok:
        raise SystemExit("incompatible architectures between old adapter base and --new-base")
    print(f"rebased {args.old_adapter} onto {args.new_base} -> {args.out}", flush=True)


if __name__ == "__main__":
    main()
