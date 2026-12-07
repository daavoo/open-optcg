# Text-Encoder Scorer: State and Next Cycle

## Frozen card vectors (compact encoding 8)

`sys1.card_vectors` encodes every card's input text (`text.card_text`: facts,
attribute, then the printed effect and Trigger) once with a frozen pretrained
encoder, `jhu-clsp/ettin-encoder-68m` by default, mean-pooled and standardised
per dimension. `compact train --card-vectors data/card-vectors-ettin-68m.npy`
reads a card as a trained projection of that vector (`card_vec_proj`) instead
of a per-card table or the end-to-end `CardTextEncoder`;
`--card-vectors-fit <checkpoint>` starts the projection at the ridge fit of
that checkpoint's card table, so blocks warm-started from it see card
embeddings near the ones they were trained on. The vectors travel with every
checkpoint (`card_vectors.npy`), PPO keeps training the projection, and export
bakes `card_vec_proj(vectors)` into `card.weight`: the browser pack is the same
table lookup.

Goal: a clean architecture that learns to play cards from their **printed text**,
with no per-card hardcoded features and no per-card ID table to memorise. Card
identity comes from a trained `CardTextEncoder`; `observe()` reports only live
board state. Browser inference cost is unchanged: the encoder is baked into
`card.weight` at export.

Published model (verified against the live page): **`v34-ppo/league/iter-0040`**,
served as `learned-model.json` from release `model-2026-11-22`. All head-to-head
(h2h) numbers below are against it unless stated otherwise.

## Architecture

- `CardTextEncoder`: small transformer over each card's tokenised printed text +
  stats (`max_len=112`, bf16 activations, float32 weights). Mean-pooled, with a
  learned `unknown` vector for face-down/unknown slots.
- `CompactScorer(..., text_encoder=...)`: **no `self.card` ID table**. Card
  vectors come only from the encoder.
- **Batch deduplication:** each PPO micro-batch encodes only its unique cards
  (~400–650 instead of ~12k card slots) and gathers them into slots, giving an
  exact policy gradient through the encoder. Verified: live deduplicated forward
  vs cached full-table forward differ by `0.00e+00`.
- **Rollout/eval** read a cached `(cards+1, d)` matrix, refreshed per iteration.
- **Export** (`export_compact.py`) bakes `encoder(all cards)` into `card.weight`
  and drops `text_encoder.*` / `card_facts_head.*`. Pack: 4.60M params, 12.3 MB.
  Parity: **64/64 same top option**, worst probability gap `0.0115`, 102.5 ms/decision.
- `legacy_card_table()` lets v37–v41 checkpoints (learned rows + frozen text
  projection) load in the current code by summing the two halves into one table.
- `--freeze-encoder`: PPO trains only the scorer against the cached matrix; no
  encoder forward/backward in training (roughly halves `train_s`).

## Verified results

| Run                                        | Distilled start | After PPO        | Transfer | Weakest quarter |
| ------------------------------------------ | --------------- | ---------------- | -------- | --------------- |
| v39 (frozen BGE + ID table)                | —               | **50.0%**        | +0.4pt   | +1.3pt          |
| v41 (card-facts encoder + ID table)        | —               | **50.1%**        | +0.3pt   | −0.5pt          |
| v42 (text only, 1-epoch distill, 20 iters) | 42.0%           | **45.5%**        | −4.3pt   | −12.2pt         |
| v43 (text only, 3-epoch distill, 30 iters) | 48.3% ± 1.6%    | **48.6% ± 1.6%** | −2.9pt   | −3.9pt          |

- Distillation was the single biggest lever: 1 epoch → agreement 0.862 and a 42%
  start; **3 epochs → agreement 0.904 and a 48.3% start**.
- **OP18-only h2h (v43, 1,597 games): 49.6% ± 2.5%** — parity, not an advantage.
- Gate 2 (4 held-out OP18 decks, vs v34 with OP18 rows deliberately zeroed):
  **+3.9pt** overall, +7.5pt on the weakest quarter. This is the only comparison
  where the text architecture clearly wins, and it is against a blinded baseline.
- `text_swap_probe` passes: swapping only a card's text shifts action
  probabilities, so the policy does read text.

