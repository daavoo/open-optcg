"""Multi-threaded native Rust VectorEnv backed by libopen_optcg_native.

Drops in for `env.VectorEnv` when `SYS1_BACKEND=rust` is set (and games do not
use TypeScript rules agents). All stepping and compact v10 feature encoding run
in parallel on Rust threads with the Python GIL released, returning NumPy arrays
in the exact layout produced by `env.unpack`.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from .env import record_failures

REPO = Path(__file__).resolve().parents[2]


def _default_lib_path() -> Path:
    ext = "dylib" if sys.platform == "darwin" else "so"
    return REPO / "rust" / "target" / "release" / f"libopen_optcg_native.{ext}"


def _bind_lib(lib_path: Path) -> ctypes.CDLL:
    lib = ctypes.CDLL(str(lib_path))
    lib.optcg_env_new.argtypes = [
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_uint8,
        ctypes.c_char_p,
    ]
    lib.optcg_env_new.restype = ctypes.c_void_p

    lib.optcg_env_free.argtypes = [ctypes.c_void_p]
    lib.optcg_env_free.restype = None

    lib.optcg_env_reset.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.optcg_env_reset.restype = ctypes.c_void_p

    lib.optcg_env_step.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.optcg_env_step.restype = ctypes.c_void_p

    lib.optcg_result_meta_ptr.argtypes = [ctypes.c_void_p]
    lib.optcg_result_meta_ptr.restype = ctypes.POINTER(ctypes.c_uint8)

    lib.optcg_result_meta_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_meta_len.restype = ctypes.c_size_t

    lib.optcg_result_f32_ptr.argtypes = [ctypes.c_void_p]
    lib.optcg_result_f32_ptr.restype = ctypes.POINTER(ctypes.c_float)

    lib.optcg_result_f32_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_f32_len.restype = ctypes.c_size_t

    lib.optcg_result_free.argtypes = [ctypes.c_void_p]
    lib.optcg_result_free.restype = None
    return lib


def _decode_entry(entry: dict, blob: np.ndarray | None) -> dict:
    out: dict = {"id": entry["id"], "done": entry["done"], "turn": entry["turn"]}
    for key in ("seat", "winner", "starting", "truncated", "capped", "p1", "p2"):
        if key in entry:
            out[key] = entry[key]
    if "error" in entry:
        out["failed"] = {"error": entry["error"], "spec": {"id": entry["id"]}, "taken": []}
    if blob is not None and "gOff" in entry:
        g_off, g_len = entry["gOff"], entry["gLen"]
        c_off, c_count, c_w = entry["cOff"], entry["cCount"], entry["cW"]
        o_off, o_count, o_w = entry["oOff"], entry["oCount"], entry["oW"]
        out["compact"] = {
            "global": blob[g_off : g_off + g_len].copy(),
            "cards": blob[c_off : c_off + c_count * c_w].reshape(c_count, c_w).copy(),
            "options": blob[o_off : o_off + o_count * o_w].reshape(o_count, o_w).copy(),
        }
    if blob is not None and "pOff" in entry:
        p_off, p_len = entry["pOff"], entry["pLen"]
        out["privileged"] = blob[p_off : p_off + p_len].copy()
    if "next" in entry:
        out["next"] = _decode_entry(entry["next"], blob)
    return out


def _expected_source_hash() -> str:
    dirs = ("packages/cards/src", "packages/engine-core/src/mechanics")
    paths = [
        "packages/engine-core/src/static-abilities.ts",
        "packages/engine-core/src/reaction-rules.ts",
        "packages/engine-core/src/don-reactions.ts",
    ]
    for rel_dir in dirs:
        full_dir = REPO / rel_dir
        if full_dir.is_dir():
            for entry in full_dir.iterdir():
                if entry.is_file() and entry.name.endswith(".ts"):
                    paths.append(f"{rel_dir}/{entry.name}")
    paths.sort()
    h = hashlib.sha256()
    for rel in paths:
        h.update(rel.encode("utf-8"))
        h.update(b"\x00")
        h.update((REPO / rel).read_bytes())
        h.update(b"\x00")
    return h.hexdigest()


def _check_bundle_freshness(bundle_path: Path, assets_path: Path) -> None:
    if os.environ.get("SYS1_SKIP_STALENESS_CHECK") == "1":
        return
    expected = _expected_source_hash()
    for label, path in (("mechanics bundle", bundle_path), ("compact assets", assets_path)):
        if not path.is_file():
            raise RuntimeError(
                f"Missing {label} at {path}; run `pnpm rust:build` to generate it."
            )
        actual = json.loads(path.read_text(encoding="utf-8")).get("sourceHash")
        if actual != expected:
            raise RuntimeError(
                f"Stale {label} at {path} (sourceHash={actual!r}, expected={expected!r}); "
                "run `pnpm rust:build` to rebuild."
            )


class RustVectorEnv:
    def __init__(
        self,
        workers: int = 8,
        *,
        bundle_path: str | Path | None = None,
        assets_path: str | Path | None = None,
        lib_path: str | Path | None = None,
        privileged: bool | None = None,
        features: str | None = None,
    ):
        self._lib_path = Path(lib_path or os.environ.get("SYS1_RUST_LIB") or _default_lib_path())
        self._bundle = Path(bundle_path or os.environ.get("SYS1_BUNDLE") or (REPO / "dist" / "mechanics-bundle.json"))
        self._assets = Path(assets_path or os.environ.get("SYS1_COMPACT_ASSETS") or (REPO / "dist" / "compact-assets.json"))
        _check_bundle_freshness(self._bundle, self._assets)
        if privileged is None:
            privileged = os.environ.get("SYS1_PRIVILEGED") == "1"
        if features is None:
            features = os.environ.get("SYS1_COMPACT_FEATURES", "")

        self._lib = _bind_lib(self._lib_path)
        self._env = self._lib.optcg_env_new(
            str(self._bundle).encode("utf-8"),
            str(self._assets).encode("utf-8"),
            int(max(1, workers)),
            1 if privileged else 0,
            features.encode("utf-8"),
        )
        if not self._env:
            raise RuntimeError(
                f"Failed to initialize RustVectorEnv (bundle={self._bundle}, assets={self._assets})"
            )
        self._exec = ThreadPoolExecutor(max_workers=1)
        self._futures: dict[int, object] = {}
        self._next_token = 1

    def _unpack_result(self, res_ptr: int) -> list[dict]:
        try:
            meta_len = self._lib.optcg_result_meta_len(res_ptr)
            meta_ptr = self._lib.optcg_result_meta_ptr(res_ptr)
            meta_bytes = ctypes.string_at(meta_ptr, meta_len)
            payload = json.loads(meta_bytes)
            if "error" in payload:
                raise RuntimeError(payload["error"])
            f32_len = self._lib.optcg_result_f32_len(res_ptr)
            blob: np.ndarray | None = None
            if f32_len > 0:
                f32_ptr = self._lib.optcg_result_f32_ptr(res_ptr)
                blob = np.ctypeslib.as_array(f32_ptr, shape=(f32_len,))
            results = [_decode_entry(entry, blob) for entry in payload.get("results", [])]
            return record_failures(results)
        finally:
            self._lib.optcg_result_free(res_ptr)

    def _call_reset(self, specs: list[dict]) -> list[dict]:
        raw = json.dumps(specs).encode("utf-8")
        res = self._lib.optcg_env_reset(self._env, raw, len(raw))
        return self._unpack_result(res)

    def _call_step(self, actions: dict[int, int], nexts: dict[int, dict] | None) -> list[dict]:
        entries = []
        for game_id, action_idx in actions.items():
            item: dict = {"id": int(game_id), "action": int(action_idx)}
            if nexts and game_id in nexts:
                item["next"] = nexts[game_id]
            entries.append(item)
        raw = json.dumps(entries).encode("utf-8")
        res = self._lib.optcg_env_step(self._env, raw, len(raw))
        return self._unpack_result(res)

    def reset(self, specs: list[dict]) -> list[dict]:
        return self._call_reset(specs)

    def step(self, actions: dict[int, int]) -> list[dict]:
        return self._call_step(actions, None)

    def send_step(self, actions: dict[int, int], nexts: dict[int, dict] | None = None) -> list[int]:
        token = self._next_token
        self._next_token += 1
        self._futures[token] = self._exec.submit(self._call_step, dict(actions), dict(nexts) if nexts else None)
        return [token]

    def receive(self, workers: list[int]) -> list[dict]:
        results: list[dict] = []
        for token in workers:
            fut = self._futures.pop(token)
            results.extend(fut.result())
        return results

    def decks_info(self) -> dict:
        """Return deck catalog metadata matching bridge `cmd: \"decks\"`."""
        if not hasattr(self, "_decks_info"):
            assets = json.loads(self._assets.read_text())
            decks = assets["decks"]
            training_ids = list(assets["trainingDeckIds"])
            self._decks_info = {
                "decks": training_ids,
                "divisions": dict(assets.get("trainingDeckDivisions", {})),
                "variants": dict(assets.get("trainingDeckVariants", {})),
                "leaders": {
                    deck: decks[deck]["leader"] for deck in training_ids if deck in decks
                },
                "selectable": list(assets["selectableDeckIds"]),
            }
        return self._decks_info

    def close(self) -> None:
        self._exec.shutdown(wait=True)
        if getattr(self, "_env", None):
            self._lib.optcg_env_free(self._env)
            self._env = None

    def __del__(self) -> None:
        self.close()


def _uses_rules_agent(spec: dict) -> bool:
    return spec.get("rules", "none") not in (None, "", "none")


class HybridVectorEnv:
    """Routes non-rules games to RustVectorEnv and lazily sends rules games to Node.

    Pure model-vs-model runs never spawn Node workers. Mixed PPO rollouts send
    `rules == \"none\"` slots to Rust and `rules in (\"p1\", \"p2\")` slots to a small
    fallback Node `VectorEnv`, handling cross-backend `next` resets transparently.
    """

    def __init__(self, workers: int = 8):
        self._workers = max(1, workers)
        self._rust = RustVectorEnv(self._workers)
        self._node = None
        self._slot_backend: dict[int, str] = {}
        self._next_token = 1
        self._pending: dict[int, tuple[list[tuple[str, list[int]]], dict[int, tuple[dict, str]]]] = {}

    def _ensure_node(self):
        if self._node is None:
            from .env import VectorEnv

            raw = os.environ.get("SYS1_RULES_WORKERS")
            node_workers = int(raw) if raw else max(1, min(self._workers, 2))
            node_env = object.__new__(VectorEnv)
            VectorEnv.__init__(node_env, max(1, node_workers))
            self._node = node_env
        return self._node

    def decks_info(self) -> dict:
        return self._rust.decks_info()

    def reset(self, specs: list[dict]) -> list[dict]:
        rust_specs: list[dict] = []
        node_specs: list[dict] = []
        for spec in specs:
            if _uses_rules_agent(spec):
                self._slot_backend[int(spec["id"])] = "node"
                node_specs.append(spec)
            else:
                self._slot_backend[int(spec["id"])] = "rust"
                rust_specs.append(spec)
        results: list[dict] = []
        if rust_specs:
            results.extend(self._rust.reset(rust_specs))
        if node_specs:
            results.extend(self._ensure_node().reset(node_specs))
        return results

    def step(self, actions: dict[int, int]) -> list[dict]:
        return self.receive(self.send_step(actions))

    def send_step(self, actions: dict[int, int], nexts: dict[int, dict] | None = None) -> list[int]:
        rust_actions: dict[int, int] = {}
        node_actions: dict[int, int] = {}
        rust_nexts: dict[int, dict] = {}
        node_nexts: dict[int, dict] = {}
        cross_nexts: dict[int, tuple[dict, str]] = {}

        for game_id, action in actions.items():
            gid = int(game_id)
            backend = self._slot_backend.get(gid, "rust")
            if backend == "node":
                node_actions[gid] = action
            else:
                rust_actions[gid] = action
            if nexts and game_id in nexts:
                spec = nexts[game_id]
                target = "node" if _uses_rules_agent(spec) else "rust"
                if target == backend:
                    if backend == "node":
                        node_nexts[gid] = spec
                    else:
                        rust_nexts[gid] = spec
                else:
                    cross_nexts[gid] = (spec, target)

        sub_tokens: list[tuple[str, list[int]]] = []
        if rust_actions:
            sub_tokens.append(("rust", self._rust.send_step(rust_actions, rust_nexts or None)))
        if node_actions:
            sub_tokens.append(("node", self._ensure_node().send_step(node_actions, node_nexts or None)))
        token = self._next_token
        self._next_token += 1
        self._pending[token] = (sub_tokens, cross_nexts)
        return [token]

    def receive(self, workers: list[int]) -> list[dict]:
        results: list[dict] = []
        for token in workers:
            sub_tokens, cross_nexts = self._pending.pop(token)
            batch: list[dict] = []
            for backend, inner in sub_tokens:
                if backend == "rust":
                    batch.extend(self._rust.receive(inner))
                else:
                    batch.extend(self._ensure_node().receive(inner))
            if cross_nexts:
                rust_resets: list[dict] = []
                node_resets: list[dict] = []
                by_id = {int(r["id"]): r for r in batch}
                for gid, (spec, target) in cross_nexts.items():
                    entry = by_id.get(gid)
                    if entry is None or not entry.get("done"):
                        continue
                    self._slot_backend[gid] = target
                    if target == "node":
                        node_resets.append(spec)
                    else:
                        rust_resets.append(spec)
                reset_map: dict[int, dict] = {}
                if rust_resets:
                    for item in self._rust.reset(rust_resets):
                        reset_map[int(item["id"])] = item
                if node_resets:
                    for item in self._ensure_node().reset(node_resets):
                        reset_map[int(item["id"])] = item
                for gid, reset_entry in reset_map.items():
                    if gid in by_id:
                        by_id[gid]["next"] = reset_entry
            results.extend(batch)
        return results

    def close(self) -> None:
        self._rust.close()
        if self._node is not None:
            self._node.close()
            self._node = None

    def __del__(self) -> None:
        self.close()
