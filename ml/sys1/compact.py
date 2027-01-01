"""The small scorer: a few million parameters over the compact input.

    .venv/bin/python -m sys1.compact train data/distill-compact --out checkpoints/compact-bc

The text scorer reads ~220 BPE tokens a decision through a 17M encoder, which
caps training at a few hundred decisions a second -- far below what a policy
gradient whose noise scale is tens of thousands of decisions needs. This one
reads `packages/agents/src/scorer/compact.ts`'s encoding: a global token, a token per visible card
and a token per offered option, about 33 tokens of a few dozen numbers, through
a stack of width-256 Matchup AdaLN transformer blocks. Tokens carry no
positions, so reordering the options or the cards changes nothing; an option
points at the card tokens it acts on.

A card's embedding starts from a frozen text encoder's vector for it projected
into the model width, or a learned card embedding table.
"""

from __future__ import annotations

import argparse
import functools
import json
import math
import os
import signal
import time
import warnings
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from safetensors.numpy import load_file as load_file_np
from safetensors.torch import load_file, save_file

from .timers import timed

DATA = Path(__file__).resolve().parent.parent / "data"

# Feature flags, COMPACT_VERSION, and zone counts must stay in sync with packages/agents/src/scorer/compact.ts.
FEATURES = frozenset(filter(None, os.environ.get("SYS1_COMPACT_FEATURES", "").split(",")))
COMPACT_VERSION = 10
V6_ZONES = 28
ZONES = V6_ZONES + (2 if "life-order" in FEATURES else 0)
POOLED_ZONES = (16, 17)

# Wire layout from rust/compact-encoder: op hand/Life (35..48) and my Life/top5 (9..22); aux head only, never read in play.
HIDDEN_INDICES = (*range(35, 49), *range(9, 23))
AUX_DIM = len(HIDDEN_INDICES)
TYPES = 11
BLOCK_TYPE, COUNTER_TYPE, COUNTER_EVENT_TYPE, RESOLVE_EFFECT_TYPE, RESOLVE_TRIGGER_TYPE = 4, 5, 6, 8, 9
KINDS = 13
KIND_CONFIRM, KIND_POSITION, KIND_CARD, KIND_ORDER, KIND_OTHER = 2, 4, 8, 10, 11
CARD_INDEX = 2
V8_CARD_NUMBERS = 37
CARD_ON_KO_COLUMN = V8_CARD_NUMBERS
V9_CARD_NUMBERS = CARD_ON_KO_COLUMN + 1
CARD_NUMBERS = V9_CARD_NUMBERS + ("life-order" in FEATURES)
OPTION_INDEX = 5
PAYOFF_KINDS = 16
V8_OPTION_NUMBERS = 55
OPTION_TRIGGER_COLUMN = V8_OPTION_NUMBERS
V9_OPTION_NUMBERS = OPTION_TRIGGER_COLUMN + 1
GRANTABLE_KEYWORDS = 6
SEMANTIC_ZONES = 8
RESTRICTION_TAGS = 7
OPTION_V10_PAYOFF_COLUMN = V9_OPTION_NUMBERS
OPTION_V10_KEYWORD_COLUMN = OPTION_V10_PAYOFF_COLUMN + PAYOFF_KINDS
OPTION_V10_ATTACK_ACTIVE_COLUMN = OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS
OPTION_V10_DURATION_COLUMN = OPTION_V10_ATTACK_ACTIVE_COLUMN + 1
OPTION_V10_POWER_COLUMN = OPTION_V10_DURATION_COLUMN + 3
OPTION_V10_DON_COLUMN = OPTION_V10_POWER_COLUMN + 3
OPTION_V10_COST_COLUMN = OPTION_V10_DON_COLUMN + 4
OPTION_V10_DEST_ZONE_COLUMN = OPTION_V10_COST_COLUMN + 7
OPTION_V10_DEST_META_COLUMN = OPTION_V10_DEST_ZONE_COLUMN + SEMANTIC_ZONES
OPTION_V10_SOURCE_ZONE_COLUMN = OPTION_V10_DEST_META_COLUMN + 3
OPTION_V10_RESTRICTION_COLUMN = OPTION_V10_SOURCE_ZONE_COLUMN + SEMANTIC_ZONES
OPTION_V10_SIGNALS_COLUMN = OPTION_V10_RESTRICTION_COLUMN + RESTRICTION_TAGS
V10_OPTION_NUMBERS = OPTION_V10_SIGNALS_COLUMN + 8
OPTION_NUMBERS = V10_OPTION_NUMBERS
OPTION_ROW_COLUMN = 22
V6_GLOBAL_NUMBERS = 45
V9_GLOBAL_NUMBERS = V6_GLOBAL_NUMBERS + 2
GLOBAL_NUMBERS = V9_GLOBAL_NUMBERS + 2 * sum(name in FEATURES for name in ("next-don", "replacements"))

CARD_BUCKETS = tuple(range(8, 129, 8))
OPTION_BUCKETS = tuple(range(8, 129, 8))


def default_device(device: str | torch.device | None = None) -> torch.device:
    if isinstance(device, torch.device):
        return device
    if device:
        return torch.device(device)
    env = os.environ.get("SYS1_DEVICE")
    if env:
        return torch.device(env)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def configure_torch(device: torch.device) -> None:
    if device.type == "cuda":
        torch.set_float32_matmul_precision("high")
        torch.backends.cuda.matmul.allow_tf32 = True
        torch.backends.cudnn.allow_tf32 = True
    dynamo = getattr(torch, "_dynamo", None)
    if dynamo is not None and hasattr(dynamo, "config"):
        dynamo.config.cache_size_limit = 64


def resolve_compute_dtype(name: str, device: torch.device) -> torch.dtype:
    if name == "float32":
        return torch.float32
    if name == "bfloat16":
        if device.type == "cuda" and not torch.cuda.is_bf16_supported():
            warnings.warn("CUDA device does not report bfloat16 support; falling back to float32")
            return torch.float32
        return torch.bfloat16
    raise ValueError(f"unsupported compute dtype: {name!r}")


def should_compile(flag: bool | None, device: torch.device) -> bool:
    if flag is not None:
        return bool(flag)
    env = os.environ.get("SYS1_COMPILE")
    if env == "0":
        return False
    if env == "1":
        return True
    return device.type == "cuda"


def synchronize_device(device: torch.device) -> None:
    if device.type == "cuda":
        torch.cuda.synchronize(device)
    elif device.type == "mps":
        torch.mps.synchronize()


def save_model_weights(model: nn.Module, path: Path) -> None:
    tensors = {
        k: v.detach().to(device="cpu", dtype=torch.float32).contiguous()
        for k, v in model.state_dict().items()
    }
    save_file(tensors, str(path))


def load_safetensors(path: Path) -> dict[str, torch.Tensor]:
    return load_file(str(path), device="cpu")


def fit(n: int, sizes: tuple[int, ...]) -> int:
    for size in sizes:
        if n <= size:
            return size
    return int(math.ceil(n / 32) * 32)