### Retracted claims (do not reuse)

- "v43-init is at 50.5%" — a 400-game sample (±4.9%). At 3,717 games it is 48.3%.
- "PPO threw away a good distilled policy" — false; see below.
- "v43 beats the published model 51.3%" — measured against a **stale, untracked
  local** `packages/web/src/scorer-model.json` (v29), not the live model.
- "+15pt on OP18 decks" — a small-sample artifact of the full-pool per-deck
  table (~20 games/deck). The OP18-only eval above is the correct measurement.

## What the PPO analysis actually showed

PPO is **not broken**: v42 gained +3.5pt and v43 gained +0.3pt. v39 and v41 also
drifted below their own starting checkpoints during training and still shipped at
~50%, so "PPO ends below its init" is normal for this trainer, not a new-architecture
bug.

v43's in-run win rate vs v34 peaked around iter 18 (~0.52) and decayed to 0.417 by
iter 30, with `approx_kl` collapsing to 0.0009 and entropy 0.62 → 0.54. So _more of
the same iterations_ is unlikely to close the gap.

Two hypotheses with a mechanism, to be tested one at a time:

1. **Representation drift.** v39/v41 trained against a fixed card matrix; v43
   retrains the encoder every micro-batch, so the policy chases a moving input
   representation. Notably `card_facts_loss` barely moved during v43 PPO
   (0.0112 → 0.0105): joint training paid the drift cost without buying encoder
   quality. → **Freeze the encoder during PPO.**
2. **Whole-pool dilution.** `--schedule 2` spreads each iteration over ~58k
   pairings, so each leader sees a handful of games and the encoder's gradient is
   spread across 2,362 cards. A small pool concentrates that signal ~100×. →
   **Specialist / small-pool training.**

## The cycle (v45)

```
1. Encoder training (supervised distillation + card-facts loss)
2. Generalist PPO with the encoder FROZEN
3. Specialist LoRA adapters per target deck, gated against the base
4. Export base pack + adapters + deck standings + browser parity
```

Specialists stay **policy-side**: adapters touch only `blocks.`/`policy`/`value`
(`lora_target`), never the shared encoder. `--train-cards` already raises under
`--text-encoder`, so there is no per-card table to special-case. Specialists learn
to _play_ a deck; the shared encoder owns what cards _mean_.

The loop closes by feeding specialist-exposed failures back into the next
supervised pass as targeted data. Distilling the current model again cannot fix a
gap the policy still has — that requires new signal (a stronger teacher on those
states, targeted scenarios, or the card-facts auxiliary loss).

### Current script: `ml/checkpoints/v45-cycle.sh`

Starts at **stage B** (frozen-encoder PPO from `v43-init`), because re-distilling
today would reproduce the same encoder from the same teacher and corpus, and
starting at PPO isolates freezing as the single variable against v43's control.

- 30 iters generalist PPO, encoder frozen, whole pool, v40 curriculum.
- Pick best snapshot vs v34, **distilled start included as a candidate**.
- Gates: `text_swap_probe`, h2h (3,720), transfer (300 pairs).
- Export base pack + standings(4) + `parity-compact.ts`.
- Specialist adapters for **Franky** (weakest in every transfer report), **Sabo**
  and **Xebec** (top meta), each gated against its own base before export.

Launch / resume (every stage is `.ok`-marked; `compact_ppo` resumes from `resume/`):

```sh
cd /Users/davidd/Desktop/open-optcg/ml && \
nohup caffeinate -is sh checkpoints/v45-cycle.sh > /dev/null 2>&1 < /dev/null &
```

Log: `ml/checkpoints/v45-eval/pipeline.log`.

### Open items

- `ml/checkpoints/v44-more-iters.sh`: a 5-iteration "does more PPO help" probe
  from `v43-ppo/final`, interrupted by a power cut. Optional; the v45 frozen run
  is the more informative experiment.
- The specialist train → gate → export sequence has not run end-to-end yet;
  `export_adapter` itself only writes LoRA factors and works over a text-encoder
  base.
- Release bar: the generalist must reach ≥50% h2h vs v34 with transfer ≥ 0.
  Adapters are polish, not a substitute for a generalist that is behind.
