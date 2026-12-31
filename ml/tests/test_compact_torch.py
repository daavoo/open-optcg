"""Unit tests for the PyTorch CompactScorer and PPO loss helpers."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

from sys1.compact import (
    AUX_DIM,
    CARD_NUMBERS,
    CARD_VECTORS_FILE,
    COMPACT_VERSION,
    GLOBAL_NUMBERS,
    KINDS,
    OPTION_NUMBERS,
    POOLED_ZONES,
    V9_CARD_NUMBERS,
    V9_GLOBAL_NUMBERS,
    V9_OPTION_NUMBERS,
    ZONES,
    CompactCorpus,
    CompactPolicy,
    CompactScorer,
    add_lora,
    collate,
    load_widened,
    lora_layers,
    merge_lora,
    save_model_weights,
)
from sys1.compact_ppo import losses


def _synthetic_batch(
    batch_size: int = 4,
    num_cards: int = 8,
    seq_len: int = 6,
    num_options: int = 5,
    cards_vocab: int = 64,
    include_pooled: bool = True,
) -> dict[str, torch.Tensor]:
    rng = np.random.default_rng(42 + batch_size + num_cards + num_options)
    card_idx = np.full((batch_size, num_cards, 2), -1, dtype=np.int64)
    card_mask = np.zeros((batch_size, num_cards), dtype=bool)
    sequence = np.full((batch_size, seq_len), -1, dtype=np.int64)
    for b in range(batch_size):
        # Put own leader (zone 0) at 0, opp leader (zone 4) at 1, board/hand cards after.
        card_idx[b, 0] = [int(rng.integers(0, cards_vocab)), 0]
        card_idx[b, 1] = [int(rng.integers(0, cards_vocab)), 4]
        own_positions = [0, 1]
        for c in range(2, num_cards):
            if include_pooled and c == num_cards - 1:
                z = POOLED_ZONES[b % len(POOLED_ZONES)]
            else:
                z = int(rng.choice([1, 2, 3, 5, 6]))
                if len(own_positions) < seq_len:
                    own_positions.append(c)
            card_idx[b, c] = [int(rng.integers(0, cards_vocab)), z]
        card_mask[b, :num_cards] = True
        sequence[b, : len(own_positions)] = own_positions

    option_idx = np.full((batch_size, num_options, 6), -1, dtype=np.int64)
    option_mask = np.zeros((batch_size, num_options), dtype=bool)
    for b in range(batch_size):
        n_opt = max(2, num_options - (b % 2))
        option_mask[b, :n_opt] = True
        option_idx[b, :n_opt, 0] = rng.integers(0, 11, size=n_opt)
        option_idx[b, :n_opt, 1] = rng.integers(0, KINDS, size=n_opt)
        option_idx[b, :n_opt, 2] = rng.integers(-1, num_cards, size=n_opt)
        option_idx[b, :n_opt, 3] = rng.integers(-1, num_cards, size=n_opt)
        option_idx[b, :n_opt, 4] = rng.integers(-1, cards_vocab, size=n_opt)
        option_idx[b, :n_opt, 5] = rng.integers(-1, cards_vocab, size=n_opt)

    probs = np.zeros((batch_size, num_options), dtype=np.float32)
    for b in range(batch_size):
        valid = int(option_mask[b].sum())
        raw = rng.random(valid).astype(np.float32) + 0.1
        probs[b, :valid] = raw / raw.sum()

    return {
        "glob": torch.from_numpy(rng.normal(size=(batch_size, GLOBAL_NUMBERS)).astype(np.float32)),
        "card_idx": torch.from_numpy(card_idx),
        "card_num": torch.from_numpy(rng.normal(size=(batch_size, num_cards, CARD_NUMBERS)).astype(np.float32)),
        "card_mask": torch.from_numpy(card_mask),
        "sequence": torch.from_numpy(sequence),
        "option_idx": torch.from_numpy(option_idx),
        "option_num": torch.from_numpy(rng.normal(size=(batch_size, num_options, OPTION_NUMBERS)).astype(np.float32)),
        "option_mask": torch.from_numpy(option_mask),
        "probs": torch.from_numpy(probs),
        "outcome": torch.from_numpy(rng.choice([-1.0, 1.0], size=(batch_size,)).astype(np.float32)),
    }


def _make_model(compute: torch.dtype = torch.float32, aux: int = AUX_DIM, cards_vocab: int = 64) -> CompactScorer:
    rng = np.random.default_rng(7)
    card_vectors = rng.normal(size=(cards_vocab + 1, 32)).astype(np.float32)
    return CompactScorer(
        cards_vocab,
        d=64,
        layers=2,
        heads=4,
        compute=compute,
        zones=ZONES,
        aux=aux,
        globs=GLOBAL_NUMBERS,
        opts=OPTION_NUMBERS,
        card_nums=CARD_NUMBERS,
        kinds=KINDS,
        card_vectors=card_vectors,
        leader_adaln=True,
        opp_leader_adaln=True,
    )


class CompactTorchTest(unittest.TestCase):
    def test_forward_backward_fp32_and_bf16(self) -> None:
        batch = _synthetic_batch()
        for dtype in (torch.float32, torch.bfloat16):
            model = _make_model(compute=dtype)
            model.detach_value = True
            logits, values, aux = model(batch, with_aux=True)
            self.assertEqual(logits.dtype, torch.float32)
            self.assertEqual(values.dtype, torch.float32)
            self.assertEqual(aux.shape, (batch["glob"].shape[0], AUX_DIM))
            self.assertTrue(torch.all(logits[~batch["option_mask"]] <= -1e8))
            self.assertTrue(torch.all(values.abs() <= 1.0))
            loss = logits.masked_fill(~batch["option_mask"], 0.0).mean() + values.mean() + aux.mean()
            loss.backward()
            for name, p in model.named_parameters():
                if p.requires_grad and p.grad is not None:
                    self.assertTrue(torch.isfinite(p.grad).all(), f"non-finite grad for {name} ({dtype})")

    def test_state_dict_keys_layout(self) -> None:
        model = _make_model()
        keys = set(model.state_dict().keys())
        self.assertIn("glob.layers.0.weight", keys)
        self.assertIn("glob.layers.2.weight", keys)
        self.assertIn("blocks.0.ff.layers.0.weight", keys)
        self.assertIn("blocks.0.ff.layers.2.weight", keys)
        self.assertIn("blocks.0.adaln.weight", keys)
        self.assertIn("policy.layers.0.weight", keys)
        self.assertIn("value.layers.2.weight", keys)
        self.assertIn("aux_head.layers.0.weight", keys)
        self.assertIn("v10_ptr1.weight", keys)
        self.assertNotIn("card_vectors", keys)
        self.assertFalse(any("lora_" in k for k in keys))

    def test_lora_add_and_merge_equivalence(self) -> None:
        model = _make_model()
        model.eval()
        batch = _synthetic_batch()
        adapted = add_lora(model, rank=4, alpha=8.0)
        self.assertGreater(len(adapted), 0)
        for name, p in model.named_parameters():
            if "lora_" in name:
                self.assertTrue(p.requires_grad)
            else:
                self.assertFalse(p.requires_grad)
        # Non-zero B so merge actually changes weights.
        with torch.no_grad():
            for _, m in lora_layers(model):
                m.lora_b.normal_(std=0.05)
        with torch.no_grad():
            logits_before, values_before = model(batch)
        self.assertTrue(any("lora_" in k for k in model.state_dict().keys()))
        merge_lora(model)
        self.assertFalse(any("lora_" in k for k in model.state_dict().keys()))
        with torch.no_grad():
            logits_after, values_after = model(batch)
        self.assertLess((logits_before - logits_after).abs().max().item(), 1e-5)
        self.assertLess((values_before - values_after).abs().max().item(), 1e-5)

    def test_load_widened_from_narrow_checkpoint(self) -> None:
        cards_vocab = 64
        old = CompactScorer(
            cards_vocab,
            d=64,
            layers=2,
            heads=4,
            zones=ZONES,
            aux=0,
            globs=V9_GLOBAL_NUMBERS,
            opts=V9_OPTION_NUMBERS,
            card_nums=V9_CARD_NUMBERS,
            kinds=KINDS,
            card_vectors=np.zeros((cards_vocab + 1, 32), dtype=np.float32),
        )
        new = _make_model(aux=AUX_DIM, cards_vocab=cards_vocab)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "weights.safetensors"
            save_model_weights(old, path)
            load_widened(new, path, strict=False)
        self.assertEqual(new.glob.layers[0].weight.shape[1], GLOBAL_NUMBERS)
        self.assertEqual(new.option_num.layers[0].weight.shape[1], OPTION_NUMBERS)
        self.assertEqual(new.card_num.layers[0].weight.shape[1], CARD_NUMBERS)
        self.assertEqual(new.kind.weight.shape[0], KINDS)
        self.assertEqual(new.zone.weight.shape[0], ZONES)
        self.assertEqual(new.v10_ptr1.weight.abs().max().item(), 0.0)

    def test_torch_compile_dynamic_shapes(self) -> None:
        model = _make_model(compute=torch.float32)
        model.eval()
        compiled = torch.compile(lambda b: model(b), dynamic=True)
        with torch.no_grad():
            for shape in ((2, 8, 6, 4), (4, 16, 12, 8), (3, 12, 8, 6)):
                batch = _synthetic_batch(*shape)
                l_ref, v_ref = model(batch)
                l_cmp, v_cmp = compiled(batch)
                self.assertLess((l_ref - l_cmp).abs().max().item(), 1e-4)
                self.assertLess((v_ref - v_cmp).abs().max().item(), 1e-4)

    def test_ppo_losses_backward(self) -> None:
        model = _make_model()
        batch = _synthetic_batch()
        B = batch["glob"].shape[0]
        batch["chosen"] = torch.zeros(B, dtype=torch.long)
        batch["old_logp"] = torch.full((B,), -1.5, dtype=torch.float32)
        batch["advantage"] = torch.linspace(-1.0, 1.0, B, dtype=torch.float32)
        batch["returns"] = batch["outcome"].clone()
        batch["aux_target"] = torch.zeros((B, AUX_DIM), dtype=torch.float32)
        batch["kick_w"] = torch.full((B,), 0.25, dtype=torch.float32)
        batch["temp_power"] = torch.full((B,), 0.8, dtype=torch.float32)
        ent_w = torch.tensor(0.01, dtype=torch.float32)
        loss, stats = losses(model, batch, ent_w, clip=0.2, value_coef=0.5, aux_coef=0.1, kick_coef=1.0)
        self.assertEqual(stats.shape, (7,))
        self.assertTrue(torch.isfinite(loss))
        self.assertTrue(torch.isfinite(stats).all())
        loss.backward()
        self.assertTrue(any(p.grad is not None and p.grad.abs().sum().item() > 0 for p in model.parameters()))

    def test_save_and_reload_policy_parity(self) -> None:
        cards_vocab = 64
        model = _make_model(cards_vocab=cards_vocab)
        model.eval()
        batch = _synthetic_batch(batch_size=3, num_cards=8, seq_len=6, num_options=5, cards_vocab=cards_vocab, include_pooled=False)
        corpus_records = []
        for b in range(3):
            c_rows = np.concatenate(
                [batch["card_idx"][b].numpy().astype(np.float32), batch["card_num"][b].numpy()], axis=1
            )
            valid_o = int(batch["option_mask"][b].sum().item())
            oi = batch["option_idx"][b, :valid_o].numpy().astype(np.float32)
            on = batch["option_num"][b, :valid_o].numpy().copy()
            on[:, 22] = oi[:, 5]
            o_rows = np.concatenate([oi[:, :5], on], axis=1)
            corpus_records.append(
                {
                    "compact": {
                        "global": batch["glob"][b].numpy().tolist(),
                        "cards": c_rows.tolist(),
                        "options": o_rows.tolist(),
                    }
                }
            )
        corpus = CompactCorpus.from_records(corpus_records)
        col = collate(corpus, np.arange(3))
        with torch.no_grad():
            ref_logits, ref_vals = model(col)
            ref_probs = torch.softmax(ref_logits, dim=-1).numpy()
            ref_vals_np = ref_vals.numpy()

        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp)
            save_model_weights(model, ckpt / "weights.safetensors")
            np.save(ckpt / CARD_VECTORS_FILE, model.card_vectors.numpy())
            cfg = {
                "model": "compact",
                "compact_version": COMPACT_VERSION,
                "zones": ZONES,
                "globals": GLOBAL_NUMBERS,
                "options": OPTION_NUMBERS,
                "card_numbers": CARD_NUMBERS,
                "kinds": KINDS,
                "cards": cards_vocab,
                "d": 64,
                "layers": 2,
                "heads": 4,
                "aux": AUX_DIM,
                "card_vectors": {"dim": 32, "cards": cards_vocab},
                "leader_adaln": True,
                "opp_leader_adaln": True,
                "play_payoff": True,
            }
            (ckpt / "config.json").write_text(json.dumps(cfg))
            pol = CompactPolicy(ckpt, device="cpu", compile=False)
            probs, vals = pol.score(corpus_records)
            for b in range(3):
                self.assertLess(float(np.max(np.abs(probs[b] - ref_probs[b, : len(probs[b])]))), 1e-4)
            self.assertLess(float(np.max(np.abs(vals - ref_vals_np))), 1e-4)


if __name__ == "__main__":
    unittest.main()