@dataclass
class CompactCorpus:
    """Decisions back to back: `card_start`/`option_start` (n + 1) split the
    flat card and option rows. `probs` (sum of options) is the teacher's
    distribution when the corpus was distilled, `chosen` the move to learn
    otherwise."""

    glob: np.ndarray
    card_idx: np.ndarray
    card_num: np.ndarray
    option_idx: np.ndarray
    option_num: np.ndarray
    card_start: np.ndarray
    option_start: np.ndarray
    probs: np.ndarray
    outcome: np.ndarray
    game: np.ndarray

    def __len__(self) -> int:
        return len(self.glob)

    @classmethod
    def from_records(
        cls,
        records: list[dict],
        for_inference: bool = False,
        card_vocab: tuple[str, ...] | None = None,
    ) -> "CompactCorpus":
        first_vocab = records[0]["compact"].get("card_vocab") if records else None
        same_vocab = all(r["compact"].get("card_vocab") is first_vocab for r in records)
        has_any_vocab = first_vocab is not None or (
            not same_vocab and any(r["compact"].get("card_vocab") is not None for r in records)
        )
        if card_vocab is None and has_any_vocab:
            raise RuntimeError(
                "CompactCorpus.from_records received decisions tagged with card_vocab without target card_vocab"
            )
        width = next((len(r["compact"]["cards"][0]) for r in records if len(r["compact"]["cards"])), CARD_INDEX + CARD_NUMBERS)
        cards = [np.asarray(r["compact"]["cards"], dtype=np.float32).reshape(-1, width) for r in records]
        options = [np.asarray(r["compact"]["options"], dtype=np.float32) for r in records]
        card_rows = np.concatenate(cards)
        option_rows = np.concatenate(options)
        searched = option_rows[:, OPTION_INDEX + OPTION_ROW_COLUMN : OPTION_INDEX + OPTION_ROW_COLUMN + 1]
        option_num = option_rows[:, OPTION_INDEX:].copy()
        option_num[:, OPTION_ROW_COLUMN] = 0
        card_idx = card_rows[:, :CARD_INDEX].astype(np.int16)
        option_idx = np.concatenate([option_rows[:, :OPTION_INDEX], searched], axis=1).astype(np.int16)
        card_start = np.concatenate([[0], np.cumsum([len(c) for c in cards])]).astype(np.int64)
        option_start = np.concatenate([[0], np.cumsum([len(o) for o in options])]).astype(np.int64)
        if card_vocab is not None and has_any_vocab:
            if same_vocab:
                lut = build_card_remap(first_vocab, card_vocab)
                if lut is not None:
                    _remap_card_col(card_idx[:, 0], lut)
                    _remap_card_col(option_idx[:, 4], lut)
                    _remap_card_col(option_idx[:, 5], lut)
            else:
                for i, r in enumerate(records):
                    src_vocab = r["compact"].get("card_vocab")
                    if src_vocab is None:
                        continue
                    lut = build_card_remap(src_vocab, card_vocab)
                    if lut is None:
                        continue
                    c0, c1 = int(card_start[i]), int(card_start[i + 1])
                    o0, o1 = int(option_start[i]), int(option_start[i + 1])
                    _remap_card_col(card_idx[c0:c1, 0], lut)
                    _remap_card_col(option_idx[o0:o1, 4], lut)
                    _remap_card_col(option_idx[o0:o1, 5], lut)
        if for_inference:
            probs = np.empty(0, dtype=np.float32)
            outcome = np.empty(0, dtype=np.float32)
            game = np.empty(0, dtype=np.int64)
        else:
            probs = np.concatenate([r.get("probs", np.zeros(len(o))) for r, o in zip(records, options)]).astype(np.float32)
            outcome = np.asarray([r.get("outcome", 0.0) for r in records], dtype=np.float32)
            game = np.asarray([r.get("game", 0) for r in records], dtype=np.int64)
        return cls(
            glob=np.asarray([r["compact"]["global"] for r in records], dtype=np.float16),
            card_idx=card_idx,
            card_num=card_rows[:, CARD_INDEX:].astype(np.float16),
            option_idx=option_idx,
            option_num=option_num.astype(np.float16),
            card_start=card_start,
            option_start=option_start,
            probs=probs,
            outcome=outcome,
            game=game,
        )

    def save(self, path: Path) -> None:
        np.savez(path, version=np.array(COMPACT_VERSION), **{f: getattr(self, f) for f in self.__dataclass_fields__})

    def sequence_cards(self) -> np.ndarray:
        """Each decision's cards that are tokens of their own: those outside
        `POOLED_ZONES`, which the model sums into one token each."""
        if getattr(self, "_sequence", None) is None:
            self._own = ~np.isin(self.card_idx[:, 1], POOLED_ZONES)
            own_cum = np.concatenate([[0], np.cumsum(self._own)])
            self._own_start = own_cum[self.card_start]
            self._sequence = self._own_start[1:] - self._own_start[:-1]
            counts = np.diff(self.card_start)
            local_pos = np.arange(len(self.card_idx), dtype=np.int64) - np.repeat(self.card_start[:-1], counts)
            self._own_pos = local_pos[self._own]
        return self._sequence

    def own_tokens(self, d: int) -> np.ndarray:
        """Positions among decision `d`'s cards of those that are tokens of their own."""
        self.sequence_cards()
        return self._own_pos[self._own_start[d] : self._own_start[d + 1]]

    @classmethod
    def load(cls, paths: list[Path]) -> "CompactCorpus":
        parts = [np.load(p) for p in paths]
        for p, part in zip(paths, parts):
            if int(part["version"]) not in (8, 9, COMPACT_VERSION):
                raise SystemExit(f"{p} is compact version {int(part['version'])}, not {COMPACT_VERSION}")
        fields = [f for f in cls.__dataclass_fields__]
        widths = {"glob": GLOBAL_NUMBERS, "card_num": CARD_NUMBERS, "option_num": OPTION_NUMBERS}
        merged = {}
        for f in fields:
            arrays = [part[f] for part in parts]
            if f in widths:
                target = widths[f]
                arrays = [
                    np.pad(a, ((0, 0), (0, target - a.shape[1]))) if a.shape[1] < target else a[:, :target]
                    for a in arrays
                ]
            if f in ("card_start", "option_start"):
                offset, pieces = 0, []
                for i, a in enumerate(arrays):
                    pieces.append(a[(0 if i == 0 else 1):] + offset)
                    offset += a[-1]
                merged[f] = np.concatenate(pieces)
            else:
                merged[f] = np.concatenate(arrays)
        return cls(**merged)

    def options(self, d: int) -> int:
        return int(self.option_start[d + 1] - self.option_start[d])


def size_order(corpus: "CompactCorpus", indices: np.ndarray) -> np.ndarray:
    """`indices` ordered so that neighbours pad to nearly the same shape.

    Grouped by option bucket first, then by the cards that are tokens of
    their own (`sequence_cards`), which set the sequence's length: a batch
    cut from the result pads both of its axes to close to its rows' own
    sizes, where an order by the summed sizes leaves neither maximum tight.
    """
    cards = corpus.sequence_cards()[indices]
    options = np.diff(corpus.option_start)[indices]
    bucket = np.searchsorted(np.array(OPTION_BUCKETS), options)
    return indices[np.lexsort((cards, bucket))]


def _to_device(t: torch.Tensor, device: torch.device | None) -> torch.Tensor:
    if device is None or device.type == "cpu":
        return t
    return t.to(device)


def collate(
    corpus: CompactCorpus,
    indices: np.ndarray,
    extras: dict[str, np.ndarray] | None = None,
    device: torch.device | None = None,
    include_targets: bool = True,
) -> dict[str, torch.Tensor]:
    """Padded tensors for `indices`: cards to a bucket of C, options to one of K.

    `sequence` (B, S) holds the positions among a row's cards of those that
    are tokens of their own, padded with -1 to a bucket of S: the blocks see
    only those, where padding the sequence to C would carry every pooled
    card as a masked token.
    """
    indices = np.asarray(indices, dtype=np.int64)
    B = len(indices)
    cs, os_ = corpus.card_start, corpus.option_start
    seq_counts = corpus.sequence_cards()
    c0s, c1s = cs[indices], cs[indices + 1]
    o0s, o1s = os_[indices], os_[indices + 1]
    c_lens = c1s - c0s
    o_lens = o1s - o0s
    s_lens = seq_counts[indices]
    C = fit(int(c_lens.max()), CARD_BUCKETS) if B else 0
    S = fit(int(s_lens.max()), CARD_BUCKETS) if B else 0
    K = fit(int(o_lens.max()), OPTION_BUCKETS) if B else 0

    row_ids = np.arange(B, dtype=np.int64)
    card_idx = np.full((B, C, CARD_INDEX), -1, dtype=np.int64)
    card_num = np.zeros((B, C, corpus.card_num.shape[1]), dtype=np.float32)
    card_mask = np.zeros((B, C), dtype=bool)
    c_total = int(c_lens.sum())
    if c_total > 0:
        c_rows = np.repeat(row_ids, c_lens)
        c_offs = np.arange(c_total, dtype=np.int64) - np.repeat(np.cumsum(c_lens) - c_lens, c_lens)
        c_src = np.repeat(c0s, c_lens) + c_offs
        card_idx[c_rows, c_offs] = corpus.card_idx[c_src]
        card_num[c_rows, c_offs] = corpus.card_num[c_src]
        card_mask[c_rows, c_offs] = True

    sequence = np.full((B, S), -1, dtype=np.int64)
    s_total = int(s_lens.sum())
    if s_total > 0:
        s_rows = np.repeat(row_ids, s_lens)
        s_offs = np.arange(s_total, dtype=np.int64) - np.repeat(np.cumsum(s_lens) - s_lens, s_lens)
        s_src = np.repeat(corpus._own_start[indices], s_lens) + s_offs
        sequence[s_rows, s_offs] = corpus._own_pos[s_src]

    option_idx = np.full((B, K, 6), -1, dtype=np.int64)
    option_num = np.zeros((B, K, corpus.option_num.shape[1]), dtype=np.float32)
    option_mask = np.zeros((B, K), dtype=bool)
    probs = np.zeros((B, K), dtype=np.float32) if include_targets else None
    o_total = int(o_lens.sum())
    if o_total > 0:
        o_rows = np.repeat(row_ids, o_lens)
        o_offs = np.arange(o_total, dtype=np.int64) - np.repeat(np.cumsum(o_lens) - o_lens, o_lens)
        o_src = np.repeat(o0s, o_lens) + o_offs
        option_idx[o_rows, o_offs] = corpus.option_idx[o_src]
        option_num[o_rows, o_offs] = corpus.option_num[o_src]
        option_mask[o_rows, o_offs] = True
        if probs is not None:
            probs[o_rows, o_offs] = corpus.probs[o_src]

    batch = {
        "glob": torch.from_numpy(np.ascontiguousarray(corpus.glob[indices].astype(np.float32))),
        "card_idx": torch.from_numpy(card_idx),
        "card_num": torch.from_numpy(card_num),
        "card_mask": torch.from_numpy(card_mask),
        "sequence": torch.from_numpy(sequence),
        "option_idx": torch.from_numpy(option_idx),
        "option_num": torch.from_numpy(option_num),
        "option_mask": torch.from_numpy(option_mask),
    }
    if include_targets:
        batch["probs"] = torch.from_numpy(probs)
        batch["outcome"] = torch.from_numpy(np.ascontiguousarray(corpus.outcome[indices]))
    for name, values in (extras or {}).items():
        batch[name] = torch.from_numpy(np.ascontiguousarray(values[indices]))
    if device is not None and device.type != "cpu":
        return {k: _to_device(v, device) for k, v in batch.items()}
    return batch


class Sequential(nn.Module):
    """Stores children under `self.layers` so checkpoint keys match the
    `.layers.0.*` / `.layers.2.*` naming used by saved safetensors."""

    def __init__(self, *modules: nn.Module):
        super().__init__()
        self.layers = nn.ModuleList(modules)

    def forward(self, x: torch.Tensor, adapter_idx: torch.Tensor | None = None) -> torch.Tensor:
        for layer in self.layers:
            if adapter_idx is not None and isinstance(layer, Linear):
                x = layer(x, adapter_idx)
            else:
                x = layer(x)
        return x


