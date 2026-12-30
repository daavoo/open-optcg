"""Vectorized game environment backed by RustVectorEnv.

All stepping, compact v10 feature encoding, trace recording, and TableSnapshot
export/import run natively in Rust (`rust_env.RustVectorEnv`).
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = Path(__file__).resolve().parents[2]
FAILED = ROOT / "checkpoints" / "failed-games.jsonl"


def record_failures(results: list[dict]) -> list[dict]:
    """Appends every failed game in `results` to FAILED; returns `results`.

    A failed game comes back done and truncated, so the caller carries on;
    the file is how an engine bug met in a long run gets reported.
    """
    failed = [r["failed"] for r in results if "failed" in r]
    if failed:
        with FAILED.open("a") as handle:
            for entry in failed:
                handle.write(json.dumps(entry) + "\n")
    return results


class VectorEnv:
    """Primary vectorized env: always delegates to pure-Rust `RustVectorEnv`."""

    def __new__(cls, workers: int):
        from .rust_env import RustVectorEnv

        return RustVectorEnv(workers)
