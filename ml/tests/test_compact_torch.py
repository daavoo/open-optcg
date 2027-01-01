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
    CARD_VOCAB_FILE,
    COMPACT_VERSION,
    GLOBAL_NUMBERS,
    KINDS,
    OPTION_NUMBERS,
    POOLED_ZONES,
    V9_CARD_NUMBERS,
    V9_GLOBAL_NUMBERS,
    V9_OPTION_NUMBERS,
    ZONES,
    BatchedLoraHandle,
    BatchedLoraPolicy,
    CompactCorpus,
    CompactPolicy,
    CompactScorer,
    add_lora,
    build_card_remap,
    collate,
    load_card_vocab,
    load_widened,
    lora_layers,
    merge_lora,
    save_card_vocab,
    save_model_weights,
)
from sys1.compact_ppo import TeacherPool, losses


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
            save_card_vocab(ckpt, [f"CARD-{i:04d}" for i in range(cards_vocab)])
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

    def test_vectorized_collate_matches_loop_reference(self) -> None:
        def _make_rec(n_cards: int, n_opts: int, seed: int) -> dict:
            rng = np.random.default_rng(seed)
            c_rows = []
            for c in range(n_cards):
                z = POOLED_ZONES[c % 2] if (c == n_cards - 1 and n_cards > 2) else int(rng.choice([0, 1, 2, 3, 4, 5]))
                c_rows.append([int(rng.integers(0, 64)), z, *rng.normal(size=CARD_NUMBERS).astype(np.float32).tolist()])
            o_rows = []
            for _ in range(n_opts):
                nums = rng.normal(size=OPTION_NUMBERS).astype(np.float32)
                nums[22] = int(rng.integers(-1, 64))
                o_rows.append([int(rng.integers(0, 11)), int(rng.integers(0, KINDS)), -1, -1, int(rng.integers(-1, 64)), *nums.tolist()])
            probs = rng.random(n_opts).astype(np.float32)
            probs /= probs.sum()
            return {
                "compact": {
                    "global": rng.normal(size=GLOBAL_NUMBERS).astype(np.float32).tolist(),
                    "cards": c_rows,
                    "options": o_rows,
                },
                "probs": probs.tolist(),
                "outcome": float(rng.choice([-1.0, 1.0])),
                "game": seed,
            }

        # Include an empty-cards edge case alongside normal and pooled records.
        records = [_make_rec(0, 3, 1), _make_rec(5, 2, 2), _make_rec(1, 4, 3), _make_rec(9, 1, 4)]
        corpus = CompactCorpus.from_records(records)
        indices = np.array([0, 2, 1, 3], dtype=np.int64)
        extras = {"tag": np.array([10, 20, 30, 40], dtype=np.int64)}
        vec = collate(corpus, indices, extras=extras, include_targets=True)

        # Reference loop-based collation.
        B = len(indices)
        cs, os_ = corpus.card_start, corpus.option_start
        C = vec["card_idx"].shape[1]
        S = vec["sequence"].shape[1]
        K = vec["option_idx"].shape[1]
        ref_ci = np.full((B, C, 2), -1, dtype=np.int64)
        ref_cn = np.zeros((B, C, corpus.card_num.shape[1]), dtype=np.float32)
        ref_cm = np.zeros((B, C), dtype=bool)
        ref_seq = np.full((B, S), -1, dtype=np.int64)
        ref_oi = np.full((B, K, 6), -1, dtype=np.int64)
        ref_on = np.zeros((B, K, corpus.option_num.shape[1]), dtype=np.float32)
        ref_om = np.zeros((B, K), dtype=bool)
        ref_p = np.zeros((B, K), dtype=np.float32)
        for b, d in enumerate(indices):
            c0, c1, o0, o1 = cs[d], cs[d + 1], os_[d], os_[d + 1]
            ref_ci[b, : c1 - c0] = corpus.card_idx[c0:c1]
            ref_cn[b, : c1 - c0] = corpus.card_num[c0:c1]
            ref_cm[b, : c1 - c0] = True
            own = corpus.own_tokens(int(d))
            ref_seq[b, : len(own)] = own
            ref_oi[b, : o1 - o0] = corpus.option_idx[o0:o1]
            ref_on[b, : o1 - o0] = corpus.option_num[o0:o1]
            ref_om[b, : o1 - o0] = True
            ref_p[b, : o1 - o0] = corpus.probs[o0:o1]

        self.assertTrue(np.array_equal(vec["card_idx"].numpy(), ref_ci))
        self.assertTrue(np.array_equal(vec["card_num"].numpy(), ref_cn))
        self.assertTrue(np.array_equal(vec["card_mask"].numpy(), ref_cm))
        self.assertTrue(np.array_equal(vec["sequence"].numpy(), ref_seq))
        self.assertTrue(np.array_equal(vec["option_idx"].numpy(), ref_oi))
        self.assertTrue(np.array_equal(vec["option_num"].numpy(), ref_on))
        self.assertTrue(np.array_equal(vec["option_mask"].numpy(), ref_om))
        self.assertTrue(np.array_equal(vec["probs"].numpy(), ref_p))
        self.assertTrue(np.array_equal(vec["outcome"].numpy(), corpus.outcome[indices]))
        self.assertTrue(np.array_equal(vec["tag"].numpy(), extras["tag"][indices]))

        inf_corpus = CompactCorpus.from_records(records, for_inference=True)
        inf_batch = collate(inf_corpus, indices, include_targets=False)
        self.assertNotIn("probs", inf_batch)
        self.assertNotIn("outcome", inf_batch)
        model = _make_model()
        model.eval()
        with torch.no_grad():
            l1, v1 = model(vec)
            l2, v2 = model(inf_batch)
        self.assertTrue(torch.equal(l1, l2))
        self.assertTrue(torch.equal(v1, v2))

    def test_teacher_pool_parity(self) -> None:
        cards_vocab = 64
        m1 = _make_model(cards_vocab=cards_vocab)
        m2 = _make_model(cards_vocab=cards_vocab)
        with torch.no_grad():
            m2.policy_out.weight.add_(0.25)
            m2.value_out.bias.add_(0.1)
        batch = _synthetic_batch(batch_size=3, num_cards=8, seq_len=6, num_options=5, cards_vocab=cards_vocab, include_pooled=False)
        records = []
        for b in range(3):
            c_rows = np.concatenate([batch["card_idx"][b].numpy().astype(np.float32), batch["card_num"][b].numpy()], axis=1)
            valid_o = int(batch["option_mask"][b].sum().item())
            oi = batch["option_idx"][b, :valid_o].numpy().astype(np.float32)
            on = batch["option_num"][b, :valid_o].numpy().copy()
            on[:, 22] = oi[:, 5]
            o_rows = np.concatenate([oi[:, :5], on], axis=1)
            records.append({"compact": {"global": batch["glob"][b].numpy().tolist(), "cards": c_rows.tolist(), "options": o_rows.tolist()}})

        with tempfile.TemporaryDirectory() as tmp:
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
            paths = []
            for name, m in (("t1", m1), ("t2", m2)):
                p = Path(tmp) / name
                p.mkdir()
                save_model_weights(m, p / "weights.safetensors")
                np.save(p / CARD_VECTORS_FILE, m.card_vectors.numpy())
                save_card_vocab(p, [f"CARD-{i:04d}" for i in range(cards_vocab)])
                (p / "config.json").write_text(json.dumps(cfg))
                paths.append(p)

            pool = TeacherPool(device=torch.device("cpu"), compile=False)
            e1 = pool.load(paths[0])
            e2 = pool.load(paths[1])
            self.assertEqual(len(pool._runners), 1)
            for entry, path in ((e1, paths[0]), (e2, paths[1])):
                solo = CompactPolicy(path, device="cpu", compile=False)
                p_ref, v_ref = solo.score(records)
                p_got, v_got = pool.score(entry, records)
                for a, b_arr in zip(p_ref, p_got):
                    self.assertLess(float(np.max(np.abs(a - b_arr))), 1e-5)
                self.assertLess(float(np.max(np.abs(v_ref - v_got))), 1e-5)

    def test_batched_lora_policy_parity(self) -> None:
        cards_vocab = 64
        base = _make_model(cards_vocab=cards_vocab)
        base.eval()
        batch = _synthetic_batch(
            batch_size=8, num_cards=8, seq_len=6, num_options=5, cards_vocab=cards_vocab, include_pooled=False
        )
        records = []
        for b in range(8):
            c_rows = np.concatenate(
                [batch["card_idx"][b].numpy().astype(np.float32), batch["card_num"][b].numpy()], axis=1
            )
            valid_o = int(batch["option_mask"][b].sum().item())
            oi = batch["option_idx"][b, :valid_o].numpy().astype(np.float32)
            on = batch["option_num"][b, :valid_o].numpy().copy()
            on[:, 22] = oi[:, 5]
            o_rows = np.concatenate([oi[:, :5], on], axis=1)
            records.append(
                {
                    "compact": {
                        "global": batch["glob"][b].numpy().tolist(),
                        "cards": c_rows.tolist(),
                        "options": o_rows.tolist(),
                    }
                }
            )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base_cfg = {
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
            base_dir = root / "base"
            base_dir.mkdir()
            save_model_weights(base, base_dir / "weights.safetensors")
            cv_np = base.card_vectors.numpy()
            vocab = tuple(f"CARD-{i:04d}" for i in range(cards_vocab))
            np.save(base_dir / CARD_VECTORS_FILE, cv_np)
            save_card_vocab(base_dir, vocab)
            (base_dir / "config.json").write_text(json.dumps(base_cfg))

            adapter_dirs: list[Path] = []
            alphas = (8.0, 12.0, 16.0)
            for idx, alpha in enumerate(alphas):
                m = _make_model(cards_vocab=cards_vocab)
                m.load_state_dict(base.state_dict(), strict=True)
                add_lora(m, rank=4, alpha=alpha)
                gen = torch.Generator(device="cpu").manual_seed(100 + idx)
                with torch.no_grad():
                    for _, layer in lora_layers(m):
                        layer.lora_a.copy_(torch.randn(layer.lora_a.shape, generator=gen) * 0.2)
                        layer.lora_b.copy_(torch.randn(layer.lora_b.shape, generator=gen) * 0.05)
                adp_dir = root / f"adp-{idx}"
                adp_dir.mkdir()
                save_model_weights(m, adp_dir / "weights.safetensors")
                np.save(adp_dir / CARD_VECTORS_FILE, cv_np)
                save_card_vocab(adp_dir, vocab)
                adp_cfg = {**base_cfg, "lora": {"rank": 4, "alpha": alpha, "base": str(base_dir)}}
                (adp_dir / "config.json").write_text(json.dumps(adp_cfg))
                adapter_dirs.append(adp_dir)

            # Negative compatibility checks: modified base tensor, mismatched rank, modified card vectors.
            bad_w_dir = root / "bad-weight"
            bad_w_dir.mkdir()
            m_bad = _make_model(cards_vocab=cards_vocab)
            m_bad.load_state_dict(base.state_dict(), strict=True)
            with torch.no_grad():
                m_bad.policy_out.bias.add_(1e-3)
            add_lora(m_bad, rank=4, alpha=8.0)
            save_model_weights(m_bad, bad_w_dir / "weights.safetensors")
            np.save(bad_w_dir / CARD_VECTORS_FILE, cv_np)
            save_card_vocab(bad_w_dir, vocab)
            (bad_w_dir / "config.json").write_text(json.dumps({**base_cfg, "lora": {"rank": 4, "alpha": 8.0}}))

            bad_r_dir = root / "bad-rank"
            bad_r_dir.mkdir()
            m_r = _make_model(cards_vocab=cards_vocab)
            m_r.load_state_dict(base.state_dict(), strict=True)
            add_lora(m_r, rank=8, alpha=16.0)
            save_model_weights(m_r, bad_r_dir / "weights.safetensors")
            np.save(bad_r_dir / CARD_VECTORS_FILE, cv_np)
            save_card_vocab(bad_r_dir, vocab)
            (bad_r_dir / "config.json").write_text(json.dumps({**base_cfg, "lora": {"rank": 8, "alpha": 16.0}}))

            bad_cv_dir = root / "bad-cv"
            bad_cv_dir.mkdir()
            m_cv = _make_model(cards_vocab=cards_vocab)
            m_cv.load_state_dict(base.state_dict(), strict=True)
            add_lora(m_cv, rank=4, alpha=8.0)
            save_model_weights(m_cv, bad_cv_dir / "weights.safetensors")
            bad_cv_np = cv_np.copy()
            bad_cv_np[0, 0] += 0.1
            np.save(bad_cv_dir / CARD_VECTORS_FILE, bad_cv_np)
            save_card_vocab(bad_cv_dir, vocab)
            (bad_cv_dir / "config.json").write_text(json.dumps({**base_cfg, "lora": {"rank": 4, "alpha": 8.0}}))

            # Reference standalone scores for slots 0..3.
            solo_policies = [CompactPolicy(p, device="cpu", compile=False) for p in [base_dir, *adapter_dirs]]
            refs = [pol.score(records) for pol in solo_policies]

            # Mixed-slot batch: two rows per slot (0, 1, 2, 3).
            slots_np = np.array([0, 1, 2, 3, 2, 0, 3, 1], dtype=np.int64)
            corpus = CompactCorpus.from_records(records, for_inference=True)
            mixed_batch = collate(corpus, np.arange(8), extras={"adapter_idx": slots_np}, include_targets=False)

            for use_compile in (False, True):
                batched = BatchedLoraPolicy(base_dir, device="cpu", compile=use_compile)
                self.assertFalse(batched.can_attach(bad_w_dir))
                self.assertFalse(batched.can_attach(bad_cv_dir))
                got_slots = []
                for adp_dir in adapter_dirs:
                    self.assertTrue(batched.can_attach(adp_dir))
                    got_slots.append(batched.add_adapter(adp_dir))
                self.assertEqual(got_slots, [1, 2, 3])
                self.assertFalse(batched.can_attach(bad_r_dir))
                batched.finalize()
                self.assertFalse(batched.can_attach(adapter_dirs[0]))

                with torch.no_grad():
                    logits, vals = batched._forward(mixed_batch)
                    probs = torch.softmax(logits, dim=-1).numpy()
                    vals_np = vals.numpy()
                for row, slot in enumerate(slots_np):
                    ref_p, ref_v = refs[int(slot)]
                    self.assertLess(
                        float(np.max(np.abs(probs[row, : len(ref_p[row])] - ref_p[row]))),
                        1e-5,
                        f"prob mismatch for slot={slot} compile={use_compile}",
                    )
                    self.assertLess(
                        float(np.abs(vals_np[row] - ref_v[row])),
                        1e-5,
                        f"value mismatch for slot={slot} compile={use_compile}",
                    )

                handle = BatchedLoraHandle(batched, 2)
                hp, hv = handle.score(records)
                for row in range(len(records)):
                    self.assertLess(float(np.max(np.abs(hp[row] - refs[2][0][row]))), 1e-5)
                self.assertLess(float(np.max(np.abs(hv - refs[2][1]))), 1e-5)

            # Base-only BatchedLoraPolicy (0 attached adapters) also matches base.
            base_only = BatchedLoraPolicy(base_dir, device="cpu", compile=False)
            base_only.finalize()
            with torch.no_grad():
                logits, vals = base_only._forward(mixed_batch)
                probs = torch.softmax(logits, dim=-1).numpy()
                vals_np = vals.numpy()
            for row in range(len(records)):
                self.assertLess(float(np.max(np.abs(probs[row, : len(refs[0][0][row])] - refs[0][0][row]))), 1e-5)
            self.assertLess(float(np.max(np.abs(vals_np - refs[0][1]))), 1e-5)

    def test_card_vocab_remap_equivalence(self) -> None:
        cards_vocab = 64
        dst_vocab = tuple(f"CARD-{i:04d}" for i in range(cards_vocab))
        # Insert an extra promo early so all cards >= index 10 shift by +1.
        src_vocab = dst_vocab[:10] + ("P-NEW-001",) + dst_vocab[10:]
        lut = build_card_remap(src_vocab, dst_vocab)
        self.assertIsNotNone(lut)
        self.assertEqual(int(lut[10]), -1)
        self.assertEqual(int(lut[11]), 10)
        self.assertIsNone(build_card_remap(dst_vocab, dst_vocab))

        batch = _synthetic_batch(batch_size=3, num_cards=10, num_options=4, cards_vocab=cards_vocab)
        native_records = []
        shifted_records = []
        for b in range(3):
            valid_c = int(batch["card_mask"][b].sum().item())
            valid_o = int(batch["option_mask"][b].sum().item())
            c_rows = np.concatenate(
                [batch["card_idx"][b, :valid_c].numpy().astype(np.float32), batch["card_num"][b, :valid_c].numpy()],
                axis=1,
            )
            oi = batch["option_idx"][b, :valid_o].numpy().astype(np.float32)
            on = batch["option_num"][b, :valid_o].numpy().copy()
            on[:, 22] = oi[:, 5]
            o_rows = np.concatenate([oi[:, :5], on], axis=1)

            c_shift = c_rows.copy()
            o_shift = o_rows.copy()
            # Shift all card indices >= 10 by +1 to simulate src_vocab.
            c_shift[c_shift[:, 0] >= 10, 0] += 1
            o_shift[o_shift[:, 4] >= 10, 4] += 1
            o_shift[o_shift[:, 27] >= 10, 27] += 1
            # Put the unknown promo into the last row of sample 0 for option_idx[:, 4] & card_idx[:, 0] check.
            if b == 0:
                c_rows[-1, 0] = -1
                o_rows[-1, 4] = -1
                o_rows[-1, 27] = -1
                c_shift[-1, 0] = 10
                o_shift[-1, 4] = 10
                o_shift[-1, 27] = 10

            native_records.append(
                {"compact": {"global": batch["glob"][b].numpy().tolist(), "cards": c_rows.tolist(), "options": o_rows.tolist()}}
            )
            shifted_records.append(
                {
                    "compact": {
                        "global": batch["glob"][b].numpy().tolist(),
                        "cards": c_shift.tolist(),
                        "options": o_shift.tolist(),
                        "card_vocab": src_vocab,
                    }
                }
            )

        c_nat = CompactCorpus.from_records(native_records, for_inference=True, card_vocab=dst_vocab)
        c_shf = CompactCorpus.from_records(shifted_records, for_inference=True, card_vocab=dst_vocab)
        self.assertTrue(np.array_equal(c_nat.card_idx[:, 0], c_shf.card_idx[:, 0]))
        self.assertTrue(np.array_equal(c_nat.option_idx[:, 4], c_shf.option_idx[:, 4]))
        self.assertTrue(np.array_equal(c_nat.option_idx[:, 5], c_shf.option_idx[:, 5]))

        # Mixed-vocab batch (native + shifted in one call) produces the same result.
        mixed = [native_records[0], shifted_records[1], native_records[2]]
        c_mix = CompactCorpus.from_records(mixed, for_inference=True, card_vocab=dst_vocab)
        self.assertTrue(np.array_equal(c_nat.card_idx[:, 0], c_mix.card_idx[:, 0]))
        self.assertTrue(np.array_equal(c_nat.option_idx[:, 4], c_mix.option_idx[:, 4]))
        self.assertTrue(np.array_equal(c_nat.option_idx[:, 5], c_mix.option_idx[:, 5]))

        # End-to-end CompactPolicy score equivalence.
        m = _make_model(cards_vocab=cards_vocab)
        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "ckpt"
            ckpt.mkdir()
            save_model_weights(m, ckpt / "weights.safetensors")
            np.save(ckpt / CARD_VECTORS_FILE, m.card_vectors.numpy())
            save_card_vocab(ckpt, dst_vocab)
            (ckpt / "config.json").write_text(
                json.dumps(
                    {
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
                )
            )
            pol = CompactPolicy(ckpt, device="cpu", compile=False)
            p_nat, v_nat = pol.score(native_records)
            p_shf, v_shf = pol.score(shifted_records)
            for b in range(3):
                self.assertLess(float(np.max(np.abs(p_nat[b] - p_shf[b]))), 1e-6)
            self.assertLess(float(np.max(np.abs(v_nat - v_shf))), 1e-6)

    def test_card_vocab_required_fail_fast(self) -> None:
        batch = _synthetic_batch(batch_size=1, num_cards=4, num_options=2, cards_vocab=16)
        c_rows = np.concatenate(
            [batch["card_idx"][0, :4].numpy().astype(np.float32), batch["card_num"][0, :4].numpy()],
            axis=1,
        )
        oi = batch["option_idx"][0, :2].numpy().astype(np.float32)
        on = batch["option_num"][0, :2].numpy().copy()
        on[:, 22] = oi[:, 5]
        o_rows = np.concatenate([oi[:, :5], on], axis=1)
        rec = {
            "compact": {
                "global": batch["glob"][0].numpy().tolist(),
                "cards": c_rows.tolist(),
                "options": o_rows.tolist(),
                "card_vocab": tuple(f"C-{i}" for i in range(16)),
            }
        }
        with self.assertRaisesRegex(RuntimeError, "card_vocab"):
            CompactCorpus.from_records([rec], for_inference=True, card_vocab=None)

    def test_save_load_card_vocab_roundtrip_and_mismatch(self) -> None:
        vocab = ("OP01-001", "OP01-002", "ST38-001")
        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp)
            (ckpt / "config.json").write_text(json.dumps({"cards": 3}))
            save_card_vocab(ckpt, vocab)
            self.assertTrue((ckpt / CARD_VOCAB_FILE).exists())
            self.assertEqual(load_card_vocab(ckpt), vocab)
            with self.assertRaisesRegex(RuntimeError, "expects 4 cards"):
                load_card_vocab(ckpt, {"cards": 4})
            # Missing card_vocab.json with mismatched ml/data/cards.json count fails loudly.
            (ckpt / CARD_VOCAB_FILE).unlink()
            with self.assertRaisesRegex(RuntimeError, "expects 3 cards"):
                load_card_vocab(ckpt, {"cards": 3})


if __name__ == "__main__":
    unittest.main()
