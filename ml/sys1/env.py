"""Vectorized game environment backed by RustVectorEnv.

All stepping, compact v10 feature encoding, trace recording, TableSnapshot
export/import, and frozen-scorer self-play run natively in Rust
(`rust_env.RustVectorEnv`).
"""

from __future__ import annotations

from .rust_env import RustVectorEnv as VectorEnv, record_failures

__all__ = ["VectorEnv", "record_failures"]