class Linear(nn.Linear):
    """`nn.Linear` in its input's dtype. The weights stay float32 -- the copy
    the optimizer steps and the checkpoint holds -- and are cast per call, so
    a bfloat16 forward pass trains float32 weights."""

    def __init__(self, in_features: int, out_features: int, bias: bool = True):
        super().__init__(in_features, out_features, bias=bias)
        self.register_parameter("lora_a", None)
        self.register_parameter("lora_b", None)
        self.register_buffer("batched_lora_a", None, persistent=False)
        self.register_buffer("batched_lora_b", None, persistent=False)
        self.lora_scale = 0.0

    def forward(self, x: torch.Tensor, adapter_idx: torch.Tensor | None = None) -> torch.Tensor:
        weight = self.weight if self.weight.dtype == x.dtype else self.weight.to(x.dtype)
        bias = None if self.bias is None else (self.bias if self.bias.dtype == x.dtype else self.bias.to(x.dtype))
        y = F.linear(x, weight, bias)
        if self.lora_a is not None and self.lora_b is not None:
            la = self.lora_a if self.lora_a.dtype == x.dtype else self.lora_a.to(x.dtype)
            lb = self.lora_b if self.lora_b.dtype == x.dtype else self.lora_b.to(x.dtype)
            y = y + F.linear(F.linear(x, la), lb) * self.lora_scale
        if adapter_idx is not None and self.batched_lora_a is not None and self.batched_lora_b is not None:
            a = self.batched_lora_a[adapter_idx]
            b = self.batched_lora_b[adapter_idx]
            if a.dtype != x.dtype:
                a = a.to(x.dtype)
            if b.dtype != x.dtype:
                b = b.to(x.dtype)
            if x.ndim == 2:
                delta = torch.bmm(b, torch.bmm(a, x.unsqueeze(-1))).squeeze(-1)
            else:
                delta = torch.bmm(torch.bmm(x, a.transpose(1, 2)), b.transpose(1, 2))
            y = y + delta
        return y


PLAY_CARD_TYPE = 1
PLAY_PAYOFF_COLUMNS = (10, 11, 12, 13, 15, *range(28, 47))


def mask_play_payoff(decisions: list[dict]) -> list[dict]:
    """Zero live `play-card` payoff/selectsNothing columns for checkpoints
    trained without `SYS1_COMPACT_FEATURES=play-payoff`."""
    raw_cols = [OPTION_INDEX + c for c in PLAY_PAYOFF_COLUMNS]
    out = None
    for idx, d in enumerate(decisions):
        opts = np.asarray(d["compact"]["options"], dtype=np.float32)
        if len(opts) == 0:
            if out is not None:
                out.append(d)
            continue
        play_rows = opts[:, 0] == PLAY_CARD_TYPE
        if play_rows.any() and np.any(opts[np.ix_(play_rows, raw_cols)] != 0):
            if out is None:
                out = list(decisions[:idx])
            copied = opts.copy()
            copied[np.ix_(play_rows, raw_cols)] = 0.0
            out.append({**d, "compact": {**d["compact"], "options": copied}})
        elif out is not None:
            out.append(d)
    return decisions if out is None else out


def lora_target(name: str) -> bool:
    """The layers a deck adapter changes: every transformer block and the two heads."""
    return name.startswith(("blocks.", "policy", "value"))


def add_lora(model: nn.Module, rank: int, alpha: float) -> list[str]:
    """Gives each target `Linear` a low-rank update, weight + (alpha / rank) *
    B @ A, B zero so the model starts as it was; freezes everything else. Returns
    the adapted layers' names."""
    for p in model.parameters():
        p.requires_grad_(False)
    names = []
    for name, module in model.named_modules():
        if isinstance(module, Linear) and lora_target(name):
            out, inp = module.weight.shape
            gen = torch.Generator(device="cpu").manual_seed(len(names))
            a = torch.randn((rank, inp), generator=gen, dtype=torch.float32).to(device=module.weight.device) * (inp**-0.5)
            b = torch.zeros((out, rank), dtype=torch.float32, device=module.weight.device)
            module.lora_a = nn.Parameter(a)
            module.lora_b = nn.Parameter(b)
            module.lora_scale = alpha / rank
            names.append(name)
    return names


def lora_layers(model: nn.Module) -> list[tuple[str, Linear]]:
    return [(name, m) for name, m in model.named_modules() if isinstance(m, Linear) and m.lora_a is not None]


def merge_lora(model: nn.Module) -> None:
    """Folds each adapted layer's update into its weight and drops the
    factors, leaving the plain model the adapter and its base make together."""
    with torch.no_grad():
        for _, m in lora_layers(model):
            m.weight.add_(m.lora_b @ m.lora_a, alpha=m.lora_scale)
            m.lora_a = None
            m.lora_b = None
            m.lora_scale = 0.0


class LayerNorm(nn.LayerNorm):
    """`nn.LayerNorm` in its input's dtype; see `Linear`."""

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        weight = None if self.weight is None else (self.weight if self.weight.dtype == x.dtype else self.weight.to(x.dtype))
        bias = None if self.bias is None else (self.bias if self.bias.dtype == x.dtype else self.bias.to(x.dtype))
        return F.layer_norm(x, self.normalized_shape, weight, bias, self.eps)


def mlp(inp: int, out: int) -> Sequential:
    return Sequential(Linear(inp, out), nn.GELU(), Linear(out, out))


