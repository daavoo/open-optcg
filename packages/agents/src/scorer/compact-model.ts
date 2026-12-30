import { getEngineBackend } from "@one-piece-sim/engine-core";
import {
  BLOCK_TYPE,
  BOARD_FIELD_COLUMNS,
  CARD_NUMBERS,
  COMPACT_VERSION,
  COUNTER_EVENT_TYPE,
  COUNTER_TYPE,
  KIND_CARD,
  KIND_CONFIRM,
  KIND_FACE_DOWN,
  KIND_MODE,
  KIND_ORDER,
  KIND_OTHER,
  KIND_POSITION,
  PLAY_CARD_TYPE,
  PLAY_PAYOFF_COLUMNS,
  POOLED_ZONES,
  RESOLVE_EFFECT_TYPE,
  RESOLVE_TRIGGER_TYPE,
  SICK_COLUMN,
  STAGE_COLUMNS,
  V4_OPTION_NUMBERS,
  V5_CARD_NUMBERS,
  V8_CARD_NUMBERS,
  V9_OPTION_NUMBERS,
  ZONES,
  type CompactDecision,
} from "./compact.js";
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

const CARD_INDEX = 2;
const OPTION_INDEX = 5;
const OPTION_ROW_COLUMN = 22;
const BOARD_ZONES: readonly number[] = [
  ZONES.indexOf("my-board"),
  ZONES.indexOf("op-board"),
];
const STAGE_ZONES: readonly number[] = [
  ZONES.indexOf("my-stage"),
  ZONES.indexOf("op-stage"),
];

const halfBuffer = new DataView(new ArrayBuffer(4));

// Matches training corpus float16 input quantization so inference sees identical values.
export function roundHalf(x: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  halfBuffer.setFloat32(0, x);
  const bits = halfBuffer.getUint32(0);
  const sign = bits >>> 31;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  let mantissa = bits & 0x7fffff;
  if (exponent >= 31) return sign ? -65504 : 65504;
  if (exponent <= 0) {
    const step = 2 ** -24;
    return Math.round(x / step) * step;
  }
  const dropped = mantissa & 0x1fff;
  mantissa >>>= 13;
  if (dropped > 0x1000 || (dropped === 0x1000 && mantissa & 1)) mantissa += 1;
  const value = (1 + mantissa / 1024) * 2 ** (exponent - 15);
  return sign ? -value : value;
}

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

export type CompactOp = { linear: string } | "gelu";

export type CompactRequest =
  | { x: Float32Array; rows: number; ops: CompactOp[] }
  | {
      blocks: true;
      x: Float32Array;
      spans: Int32Array;
      adaln?: Float32Array[];
      decisions?: Int32Array;
    };

export type CompactRunner = (
  stage: CompactRequest[],
) => Float32Array[] | Promise<Float32Array[]>;

const mlpOps = (name: string): CompactOp[] => [
  { linear: `${name}.layers.0` },
  "gelu",
  { linear: `${name}.layers.2` },
];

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
 * Tensor container + forward-stage generator for WebGPU (`CompactGpu`).
 * CPU scoring (`score()`) delegates directly to the Rust `open-optcg-scorer` crate.
 */
export class CompactModel {
  readonly config: CompactConfig;
  readonly #tensors: Map<string, Tensor>;
  readonly #rows: Map<string, number>;
  readonly #cards: string[];
  readonly #rustSource: RustScorerSource | undefined;
  #rustHandle: RustHandleBox | undefined;

