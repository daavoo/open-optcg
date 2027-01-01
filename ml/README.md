# Learned Opponent (`CompactScorer`)

The learned opponent is a small neural network that looks at a game position and
scores every legal move in one pass. It only ever chooses from the engine's
`legalActions`, so it can never make an illegal move, and it only reads what
`observe()` exposes, so it never sees hidden information.

Training runs with [PyTorch](https://pytorch.org/) (`torch.compile` enabled
automatically on CUDA) on hosted Linux GPUs (RTX 4090 / H100), Apple silicon
(MPS), or CPU. In play, the exported model runs directly in the browser, in Node
(`open-optcg-model`), or in Rust (`open-optcg-scorer` / `open-optcg-server`).

## Architecture

```
Rust engine (native / WASM)                   CompactScorer (~9.5M params)
  observe() ──► compact-encoder/compact.rs    1 global token + visible card tokens
  legalActions    numeric tokens (v10)  ──►   6-layer Matchup AdaLN transformer
  − dominated     + option pointers           ──► 1 logit per move + win estimate
    (dominance.rs)
```

- **Numeric encoding (`rust/compact-encoder/src/compact.rs`; layout constants and
  `COMPACT_VERSION = 10` in `packages/agents/src/scorer/compact.ts`)**:
  Every decision is turned directly into fixed-width numeric vectors:
  - 1 global token (turn, phase, life, DON!!, leader info, battle state).
  - 1 token per visible card (zone, power, cost, rested/active, attached DON!!,
    keywords), plus 2 summary tokens for unseen cards in each deck/hand.
  - 1 token per legal action, pointing at the card token(s) it acts on.
  - No positional encodings: reordering cards or legal actions does not change
    the output.
  - Checkpoints and exported packs record `COMPACT_VERSION` and refuse to load
    if the encoding version does not match.
- **Card representations (`sys1/card_vectors.py`, `sys1/compact.py`)**:
  Each card starts as a frozen 512-d vector from `jhu-clsp/ettin-encoder-68m`
  encoded from its card facts (plus local printed text when available) and stored
  in `card_vectors.npy` beside the checkpoint. The model trains a linear
  projection (`512 → 256`) on top. At export (`sys1/export_compact.py`), the
  projected vectors are baked into a plain lookup table so the exported model
  needs no text encoder and ships zero printed card text (~12 MB float16 pack).
- **Dominated moves (`rust/compact-encoder/src/dominance.rs`)**:
  Provably worse-than-pass moves (doomed attacks that trigger nothing, and
  Character Counters that cannot save the battle even combined) are removed
  before the model sees the list, in both training and play.
- **Runtime (`packages/agents/src/scorer/compact-model.ts`)**:
  Runs the same forward pass in Rust WASM / native (`open-optcg-scorer`).
  `ml/bridge/parity-compact.ts` verifies exact move agreement against PyTorch
  before shipping.

## Setup

```sh
cd ml
uv venv --python 3.12 .venv && uv sync --all-groups
cd .. && pnpm exec tsx ml/bridge/cards.ts   # exports card facts to ml/data/cards.json
```

`ml/data/`, `ml/checkpoints/`, and `ml/.venv` are gitignored. Run one GPU
training job at a time per device.

### Hosted Linux GPU Setup (RTX 4090 / H100)

On a Linux machine with CUDA and Rust installed, build only the native Rust
environment library (`libopen_optcg_native.so`, no WASM or Node addon needed):

```sh
pnpm rust:build:native
cd ml
uv venv --python 3.12 .venv && uv sync --all-groups
```