class Block(nn.Module):
    def __init__(self, d: int, heads: int, adaln: bool = False, adaln_dim: int | None = None):
        super().__init__()
        self.heads = heads
        self.norm1 = LayerNorm(d)
        self.qkv = Linear(d, 3 * d)
        self.out = Linear(d, d)
        self.norm2 = LayerNorm(d)
        self.ff = Sequential(Linear(d, 4 * d), nn.GELU(), Linear(4 * d, d))
        in_dim = adaln_dim if adaln_dim is not None else d
        self.adaln = Linear(in_dim, 4 * d) if adaln else None
        if self.adaln is not None:
            with torch.no_grad():
                self.adaln.weight.zero_()
                self.adaln.bias.zero_()

    def forward(
        self,
        x: torch.Tensor,
        mask: torch.Tensor,
        leader_cond: torch.Tensor | None = None,
        adapter_idx: torch.Tensor | None = None,
    ) -> torch.Tensor:
        B, T, d = x.shape
        if self.adaln is not None and leader_cond is not None:
            shift1, scale1, shift2, scale2 = (
                self.adaln(leader_cond.to(x.dtype), adapter_idx).unsqueeze(1).chunk(4, dim=-1)
            )
            h1 = self.norm1(x) * (1.0 + scale1) + shift1
        else:
            shift2 = scale2 = None
            h1 = self.norm1(x)
        q, k, v = self.qkv(h1, adapter_idx).reshape(B, T, 3, self.heads, d // self.heads).permute(2, 0, 3, 1, 4).unbind(0)
        attended = F.scaled_dot_product_attention(q, k, v, attn_mask=mask)
        x = x + self.out(attended.transpose(1, 2).reshape(B, T, d), adapter_idx)
        h2 = self.norm2(x)
        if shift2 is not None:
            h2 = h2 * (1.0 + scale2) + shift2
        return x + self.ff(h2, adapter_idx)


class CompactScorer(nn.Module):
    """`compute` is the dtype of the blocks' activations. At this width the
    blocks are bound by moving activations rather than by their matmuls, so
    bfloat16 takes ~40% off a training step; the weights, the embeddings' sums
    and the heads stay float32. The web pack's forward pass is float32
    whatever this was."""

    def __init__(
        self,
        cards: int,
        d: int = 256,
        layers: int = 4,
        heads: int = 8,
        compute: torch.dtype = torch.float32,
        zones: int = ZONES,
        aux: int = 0,
        globs: int = GLOBAL_NUMBERS,
        opts: int = OPTION_NUMBERS,
        card_nums: int = CARD_NUMBERS,
        kinds: int = KINDS,
        card_vectors: np.ndarray | None = None,
        leader_adaln: bool = False,
        opp_leader_adaln: bool = False,
    ):
        super().__init__()
        self.compute = compute
        self.opp_leader_adaln = bool(opp_leader_adaln)
        self.leader_adaln = bool(leader_adaln) or self.opp_leader_adaln
        self.detach_value = False
        self.register_buffer(
            "card_vectors",
            None if card_vectors is None else torch.as_tensor(card_vectors, dtype=torch.float32),
            persistent=False,
        )
        self.card_vec_proj = Linear(card_vectors.shape[1], d) if card_vectors is not None else None
        self.card = None if card_vectors is not None else nn.Embedding(cards + 1, d)
        self.zone = nn.Embedding(zones, d)
        self.card_num = mlp(card_nums, d)
        self.glob = mlp(globs, d)
        # Register directly in `_modules["type"]` to preserve the `type.weight`
        # checkpoint key without colliding with `nn.Module.type()`.
        self._modules["type"] = nn.Embedding(TYPES, d)
        self.kind = nn.Embedding(kinds, d)
        self.option_num = mlp(opts, d)
        self.option_card = Linear(d, d)
        self.searched_card = Linear(d, d)
        self.ptr1 = Linear(d, d)
        self.ptr2 = Linear(d, d)
        self.has_v10_ptrs = opts > V9_OPTION_NUMBERS
        self.v10_ptr1 = Linear(d, d) if self.has_v10_ptrs else None
        self.v10_ptr2 = Linear(d, d) if self.has_v10_ptrs else None
        self.v10_searched = Linear(d, d) if self.has_v10_ptrs else None
        adaln_dim = 2 * d if self.opp_leader_adaln else d
        self.blocks = nn.ModuleList([Block(d, heads, adaln=self.leader_adaln, adaln_dim=adaln_dim) for _ in range(layers)])
        self.norm = LayerNorm(d)
        self.policy = mlp(d, d)
        self.policy_out = Linear(d, 1)
        self.value = mlp(d, d)
        self.value_out = Linear(d, 1)
        self.unknown = cards
        self.aux = aux
        if aux:
            self.aux_head = mlp(d, d)
            self.aux_out = Linear(d, aux)
        self.pooled = True
        self.pool = Linear(d, d)

    def card_table(self) -> torch.Tensor:
        """Every card's embedding, unknown row last: what export bakes."""
        if self.card_vec_proj is not None:
            return self.card_vec_proj(self.card_vectors)
        return self.card.weight

    def _card(self, rows: torch.Tensor) -> torch.Tensor:
        r = torch.where((rows < 0) | (rows >= self.unknown), self.unknown, rows)
        if self.card_vec_proj is not None:
            return self.card_vec_proj(self.card_vectors[r])
        return self.card(r)

    def _encode(self, batch: dict[str, torch.Tensor]) -> tuple[torch.Tensor, int]:
        adapter_idx = batch.get("adapter_idx")
        ci, oi = batch["card_idx"], batch["option_idx"]
        card_vec = self._card(ci[..., 0])
        opt_card_vec = self._card(oi[..., 4])
        searched_card_vec = self._card(oi[..., 5])
        cards = card_vec + self.zone(ci[..., 1].clamp_min(0)) + self.card_num(batch["card_num"])
        B = cards.shape[0]
        leader_cond = None
        if self.leader_adaln:
            is_leader = batch["card_mask"] & (ci[..., 1] == 0)
            my_leader = (card_vec * is_leader.unsqueeze(-1).to(card_vec.dtype)).sum(dim=1)
            if self.opp_leader_adaln:
                is_opp_leader = batch["card_mask"] & (ci[..., 1] == 4)
                opp_leader = (card_vec * is_opp_leader.unsqueeze(-1).to(card_vec.dtype)).sum(dim=1)
                leader_cond = torch.cat([my_leader, opp_leader], dim=-1)
            else:
                leader_cond = my_leader

        def pointed(ptr: torch.Tensor) -> torch.Tensor:
            idx = ptr.clamp_min(0).unsqueeze(-1).expand(-1, -1, cards.size(-1))
            return torch.gather(cards, 1, idx) * (ptr >= 0).unsqueeze(-1).to(cards.dtype)

        has_row = (oi[..., 4] >= 0).unsqueeze(-1).to(cards.dtype)
        if self.has_v10_ptrs:
            t = oi[..., 0]
            knd = oi[..., 1]
            is_v10_p1 = (t == RESOLVE_TRIGGER_TYPE) | (
                (t == RESOLVE_EFFECT_TYPE)
                & ((knd == KIND_CONFIRM) | (knd == KIND_POSITION) | (knd == KIND_ORDER))
            )
            is_v10_p2 = (
                (t == BLOCK_TYPE)
                | (t == COUNTER_TYPE)
                | (t == COUNTER_EVENT_TYPE)
                | ((t == RESOLVE_EFFECT_TYPE) & (knd != KIND_CARD))
            )
            is_v10_searched = (
                (t != RESOLVE_EFFECT_TYPE) | (knd != KIND_CARD) | (oi[..., 2] >= 0)
            ) & (oi[..., 5] >= 0)
            p1_v9 = torch.where(is_v10_p1, -1, oi[..., 2])
            p1_v10 = torch.where(is_v10_p1, oi[..., 2], -1)
            p2_v9 = torch.where(is_v10_p2, -1, oi[..., 3])
            p2_v10 = torch.where(is_v10_p2, oi[..., 3], -1)
            has_v9_searched = ((oi[..., 5] >= 0) & (~is_v10_searched)).unsqueeze(-1).to(cards.dtype)
            has_v10_searched = is_v10_searched.unsqueeze(-1).to(cards.dtype)
            type_emb = self._modules["type"]
            options = (
                type_emb(t.clamp_min(0))
                + self.kind(knd.clamp_min(0))
                + self.option_num(batch["option_num"])
                + self.ptr1(pointed(p1_v9))
                + self.ptr2(pointed(p2_v9))
                + self.option_card(opt_card_vec) * has_row
                + self.searched_card(searched_card_vec) * has_v9_searched
                + self.v10_ptr1(pointed(p1_v10)) * (p1_v10 >= 0).unsqueeze(-1).to(cards.dtype)
                + self.v10_ptr2(pointed(p2_v10)) * (p2_v10 >= 0).unsqueeze(-1).to(cards.dtype)
                + self.v10_searched(searched_card_vec) * has_v10_searched
            )
        else:
            has_searched = (oi[..., 5] >= 0).unsqueeze(-1).to(cards.dtype)
            type_emb = self._modules["type"]
            options = (
                type_emb(oi[..., 0].clamp_min(0))
                + self.kind(oi[..., 1].clamp_min(0))
                + self.option_num(batch["option_num"])
                + self.ptr1(pointed(oi[..., 2]))
                + self.ptr2(pointed(oi[..., 3]))
                + self.option_card(opt_card_vec) * has_row
                + self.searched_card(searched_card_vec) * has_searched
            )
        glob = self.glob(batch["glob"]).unsqueeze(1)
        card_keep = batch["card_mask"]
        pools, pool_keep = [], []
        if self.pooled:
            zone = ci[..., 1]
            for z in POOLED_ZONES:
                member = card_keep & (zone == z)
                pools.append(self.pool((cards * member.unsqueeze(-1).to(cards.dtype)).sum(dim=1)).unsqueeze(1))
                pool_keep.append(member.any(dim=1).unsqueeze(1))
                card_keep = card_keep & (zone != z)
        tokens = cards
        if self.pooled and "sequence" in batch:
            sequence = batch["sequence"]
            seq_idx = sequence.clamp_min(0).unsqueeze(-1).expand(-1, -1, cards.size(-1))
            tokens = torch.gather(cards, 1, seq_idx)
            card_keep = sequence >= 0
        S = tokens.shape[1]
        x = torch.cat([glob, tokens, *pools, options], dim=1).to(self.compute)
        keep = torch.cat(
            [torch.ones((B, 1), dtype=torch.bool, device=cards.device), card_keep, *pool_keep, batch["option_mask"]],
            dim=1,
        )
        mask = keep[:, None, None, :]
        for block in self.blocks:
            x = block(x, mask, leader_cond, adapter_idx=adapter_idx)
        return self.norm(x.to(torch.float32)), 1 + S + len(pools)

    def forward(self, batch: dict[str, torch.Tensor], with_aux: bool = False):
        adapter_idx = batch.get("adapter_idx")
        x, opt_start = self._encode(batch)
        logits = self.policy_out(self.policy(x[:, opt_start:], adapter_idx), adapter_idx).squeeze(-1)
        logits = logits.masked_fill(~batch["option_mask"], -1e9)
        head = x[:, 0].detach() if self.detach_value else x[:, 0]
        values = torch.tanh(self.value_out(self.value(head, adapter_idx), adapter_idx).squeeze(-1))
        if with_aux:
            return logits, values, self.aux_out(self.aux_head(x[:, 0]))
        return logits, values


def zones_of(config: dict) -> int:
    """The zone table a checkpoint was trained with (28 in v8-v10)."""
    return config.get("zones", V6_ZONES if config.get("compact_version", COMPACT_VERSION) < 9 else ZONES)


def globals_of(config: dict) -> int:
    """The global numbers a checkpoint was trained with (45 in v8, 47 in v9-v10)."""
    version = config.get("compact_version", COMPACT_VERSION)
    return config.get("globals", V6_GLOBAL_NUMBERS if version < 9 else GLOBAL_NUMBERS)


def options_of(config: dict) -> int:
    """The option numbers a checkpoint was trained with: 55 in v8, 56 in v9, 130 in v10."""
    version = config.get("compact_version", COMPACT_VERSION)
    return config.get(
        "options",
        V8_OPTION_NUMBERS if version < 9 else V9_OPTION_NUMBERS if version < 10 else OPTION_NUMBERS,
    )


def kinds_of(config: dict) -> int:
    """The option kinds a checkpoint was trained with (13 in v8-v10)."""
    return config.get("kinds", KINDS)


def check_version(config: dict, checkpoint: Path) -> None:
    """Reject pre-v8 checkpoints; only v8, v9, and v10 are supported."""
    version = config.get("compact_version", 1)
    if version < 8:
        raise SystemExit(f"{checkpoint} is compact version {version}; only versions 8-{COMPACT_VERSION} are supported")


def cards_of(config: dict) -> int:
    """The card numbers a checkpoint was trained with: 37 in v8, 38 in v9-v10."""
    version = config.get("compact_version", COMPACT_VERSION)
    return config.get("card_numbers", V8_CARD_NUMBERS if version < 9 else CARD_NUMBERS)


def card_rows(decision: dict) -> np.ndarray:
    """A decision's card rows as (cards, width), whatever its card width."""
    cards = np.asarray(decision["compact"]["cards"], dtype=np.float32)
    return cards.reshape(-1, cards.shape[-1] if cards.ndim == 2 else CARD_INDEX + CARD_NUMBERS)


def known_cards(decisions: list[dict], card_nums: int) -> list[dict]:
    """`decisions` with card numbers sliced or zero-padded to `card_nums`."""
    target = CARD_INDEX + card_nums
    if all((len(d["compact"]["cards"]) == 0 or len(d["compact"]["cards"][0]) == target) for d in decisions):
        return decisions
    out = []
    for d in decisions:
        raw = card_rows(d)
        if len(raw) == 0:
            cards = np.empty((0, target), dtype=np.float32)
        elif raw.shape[1] >= target:
            cards = raw[:, :target].copy()
        else:
            cards = np.pad(raw, ((0, 0), (0, target - raw.shape[1])))
        out.append({**d, "compact": {**d["compact"], "cards": cards}})
    return out


def known_options(decisions: list[dict], opts: int) -> list[dict]:
    """`decisions` with option numbers past `opts` dropped (or older shorter
    records zero-padded up to `opts`); trailing columns default to 0."""
    target = OPTION_INDEX + opts
    if opts > V9_OPTION_NUMBERS and all(
        (len(d["compact"]["options"]) == 0 or len(d["compact"]["options"][0]) == target)
        for d in decisions
    ):
        return decisions
    out = []
    for d in decisions:
        raw = np.asarray(d["compact"]["options"], dtype=np.float32)
        if len(raw) == 0:
            options = np.empty((0, target), dtype=np.float32)
        elif raw.shape[1] >= target:
            options = raw[:, :target].copy()
        else:
            options = np.pad(raw, ((0, 0), (0, target - raw.shape[1])))
        if opts <= V9_OPTION_NUMBERS and len(options):
            t = options[:, 0]
            knd = options[:, 1]
            clear_p1 = (t == RESOLVE_TRIGGER_TYPE) | (
                (t == RESOLVE_EFFECT_TYPE)
                & np.isin(knd, (KIND_CONFIRM, KIND_POSITION, KIND_ORDER))
            )
            clear_p2 = np.isin(t, (BLOCK_TYPE, COUNTER_TYPE, COUNTER_EVENT_TYPE)) | (
                (t == RESOLVE_EFFECT_TYPE) & (knd != KIND_CARD)
            )
            options[clear_p1, 2] = -1
            options[clear_p2, 3] = -1
            if options.shape[1] > OPTION_INDEX + OPTION_ROW_COLUMN:
                clear_searched = (
                    (t != RESOLVE_EFFECT_TYPE) | (knd != KIND_CARD) | (options[:, 2] >= 0)
                )
                options[clear_searched, OPTION_INDEX + OPTION_ROW_COLUMN] = -1
        out.append({**d, "compact": {**d["compact"], "options": options}})
    return out


def known_globals(decisions: list[dict], globs: int) -> list[dict]:
    """`decisions` with global numbers sliced or zero-padded to `globs`."""
    if all(len(d["compact"]["global"]) == globs for d in decisions):
        return decisions
    out = []
    for d in decisions:
        g = np.asarray(d["compact"]["global"], dtype=np.float32)
        if len(g) >= globs:
            g = g[:globs]
        else:
            g = np.pad(g, (0, globs - len(g)))
        out.append({**d, "compact": {**d["compact"], "global": g}})
    return out


def load_widened(model: "CompactScorer", path: Path, strict: bool = True) -> None:
    """`path`'s weights into `model`, zero-widened from a v8/v9 checkpoint.

    The global, option and card-number input layers get zero columns for the
    numbers they never saw, so those change nothing until they train."""
    weights = load_safetensors(path)
    for key, layer in (
        ("glob.layers.0.weight", model.glob.layers[0]),
        ("option_num.layers.0.weight", model.option_num.layers[0]),
        ("card_num.layers.0.weight", model.card_num.layers[0]),
    ):
        have, want = weights[key], layer.weight.shape
        if have.shape[1] < want[1]:
            pad = torch.zeros((have.shape[0], want[1] - have.shape[1]), dtype=have.dtype)
            weights[key] = torch.cat([have, pad], dim=1)
        lora_a_key = key[: -len(".weight")] + ".lora_a"
        if lora_a_key in weights and weights[lora_a_key].shape[1] < want[1]:
            ha = weights[lora_a_key]
            pad = torch.zeros((ha.shape[0], want[1] - ha.shape[1]), dtype=ha.dtype)
            weights[lora_a_key] = torch.cat([ha, pad], dim=1)
    for mod_name in ("v10_ptr1", "v10_ptr2", "v10_searched"):
        mod = getattr(model, mod_name, None)
        if mod is not None and f"{mod_name}.weight" not in weights:
            weights[f"{mod_name}.weight"] = torch.zeros_like(mod.weight, device="cpu")
            weights[f"{mod_name}.bias"] = torch.zeros_like(mod.bias, device="cpu")
            if mod.lora_a is not None and f"{mod_name}.lora_a" not in weights:
                weights[f"{mod_name}.lora_a"] = mod.lora_a.detach().to("cpu")
                weights[f"{mod_name}.lora_b"] = torch.zeros_like(mod.lora_b, device="cpu")
    kinds, want_kinds = weights["kind.weight"], model.kind.weight.shape[0]
    if kinds.shape[0] < want_kinds:
        weights["kind.weight"] = torch.cat(
            [kinds, kinds[KIND_OTHER : KIND_OTHER + 1].repeat(want_kinds - kinds.shape[0], 1)], dim=0
        )
    table = weights["zone.weight"]
    rows = model.zone.weight.shape[0]
    if table.shape[0] < rows:
        extra = [torch.zeros_like(table[0]) for _ in range(rows - table.shape[0])]
        weights["zone.weight"] = torch.cat([table, torch.stack(extra)], dim=0)
    if model.card is None:
        weights.pop("card.weight", None)
    model.load_state_dict(weights, strict=strict)


def known_zones(decisions: list[dict], zones: int) -> list[dict]:
    """`decisions` with card tokens in zones past `zones` dropped. They come
    after every earlier token, so the options' card pointers still hold."""
    if zones >= ZONES:
        return decisions
    out = []
    for d in decisions:
        cards = card_rows(d)
        options = np.asarray(d["compact"]["options"], dtype=np.float32)
        out.append({**d, "compact": {**d["compact"], "cards": cards[cards[:, 1] < zones], "options": options}})
    return out


class CompactPolicy:
    """CompactScorer policy over bridge decisions' `compact` field."""

    def __init__(self, checkpoint: Path, device: str | torch.device | None = None, compile: bool | None = None):
        config = json.loads((checkpoint / "config.json").read_text())
        check_version(config, checkpoint)
        self.config = config
        self.checkpoint = checkpoint
        self.render = None
        self.device = default_device(device)
        configure_torch(self.device)
        self.compile = should_compile(compile, self.device)
        self.zones = zones_of(config)
        self.globs = globals_of(config)
        self.opts = options_of(config)
        self.card_nums = cards_of(config)
        self.card_vocab = load_card_vocab(checkpoint, config)
        self.play_payoff = bool(config.get("play_payoff", False))
        self.model = CompactScorer(
            config["cards"],
            config["d"],
            config["layers"],
            config["heads"],
            zones=self.zones,
            aux=config.get("aux", 0),
            globs=self.globs,
            opts=self.opts,
            card_nums=self.card_nums,
            kinds=kinds_of(config),
            card_vectors=load_card_vectors(checkpoint) if config.get("card_vectors") else None,
            leader_adaln=bool(config.get("leader_adaln", False)),
            opp_leader_adaln=bool(config.get("opp_leader_adaln", False)),
        )
        if config.get("lora"):
            add_lora(
                self.model,
                config["lora"]["rank"],
                config["lora"]["alpha"],
            )
        weights = load_safetensors(checkpoint / "weights.safetensors")
        for mod_name in ("v10_ptr1", "v10_ptr2", "v10_searched"):
            mod = getattr(self.model, mod_name, None)
            if mod is not None and f"{mod_name}.weight" not in weights:
                weights[f"{mod_name}.weight"] = torch.zeros_like(mod.weight, device="cpu")
                weights[f"{mod_name}.bias"] = torch.zeros_like(mod.bias, device="cpu")
                if mod.lora_a is not None and f"{mod_name}.lora_a" not in weights:
                    weights[f"{mod_name}.lora_a"] = mod.lora_a.detach().to("cpu")
                    weights[f"{mod_name}.lora_b"] = torch.zeros_like(mod.lora_b, device="cpu")
        self.model.load_state_dict(weights, strict=True)
        self.model.to(self.device)
        self.model.eval()
        for p in self.model.parameters():
            p.requires_grad_(False)
        self.refresh()

    def refresh(self) -> None:
        def _fwd(batch: dict[str, torch.Tensor]):
            return self.model(batch)

        self._forward = torch.compile(_fwd, dynamic=True) if self.compile else _fwd

    def score(self, decisions: list[dict], chunk: int | None = None) -> tuple[list[np.ndarray], np.ndarray]:
        """Each decision's probabilities over its options, and its value."""
        scoring = self.dispatch(decisions, chunk)
        with timed("gpu"):
            synchronize_device(self.device)
        return self.finish(scoring)

    def dispatch(self, decisions: list[dict], chunk: int | None = None) -> dict:
        """The forward passes for `decisions`, queued asynchronously when on GPU.

        Chunks of `chunk` in size order, so each pads close to its own
        decisions; each chunk's rows are padded to a multiple of 32 (repeats
        of its last row, dropped after) so compiled forward passes see a few
        batch shapes, not a new one every call."""
        if chunk is None:
            chunk = 512 if self.device.type == "cuda" else 128
        with timed("corpus"):
            if not getattr(self, "play_payoff", False):
                decisions = mask_play_payoff(decisions)
            corpus = CompactCorpus.from_records(
                known_cards(
                    known_options(
                        known_globals(known_zones(decisions, self.zones), self.globs),
                        self.opts,
                    ),
                    self.card_nums,
                ),
                for_inference=True,
                card_vocab=getattr(self, "card_vocab", None),
            )
        order = size_order(corpus, np.arange(len(decisions)))
        pending = []
        with torch.no_grad():
            for start in range(0, len(order), chunk):
                group = order[start : start + chunk]
                rows = np.concatenate([group, np.repeat(group[-1:], -len(group) % 32)])
                with timed("collate"):
                    batch = collate(corpus, rows, device=self.device, include_targets=False)
                logits, value = self._forward(batch)
                pending.append((group, F.softmax(logits, dim=-1), value))
        return {
            "corpus": corpus,
            "pending": pending,
            "n": len(decisions),
        }

    def finish(self, scoring: dict) -> tuple[list[np.ndarray], np.ndarray]:
        corpus = scoring["corpus"]
        probs: list[np.ndarray] = [np.empty(0)] * scoring["n"]
        values = np.zeros(scoring["n"], dtype=np.float32)
        with timed("unbatch"):
            for group, p, v in scoring["pending"]:
                p_np = p.float().cpu().numpy()
                v_np = v.float().cpu().numpy()
                for row, index in enumerate(group):
                    probs[index] = p_np[row, : corpus.options(index)]
                    values[index] = v_np[row]
        return probs, values


@dataclass(frozen=True)
class BatchedLoraHandle:
    """Lightweight handle for one slot inside a `BatchedLoraPolicy`."""

    runner: "BatchedLoraPolicy"
    slot: int

    def dispatch(self, decisions: list[dict], chunk: int | None = None) -> dict:
        return self.runner.dispatch_slot(decisions, self.slot, chunk=chunk)

    def finish(self, scoring: dict) -> tuple[list[np.ndarray], np.ndarray]:
        return self.runner.finish(scoring)

    def score(self, decisions: list[dict], chunk: int | None = None) -> tuple[list[np.ndarray], np.ndarray]:
        scoring = self.dispatch(decisions, chunk=chunk)
        with timed("gpu"):
            synchronize_device(self.runner.device)
        return self.finish(scoring)


class BatchedLoraPolicy:
    """Packs a base checkpoint (slot 0) and any compatible same-base LoRA
    adapters (slots 1..M) into one compiled GPU forward pass."""

    def __init__(self, base_checkpoint: Path, device: str | torch.device | None = None, compile: bool | None = None):
        config = json.loads((base_checkpoint / "config.json").read_text())
        check_version(config, base_checkpoint)
        if config.get("lora"):
            raise ValueError(f"{base_checkpoint} is a LoRA adapter; BatchedLoraPolicy requires a plain base checkpoint")
        self.config = config
        self.checkpoint = base_checkpoint
        self.render = None
        self.device = default_device(device)
        configure_torch(self.device)
        self.compile = should_compile(compile, self.device)
        self.zones = zones_of(config)
        self.globs = globals_of(config)
        self.opts = options_of(config)
        self.card_nums = cards_of(config)
        self.card_vocab = load_card_vocab(base_checkpoint, config)
        self.kinds = kinds_of(config)
        self.aux = config.get("aux", 0)
        self.play_payoff = bool(config.get("play_payoff", False))
        self.leader_adaln = bool(config.get("leader_adaln", False))
        self.opp_leader_adaln = bool(config.get("opp_leader_adaln", False))
        self._card_vectors_np = load_card_vectors(base_checkpoint) if config.get("card_vectors") else None
        self.model = CompactScorer(
            config["cards"],
            config["d"],
            config["layers"],
            config["heads"],
            zones=self.zones,
            aux=self.aux,
            globs=self.globs,
            opts=self.opts,
            card_nums=self.card_nums,
            kinds=self.kinds,
            card_vectors=self._card_vectors_np,
            leader_adaln=self.leader_adaln,
            opp_leader_adaln=self.opp_leader_adaln,
        )
        weights = load_safetensors(base_checkpoint / "weights.safetensors")
        for mod_name in ("v10_ptr1", "v10_ptr2", "v10_searched"):
            mod = getattr(self.model, mod_name, None)
            if mod is not None and f"{mod_name}.weight" not in weights:
                weights[f"{mod_name}.weight"] = torch.zeros_like(mod.weight, device="cpu")
                weights[f"{mod_name}.bias"] = torch.zeros_like(mod.bias, device="cpu")
        self.model.load_state_dict(weights, strict=True)
        self._base_weights = {
            k: v.detach().to(device="cpu", dtype=torch.float32).contiguous()
            for k, v in self.model.state_dict().items()
        }
        self._target_modules: list[tuple[str, Linear]] = [
            (name, module)
            for name, module in self.model.named_modules()
            if isinstance(module, Linear) and lora_target(name)
        ]
        self.lora_rank: int | None = None
        self._rows_a: dict[str, list[torch.Tensor]] = {}
        self._rows_b: dict[str, list[torch.Tensor]] = {}
        self.num_slots = 1
        self.finalized = False
        self._forward = None

    def _check_and_read(self, adapter_checkpoint: Path) -> tuple[dict, dict[str, torch.Tensor]] | None:
        cfg_path = adapter_checkpoint / "config.json"
        if not cfg_path.exists():
            return None
        cfg = json.loads(cfg_path.read_text())
        lora_cfg = cfg.get("lora")
        if not lora_cfg or cfg.get("trained_cards"):
            return None
        if cfg.get("compact_version", 1) < 8:
            return None
        rank = int(lora_cfg["rank"])
        if self.lora_rank is not None and rank != self.lora_rank:
            return None
        if (
            cfg.get("cards") != self.config.get("cards")
            or cfg.get("d") != self.config.get("d")
            or cfg.get("layers") != self.config.get("layers")
            or cfg.get("heads") != self.config.get("heads")
            or zones_of(cfg) != self.zones
            or globals_of(cfg) != self.globs
            or options_of(cfg) != self.opts
            or cards_of(cfg) != self.card_nums
            or kinds_of(cfg) != self.kinds
            or cfg.get("aux", 0) != self.aux
            or bool(cfg.get("leader_adaln", False)) != self.leader_adaln
            or bool(cfg.get("opp_leader_adaln", False)) != self.opp_leader_adaln
            or bool(cfg.get("play_payoff", False)) != self.play_payoff
        ):
            return None
        if load_card_vocab(adapter_checkpoint, cfg) != self.card_vocab:
            return None
        has_cv = bool(cfg.get("card_vectors"))
        if has_cv != (self._card_vectors_np is not None):
            return None
        if has_cv:
            cv_path = adapter_checkpoint / CARD_VECTORS_FILE
            if not cv_path.exists():
                return None
            if not np.array_equal(self._card_vectors_np, load_card_vectors(adapter_checkpoint)):
                return None
        weights = load_safetensors(adapter_checkpoint / "weights.safetensors")
        non_lora_keys = {k for k in weights if ".lora_" not in k}
        if non_lora_keys != set(self._base_weights):
            return None
        for k, base_t in self._base_weights.items():
            w_t = weights[k]
            if w_t.shape != base_t.shape or w_t.dtype != base_t.dtype or not torch.equal(w_t, base_t):
                return None
        for name, mod in self._target_modules:
            ka, kb = f"{name}.lora_a", f"{name}.lora_b"
            if ka not in weights or kb not in weights:
                return None
            out, inp = mod.weight.shape
            if tuple(weights[ka].shape) != (rank, inp) or tuple(weights[kb].shape) != (out, rank):
                return None
        return cfg, weights

    def can_attach(self, adapter_checkpoint: Path) -> bool:
        """True if `adapter_checkpoint` is a LoRA adapter over this exact base."""
        if self.finalized:
            return False
        return self._check_and_read(adapter_checkpoint) is not None

    def add_adapter(self, adapter_checkpoint: Path) -> int:
        """Attach `adapter_checkpoint` into the next slot (1..M) and return it."""
        if self.finalized:
            raise RuntimeError("cannot add adapters after BatchedLoraPolicy.finalize()")
        parsed = self._check_and_read(adapter_checkpoint)
        if parsed is None:
            raise ValueError(f"{adapter_checkpoint} is not compatible with base {self.checkpoint}")
        cfg, weights = parsed
        rank = int(cfg["lora"]["rank"])
        scale = float(cfg["lora"]["alpha"]) / rank
        if self.lora_rank is None:
            self.lora_rank = rank
            for name, mod in self._target_modules:
                out, inp = mod.weight.shape
                self._rows_a[name] = [torch.zeros((rank, inp), dtype=torch.float32)]
                self._rows_b[name] = [torch.zeros((out, rank), dtype=torch.float32)]
        slot = self.num_slots
        self.num_slots += 1
        for name, _ in self._target_modules:
            self._rows_a[name].append(weights[f"{name}.lora_a"].to(dtype=torch.float32).contiguous())
            self._rows_b[name].append((weights[f"{name}.lora_b"].to(dtype=torch.float32) * scale).contiguous())
        return slot

    def finalize(self) -> None:
        """Stack LoRA tables, move to device, freeze, and compile one graph."""
        if self.finalized:
            return
        if self.lora_rank is not None:
            for name, mod in self._target_modules:
                mod.register_buffer("batched_lora_a", torch.stack(self._rows_a[name], dim=0), persistent=False)
                mod.register_buffer("batched_lora_b", torch.stack(self._rows_b[name], dim=0), persistent=False)
        self._rows_a.clear()
        self._rows_b.clear()
        self._base_weights.clear()
        self.model.to(self.device)
        self.model.eval()
        for p in self.model.parameters():
            p.requires_grad_(False)

        def _fwd(batch: dict[str, torch.Tensor]):
            return self.model(batch)

        self._forward = torch.compile(_fwd, dynamic=True) if self.compile else _fwd
        self.finalized = True

    def dispatch_slot(self, decisions: list[dict], slot: int, chunk: int | None = None) -> dict:
        if not self.finalized:
            raise RuntimeError("call BatchedLoraPolicy.finalize() before scoring")
        if chunk is None:
            chunk = 512 if self.device.type == "cuda" else 128
        with timed("corpus"):
            if not self.play_payoff:
                decisions = mask_play_payoff(decisions)
            corpus = CompactCorpus.from_records(
                known_cards(
                    known_options(
                        known_globals(known_zones(decisions, self.zones), self.globs),
                        self.opts,
                    ),
                    self.card_nums,
                ),
                for_inference=True,
                card_vocab=self.card_vocab,
            )
        order = size_order(corpus, np.arange(len(decisions)))
        slots = np.full(len(decisions), slot, dtype=np.int64)
        pending = []
        with torch.no_grad():
            for start in range(0, len(order), chunk):
                group = order[start : start + chunk]
                rows = np.concatenate([group, np.repeat(group[-1:], -len(group) % 32)])
                with timed("collate"):
                    batch = collate(corpus, rows, extras={"adapter_idx": slots}, device=self.device, include_targets=False)
                logits, value = self._forward(batch)
                pending.append((group, F.softmax(logits, dim=-1), value))
        return {"corpus": corpus, "pending": pending, "n": len(decisions)}

    def finish(self, scoring: dict) -> tuple[list[np.ndarray], np.ndarray]:
        corpus = scoring["corpus"]
        probs: list[np.ndarray] = [np.empty(0)] * scoring["n"]
        values = np.zeros(scoring["n"], dtype=np.float32)
        with timed("unbatch"):
            for group, p, v in scoring["pending"]:
                p_np = p.float().cpu().numpy()
                v_np = v.float().cpu().numpy()
                for row, index in enumerate(group):
                    probs[index] = p_np[row, : corpus.options(index)]
                    values[index] = v_np[row]
        return probs, values


CARD_VECTORS_FILE = "card_vectors.npy"
CARD_VOCAB_FILE = "card_vocab.json"


def load_card_vectors(checkpoint: Path) -> np.ndarray:
    """The frozen card vectors a checkpoint trained over, kept beside its
    weights so it reads the same ones however `data/` changes."""
    return np.load(checkpoint / CARD_VECTORS_FILE).astype(np.float32)


def load_card_vocab(checkpoint: Path, config: dict | None = None) -> tuple[str, ...]:
    """The ordered card numbers a checkpoint's card table rows refer to.

    Reads `card_vocab.json` beside the checkpoint when present, or falls back
    to sorted `ml/data/cards.json` for legacy checkpoints whose card count
    matches `config['cards']`. Raises loudly on any mismatch.
    """
    if config is None:
        config = json.loads((checkpoint / "config.json").read_text())
    expected = int(config["cards"])
    vocab_path = checkpoint / CARD_VOCAB_FILE
    if vocab_path.exists():
        vocab = json.loads(vocab_path.read_text())
        if not isinstance(vocab, list) or len(vocab) != expected:
            raise RuntimeError(
                f"{vocab_path} has {len(vocab) if isinstance(vocab, list) else type(vocab).__name__} entries; "
                f"checkpoint expects {expected} cards"
            )
        return tuple(str(c) for c in vocab)
    cards = sorted(json.loads((DATA / "cards.json").read_text()))
    if len(cards) == expected:
        return tuple(cards)
    raise RuntimeError(
        f"{checkpoint} expects {expected} cards, has no {CARD_VOCAB_FILE}, "
        f"and {DATA / 'cards.json'} has {len(cards)} cards"
    )


def save_card_vocab(checkpoint: Path, vocab: Sequence[str]) -> None:
    """Persist the ordered card numbers beside a checkpoint."""
    (checkpoint / CARD_VOCAB_FILE).write_text(json.dumps(list(vocab)))


@functools.lru_cache(maxsize=64)
def build_card_remap(src_vocab: tuple[str, ...], dst_vocab: tuple[str, ...]) -> np.ndarray | None:
    """Cached `int16` lookup mapping `src_vocab` row indices to `dst_vocab`
    row indices (`-1` for cards absent from `dst_vocab`), or `None` when equal."""
    if src_vocab == dst_vocab:
        return None
    dst_idx = {c: i for i, c in enumerate(dst_vocab)}
    return np.array([dst_idx.get(c, -1) for c in src_vocab], dtype=np.int16)


def _remap_card_col(arr: np.ndarray, lut: np.ndarray) -> None:
    valid = (arr >= 0) & (arr < len(lut))
    arr[valid] = lut[arr[valid]]
    arr[~valid] = -1


def fit_card_projection(model: "CompactScorer", source: Path, ridge: float = 10.0) -> float:
    """Starts `model.card_vec_proj` at the ridge regression of `source`'s card
    table on the card vectors, so the blocks warm-started from `source` first
    see card embeddings near the ones they were trained on. Returns the mean
    centred cosine of the fit, which says how much of the table the vectors
    explain."""
    table = np.asarray(load_file_np(str(source / "weights.safetensors"))["card.weight"], dtype=np.float32)
    vectors = model.card_vectors.detach().cpu().numpy().astype(np.float32)
    if table.shape[0] != vectors.shape[0]:
        raise SystemExit(f"{source}'s card table has {table.shape[0]} rows, the card vectors {vectors.shape[0]}")
    keep = np.linalg.norm(table, axis=1) > 1e-6
    keep[-1] = False
    X = np.c_[vectors[keep], np.ones(keep.sum())]
    W = np.linalg.solve(X.T @ X + ridge * np.eye(X.shape[1]), X.T @ table[keep])
    with torch.no_grad():
        model.card_vec_proj.weight.copy_(torch.from_numpy(W[:-1].T.astype(np.float32)))
        model.card_vec_proj.bias.copy_(torch.from_numpy(W[-1].astype(np.float32)))
    pred = X @ W
    p, t = pred - pred.mean(0), table[keep] - table[keep].mean(0)
    return float(np.mean((p * t).sum(1) / (np.linalg.norm(p, axis=1) * np.linalg.norm(t, axis=1) + 1e-9)))


def distill_loss(model: CompactScorer, batch: dict[str, torch.Tensor], value_coef: float):
    logits, values = model(batch)
    logp = logits - torch.logsumexp(logits, dim=-1, keepdim=True)
    mask = batch["option_mask"]
    ce = -(batch["probs"] * torch.where(mask, logp, 0.0)).sum(dim=-1).mean()
    value = ((values - batch["outcome"]) ** 2).mean()
    agree = (logits.argmax(dim=-1) == batch["probs"].argmax(dim=-1)).float().mean()
    return ce + value_coef * value, torch.stack([ce, value, agree]).detach()


def train(args) -> None:
    device = default_device(getattr(args, "device", None))
    configure_torch(device)
    use_compile = should_compile(getattr(args, "compile", None), device)
    shards = sorted(Path(args.data).glob("shard-*.npz"))
    corpus = CompactCorpus.load(shards)
    games = np.unique(corpus.game)
    rng = np.random.default_rng(0)
    val_games = set(rng.choice(games, size=min(args.val_games, len(games) // 10), replace=False).tolist())
    is_val = np.array([g in val_games for g in corpus.game])
    train_idx, val_idx = np.flatnonzero(~is_val), np.flatnonzero(is_val)
    print(
        f"{len(train_idx)} train / {len(val_idx)} val decisions from {len(games)} games "
        f"(device={device}, compute={args.compute}, compile={use_compile})",
        flush=True,
    )

    default_card_vocab = tuple(sorted(json.loads((DATA / "cards.json").read_text())))
    cards = len(default_card_vocab)
    compute = resolve_compute_dtype(args.compute, device)
    torch.manual_seed(0)
    vectors_np: np.ndarray | None = None
    vectors_meta: dict | None = None
    card_vocab: tuple[str, ...] = default_card_vocab
    if args.card_vectors:
        vectors_np = np.load(args.card_vectors).astype(np.float32)
        vectors_meta = json.loads(Path(args.card_vectors).with_suffix(".json").read_text())
        if "card_vocab" in vectors_meta:
            card_vocab = tuple(str(c) for c in vectors_meta["card_vocab"])
            cards = len(card_vocab)
        if vectors_np.shape[0] != cards + 1:
            raise SystemExit(f"{args.card_vectors} has {vectors_np.shape[0]} rows; expected {cards} cards and one unknown")
    model = CompactScorer(
        cards,
        args.d,
        args.layers,
        args.heads,
        compute=compute,
        card_vectors=vectors_np,
    )
    model.detach_value = bool(args.value_detach)
    if args.init_weights:
        load_widened(model, Path(args.init_weights) / "weights.safetensors", strict=False)
    if args.card_vectors_fit:
        if vectors_np is None:
            raise SystemExit("--card-vectors-fit needs --card-vectors")
        fit_cos = fit_card_projection(model, Path(args.card_vectors_fit))
        print(f"card projection fitted to {args.card_vectors_fit}'s table: centred cosine {fit_cos:.3f}", flush=True)
    if args.card_init:
        source = load_safetensors(Path(args.card_init) / "weights.safetensors")["card.weight"]
        target = model.card.weight.shape
        if source.shape[0] != target[0] or source.shape[1] > target[1]:
            raise SystemExit(f"--card-init's card table is {source.shape}, this model's {target}")
        if source.shape[1] < target[1]:
            rest = model.card.weight.detach()[:, source.shape[1] :] * 0.1
            source = torch.cat([source.to(rest.dtype), rest], dim=1)
        with torch.no_grad():
            model.card.weight.copy_(source)
    model.to(device)
    params = sum(p.numel() for p in model.parameters())
    print(f"{params / 1e6:.2f}M parameters", flush=True)

    steps = int(len(train_idx) * args.epochs / args.batch)

    def lr_lambda(step_idx: int) -> float:
        if args.warmup > 0 and step_idx < args.warmup:
            return (1e-7 / args.lr) + (1.0 - 1e-7 / args.lr) * (step_idx / args.warmup)
        denom = max(steps - args.warmup, 1)
        progress = min(1.0, (step_idx - args.warmup) / denom)
        return (1.0 / 20.0) + 0.5 * (1.0 - 1.0 / 20.0) * (1.0 + math.cos(math.pi * progress))

    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=args.lr,
        weight_decay=0.01,
        fused=(device.type == "cuda"),
    )
    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)

    resume_dir = Path(args.out) / "resume"
    start, order, cursor, resumed = 1, None, 0, None
    if (resume_dir / "state.json").exists():
        resumed = json.loads((resume_dir / "state.json").read_text())
        if resumed["steps"] != steps:
            raise SystemExit(f"{resume_dir} was a {resumed['steps']}-step run, this one is {steps}")
        model.load_state_dict(load_safetensors(resume_dir / "weights.safetensors"), strict=True)
        model.to(device)
        opt_pt = resume_dir / "optimizer.pt"
        if not opt_pt.exists():
            raise SystemExit(f"{resume_dir} is missing optimizer.pt")
        optimizer.load_state_dict(torch.load(opt_pt, map_location=device, weights_only=True))
        if "scheduler" in resumed:
            scheduler.load_state_dict(resumed["scheduler"])
        rng.bit_generator.state = resumed["rng"]
        order, cursor, start = np.load(resume_dir / "order.npy"), resumed["cursor"], resumed["step"] + 1

    def _loss_step(batch: dict[str, torch.Tensor]):
        return distill_loss(model, batch, args.value_coef)

    loss_fn = torch.compile(_loss_step, dynamic=True) if use_compile else _loss_step

    def step(batch: dict[str, torch.Tensor]) -> tuple[float, np.ndarray]:
        model.train()
        optimizer.zero_grad(set_to_none=True)
        loss, stats = loss_fn(batch)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        scheduler.step()
        return float(loss.detach().item()), stats.cpu().numpy()

    def evaluate() -> dict:
        model.eval()
        sums, n = np.zeros(3), 0
        with torch.no_grad():
            for s_i in range(0, len(val_idx), 1024):
                group = val_idx[s_i : s_i + 1024]
                _, stats = distill_loss(model, collate(corpus, group, device=device), args.value_coef)
                sums += stats.cpu().numpy() * len(group)
                n += len(group)
        return dict(zip(["ce", "value_mse", "agreement"], (sums / n).tolist()))

    def save(out: Path) -> None:
        out.mkdir(parents=True, exist_ok=True)
        save_model_weights(model, out / "weights.safetensors")
        if vectors_np is not None:
            np.save(out / CARD_VECTORS_FILE, vectors_np)
        save_card_vocab(out, card_vocab)
        cfg = {
            "model": "compact",
            "compact_version": COMPACT_VERSION,
            "zones": ZONES,
            "globals": GLOBAL_NUMBERS,
            "options": OPTION_NUMBERS,
            "card_numbers": CARD_NUMBERS,
            "kinds": KINDS,
            "cards": cards,
            "card_init": args.card_init,
            "d": args.d,
            "layers": args.layers,
            "heads": args.heads,
            "data": args.data,
        }
        if vectors_meta is not None:
            cfg["card_vectors"] = vectors_meta
        (out / "config.json").write_text(json.dumps(cfg))

    def save_resume(i: int, order: np.ndarray, cursor: int) -> None:
        resume_dir.mkdir(parents=True, exist_ok=True)
        save_model_weights(model, resume_dir / "weights.safetensors")
        save_card_vocab(resume_dir, card_vocab)
        torch.save(optimizer.state_dict(), resume_dir / "optimizer.pt")
        np.save(resume_dir / "order.npy", order)
        (resume_dir / "state.json").write_text(
            json.dumps(
                {
                    "step": i,
                    "cursor": cursor,
                    "steps": steps,
                    "rng": rng.bit_generator.state,
                    "scheduler": scheduler.state_dict(),
                }
            )
        )

    if resumed is not None:
        print(f"resumed at step {start}/{steps}", flush=True)
    else:
        print("before training:", evaluate(), flush=True)

    stop = {"asked": False}

    def ask_stop(signum, frame) -> None:
        stop["asked"] = True

    signal.signal(signal.SIGTERM, ask_stop)
    signal.signal(signal.SIGINT, ask_stop)
    t0 = time.perf_counter()
    if order is None:
        order = rng.permutation(train_idx)
    for i in range(start, steps + 1):
        if cursor + args.batch > len(order):
            order, cursor = rng.permutation(train_idx), 0
        group = order[cursor : cursor + args.batch]
        cursor += args.batch
        loss_val, stats = step(collate(corpus, group, device=device))
        if i % 500 == 0:
            rate = (i - start + 1) * args.batch / (time.perf_counter() - t0)
            print(f"step {i}/{steps} loss {loss_val:.4f} agree {stats[2]:.3f} {rate:.0f} decisions/s", flush=True)
        if i % args.eval_every == 0:
            print("val", {**evaluate(), "step": i}, flush=True)
            save(Path(args.out) / f"step-{i:06d}")
        if stop["asked"] or i % args.resume_every == 0:
            save_resume(i, order, cursor)
            if stop["asked"]:
                print(f"stopped at step {i}/{steps}; run the same command again to resume", flush=True)
                return
    print("val", {**evaluate(), "step": steps}, flush=True)
    if args.value_refit:
        refit_value(model, corpus, train_idx, val_idx, args, device=device)
    save(Path(args.out))
    print(f"saved {args.out}", flush=True)


def refit_value(
    model: "CompactScorer",
    corpus: "CompactCorpus",
    train_idx: np.ndarray,
    val_idx: np.ndarray,
    args,
    device: torch.device | None = None,
) -> None:
    """Fits the "who is winning" head alone on the finished blocks, and keeps
    it at its best point on held-out games.

    Its target is the game's result, shared by every decision of a game, so
    the longer it trains the more it learns to tell the training games apart
    rather than to read a position; held-out error is the only honest stop.
    The head is two small layers, so refitting it on frozen features is
    cheap, and it reads the blocks the policy finished with rather than ones
    from an earlier step."""
    if device is None:
        device = next(model.parameters()).device
    rng = np.random.default_rng(1)
    val = rng.choice(val_idx, size=min(len(val_idx), 20000), replace=False)
    names = ("value", "value_out")
    for p in model.parameters():
        p.requires_grad_(False)
    head_params = []
    for name in names:
        for p in getattr(model, name).parameters():
            p.requires_grad_(True)
            head_params.append(p)
    opt = torch.optim.AdamW(head_params, lr=args.value_refit_lr, weight_decay=0.01, fused=(device.type == "cuda"))

    def loss_fn(batch: dict[str, torch.Tensor]) -> torch.Tensor:
        _, values = model(batch)
        return ((values - batch["outcome"]) ** 2).mean()

    def held_out() -> float:
        model.eval()
        total = 0.0
        with torch.no_grad():
            for start in range(0, len(val), 1024):
                group = val[start : start + 1024]
                total += float(loss_fn(collate(corpus, group, device=device)).item()) * len(group)
        return total / len(val)

    def snapshot_head() -> dict[str, torch.Tensor]:
        return {
            f"{n}.{k}": v.detach().clone()
            for n in names
            for k, v in getattr(model, n).state_dict().items()
        }

    best, best_step, kept, stale = held_out(), 0, snapshot_head(), 0
    print(f"value refit: held-out value_mse {best:.4f} at start", flush=True)
    for i in range(1, args.value_refit + 1):
        model.train()
        group = rng.choice(train_idx, size=args.batch, replace=False)
        opt.zero_grad(set_to_none=True)
        loss = loss_fn(collate(corpus, group, device=device))
        loss.backward()
        opt.step()
        if i % 250 == 0:
            mse = held_out()
            if mse < best - 1e-4:
                best, best_step, kept, stale = mse, i, snapshot_head(), 0
            else:
                stale += 1
            print(f"value refit: step {i} held-out value_mse {mse:.4f} (best {best:.4f} at step {best_step})", flush=True)
            if stale >= 3:
                break
    model.load_state_dict(kept, strict=False)
    for p in model.parameters():
        p.requires_grad_(True)
    print(f"value refit: kept step {best_step}, held-out value_mse {best:.4f}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("train", help="train CompactScorer on a compact corpus")
    t.add_argument("data")
    t.add_argument("--out", required=True)
    t.add_argument("--card-init", help="a compact checkpoint whose card table starts this one's")
    t.add_argument("--init-weights", help="warm-start non-card weights from a compact checkpoint")
    t.add_argument("--card-vectors", help="frozen per-card vectors (sys1.card_vectors), read through a trained projection")
    t.add_argument("--card-vectors-fit", help="a checkpoint whose card table the projection starts fitted to")
    t.add_argument(
        "--value-detach",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="keep the value loss off the shared blocks (default on)",
    )
    t.add_argument(
        "--value-refit",
        type=int,
        default=3000,
        help="steps of a final value-head-only fit, kept at its best held-out point (0: none)",
    )
    t.add_argument("--value-refit-lr", type=float, default=1e-4)
    t.add_argument("--compute", choices=("bfloat16", "float32"), default="bfloat16")
    t.add_argument("--device", default=None, help="torch device: cuda, mps, or cpu (default: auto)")
    t.add_argument(
        "--compile",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="enable torch.compile (default: on for CUDA, off for MPS/CPU)",
    )
    t.add_argument("--d", type=int, default=256)
    t.add_argument("--layers", type=int, default=4)
    t.add_argument("--heads", type=int, default=8)
    t.add_argument("--epochs", type=float, default=3.0)
    t.add_argument("--batch", type=int, default=512)
    t.add_argument("--lr", type=float, default=3e-4)
    t.add_argument("--warmup", type=int, default=500)
    t.add_argument("--value-coef", type=float, default=0.5)
    t.add_argument("--val-games", type=int, default=600)
    t.add_argument("--eval-every", type=int, default=5000)
    t.add_argument("--resume-every", type=int, default=1000, help="steps between resume checkpoints in <out>/resume")
    args = parser.parse_args()
    if args.cmd == "train":
        train(args)


if __name__ == "__main__":
    main()
