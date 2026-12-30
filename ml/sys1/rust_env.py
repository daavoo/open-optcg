"""Multi-threaded native Rust VectorEnv backed by libopen_optcg_native.

Default and sole vector backend for `env.VectorEnv`. All stepping, trace
recording, main-phase TableSnapshot export/import, optional in-process frozen
opponent scoring, and compact v10 feature encoding run in parallel on Rust
threads with the Python GIL released, returning NumPy arrays in `env.unpack`
layout. TypeScript heuristic `rules` seats lazily spawn `env.RulesNodeEnv`.
"""

from __future__ import annotations

import base64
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


_FLAG_DONE = 1 << 0
_FLAG_HAS_TRUNCATED = 1 << 1
_FLAG_TRUNCATED = 1 << 2
_FLAG_HAS_COMPACT = 1 << 3
_FLAG_HAS_PRIV = 1 << 4
_SEAT_NAMES = (None, "p1", "p2")


class _CResultEntry(ctypes.Structure):
    _fields_ = [
        ("id", ctypes.c_uint64),
        ("flags", ctypes.c_uint32),
        ("turn", ctypes.c_uint32),
        ("seat", ctypes.c_uint8),
        ("winner", ctypes.c_uint8),
        ("starting", ctypes.c_uint8),
        ("capped", ctypes.c_uint8),
        ("g_off", ctypes.c_uint32),
        ("g_len", ctypes.c_uint32),
        ("c_off", ctypes.c_uint32),
        ("c_count", ctypes.c_uint32),
        ("c_w", ctypes.c_uint32),
        ("o_off", ctypes.c_uint32),
        ("o_count", ctypes.c_uint32),
        ("o_w", ctypes.c_uint32),
        ("p_off", ctypes.c_uint32),
        ("p_len", ctypes.c_uint32),
        ("p1_off", ctypes.c_uint32),
        ("p1_len", ctypes.c_uint32),
        ("p2_off", ctypes.c_uint32),
        ("p2_len", ctypes.c_uint32),
        ("err_off", ctypes.c_uint32),
        ("err_len", ctypes.c_uint32),
        ("trace_off", ctypes.c_uint32),
        ("trace_len", ctypes.c_uint32),
        ("snap_off", ctypes.c_uint32),
        ("snap_len", ctypes.c_uint32),
        ("next_idx", ctypes.c_int32),
    ]


assert ctypes.sizeof(_CResultEntry) == 104, f"unexpected size {ctypes.sizeof(_CResultEntry)}"


def _bind_lib(lib_path: Path) -> ctypes.CDLL:
    lib = ctypes.CDLL(str(lib_path))
    lib.optcg_env_new.argtypes = [
        ctypes.c_char_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_uint8,
        ctypes.c_char_p,
        ctypes.c_uint8,
    ]
    lib.optcg_env_new.restype = ctypes.c_void_p

    lib.optcg_env_free.argtypes = [ctypes.c_void_p]
    lib.optcg_env_free.restype = None

    lib.optcg_env_load_scorer.argtypes = [
        ctypes.c_void_p,
        ctypes.c_char_p,
        ctypes.c_size_t,
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    lib.optcg_env_load_scorer.restype = ctypes.c_uint32

    lib.optcg_env_drop_scorer.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    lib.optcg_env_drop_scorer.restype = ctypes.c_uint8

    lib.optcg_env_reset.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.optcg_env_reset.restype = ctypes.c_void_p

    lib.optcg_env_step.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.optcg_env_step.restype = ctypes.c_void_p

    lib.optcg_env_step_fast.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_uint64),
        ctypes.POINTER(ctypes.c_uint32),
        ctypes.c_size_t,
    ]
    lib.optcg_env_step_fast.restype = ctypes.c_void_p

    lib.optcg_result_entries_ptr.argtypes = [ctypes.c_void_p]
    lib.optcg_result_entries_ptr.restype = ctypes.POINTER(_CResultEntry)

    lib.optcg_result_entries_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_entries_len.restype = ctypes.c_size_t

    lib.optcg_result_top_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_top_len.restype = ctypes.c_size_t

    lib.optcg_result_str_ptr.argtypes = [ctypes.c_void_p]
    lib.optcg_result_str_ptr.restype = ctypes.POINTER(ctypes.c_uint8)

    lib.optcg_result_str_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_str_len.restype = ctypes.c_size_t

    lib.optcg_result_batch_err_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_batch_err_len.restype = ctypes.c_size_t

    lib.optcg_result_f32_ptr.argtypes = [ctypes.c_void_p]
    lib.optcg_result_f32_ptr.restype = ctypes.POINTER(ctypes.c_float)

    lib.optcg_result_f32_len.argtypes = [ctypes.c_void_p]
    lib.optcg_result_f32_len.restype = ctypes.c_size_t

    lib.optcg_result_free.argtypes = [ctypes.c_void_p]
    lib.optcg_result_free.restype = None
    return lib


