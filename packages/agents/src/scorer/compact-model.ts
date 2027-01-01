import { getEngineBackend } from "@one-piece-sim/engine-core";
import type { CompactDecision } from "./compact.js";

export interface CompactConfig {
  d: number;
  layers: number;
  heads: number;
  cards: number;
  leaderAdaln?: boolean;
  oppLeaderAdaln?: boolean;
  playPayoff?: boolean;
}

export interface RustScorerSource {
  readonly packJson: string;
  readonly adapterJson?: string | null;
}

export interface CompactScore {
  probs: number[];
  value: number;
}

interface RustHandleBox {
  id: number;
  dropped: boolean;
}

const modelHandleRegistry =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<RustHandleBox>((box) => {
        if (box.dropped) return;
        box.dropped = true;
        try {
          getEngineBackend().scorerDrop(box.id);
        } catch {
          // Engine may already be torn down at GC time.
        }
      })
    : undefined;

/**
 * Compact scorer model handle backed directly by the Rust `open-optcg-scorer` crate.
 */
export class CompactModel {
  readonly config: CompactConfig;
  readonly #rows: Map<string, number>;
  readonly #source: RustScorerSource;
  #rustHandle: RustHandleBox | undefined;

  constructor(
    config: CompactConfig,
    cards: string[],
    source: RustScorerSource,
  ) {
    this.config = config;
    this.#rows = new Map(cards.map((number, row) => [number, row]));
    this.#source = source;
  }

  get rows(): Map<string, number> {
    return this.#rows;
  }

  #ensureRustHandle(): number {
    if (this.#rustHandle && !this.#rustHandle.dropped) {
      return this.#rustHandle.id;
    }
    const id = getEngineBackend().scorerLoad(
      this.#source.packJson,
      this.#source.adapterJson ?? null,
    );
    const box: RustHandleBox = { id, dropped: false };
    this.#rustHandle = box;
    modelHandleRegistry?.register(this, box, this);
    return id;
  }

  dispose(): void {
    if (!this.#rustHandle || this.#rustHandle.dropped) return;
    this.#rustHandle.dropped = true;
    modelHandleRegistry?.unregister(this);
    try {
      getEngineBackend().scorerDrop(this.#rustHandle.id);
    } catch {
      // Ignore teardown errors.
    }
  }

  score(input: CompactDecision): CompactScore {
    const handle = this.#ensureRustHandle();
    const raw = getEngineBackend().scorerScoreDecision(
      handle,
      JSON.stringify(input),
    );
    return JSON.parse(raw) as CompactScore;
  }
}
