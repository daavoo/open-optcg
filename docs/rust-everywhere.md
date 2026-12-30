# Rust everywhere

The repository currently ships a working Rust rules kernel alongside the
TypeScript kernel. This document records how they split today, how to run
training and evaluation on Rust immediately, and the roadmap for collapsing back
to **one** kernel (Rust) everywhere.

## Current state

Card rules data is already single-source; only the kernel and ML feature encoder
are duplicated:

| Layer                                                              | TypeScript                                       | Rust                                          | Duplicated? |
| ------------------------------------------------------------------ | ------------------------------------------------ | --------------------------------------------- | ----------- |
| Declarative card mechanics (`packages/engine-core/src/mechanics/`) | 68,729 LOC (277 files)                           | loaded from `dist/mechanics-bundle.json`      | No          |
| Rules kernel (`packages/engine-core/src/`, non-mechanics)          | 23,113 LOC (82 files)                            | 21,062 LOC (`rust/engine-core/`, 36 files)    | Yes         |
| Compact v10 encoder + dominance + privileged                       | TS (`packages/agents/src/scorer/`, `ml/bridge/`) | 7,486 LOC (`rust/compact-encoder/`, 12 files) | Yes         |
| Multi-threaded native env C-ABI                                    | —                                                | 702 LOC (`rust/native-env/`)                  | No          |

New Bandai sets regularly introduce new DSL opcodes, static fields, replacement
costs, and compact encoder columns. Keeping two kernels permanently requires
implementing every new primitive twice, even though differential checks catch
drift quickly.

### Parity status

- **Shadow replay of the TS card-set suite** (`open_optcg_diff --shadow-replay`):
  **73,778 / 73,778** real transitions across all 163 card-set + 6 kernel files
  (1,580 printed clauses / 2,402 cards, 0 panics).
- **Full games** (`tools/diff-rust-ts.ts`, `tools/diff-compact-rust-ts.ts`,
  `ml/sys1/verify_rust_env.py`): **1,187 full games** (~198k decisions) covering
  all **1,429 / 1,429** decks in `compact-assets.json` and all **88 / 88**
  leaders, with `global = 0.0`, `options = 0.0`, `cards ≤ 9.5e-7`,
  `privileged ≤ 6e-8`.
- **Throughput** (Apple Silicon release build): ~25.9k steps/sec single-thread
  (`legal + apply`), ~38.4k steps/sec (`fast_events`), ~227.8k steps/sec
  multi-threaded (`fast_events`); `RustVectorEnv` reaches ~24.7k decisions/sec
  end-to-end (~5.2× Node `VectorEnv`).

## Using the Rust backend today

Build the exported bundles and release libraries once (and rerun after editing
card data or mechanics):

```sh
pnpm rust:build
```

Then opt into the native backend in Python training or evaluation:

```sh
SYS1_BACKEND=rust <training or evaluation command>
```

Under `SYS1_BACKEND=rust`, `VectorEnv` instantiates `HybridVectorEnv`
(`ml/sys1/rust_env.py`):

- Pure model-vs-model workloads (`h2h`, `matchup_matrix`, `piloting`,
  `harvest_regret`, `--rules 0`) and deck catalog queries (`decks_info()`) run
  entirely on `RustVectorEnv` and `dist/compact-assets.json` with **0 Node
  processes**.
- Mixed PPO/VRPO rollouts route `rules == "none"` slots to Rust and lazily spawn
  a small fallback Node `VectorEnv` (`SYS1_RULES_WORKERS`, default
  `min(workers, 2)`) only when a `rules in ("p1", "p2")` slot appears. Cross-backend
  `next` resets are handled inside `send_step` / `receive`.

Verification commands:

```sh
# Full GameState hash + legalActionIds parity across policies
npx tsx tools/diff-rust-ts.ts --policy rules --pool-all --games 120 --no-bench

# Side-by-side RustVectorEnv vs Node VectorEnv with a real MLX checkpoint
cd ml && .venv/bin/python -m sys1.verify_rust_env \
  --policy model --checkpoint <checkpoint> --pool all-decks --games 715
```

## Target architecture: one Rust kernel everywhere

```mermaid
flowchart TD
  Cards["packages/cards + mechanics/*.ts (single source)"] --> Bundle["dist/mechanics-bundle.json"]
  Cards --> Assets["dist/compact-assets.json"]
  Bundle --> Core["rust/engine-core"]
  Assets --> Compact["rust/compact-encoder"]
  Core --> Compact
  Core --> Native["rust/native-env (C-ABI / PyO3)"]
  Compact --> Native
  Core --> Napi["rust/node-napi (napi-rs)"]
  Compact --> Napi
  Core --> Wasm["rust/web-wasm (wasm-bindgen)"]
  Native --> ML["Python ML training & eval"]
  Napi --> Node["Vitest, CLI, tools, TS rules agents, npm"]
  Wasm --> Web["packages/web (browser app)"]
```

