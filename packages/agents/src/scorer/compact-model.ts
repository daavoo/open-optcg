import { getEngineBackend } from "@one-piece-sim/engine-core";
import { COMPACT_VERSION, type CompactDecision } from "./compact.js";
import type { Tensor } from "./model.js";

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

const halfBuffer = new DataView(new ArrayBuffer(4));

function float32ToHalfBits(x: number): number {
  halfBuffer.setFloat32(0, x);
  const bits = halfBuffer.getUint32(0);
  const sign = (bits >>> 16) & 0x8000;
  const exp32 = (bits >>> 23) & 0xff;
  let mant = bits & 0x7fffff;
  if (exp32 === 0xff) return sign | 0x7c00 | (mant ? 0x0200 : 0);
  const exponent = exp32 - 127 + 15;
  if (exponent >= 31) return sign | 0x7bff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - exponent;
    const halfMant = mant >>> shift;
    const rem = mant & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    const rounded =
      halfMant + (rem > halfway || (rem === halfway && halfMant & 1) ? 1 : 0);
    return sign | rounded;
  }
  const dropped = mant & 0x1fff;
  let halfMant = mant >>> 13;
  if (dropped > 0x1000 || (dropped === 0x1000 && halfMant & 1)) halfMant += 1;
  if (halfMant === 1024) return sign | ((exponent + 1) << 10);
  return sign | (exponent << 10) | halfMant;
}

function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function packTensorsToCompactPack(
  config: CompactConfig,
  tensors: Map<string, Tensor>,
  cards: string[],
  compactVersion: number,
): string {
  const entries: Record<string, { offset: number; shape: number[] }> = {};
  let total = 0;
  for (const [name, tensor] of tensors) {
    entries[name] = { offset: total, shape: tensor.shape };
    total += tensor.data.length;
  }
  const halves = new Uint16Array(total);
  for (const [name, tensor] of tensors) {
    const start = entries[name]!.offset;
    for (let i = 0; i < tensor.data.length; i += 1) {
      halves[start + i] = float32ToHalfBits(tensor.data[i]!);
    }
  }
  return JSON.stringify({
    kind: "compact",
    version: 1,
    compactVersion,
    source: "in-memory",
    config,
    cards,
    tensors: entries,
    data: encodeBytesBase64(
      new Uint8Array(halves.buffer, halves.byteOffset, halves.byteLength),
    ),
  });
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
  readonly #tensors: Map<string, Tensor>;
  readonly #rows: Map<string, number>;
  readonly #cards: string[];
  readonly #rustSource: RustScorerSource | undefined;
  #rustHandle: RustHandleBox | undefined;
  readonly #v1: boolean;

  constructor(
    config: CompactConfig,
    tensors: Map<string, Tensor>,
    cards: string[],
    zones?: number,
    rustSource?: RustScorerSource,
  ) {
    this.config = config;
    this.#tensors = tensors;
    this.#cards = cards;
    this.#rows = new Map(cards.map((number, row) => [number, row]));
    this.#rustSource = rustSource;
    this.#v1 = zones !== undefined;
  }

  get rows(): Map<string, number> {
    return this.#rows;
  }

  tensor(name: string): Tensor {
    const tensor = this.#tensors.get(name);
    if (!tensor) throw new Error(`COMPACT_TENSOR_MISSING: ${name}`);
    return tensor;
  }

  #ensureRustHandle(): number {
    if (this.#rustHandle && !this.#rustHandle.dropped) {
      return this.#rustHandle.id;
    }
    const backend = getEngineBackend();
    const packJson =
      this.#rustSource?.packJson ??
      packTensorsToCompactPack(
        this.config,
        this.#tensors,
        this.#cards,
        this.#v1 ? 1 : COMPACT_VERSION,
      );
    const id = backend.scorerLoad(
      packJson,
      this.#rustSource?.adapterJson ?? null,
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