def _decode_c_entry(
    entries,
    idx: int,
    str_buf: bytes,
    blob: np.ndarray | None,
) -> dict:
    e = entries[idx]
    flags = int(e.flags)
    out: dict = {
        "id": int(e.id),
        "done": bool(flags & _FLAG_DONE),
        "turn": int(e.turn),
    }
    seat = _SEAT_NAMES[e.seat]
    if seat is not None:
        out["seat"] = seat
    winner = _SEAT_NAMES[e.winner]
    if winner is not None:
        out["winner"] = winner
    starting = _SEAT_NAMES[e.starting]
    if starting is not None:
        out["starting"] = starting
    if flags & _FLAG_HAS_TRUNCATED:
        out["truncated"] = bool(flags & _FLAG_TRUNCATED)
    capped = _SEAT_NAMES[e.capped]
    if capped is not None:
        out["capped"] = capped
    if e.p1_len:
        out["p1"] = str_buf[e.p1_off : e.p1_off + e.p1_len].decode("utf-8")
    if e.p2_len:
        out["p2"] = str_buf[e.p2_off : e.p2_off + e.p2_len].decode("utf-8")
    if e.err_len:
        msg = str_buf[e.err_off : e.err_off + e.err_len].decode("utf-8")
        out["failed"] = {"error": msg, "spec": {"id": int(e.id)}, "taken": []}
    if e.trace_len:
        out["trace"] = json.loads(str_buf[e.trace_off : e.trace_off + e.trace_len].decode("utf-8"))
    if e.snap_len:
        out["snapshot"] = json.loads(str_buf[e.snap_off : e.snap_off + e.snap_len].decode("utf-8"))
    if blob is not None and (flags & _FLAG_HAS_COMPACT):
        g_off, g_len = int(e.g_off), int(e.g_len)
        c_off, c_count, c_w = int(e.c_off), int(e.c_count), int(e.c_w)
        o_off, o_count, o_w = int(e.o_off), int(e.o_count), int(e.o_w)
        out["compact"] = {
            "global": blob[g_off : g_off + g_len],
            "cards": blob[c_off : c_off + c_count * c_w].reshape(c_count, c_w),
            "options": blob[o_off : o_off + o_count * o_w].reshape(o_count, o_w),
        }
    if blob is not None and (flags & _FLAG_HAS_PRIV):
        p_off, p_len = int(e.p_off), int(e.p_len)
        out["privileged"] = blob[p_off : p_off + p_len]
    if e.next_idx >= 0:
        out["next"] = _decode_c_entry(entries, int(e.next_idx), str_buf, blob)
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
        snapshots: bool | None = None,
    ):
        self._lib_path = Path(lib_path or os.environ.get("SYS1_RUST_LIB") or _default_lib_path())
        self._bundle = Path(bundle_path or os.environ.get("SYS1_BUNDLE") or (REPO / "dist" / "mechanics-bundle.json"))
        self._assets = Path(assets_path or os.environ.get("SYS1_COMPACT_ASSETS") or (REPO / "dist" / "compact-assets.json"))
        _check_bundle_freshness(self._bundle, self._assets)
        if privileged is None:
            privileged = os.environ.get("SYS1_PRIVILEGED") == "1"
        if features is None:
            features = os.environ.get("SYS1_COMPACT_FEATURES", "")
        if snapshots is None:
            snapshots = os.environ.get("SYS1_SNAPSHOTS") == "1"

        self._lib = _bind_lib(self._lib_path)
        self._env = self._lib.optcg_env_new(
            str(self._bundle).encode("utf-8"),
            str(self._assets).encode("utf-8"),
            int(max(1, workers)),
            1 if privileged else 0,
            features.encode("utf-8"),
            1 if snapshots else 0,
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
            str_len = self._lib.optcg_result_str_len(res_ptr)
            str_buf = (
                ctypes.string_at(self._lib.optcg_result_str_ptr(res_ptr), str_len)
                if str_len > 0
                else b""
            )
            batch_err_len = self._lib.optcg_result_batch_err_len(res_ptr)
            if batch_err_len > 0:
                raise RuntimeError(str_buf[:batch_err_len].decode("utf-8"))
            f32_len = self._lib.optcg_result_f32_len(res_ptr)
            blob: np.ndarray | None = None
            if f32_len > 0:
                f32_ptr = self._lib.optcg_result_f32_ptr(res_ptr)
                blob = np.ctypeslib.as_array(f32_ptr, shape=(f32_len,)).copy()
            top_len = self._lib.optcg_result_top_len(res_ptr)
            entries_ptr = self._lib.optcg_result_entries_ptr(res_ptr)
            results = [
                _decode_c_entry(entries_ptr, i, str_buf, blob)
                for i in range(top_len)
            ]
            return record_failures(results)
        finally:
            self._lib.optcg_result_free(res_ptr)

    def _call_reset(self, specs: list[dict]) -> list[dict]:
        raw = json.dumps(specs).encode("utf-8")
        res = self._lib.optcg_env_reset(self._env, raw, len(raw))
        return self._unpack_result(res)

    def _call_step(self, actions: dict[int, int], nexts: dict[int, dict] | None) -> list[dict]:
        if not nexts:
            count = len(actions)
            ids = np.fromiter((int(k) for k in actions.keys()), dtype=np.uint64, count=count)
            acts = np.fromiter((int(v) for v in actions.values()), dtype=np.uint32, count=count)
            res = self._lib.optcg_env_step_fast(
                self._env,
                ids.ctypes.data_as(ctypes.POINTER(ctypes.c_uint64)),
                acts.ctypes.data_as(ctypes.POINTER(ctypes.c_uint32)),
                count,
            )
            return self._unpack_result(res)
        entries = []
        for game_id, action_idx in actions.items():
            item: dict = {"id": int(game_id), "action": int(action_idx)}
            if game_id in nexts:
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

    def load_scorer(
        self,
        pack: str | Path | dict,
        adapter: str | Path | dict | None = None,
    ) -> int:
        """Load a CompactPack (+ optional LoRA adapter) into Rust for frozen seats."""
        if isinstance(pack, dict):
            pack_bytes = json.dumps(pack).encode("utf-8")
        else:
            p = Path(pack)
            pack_bytes = p.read_bytes() if p.is_file() else str(pack).encode("utf-8")
        if adapter is None:
            adapter_bytes = None
            adapter_len = 0
        elif isinstance(adapter, dict):
            adapter_bytes = json.dumps(adapter).encode("utf-8")
            adapter_len = len(adapter_bytes)
        else:
            ap = Path(adapter)
            adapter_bytes = ap.read_bytes() if ap.is_file() else str(adapter).encode("utf-8")
            adapter_len = len(adapter_bytes)
        scorer_id = int(
            self._lib.optcg_env_load_scorer(
                self._env,
                pack_bytes,
                len(pack_bytes),
                adapter_bytes,
                adapter_len,
            )
        )
        if scorer_id == 0:
            raise RuntimeError("Failed to load CompactPack into RustVectorEnv")
        return scorer_id

    def drop_scorer(self, scorer_id: int) -> bool:
        return bool(self._lib.optcg_env_drop_scorer(self._env, int(scorer_id)))

    def load_policy(self, policy) -> int:
        """Pack an in-memory MLX CompactPolicy and load it into Rust for frozen seats."""
        return self.load_scorer(pack_policy_to_dict(policy))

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


def pack_policy_to_dict(policy, cards_path: Path | None = None) -> dict:
    """Serialize an in-memory MLX CompactPolicy into a float16 CompactPack dict."""
    from .export_compact import tensors_of

    config = policy.config
    tensors = tensors_of(policy)
    blob, entries, offset = [], {}, 0
    for name in sorted(tensors):
        value = tensors[name].astype(np.float16)
        entries[name] = {"offset": offset, "shape": list(value.shape)}
        blob.append(value.ravel())
        offset += value.size
    data = np.concatenate(blob).astype("<f2").tobytes()
    resolved_cards_path = cards_path or (REPO / "ml" / "data" / "cards.json")
    cards = sorted(json.loads(resolved_cards_path.read_text()))
    if len(cards) != config["cards"]:
        raise RuntimeError(
            f"{resolved_cards_path} has {len(cards)} cards; policy was trained on {config['cards']}"
        )
    return {
        "kind": "compact",
        "version": 1,
        "compactVersion": config.get("compact_version", 1),
        "source": str(getattr(policy, "checkpoint", "in-memory")),
        "config": {
            "d": config["d"],
            "layers": config["layers"],
            "heads": config["heads"],
            "cards": config["cards"],
            **({"leaderAdaln": True} if config.get("leader_adaln") else {}),
            **({"oppLeaderAdaln": True} if config.get("opp_leader_adaln") else {}),
            **({"playPayoff": True} if config.get("play_payoff") else {}),
        },
        "cards": cards,
        "tensors": entries,
        "data": base64.b64encode(data).decode("ascii"),
    }


def _needs_node_backend(spec: dict) -> bool:
    return spec.get("rules", "none") not in (None, "", "none")


class HybridVectorEnv:
    """Routes games to RustVectorEnv and lazily sends TS rules-bot games to Node.

    Pure model-vs-model runs (including `record=True` trace exports, `TableSnapshot`
    export/import, and frozen in-process Rust scorers) never spawn Node workers.
    Mixed PPO rollouts send `rules == \"none\"` slots to Rust and
    `rules in (\"p1\", \"p2\", \"both\")` slots to a small fallback `RulesNodeEnv`,
    handling cross-backend `next` resets transparently.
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
            from .env import RulesNodeEnv

            raw = os.environ.get("SYS1_RULES_WORKERS")
            node_workers = int(raw) if raw else max(1, min(self._workers, 2))
            self._node = RulesNodeEnv(max(1, node_workers))
        return self._node

    def load_scorer(
        self,
        pack: str | Path | dict,
        adapter: str | Path | dict | None = None,
    ) -> int:
        return self._rust.load_scorer(pack, adapter)

    def drop_scorer(self, scorer_id: int) -> bool:
        return self._rust.drop_scorer(scorer_id)

    def load_policy(self, policy) -> int:
        return self._rust.load_policy(policy)

    def decks_info(self) -> dict:
        return self._rust.decks_info()

    def reset(self, specs: list[dict]) -> list[dict]:
        rust_specs: list[dict] = []
        node_specs: list[dict] = []
        for spec in specs:
            if _needs_node_backend(spec):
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
                target = "node" if _needs_node_backend(spec) else "rust"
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