`compact_ppo` and `compact train` automatically select `--device cuda`, enable
TF32 + `bfloat16` + fused AdamW, and wrap forward/loss with
`torch.compile(..., dynamic=True)` (override with `--device` or
`--compile` / `--no-compile`). By default, frozen league `init` and compatible
same-base LoRA specialist opponent seats are packed into a single compiled GPU
`BatchedLoraPolicy` (with single-H2D contiguous-slice dispatch grouped by
encoding signature), active slots step via binary `optcg_env_step_fast`, and
`--teacher` kickstarting shares one compiled GPU runner per architecture via
`TeacherPool`. Pass `--rust-opponents` to run frozen opponents on Rust worker
CPU threads instead (opt-in for CPU-heavy hosts).
On a 32-vCPU L40S / H100 host, scale up `--workers` (e.g. `24`),
`--concurrent` (e.g. `1536`), and `--micro` (e.g. `1024`) to keep both CPU and
GPU saturated.

## Training Cycle (Adapters → Generalist)

The model improves in a two-stage cycle: specialize on target Leaders with small
LoRA adapters, then distill those adapters into the next generalist base model.

### 1. Adding new cards (when sets are added)

Rebuild card facts and frozen card vectors:

```sh
pnpm exec tsx ml/bridge/cards.ts
cd ml
.venv/bin/python -m sys1.card_vectors data/card_vectors.npy
```

### 2. Deck adapters (LoRA)

Freeze the base model and train small LoRA adapters (~582k params each, blocks and heads only) on
specific Leaders (`--lora 16 --lora-alpha 32`) via `sys1.cycle adapters`, or solo with `--leader`:

```sh
.venv/bin/python -m sys1.compact_ppo \
  --init checkpoints/<base> --out checkpoints/<adapter> \
  --lora 16 --lora-alpha 32 --leader OP18-060 \
  --meta-weights oplay-meta-stats.json \
  --iterations 24 --lr 4e-4 --lr-final 2e-5 \
  --league 0.8
```

Export an adapter for the app (~812 KB each):

```sh
.venv/bin/python -m sys1.export_adapter checkpoints/<adapter>/final \
  checkpoints/scorer-adapter-<deck>.json \
  --deck "<deck id>" --base checkpoints/<base>
```

### 3. Generalist PPO (kickstarted by adapters)

Train the full model across all decks while kickstarting from the adapters
(`--teacher ... --kick 1.0 --kick-final 0.0`). Teacher logits are scored in
batches once per iteration with LoRA weights merged, and skipped once `--kick`
reaches zero:

```sh
.venv/bin/python -m sys1.compact_ppo \
  --init checkpoints/<init> --out checkpoints/<run> \
  --teacher <leader1>=checkpoints/<adapter1>/final ... \
  --kick 1.0 --kick-final 0.0 \
  --meta-weights oplay-meta-stats.json \
  --iterations 40 --lr 3e-5 --lr-final 5e-6 \
  --aux-hidden 0.1 --mirror 0.15 --deck-norm
```

- `--meta-weights` applies the same Leader play-rate distribution (`temper=0.8`,
  `floor=0.05`) to both seats; each seat samples uniformly from that Leader's
  deduplicated variants in `packages/decks/src/leaders/<LEADER>.json`.
- `--aux-hidden` adds an auxiliary prediction head for hidden cards to improve
  internal representations.
- The next iteration's games play on a collector thread while the update
  trains, under a snapshot of the weights from before it, so a decision is
  one version older when trained on; decisions up to `MAX_STALENESS` (2)
  versions behind are trained on.

### Stopping and resuming

Send `SIGTERM` (`kill <pid>`) or press `Ctrl-C`. `compact_ppo` finishes the
current iteration, saves `<out>/resume` (weights, optimizer state, RNG, league,
and schedule position), and exits cleanly. Run the exact same command again
(append logs with `>>`) to continue. Changing run-defining flags (`RESUME_ARGS`)
is refused so schedules cannot drift mid-run.

## Evaluating and Shipping