  readonly #zones: number;
  readonly #v1: boolean;
  readonly #globals: number;
  readonly #options: number;
  readonly #cardNumbers: number;
  readonly #leaderAdaln: boolean;
  readonly #oppLeaderAdaln: boolean;
  readonly #playPayoff: boolean;
  readonly #hasV10Ptrs: boolean;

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
    this.#zones = zones ?? this.#t("zone.weight").shape[0]!;
    this.#v1 = zones !== undefined;
    this.#globals = this.#t("glob.layers.0.w").shape[0]!;
    this.#options = this.#t("option_num.layers.0.w").shape[0]!;
    this.#cardNumbers = this.#t("card_num.layers.0.w").shape[0]!;
    this.#hasV10Ptrs = this.#tensors.has("v10_ptr1.w");
    const adalnWeight = this.#tensors.get("blocks.0.adaln.w");
    this.#oppLeaderAdaln =
      (config.oppLeaderAdaln ?? false) ||
      (adalnWeight !== undefined && adalnWeight.shape[0] === config.d * 2);
    this.#leaderAdaln =
      (config.leaderAdaln ?? false) ||
      this.#oppLeaderAdaln ||
      adalnWeight !== undefined;
    this.#playPayoff = config.playPayoff ?? false;
  }

  get rows(): Map<string, number> {
    return this.#rows;
  }

  tensor(name: string): Tensor {
    return this.#t(name);
  }

  #t(name: string): Tensor {
    const tensor = this.#tensors.get(name);
    if (!tensor) throw new Error(`COMPACT_TENSOR_MISSING: ${name}`);
    return tensor;
  }

  #embed(name: string, row: number, into: Float32Array, offset: number): void {
    const { data, shape } = this.#t(`${name}.weight`);
    const d = shape[1]!;
    for (let i = 0; i < d; i += 1) into[offset + i]! += data[row * d + i]!;
  }

  #cardRow(row: number): number {
    return row < 0 ? this.config.cards : row;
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

  async scoreMany(
    inputs: readonly CompactDecision[],
    run: CompactRunner,
  ): Promise<CompactScore[]> {
    const pass = this.#forward(inputs);
    let step = pass.next();
    while (!step.done) step = pass.next(await run(step.value));
    return step.value;
  }

  #known(input: CompactDecision): CompactDecision {
    if (!this.#playPayoff)
      input = {
        ...input,
        options: input.options.map((row) =>
          row[0] === PLAY_CARD_TYPE
            ? row.map((v, i) =>
                PLAY_PAYOFF_COLUMNS.includes(i - OPTION_INDEX) ? 0 : v,
              )
            : row,
        ),
      };
    if (this.#cardNumbers < V8_CARD_NUMBERS)
      input = {
        ...input,
        cards: input.cards.map((row) =>
          BOARD_ZONES.includes(row[1]!) && row[CARD_INDEX + SICK_COLUMN] === 0
            ? row.map((v, i) =>
                BOARD_FIELD_COLUMNS.includes(i - CARD_INDEX) ? 0 : v,
              )
            : row,
        ),
      };
    if (this.#options <= V9_OPTION_NUMBERS)
      input = {
        ...input,
        options: input.options.map((row) => {
          const t = row[0]!;
          const knd = row[1]!;
          const clearP1 =
            t === RESOLVE_TRIGGER_TYPE ||
            (t === RESOLVE_EFFECT_TYPE &&
              (knd === KIND_CONFIRM ||
                knd === KIND_POSITION ||
                knd === KIND_ORDER));
          const clearP2 =
            t === BLOCK_TYPE ||
            t === COUNTER_TYPE ||
            t === COUNTER_EVENT_TYPE ||
            (t === RESOLVE_EFFECT_TYPE && knd !== KIND_CARD);
          const clearSearched =
            (t !== RESOLVE_EFFECT_TYPE || knd !== KIND_CARD || row[2]! >= 0) &&
            (row[OPTION_INDEX + OPTION_ROW_COLUMN] ?? -1) >= 0;
          if (!clearP1 && !clearP2 && !clearSearched) return row;
          const copy = row.slice();
          if (clearP1) copy[2] = -1;
          if (clearP2) copy[3] = -1;
          if (clearSearched && copy.length > OPTION_INDEX + OPTION_ROW_COLUMN) {
            copy[OPTION_INDEX + OPTION_ROW_COLUMN] = -1;
          }
          return copy;
        }),
      };
    if (this.#options <= V4_OPTION_NUMBERS)
      input = {
        ...input,
        options: input.options.map((row) => {
          if (row[1] === KIND_MODE)
            return row.map((v, i) => (i === 2 ? -1 : v));
          if (row[1] === KIND_FACE_DOWN)
            return row.map((v, i) =>
              i === 1
                ? KIND_OTHER
                : i === OPTION_INDEX + 21 || i === OPTION_INDEX + 23
                  ? 0
                  : v,
            );
          return row;
        }),
      };
    const cardWidth = CARD_INDEX + this.#cardNumbers;
    if (
      this.#cardNumbers < CARD_NUMBERS ||
      input.cards.some((row) => row.length !== cardWidth)
    ) {
      const stage = this.#cardNumbers < V5_CARD_NUMBERS;
      input = {
        ...input,
        cards: input.cards.map((row) => {
          const sized =
            row.length >= cardWidth
              ? row.slice(0, cardWidth)
              : [...row, ...new Array<number>(cardWidth - row.length).fill(0)];
          return stage && STAGE_ZONES.includes(row[1]!)
            ? sized.map((v, i) =>
                STAGE_COLUMNS.includes(i - CARD_INDEX) ? 0 : v,
              )
            : sized;
        }),
      };
    }
    if (input.global.length !== this.#globals)
      input = {
        ...input,
        global:
          input.global.length >= this.#globals
            ? input.global.slice(0, this.#globals)
            : [
                ...input.global,
                ...new Array<number>(this.#globals - input.global.length).fill(
                  0,
                ),
              ],
      };
    const optionRow = OPTION_INDEX + this.#options;
    if (input.options.some((row) => row.length !== optionRow))
      input = {
        ...input,
        options: input.options.map((row) =>
          row.length >= optionRow
            ? row.slice(0, optionRow)
            : [...row, ...new Array<number>(optionRow - row.length).fill(0)],
        ),
      };
    const zones = this.#zones;
    if (input.cards.some((row) => row[1]! >= zones))
      input = { ...input, cards: input.cards.filter((row) => row[1]! < zones) };
    if (!this.#v1) return input;
    return {
      ...input,
      options: input.options.map((row) =>
        row[OPTION_INDEX + OPTION_ROW_COLUMN]! < 0
          ? row.map((v, i) => (i === OPTION_INDEX + OPTION_ROW_COLUMN ? 0 : v))
          : row,
      ),
    };
  }

  *#forward(
    inputs: readonly CompactDecision[],
  ): Generator<CompactRequest[], CompactScore[], Float32Array[]> {
    const d = this.config.d;
    const decisions = inputs.map((input) => this.#known(input));
    const B = decisions.length;
    const cardStart: number[] = [];
    const optionStart: number[] = [];
    let C = 0;
    let K = 0;
    for (const decision of decisions) {
      cardStart.push(C);
      optionStart.push(K);
      C += decision.cards.length;
      K += decision.options.length;
    }

    const sample = decisions.find((decision) => decision.cards.length > 0);
    const cardWidth = (sample?.cards[0]?.length ?? CARD_INDEX) - CARD_INDEX;
    const optionWidth = decisions[0]!.options[0]!.length - OPTION_INDEX;
    const cardNumbers = new Float32Array(C * cardWidth);
    const optionNumbers = new Float32Array(K * optionWidth);
    const globalWidth = decisions[0]!.global.length;
    const globals = new Float32Array(B * globalWidth);
    decisions.forEach((decision, b) => {
      decision.cards.forEach((row, c) => {
        const o = (cardStart[b]! + c) * cardWidth;
        for (let i = 0; i < cardWidth; i += 1)
          cardNumbers[o + i] = roundHalf(row[CARD_INDEX + i]!);
      });
      decision.options.forEach((row, k) => {
        const o = (optionStart[b]! + k) * optionWidth;
        for (let i = 0; i < optionWidth; i += 1)
          optionNumbers[o + i] =
            i === OPTION_ROW_COLUMN ? 0 : roundHalf(row[OPTION_INDEX + i]!);
      });
      decision.global.forEach((v, i) => {
        globals[b * globalWidth + i] = roundHalf(v);
      });
    });
    const first: CompactRequest[] = [
      { x: optionNumbers, rows: K, ops: mlpOps("option_num") },
      { x: globals, rows: B, ops: mlpOps("glob") },
    ];
    if (C > 0) first.push({ x: cardNumbers, rows: C, ops: mlpOps("card_num") });
    const [options, glob, projected] = yield first;
    const cards = projected ?? new Float32Array(0);
    decisions.forEach((decision, b) => {
      decision.cards.forEach((row, c) => {
        const o = (cardStart[b]! + c) * d;
        this.#embed("card", this.#cardRow(row[0]!), cards, o);
        this.#embed("zone", Math.max(row[1]!, 0), cards, o);
      });
    });

    const isV10P1 = (row: number[]) => {
      const t = row[0]!;
      const knd = row[1]!;
      return (
        t === RESOLVE_TRIGGER_TYPE ||
        (t === RESOLVE_EFFECT_TYPE &&
          (knd === KIND_CONFIRM || knd === KIND_POSITION || knd === KIND_ORDER))
      );
    };
    const isV10P2 = (row: number[]) => {
      const t = row[0]!;
      const knd = row[1]!;
      return (
        t === BLOCK_TYPE ||
        t === COUNTER_TYPE ||
        t === COUNTER_EVENT_TYPE ||
        (t === RESOLVE_EFFECT_TYPE && knd !== KIND_CARD)
      );
    };
    const isV10Searched = (row: number[]) => {
      const t = row[0]!;
      const knd = row[1]!;
      return (
        (t !== RESOLVE_EFFECT_TYPE || knd !== KIND_CARD || row[2]! >= 0) &&
        (row[OPTION_INDEX + OPTION_ROW_COLUMN] ?? -1) >= 0
      );
    };

    const pointed = (column: number, keep?: (row: number[]) => boolean) => {
      const gathered = new Float32Array(K * d);
      decisions.forEach((decision, b) => {
        decision.options.forEach((row, k) => {
          if (keep && !keep(row)) return;
          const ptr = row[column]!;
          if (ptr < 0) return;
          const from = (cardStart[b]! + ptr) * d;
          gathered.set(
            cards.subarray(from, from + d),
            (optionStart[b]! + k) * d,
          );
        });
      });
      return gathered;
    };
    const named = (rowOf: (row: number[]) => number) => {
      const table = new Float32Array(K * d);
      decisions.forEach((decision, b) => {
        decision.options.forEach((row, k) => {
          this.#embed(
            "card",
            this.#cardRow(rowOf(row)),
            table,
            (optionStart[b]! + k) * d,
          );
        });
      });
      return table;
    };
    // Pooled zones leave the sequence; they must have no pointers to them and come after pointer targets.
    const pooled = this.#tensors.has("pool.w");
    const pools: Array<{ decision: number; row: number }> = [];
    const sums: number[] = [];
    decisions.forEach((decision, b) => {
      for (const zone of pooled ? POOLED_ZONES : []) {
        const sum = new Float32Array(d);
        let members = 0;
        decision.cards.forEach((row, c) => {
          if (row[1] !== zone) return;
          members += 1;
          const o = (cardStart[b]! + c) * d;
          for (let i = 0; i < d; i += 1) sum[i]! += cards[o + i]!;
        });
        if (members === 0) continue;
        pools.push({ decision: b, row: pools.length });
        sums.push(...sum);
      }
    });
    const splitV10 = this.#hasV10Ptrs;
    const second: CompactRequest[] = [
      {
        x: pointed(2, splitV10 ? (row) => !isV10P1(row) : undefined),
        rows: K,
        ops: [{ linear: "ptr1" }],
      },
      {
        x: pointed(3, splitV10 ? (row) => !isV10P2(row) : undefined),
        rows: K,
        ops: [{ linear: "ptr2" }],
      },
      { x: named((row) => row[4]!), rows: K, ops: [{ linear: "option_card" }] },
      {
        x: named((row) =>
          splitV10 && isV10Searched(row)
            ? -1
            : row[OPTION_INDEX + OPTION_ROW_COLUMN]!,
        ),
        rows: K,
        ops: [{ linear: "searched_card" }],
      },
    ];
    const v10PtrOffset = splitV10 ? second.length : -1;
    if (splitV10) {
      second.push(
        { x: pointed(2, isV10P1), rows: K, ops: [{ linear: "v10_ptr1" }] },
        { x: pointed(3, isV10P2), rows: K, ops: [{ linear: "v10_ptr2" }] },
        {
          x: named((row) =>
            isV10Searched(row) ? row[OPTION_INDEX + OPTION_ROW_COLUMN]! : -1,
          ),
          rows: K,
          ops: [{ linear: "v10_searched" }],
        },
      );
    }
    const poolOffset = pools.length > 0 ? second.length : -1;
    if (pools.length > 0)
      second.push({
        x: Float32Array.from(sums),
        rows: pools.length,
        ops: [{ linear: "pool" }],
      });
    const adalnOffset = second.length;
    if (this.#leaderAdaln) {
      const condWidth = this.#oppLeaderAdaln ? 2 * d : d;
      const leader = new Float32Array(B * condWidth);
      decisions.forEach((decision, b) => {
        decision.cards.forEach((row) => {
          if (row[1] === 0)
            this.#embed("card", this.#cardRow(row[0]!), leader, b * condWidth);
          else if (this.#oppLeaderAdaln && row[1] === 4)
            this.#embed(
              "card",
              this.#cardRow(row[0]!),
              leader,
              b * condWidth + d,
            );
        });
      });
      for (let l = 0; l < this.config.layers; l += 1) {
        second.push({
          x: leader,
          rows: B,
          ops: [{ linear: `blocks.${l}.adaln` }],
        });
      }
    }
    const secondOut = yield second;
    const [p1, p2, optionCard, searched] = secondOut;
    const v10P1 = v10PtrOffset >= 0 ? secondOut[v10PtrOffset] : undefined;
    const v10P2 = v10PtrOffset >= 0 ? secondOut[v10PtrOffset + 1] : undefined;
    const v10Searched =
      v10PtrOffset >= 0 ? secondOut[v10PtrOffset + 2] : undefined;
    const poolOut = poolOffset >= 0 ? secondOut[poolOffset] : undefined;
    const adalnOut = this.#leaderAdaln
      ? secondOut.slice(adalnOffset)
      : undefined;

    const length: number[] = [];
    const before: number[] = [];
    decisions.forEach((decision, b) => {
      const kept = pooled
        ? decision.cards.filter((row) => !POOLED_ZONES.includes(row[1]!)).length
        : decision.cards.length;
      const own = pools.filter((pool) => pool.decision === b).length;
      before.push(1 + kept + own);
      length.push(1 + kept + own + decision.options.length);
    });
    const total = length.reduce((a, b) => a + b, 0);
    const x = new Float32Array(total * d);
    const spans = new Int32Array(total * 2);
    const decisionOfToken = this.#leaderAdaln
      ? new Int32Array(total)
      : undefined;
    const tokenStart: number[] = [];
    let at = 0;
    decisions.forEach((decision, b) => {
      tokenStart.push(at);
      for (let t = 0; t < length[b]!; t += 1) {
        spans[(at + t) * 2] = at;
        spans[(at + t) * 2 + 1] = at + length[b]!;
        if (decisionOfToken) decisionOfToken[at + t] = b;
      }
      let t = at;
      x.set(glob!.subarray(b * d, b * d + d), t * d);
      t += 1;
      decision.cards.forEach((row, c) => {
        if (pooled && POOLED_ZONES.includes(row[1]!)) return;
        const o = (cardStart[b]! + c) * d;
        x.set(cards.subarray(o, o + d), t * d);
        t += 1;
      });
      for (const pool of pools)
        if (pool.decision === b) {
          x.set(poolOut!.subarray(pool.row * d, pool.row * d + d), t * d);
          t += 1;
        }
      decision.options.forEach((row, k) => {
        const from = (optionStart[b]! + k) * d;
        const to = t * d;
        this.#embed("type", Math.max(row[0]!, 0), x, to);
        this.#embed("kind", Math.max(row[1]!, 0), x, to);
        const hasCard = row[4]! >= 0;
        const v10SearchedActive = splitV10 && isV10Searched(row);
        const hasV9Searched =
          !v10SearchedActive && row[OPTION_INDEX + OPTION_ROW_COLUMN]! >= 0;
        const v10P1Active = splitV10 && isV10P1(row) && row[2]! >= 0;
        const v10P2Active = splitV10 && isV10P2(row) && row[3]! >= 0;
        for (let i = 0; i < d; i += 1)
          x[to + i]! +=
            options![from + i]! +
            p1![from + i]! +
            p2![from + i]! +
            (hasCard ? optionCard![from + i]! : 0) +
            (hasV9Searched ? searched![from + i]! : 0) +
            (v10P1Active ? v10P1![from + i]! : 0) +
            (v10P2Active ? v10P2![from + i]! : 0) +
            (v10SearchedActive ? v10Searched![from + i]! : 0);
        t += 1;
      });
      at += length[b]!;
    });
    const [encoded] = yield [
      {
        blocks: true,
        x,
        spans,
        ...(adalnOut && decisionOfToken
          ? { adaln: adalnOut, decisions: decisionOfToken }
          : {}),
      },
    ];

    const optionRows = new Float32Array(K * d);
    const globalRows = new Float32Array(B * d);
    decisions.forEach((decision, b) => {
      const s = tokenStart[b]!;
      globalRows.set(encoded!.subarray(s * d, s * d + d), b * d);
      const o = (s + before[b]!) * d;
      optionRows.set(
        encoded!.subarray(o, o + decision.options.length * d),
        optionStart[b]! * d,
      );
    });
    const [logits, values] = yield [
      {
        x: optionRows,
        rows: K,
        ops: [...mlpOps("policy"), { linear: "policy_out" }],
      },
      {
        x: globalRows,
        rows: B,
        ops: [...mlpOps("value"), { linear: "value_out" }],
      },
    ];
    return decisions.map((decision, b) => {
      const own = logits!.subarray(
        optionStart[b],
        optionStart[b]! + decision.options.length,
      );
      let max = -Infinity;
      for (const v of own) if (v > max) max = v;
      const exps = Array.from(own, (v) => Math.exp(v - max));
      const sum = exps.reduce((a, c) => a + c, 0);
      return { probs: exps.map((e) => e / sum), value: Math.tanh(values![b]!) };
    });
  }
}
