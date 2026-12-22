"""Analytical truncated-SVD LoRA warm-rebase onto a new generalist base.

    .venv/bin/python -m sys1.rebase_adapter checkpoints/cycle/adapters/round-4/ST38-001/adapter/final \\
        --new-base checkpoints/cycle/base/round-5/final \\
        --out checkpoints/cycle/adapters/round-5/ST38-001/rebased

When the generalist trunk advances from `W_old` to `W_new` within the same
architecture, resetting every specialist's LoRA to `B = 0` discards the
specialist residual that the generalist has not yet absorbed. Given an existing
LoRA checkpoint (`W_spec = W_old + scale_old * B_old @ A_old`), the remaining
specialist residual over `W_new` is:

    Delta = damping * (W_spec - W_new)

Notice that wherever `W_new` already moved toward `W_spec`, `W_spec - W_new`
shrinks automatically, subtracting off the absorbed portion. Factoring
`Delta / scale_new` via truncated rank-`r` SVD initializes `(A_new, B_new)` on
`W_new` as a standard LoRA checkpoint that `compact_ppo --init <rebased> --lora r`
continues from directly.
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
    )


def rebase_lora(
    old_adapter: Path,
    new_base: Path,
    out: Path,
    rank: int | None = None,
    alpha: float | None = None,
    damping: float = 0.85,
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

    for key, w_new in list(new_w.items()):
        if not (key.endswith(".weight") and w_new.ndim == 2):
            continue
        module = key[: -len(".weight")]
        if module in ("card", "zone", "type", "kind") or not lora_target(module):
            continue
        out_dim, in_dim = w_new.shape
        a_key, b_key = f"{module}.lora_a", f"{module}.lora_b"
        w_old = adapter_w.get(key)
        a_old = adapter_w.get(a_key)
        b_old = adapter_w.get(b_key)
        if (w_old is not None and a_old is not None and b_old is not None
                and w_old.shape == w_new.shape):
            w_spec = w_old + old_scale * (b_old @ a_old)
            delta = damping * (w_spec - w_new)
            norm = float(np.linalg.norm(delta))
            if norm > 1e-8:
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

    out_cfg = {
        **new_cfg,
        "init": str(new_base),
        "lora": {"rank": r, "alpha": a_val, "base": str(new_base)},
        "rebased_from": {"adapter": str(old_adapter), "damping": damping, "layers": rebased_layers},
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
    parser.add_argument("--damping", type=float, default=0.85)
    args = parser.parse_args()

    ok = rebase_lora(
        Path(args.old_adapter),
        Path(args.new_base),
        Path(args.out),
        rank=args.rank,
        alpha=args.alpha,
        damping=args.damping,
    )
    if not ok:
        raise SystemExit("incompatible architectures between old adapter base and --new-base")
    print(f"rebased {args.old_adapter} onto {args.new_base} -> {args.out}", flush=True)


if __name__ == "__main__":
    main()