Model-vs-model evaluation (`evaluate`, `piloting`, `deck_standings`, `ladder`,
`evaluate_bundle`, `matchup_matrix`, `best_variants`) defaults to pure-Rust
frozen scoring (`open-optcg-scorer`) with zero Python step round-trips. Pass
`--no-rust-frozen` (or set `SYS1_RUST_FROZEN=0`) to score in Python instead.

Before shipping a new generalist checkpoint:

1. **Pick and verify the checkpoint**:
   - Head-to-head vs previous release (`sys1.evaluate --against`, 4k–8k paired
     games) and vs an older anchor checkpoint to verify real progress without
     drift.
   - Paired piloting (`sys1.piloting`) on the meta field and on untaught
     selectable decks to confirm generalization.
2. **Export and check browser parity**:
   ```sh
   .venv/bin/python -m sys1.export_compact checkpoints/<run>/best \
     checkpoints/<run>-scorer-model.json
   pnpm exec tsx ml/bridge/parity-compact.ts checkpoints/<run>-scorer-model.json \
     checkpoints/<run>-parity.json [scorer-adapter-<deck>.json]
   ```
   `export_compact` writes both `<run>-scorer-model.json` and
   `<run>-deck-standings.json` (pass `--standings-games 0` to skip standings).
   Parity should report exact move agreement across all sampled positions.
3. **Measure deck standings and best builds**:
   - `sys1.deck_standings`: win rate of every selectable deck piloting both
     seats. The web app uses `deck-standings.json` to sort its Community shelf.
   - `sys1.best_variants`: compares each Leader's shipped list against its
     tournament variants on identical seeds to flag stronger lists to promote.
4. **Test locally**:
   ```sh
   cp checkpoints/<run>-scorer-model.json packages/web/src/scorer-model.json
   cp checkpoints/<run>-deck-standings.json packages/web/src/deck-standings.json
   pnpm web:build
   ```
   Or run `pnpm model:fetch` to pull the latest published release instead.
5. **Publish a GitHub release**:
   Releases tagged `model-*` carry `scorer-model.json`, `deck-standings.json`,
   and any `scorer-adapter-<deck>.json` files. Publishing a new release
   automatically triggers `.github/workflows/deploy.yml` to redeploy the hosted
   app with `--external-model` (cached in browser Cache Storage by hash).
   ```sh
   mkdir -p /tmp/model
   cp checkpoints/<run>-scorer-model.json /tmp/model/scorer-model.json
   cp checkpoints/<run>-deck-standings.json /tmp/model/deck-standings.json
   gh release create model-<run> /tmp/model/scorer-model.json /tmp/model/deck-standings.json \
     --title "Learned model: <run>" --notes "..."
   ```
   If you add or replace assets on an existing release with `gh release upload`,
   trigger the deploy manually: `gh workflow run deploy.yml`.

## Key Tools

| Command                    | Purpose                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `sys1.compact_ppo`         | Train generalist models and LoRA deck adapters                                                 |
| `sys1.cycle`               | Orchestrate adapter waves, generalist rounds, gates, and exports                               |
| `sys1.card_vectors`        | Compute frozen Ettin-68M card vectors (`card_vectors.npy`)                                     |
| `sys1.evaluate`            | Paired head-to-head evaluation (Rust frozen scoring by default; `--no-rust-frozen` for Python) |
| `sys1.piloting`            | Paired piloting comparison across meta or untaught decks                                       |
| `sys1.export_compact`      | Export float16 model pack (`scorer-model.json`) + standings                                    |
| `sys1.export_adapter`      | Export a LoRA deck adapter (`scorer-adapter-<deck>.json`)                                      |
| `sys1.deck_standings`      | Round-robin win rate per selectable deck for the app's picker                                  |
| `sys1.best_variants`       | Find the strongest build per Leader on identical seeds                                         |
| `sys1.ladder`              | Elo ratings and win-rate matrix across checkpoints                                             |
| `bridge/parity-compact.ts` | Verify the exported Rust scorer matches the PyTorch checkpoint                                 |