### What stays in TypeScript (no rewrite)

- `packages/cards/` and `packages/engine-core/src/mechanics/` — all declarative
  card definitions, static ASTs, `pnpm new:card`, and `pnpm audit:mechanics`.
- `packages/decks/`, `packages/agents/src/rules/`, `packages/cli/`, and
  `packages/web/` UI.
- All **163 card-set Vitest files** (1,580 printed clauses). They already go
  through `test/support/scenario.ts`, so swapping the backend keeps the suite
  and `pnpm coverage:clauses:check` intact without porting ~201k LOC of tests.

### What gets deleted

- The ~23k LOC TypeScript rules kernel under `packages/engine-core/src/` (outside
  `mechanics/`).
- The duplicate TypeScript `compact.ts`, `dominance.ts`, and `privileged.ts`
  encoders once every caller consumes `rust/compact-encoder`.

## Migration roadmap

### M4 — Complete the `@one-piece-sim/protocol` surface in Rust

Rust already handles transitions, legal action IDs, `observe()`, compact v10,
dominance pruning, and privileged features. Remaining surface (~2–3k LOC):

1. Human-readable `summary` strings for every `LegalAction` variant (used by
   web, CLI, and LLM agents).
2. Complete `effect-options.ts` labels and any remaining `GameObservation`
   fields withheld or formatted outside `compact-encoder`.
3. Port `assertGameStateInvariants` so tests and CI retain strict state checks.

**Exit gate:** `observe()` and `getLegalActions()` match TS structurally (plus
summaries) on `browser-parity-v1.json` and the shadow-replayed clause suite.

### M5 — Node binding (`napi-rs`) and Vitest / CLI cutover

1. Add a `napi-rs` crate exposing `createGame`, `applyAction`,
   `getLegalActions`, `observe`, `compactDecision`, `prunedActions`, and
   `privilegedFeatures` behind `@one-piece-sim/engine-core`.
2. Switch `test/support/scenario.ts`, `packages/cli`, `packages/agents`, and
   `ml/bridge` to call the Rust binding.
3. Port or adapt the ~40 test files that call `applyAction` / mutate
   `GameState` directly.
4. Keep runtime registry monkey-patching out of bundle-driven card tests (e.g.
   `test/op11a-sweep.test.ts:1054` injects a synthetic `onStartOfYourTurn`
   program directly into a JS `Map`).

**Exit gate:** full `pnpm test`, `pnpm browser:parity`, and `pnpm fixtures:check`
pass on the Rust Node binding.

### M6 — Browser binding (`wasm-bindgen`) and web build

1. Add a `wasm-bindgen` crate bundling `open-optcg-engine` for browser play and
   wire it plus `mechanics-bundle.json` into `tools/build-web.ts`.
2. Measure the gzipped WASM + bundle size and cold-start time in the single-HTML
   artifact and Pages deploy (`.github/workflows/pages.yml`).
3. Verify `pnpm browser:check`, `pnpm browser:parity`, and `pnpm web:e2e`.

**Exit gate:** browser play, Board State Builder, trace replay, and Playwright
E2E pass cleanly on WASM.

### M7 — Retire the TypeScript kernel and lock in CI

1. Delete the ~23k LOC TS kernel and duplicate TS compact/dominance/privileged
   encoders.
2. Add Rust build, `cargo test --release`, `cargo clippy -D warnings`, and
   `open_optcg_diff --shadow-replay` jobs to `.github/workflows/ci.yml`.
3. Update `packages/open-optcg` npm packaging and `docs/releasing.md` to ship
   the compiled artifacts (prebuilds / WASM).
4. Add a bundle staleness hash check in `ml/sys1/rust_env.py` so stale
   `dist/mechanics-bundle.json` or `dist/compact-assets.json` fail fast.

## Follow-ups enabled by Rust

Once the single Rust kernel is in place, the highest-leverage ML and product
upgrades become straightforward:

- **Search and lookahead:** `GameState` cloning and `fast_events` stepping at
  228k steps/sec make 1–2 ply tactical search, lethal checks, counterfactual
  VRPO targets, and regret harvesting practical (and enable a client-side WASM
  Web Worker solver in the browser).
- **Zero-copy Python/CUDA rollouts:** replacing the per-step JSON metadata
  string in `rust/native-env` with fixed binary structs / PyO3 NumPy buffers
  pushes throughput past ~100k decisions/sec when GPU backward is no longer the
  bottleneck.
- **In-process `CompactScorer` inference crate:** ~400–600 LOC loading
  `weights.safetensors` or `scorer-model.json` lets Rust run frozen league
  opponents and pure-Rust MCTS sweeps without crossing into Python.
