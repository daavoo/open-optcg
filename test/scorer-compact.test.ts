import { describe, expect, it } from "vitest";
import { createGame, observe } from "@one-piece-sim/engine-core";
import { cardRegistry } from "@one-piece-sim/cards";
import { resolveDeck } from "@one-piece-sim/decks";
import {
  CompactModel,
  CompactScorerAgent,
  adapterFor,
  compactDecision,
  loadCompact,
  prunedActions,
  type CompactAdapter,
  type CompactDecision,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";
import {
  CARD_CONDITIONAL_COLUMN,
  CARD_COUNTER_COLUMN,
  CARD_LIFE_TOP_COLUMN,
  CARD_ON_KO_COLUMN,
  COMPACT_FEATURES,
  COMPACT_VERSION,
  CARD_NUMBERS,
  GLOBAL_NUMBERS,
  OPTION_COST_COLUMN,
  OPTION_NUMBERS,
  OPTION_PAYOFF_COLUMN,
  OPTION_TRIGGER_COLUMN,
  V1_ZONES,
  V2_GLOBAL_NUMBERS,
  V2_ZONES,
  V3_OPTION_NUMBERS,
  V4_CARD_NUMBERS,
  V4_GLOBAL_NUMBERS,
  V5_CARD_NUMBERS,
  V6_CARD_NUMBERS,
  V7_KINDS,
  V4_OPTION_NUMBERS,
  V8_CARD_NUMBERS,
  V8_GLOBAL_NUMBERS,
  V8_OPTION_NUMBERS,
  V9_CARD_NUMBERS,
  V9_GLOBAL_NUMBERS,
  V9_OPTION_NUMBERS,
  BOARD_FIELD_COLUMNS,
  CARD_PRINTED_COLUMN,
  KINDS,
  KIND_FACE_DOWN,
  KIND_MODE,
  KIND_OTHER,
  OPTION_MODE_COLUMN,
  PLAY_CARD_TYPE,
  PLAY_PAYOFF_COLUMNS,
  SICK_COLUMN,
  ZONES,
  leaderPrior,
  modeParts,
} from "../packages/agents/src/scorer/compact.js";
import { deckManifests } from "@one-piece-sim/decks";
import { cardFacts } from "@one-piece-sim/cards";
import { PAYOFF_KINDS, type LegalAction } from "@one-piece-sim/protocol";
import { LEADER_PRIORS } from "../packages/agents/src/scorer/leader-priors.js";
import {
  roundHalf,
  type CompactRequest,
} from "../packages/agents/src/scorer/compact-model.js";
import type { Tensor } from "../packages/agents/src/scorer/model.js";
import { character, instance, scenario, submit } from "./support/index.js";

// Test-only CPU executor for verifying CompactModel.#forward() batching stages against Rust CompactModel.score().
function runStageReference(
  model: CompactModel,
  stage: CompactRequest[],
): Float32Array[] {
  const d = model.config.d;
  const { heads, layers } = model.config;
  const hd = d / heads;
  const scale = 1 / Math.sqrt(hd);
  const erf = (x: number): number => {
    const sign = x < 0 ? -1 : 1;
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y =
      1 -
      ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) *
        t +
        0.254829592) *
        t *
        Math.exp(-x * x);
    return sign * y;
  };
  const linear = (name: string, x: Float32Array, m: number): Float32Array => {
    const w = model.tensor(`${name}.w`);
    const bias = model.tensor(`${name}.b`).data;
    const [k, n] = w.shape as [number, number];
    const b = w.data;
    const out = new Float32Array(m * n);
    for (let i = 0; i < m; i += 1) {
      const row = i * n;
      out.set(bias, row);
      const ao = i * k;
      for (let p = 0; p < k; p += 1) {
        const av = x[ao + p]!;
        if (av === 0) continue;
        const bo = p * n;
        for (let j = 0; j < n; j += 1) out[row + j]! += av * b[bo + j]!;
      }
    }
    return out;
  };
  const layerNorm = (
    name: string,
    x: Float32Array,
    rows: number,
  ): Float32Array => {
    const gain = model.tensor(`${name}.weight`).data;
    const bias = model.tensor(`${name}.bias`).data;
    const out = new Float32Array(x.length);
    for (let r = 0; r < rows; r += 1) {
      const o = r * d;
      let mean = 0;
      for (let i = 0; i < d; i += 1) mean += x[o + i]!;
      mean /= d;
      let variance = 0;
      for (let i = 0; i < d; i += 1) variance += (x[o + i]! - mean) ** 2;
      const inv = 1 / Math.sqrt(variance / d + 1e-5);
      for (let i = 0; i < d; i += 1)
        out[o + i] = (x[o + i]! - mean) * inv * gain[i]! + bias[i]!;
    }
    return out;
  };
  const gelu = (x: Float32Array): Float32Array => {
    const out = new Float32Array(x.length);
    for (let i = 0; i < x.length; i += 1) {
      const v = x[i]!;
      out[i] = 0.5 * v * (1 + erf(v / Math.SQRT2));
    }
    return out;
  };
  const runBlocks = (
    input: Float32Array,
    T: number,
    adaln?: readonly Float32Array[],
  ): Float32Array => {
    const x = new Float32Array(input);
    const modulate = (
      normed: Float32Array,
      mod: Float32Array | undefined,
      half: 0 | 1,
    ) => {
      if (!mod) return normed;
      const base = half * 2 * d;
      for (let r = 0; r < T; r += 1) {
        const ro = r * d;
        for (let i = 0; i < d; i += 1)
          normed[ro + i] =
            normed[ro + i]! * (1 + mod[base + d + i]!) + mod[base + i]!;
      }
      return normed;
    };
    for (let l = 0; l < layers; l += 1) {
      const p = `blocks.${l}`;
      const mod = adaln?.[l];
      const qkv = linear(
        `${p}.qkv`,
        modulate(layerNorm(`${p}.norm1`, x, T), mod, 0),
        T,
      );
      const attended = new Float32Array(T * d);
      const weights = new Float32Array(T);
      for (let h = 0; h < heads; h += 1) {
        const qo = h * hd;
        const ko = d + h * hd;
        const vo = 2 * d + h * hd;
        for (let i = 0; i < T; i += 1) {
          let max = -Infinity;
          for (let j = 0; j < T; j += 1) {
            let dot = 0;
            for (let e = 0; e < hd; e += 1)
              dot += qkv[i * 3 * d + qo + e]! * qkv[j * 3 * d + ko + e]!;
            weights[j] = dot * scale;
            if (weights[j]! > max) max = weights[j]!;
          }
          let sum = 0;
          for (let j = 0; j < T; j += 1) {
            weights[j] = Math.exp(weights[j]! - max);
            sum += weights[j]!;
          }
          for (let j = 0; j < T; j += 1) {
            const w = weights[j]! / sum;
            for (let e = 0; e < hd; e += 1)
              attended[i * d + h * hd + e]! += w * qkv[j * 3 * d + vo + e]!;
          }
        }
      }
      const out = linear(`${p}.out`, attended, T);
      for (let i = 0; i < x.length; i += 1) x[i]! += out[i]!;
      const ff = linear(
        `${p}.ff.layers.2`,
        gelu(
          linear(
            `${p}.ff.layers.0`,
            modulate(layerNorm(`${p}.norm2`, x, T), mod, 1),
            T,
          ),
        ),
        T,
      );
      for (let i = 0; i < x.length; i += 1) x[i]! += ff[i]!;
    }
    return layerNorm("norm", x, T);
  };
  return stage.map((request) => {
    if ("blocks" in request) {
      const { x, spans, adaln } = request;
      const out = new Float32Array(x.length);
      let b = 0;
      for (let t = 0; t < spans.length / 2; b += 1) {
        const [start, end] = [spans[t * 2]!, spans[t * 2 + 1]!];
        const rowMod = adaln?.map((layerMod) =>
          layerMod.subarray(b * 4 * d, (b + 1) * 4 * d),
        );
        out.set(
          runBlocks(x.subarray(start * d, end * d), end - start, rowMod),
          start * d,
        );
        t = end;
      }
      return out;
    }
    let x = request.x;
    for (const op of request.ops)
      x = op === "gelu" ? gelu(x) : linear(op.linear, x, request.rows);
    return x;
  });
}

const ROWS = new Map(
  [...cardRegistry.keys()].sort().map((number, row) => [number, row]),
);
const CARDS = [...ROWS.keys()];

// Weights are multiples of 2^-10 so float16 holds them exactly.
function tinyTensors(
  zones: number = ZONES.length,
  globals: number = GLOBAL_NUMBERS,
  options: number = OPTION_NUMBERS,
  cardNumbers: number = CARD_NUMBERS,
): Map<string, Tensor> {
  const d = 8;
  let seed = 7;
  const next = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return Math.round((seed / 2 ** 32 - 0.5) * 0.4 * 1024) / 1024;
  };
  const tensors = new Map<string, Tensor>();
  const add = (name: string, shape: number[]) => {
    const data = new Float32Array(shape.reduce((a, b) => a * b, 1));
    for (let i = 0; i < data.length; i += 1) data[i] = next();
    tensors.set(name, { data, shape });
  };
  const linear = (name: string, input: number, output: number) => {
    add(`${name}.w`, [input, output]);
    add(`${name}.b`, [output]);
  };
  const mlp = (name: string, input: number) => {
    linear(`${name}.layers.0`, input, d);
    linear(`${name}.layers.2`, d, d);
  };
  const norm = (name: string) => {
    tensors.set(`${name}.weight`, {
      data: new Float32Array(d).fill(1),
      shape: [d],
    });
    tensors.set(`${name}.bias`, { data: new Float32Array(d), shape: [d] });
  };
  add("card.weight", [CARDS.length + 1, d]);
  add("zone.weight", [zones, d]);
  add("type.weight", [11, d]);
  add("kind.weight", [
    options > V4_OPTION_NUMBERS ? KINDS.length : V7_KINDS,
    d,
  ]);
  mlp("card_num", cardNumbers);
  mlp("glob", globals);
  mlp("option_num", options);
  for (const name of ["option_card", "searched_card", "ptr1", "ptr2"])
    linear(name, d, d);
  norm("blocks.0.norm1");
  linear("blocks.0.qkv", d, 3 * d);
  linear("blocks.0.out", d, d);
  norm("blocks.0.norm2");
  linear("blocks.0.ff.layers.0", d, 4 * d);
  linear("blocks.0.ff.layers.2", 4 * d, d);
  norm("norm");
  mlp("policy", d);
  linear("policy_out", d, 1);
  mlp("value", d);
  linear("value_out", d, 1);
  return tensors;
}

const TINY_CONFIG = { d: 8, layers: 1, heads: 2, cards: CARDS.length };

function tinyModel(
  zones: number = ZONES.length,
  globals: number = GLOBAL_NUMBERS,
  options: number = OPTION_NUMBERS,
  cardNumbers: number = CARD_NUMBERS,
): CompactModel {
  return new CompactModel(
    TINY_CONFIG,
    tinyTensors(zones, globals, options, cardNumbers),
    CARDS,
    zones === V1_ZONES ? zones : undefined,
  );
}

function battlePosition() {
  const game = scenario()
    .decks(
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "(Green) Roronoa Zoro - Starter Deck 32",
    )
    .seed("scorer-compact")
    .atTurn(5, { active: "p1" })
    .bareTable()
    .withBoard("p1", [
      character("brook", "ST31-003"),
      character("other", "ST31-002"),
    ])
    .withBoard("p2", [character("defender", "ST32-002")])
    .build();
  const observation = observe(game.state, "p1");
  const pruned = prunedActions(observation);
  return {
    observation,
    offered: observation.legalActions.filter((_, i) => !pruned.has(i)),
  };
}

describe("compact scorer encoding", () => {
  it("writes one option row per offered action, pointing at the cards it acts on", () => {
    const { observation, offered } = battlePosition();
    const decision = compactDecision(observation, offered, ROWS);
    expect(decision.options).toHaveLength(offered.length);
    expect(decision.global).toHaveLength(GLOBAL_NUMBERS);
    for (const row of decision.cards)
      expect(row).toHaveLength(2 + CARD_NUMBERS);
    for (const row of decision.options) {
      expect(row).toHaveLength(5 + OPTION_NUMBERS);
      for (const ptr of [row[2]!, row[3]!]) {
        expect(ptr).toBeGreaterThanOrEqual(-1);
        expect(ptr).toBeLessThan(decision.cards.length);
      }
    }
    for (const row of decision.cards) expect(row[0]).toBeGreaterThanOrEqual(0);
    const attack = offered.findIndex(
      (action) =>
        action.type === "attack" &&
        action.attackerInstanceId === "p1-leader" &&
        action.targetInstanceId === "p2-leader",
    );
    expect(attack).toBeGreaterThanOrEqual(0);
    const [, , attacker, target] = decision.options[attack]!;
    expect(decision.cards[attacker!]![1]).toBe(0);
    expect(decision.cards[target!]![1]).toBe(4);
    const give = offered.findIndex(
      (action) =>
        action.type === "attach-don" && action.targetInstanceId === "brook",
    );
    expect(give).toBeGreaterThanOrEqual(0);
    const recipient = decision.options[give]![2]!;
    expect(decision.cards[recipient]![0]).toBe(ROWS.get("ST31-003"));
    expect(decision.cards[recipient]![1]).toBe(2);
  });
});

function listOf(deckId: string): Record<string, number> {
  const list: Record<string, number> = {};
  for (const number of resolveDeck(deckId).cards)
    list[number] = (list[number] ?? 0) + 1;
  return list;
}

const zoneOf = (name: (typeof ZONES)[number]) => ZONES.indexOf(name);

describe("compact scorer encoding, version 2", () => {
  const own = listOf("(Red) Monkey.D.Luffy - Starter Deck 31");

  it("appends its zones after every version-1 token, and no option points at them", () => {
    const { observation, offered } = battlePosition();
    const decision = compactDecision(observation, offered, ROWS, {
      ownDeck: own,
    });
    const zones = decision.cards.map((row) => row[1]!);
    const firstNew = zones.findIndex((zone) => zone >= V1_ZONES);
    expect(firstNew).toBeGreaterThan(0);
    expect(zones.slice(firstNew).every((zone) => zone >= V1_ZONES)).toBe(true);
    for (const row of decision.options)
      for (const ptr of [row[2]!, row[3]!]) expect(ptr).toBeLessThan(firstNew);
  });

  it("counts my own unseen copies: my list less every copy in view", () => {
    const { observation, offered } = battlePosition();
    const decision = compactDecision(observation, offered, ROWS, {
      ownDeck: own,
    });
    const inView = (number: string) =>
      [
        ...observation.self.hand,
        ...observation.self.board,
        ...observation.self.trash,
      ].filter((entry) => entry.cardNumber === number).length;
    const brook = decision.cards.find(
      (row) =>
        row[1] === zoneOf("my-unseen") && row[0] === ROWS.get("ST31-003"),
    );
    expect(inView("ST31-003")).toBeGreaterThan(0);
    expect(brook?.[2 + 8]).toBe(own["ST31-003"]! - inView("ST31-003"));
    const blind = compactDecision(observation, offered, ROWS);
    expect(blind.cards.some((row) => row[1] === zoneOf("my-unseen"))).toBe(
      false,
    );
  });

  it("estimates the opponent's unseen cards from their Leader's prior alone", () => {
    const { observation, offered } = battlePosition();
    const decision = compactDecision(observation, offered, ROWS);
    const prior = leaderPrior(observation.opponent.leader.cardNumber);
    expect(prior.size).toBeGreaterThan(0);
    const inView = (number: string) =>
      [...observation.opponent.board, ...observation.opponent.trash].filter(
        (entry) => entry.cardNumber === number,
      ).length;
    const expected = [...prior]
      .map(([number, copies]) => [number, copies - inView(number)] as const)
      .filter(([, copies]) => copies >= 0.25);
    const unseen = decision.cards.filter((r) => r[1] === zoneOf("op-unseen"));
    expect(unseen).toHaveLength(expected.length);
    for (const [number, copies] of expected)
      expect(
        unseen.find((row) => row[0] === ROWS.get(number))?.[2 + 8],
      ).toBeCloseTo(copies, 6);
  });

  it("names the opponent's attackers since their turn began, and the hits on my Leader", async () => {
    let state = createGame({
      gameId: "scorer-compact-history",
      p1: resolveDeck("(Red) Monkey.D.Luffy - Starter Deck 31"),
      p2: resolveDeck("(Green) Roronoa Zoro - Starter Deck 32"),
      seed: "scorer-compact-history",
      startingPlayer: "p1",
    });
    for (let step = 0; step < 2000 && state.phase !== "finished"; step += 1) {
      const view = observe(state, state.activePlayer);
      if (view.viewer === "p1") {
        const events = view.publicEvents;
        let start = 0;
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const event = events[i]!;
          if (event.type === "turn-ended" && event.nextPlayerId === "p2") {
            start = i + 1;
            break;
          }
        }
        const hit = events
          .slice(start)
          .find(
            (event) =>
              event.type === "attack-declared" &&
              event.playerId === "p2" &&
              event.targetInstanceId === "p1-leader" &&
              event.attackerInstanceId === "p2-leader",
          );
        if (hit) {
          const decision = compactDecision(view, view.legalActions, ROWS);
          const attacker = decision.cards.find(
            (row) =>
              row[1] === zoneOf("op-attacker") &&
              row[0] === ROWS.get(view.opponent.leader.cardNumber),
          );
          expect(attacker).toBeDefined();
          expect(attacker![2 + 11]).toBeGreaterThanOrEqual(1);
          return;
        }
      }
      const attack = view.legalActions.find(
        (action) =>
          view.viewer === "p2" &&
          action.type === "attack" &&
          action.targetInstanceId === "p1-leader",
      );
      state = submit(state, attack ?? view.legalActions[0]!);
    }
    throw new Error("p2 never attacked p1's Leader");
  });

  it("is read by a version-1 model exactly as the version-1 decision", () => {
    const { observation, offered } = battlePosition();
    const decision = compactDecision(observation, offered, ROWS, {
      ownDeck: own,
    });
    const v1 = {
      ...decision,
      cards: decision.cards.filter((row) => row[1]! < V1_ZONES),
    };
    const model = tinyModel(
      V1_ZONES,
      V2_GLOBAL_NUMBERS,
      V3_OPTION_NUMBERS,
      V4_CARD_NUMBERS,
    );
    const full = tinyModel(
      V1_ZONES,
      V2_GLOBAL_NUMBERS,
      V3_OPTION_NUMBERS,
      V4_CARD_NUMBERS,
    );
    expect(model.score(decision).probs).toEqual(full.score(v1).probs);
  });
});

function secondLuffyPayment() {
  const game = scenario()
    .decks(
      "(Purple/Black) Monkey.D.Luffy - Starter Deck 26",
      "(Green) Roronoa Zoro - Starter Deck 32",
    )
    .seed("scorer-compact-luffy")
    .atTurn(11, { active: "p1" })
    .bareTable()
    .withBoard("p1", [
      character("luffy-a", "ST26-005", { playedTurn: 1 }),
      character("luffy-b", "ST26-005", { playedTurn: 1 }),
    ])
    .withBoard("p2", [
      character("wall-a", "OP05-044", { rested: true }),
      character("wall-b", "OP05-044", { rested: true }),
    ])
    .withDonDeck("p1", 4)
    .build();
  const before = observe(game.state, "p1");
  for (const [attacker, target] of [
    ["luffy-a", "wall-a"],
    ["luffy-b", "wall-b"],
  ] as const) {
    if (attacker === "luffy-b") {
      while (game.state.pendingEffect) game.play({ type: "resolve-effect" });
      while (game.state.phase !== "main") game.play({ type: "pass" });
    }
    game.play({
      type: "attack",
      attackerInstanceId: attacker,
      targetInstanceId: target,
    });
    if (attacker === "luffy-a")
      game.play({ type: "resolve-effect", optionId: "apply" });
  }
  const observation = observe(game.state, "p1");
  return { before, observation, opponentView: observe(game.state, "p2") };
}

describe("compact scorer encoding, version 3", () => {
  it("closes the global row with each Leader's base power and spent reaction", () => {
    const { before, observation } = secondLuffyPayment();
    const tail = (o: typeof observation) =>
      compactDecision(o, o.legalActions, ROWS).global.slice(
        V2_GLOBAL_NUMBERS,
        V4_GLOBAL_NUMBERS,
      );
    const theirs = observation.opponent.leader.power / 1000;
    expect(tail(before)).toEqual([5, 0, theirs, 0]);
    expect(tail(observation)).toEqual([7, 1, theirs, 0]);
  });

  it("appends its zones after every version-2 token, and no option points at them", () => {
    const { observation } = secondLuffyPayment();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const zones = decision.cards.map((row) => row[1]!);
    const firstNew = zones.findIndex((zone) => zone >= V2_ZONES);
    expect(firstNew).toBeGreaterThan(0);
    expect(zones.slice(firstNew).every((zone) => zone >= V2_ZONES)).toBe(true);
    for (const row of decision.options)
      for (const ptr of [row[2]!, row[3]!]) expect(ptr).toBeLessThan(firstNew);
  });

  it("records what I did this turn: attackers, DON!! returned, abilities fired", () => {
    const { observation } = secondLuffyPayment();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const token = (zone: (typeof ZONES)[number], number: string) =>
      decision.cards.find(
        (row) => row[1] === zoneOf(zone) && row[0] === ROWS.get(number),
      );
    expect(token("my-attacker", "ST26-005")?.[2 + 8]).toBe(2);
    expect(token("my-attacker", "ST26-005")?.[2]).toBe(7);
    expect(token("my-don-returned", "ST26-005")?.[2 + 8]).toBe(2);
    expect(token("my-activated", "OP09-061")?.[2 + 8]).toBe(1);
    expect(token("my-played", "ST26-005")).toBeUndefined();
  });

  it("writes none of them on the opponent's turn", () => {
    const { opponentView } = secondLuffyPayment();
    const decision = compactDecision(opponentView, [], ROWS);
    expect(decision.cards.some((row) => row[1]! >= V2_ZONES)).toBe(false);
  });

  it("is read by a version-2 model exactly as the version-2 decision", () => {
    const { observation } = secondLuffyPayment();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const v2 = {
      ...decision,
      global: decision.global.slice(0, V2_GLOBAL_NUMBERS),
      cards: decision.cards.filter((row) => row[1]! < V2_ZONES),
    };
    expect(v2.cards.length).toBeLessThan(decision.cards.length);
    const model = tinyModel(
      V2_ZONES,
      V2_GLOBAL_NUMBERS,
      V3_OPTION_NUMBERS,
      V4_CARD_NUMBERS,
    );
    expect(model.score(decision).probs).toEqual(model.score(v2).probs);
  });

  it("loads a pack of every version up to its own, and none newer", () => {
    const pack = (
      compactVersion: number,
      globals: number,
      options: number = V3_OPTION_NUMBERS,
      cardNumbers: number = V4_CARD_NUMBERS,
    ): CompactPack => ({
      kind: "compact",
      version: 1,
      compactVersion,
      source: "base",
      config: TINY_CONFIG,
      cards: CARDS,
      ...packed(
        tinyTensors(
          globals === V2_GLOBAL_NUMBERS ? V2_ZONES : ZONES.length,
          globals,
          options,
          cardNumbers,
        ),
      ),
    });
    const { observation } = secondLuffyPayment();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    for (const model of [
      loadCompact(pack(2, V2_GLOBAL_NUMBERS)),
      loadCompact(pack(3, V4_GLOBAL_NUMBERS)),
      loadCompact(pack(4, V4_GLOBAL_NUMBERS, OPTION_NUMBERS)),
      loadCompact(pack(5, GLOBAL_NUMBERS, OPTION_NUMBERS, V5_CARD_NUMBERS)),
      loadCompact(pack(6, GLOBAL_NUMBERS, OPTION_NUMBERS, CARD_NUMBERS)),
      loadCompact(
        pack(8, V8_GLOBAL_NUMBERS, V8_OPTION_NUMBERS, V8_CARD_NUMBERS),
      ),
      loadCompact(
        pack(9, V9_GLOBAL_NUMBERS, V9_OPTION_NUMBERS, V9_CARD_NUMBERS),
      ),
    ])
      expect(model.score(decision).probs).toHaveLength(decision.options.length);
    expect(() =>
      loadCompact(
        pack(COMPACT_VERSION + 1, GLOBAL_NUMBERS, OPTION_NUMBERS, CARD_NUMBERS),
      ),
    ).toThrow("COMPACT_ENCODING_MISMATCH");
  });
});

function luffyRestand() {
  const game = scenario()
    .decks(
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "(Green) Roronoa Zoro - Starter Deck 32",
    )
    .seed("scorer-compact-restand")
    .atTurn(11, { active: "p1" })
    .withLeader("p1", "ST30-001")
    .withBoard("p1", [character("luffy", "EB02-061", { playedTurn: 1 })])
    .build();
  game.play({
    type: "attack",
    attackerInstanceId: "luffy",
    targetInstanceId: "p2-leader",
  });
  return observe(game.state, "p1");
}

const OPTION_INDEX = 5;

describe("compact scorer encoding, version 4", () => {
  it("prices an optional by amount and names what accepting it buys", () => {
    const observation = luffyRestand();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const rowOf = (kind: string) =>
      decision.options[
        observation.legalActions.findIndex(
          (action) =>
            action.type === "resolve-effect" && action.option.kind === kind,
        )
      ]!.slice(OPTION_INDEX);
    const apply = rowOf("confirm");
    expect(apply.slice(OPTION_COST_COLUMN, OPTION_PAYOFF_COLUMN)).toEqual([
      2, 0, 0,
    ]);
    const bought = PAYOFF_KINDS.filter(
      (_, i) => apply[OPTION_PAYOFF_COLUMN + i] === 1,
    );
    expect(bought).toEqual(["set-active", "to-hand"]);
    expect(
      rowOf("skip")
        .slice(OPTION_COST_COLUMN)
        .every((value) => value === 0),
    ).toBe(true);
  });

  it("is read by a version-3 model exactly as the version-3 decision", () => {
    const observation = luffyRestand();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const v3 = {
      ...decision,
      options: decision.options.map((row) =>
        row.slice(0, OPTION_INDEX + V3_OPTION_NUMBERS),
      ),
    };
    const model = tinyModel(
      ZONES.length,
      V4_GLOBAL_NUMBERS,
      V3_OPTION_NUMBERS,
      V4_CARD_NUMBERS,
    );
    expect(model.score(decision).probs).toEqual(model.score(v3).probs);
  });
});

const v5Globals = (observation: ReturnType<typeof observe>) =>
  compactDecision(observation, observation.legalActions, ROWS).global.slice(
    V4_GLOBAL_NUMBERS,
    45,
  );

function cardNumbersOf(
  observation: ReturnType<typeof observe>,
  zone: (typeof ZONES)[number],
  number: string,
): number[] {
  const row = compactDecision(
    observation,
    observation.legalActions,
    ROWS,
  ).cards.find((r) => r[1] === zoneOf(zone) && r[0] === ROWS.get(number));
  if (!row) throw new Error(`no ${zone} token for ${number}`);
  return row.slice(2);
}

function sunnyPosition() {
  return scenario()
    .decks(
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "(Green) Roronoa Zoro - Starter Deck 32",
    )
    .seed("scorer-compact-sunny")
    .atTurn(7, { active: "p1" })
    .withBoard("p1", [character("luffy", "ST31-004", { playedTurn: 7 })])
    .withStage("p1", { instanceId: "sunny", cardNumber: "ST31-005" })
    .withDon("p1", { rested: 7 })
    .build();
}

describe("compact scorer encoding, version 5", () => {
  it("says a game is timed, and how many turns remain until time is called", () => {
    const game = scenario().timeLimit(8).atTurn(5, { active: "p1" }).build();
    const g = v5Globals(observe(game.state, "p1")).slice(0, 4);
    expect(g.slice(0, 3)).toEqual([1, 0, 0]);
    expect(g[3]).toBeCloseTo(0.3, 6);
  });

  it("says time is called, and how many turns follow this one", () => {
    const game = scenario().timeLimit(8).atTurn(9, { active: "p1" }).build();
    const observation = observe(game.state, "p1");
    expect(observation.timeLimit?.turnsLeft).toBe(2);
    const g = v5Globals(observation).slice(0, 4);
    expect(g.slice(0, 2)).toEqual([1, 1]);
    expect(g[2]).toBeCloseTo(2 / 3, 6);
    expect(g[3]).toBe(0);
  });

  it("writes zeros for an untimed game and sides with no flags", () => {
    const { observation } = battlePosition();
    expect(v5Globals(observation)).toEqual(new Array(10).fill(0));
  });

  it("carries each side's On Play negation", () => {
    const game = scenario()
      .withLeader("p1", "OP09-081")
      .atTurn(3, { active: "p1" })
      .build();
    expect(v5Globals(observe(game.state, "p1")).slice(4)).toEqual([
      0, 0, 1, 0, 0, 0,
    ]);
    expect(v5Globals(observe(game.state, "p2")).slice(4)).toEqual([
      0, 0, 0, 0, 0, 1,
    ]);
  });

  it("flags a Stage rested once it has paid for its activation", () => {
    const game = sunnyPosition();
    const before = observe(game.state, "p1");
    expect(cardNumbersOf(before, "my-stage", "ST31-005")[3]).toBe(0);
    game.play({ type: "activate-main", sourceCardNumber: "ST31-005" });
    game.play({ optionId: "p1-leader" });
    const after = observe(game.state, "p1");
    expect(after.self.stage?.rested).toBe(true);
    const mine = cardNumbersOf(after, "my-stage", "ST31-005");
    expect(mine[3]).toBe(1);
    expect(mine[9]).toBe(after.self.stage?.dormantAbility ? 1 : 0);
    const theirs = cardNumbersOf(
      observe(game.state, "p2"),
      "op-stage",
      "ST31-005",
    );
    expect(theirs[3]).toBe(1);
    expect(theirs[9]).toBe(0);
  });

  it("marks a Blocker the card's own text can switch on", () => {
    const { observation } = battlePosition();
    const brook = cardNumbersOf(observation, "my-board", "ST31-003");
    const conditional = brook.slice(
      CARD_CONDITIONAL_COLUMN,
      CARD_CONDITIONAL_COLUMN + 6,
    );
    expect(conditional).toEqual([1, 0, 0, 0, 0, 0]);
    const leader = cardNumbersOf(
      observation,
      "op-leader",
      observation.opponent.leader.cardNumber,
    );
    expect(
      leader.slice(CARD_CONDITIONAL_COLUMN, CARD_CONDITIONAL_COLUMN + 6),
    ).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("writes a hand card's granted Counter as its change from the printed one", () => {
    const game = scenario()
      .decks(
        "(Red) Edward.Newgate - Official Feature Deck",
        "(Purple) Charlotte Katakuri - Starter Deck 34",
      )
      .seed("scorer-compact-counter")
      .atTurn(12, { active: "p2" })
      .bareTable()
      .withHand("p1", [instance("jozu", "OP17-008")])
      .withBoard("p1", [character("ace", "OP16-118")])
      .withBoard("p2", [character("attacker", "OP17-005")])
      .build();
    game.play({
      type: "attack",
      attackerInstanceId: "attacker",
      targetInstanceId: "p1-leader",
    });
    const jozu = cardNumbersOf(
      observe(game.state, "p1"),
      "my-hand",
      "OP17-008",
    );
    expect(jozu[CARD_COUNTER_COLUMN]).toBe(2);
  });

  it("expects a list for a Leader the catalog has no deck for", () => {
    expect(
      Object.values(deckManifests).some((m) => m.leader === "OP09-022"),
    ).toBe(false);
    expect(leaderPrior("OP09-022").size).toBeGreaterThan(10);
    const game = scenario()
      .withLeader("p2", "OP09-022")
      .atTurn(3, { active: "p1" })
      .build();
    const decision = compactDecision(
      observe(game.state, "p1"),
      observe(game.state, "p1").legalActions,
      ROWS,
    );
    expect(
      decision.cards.filter((row) => row[1] === zoneOf("op-unseen")).length,
    ).toBeGreaterThan(10);
  });

  it("has a prior for every selectable deck's Leader, including current-set cards in LEADER_PRIORS", () => {
    for (const manifest of Object.values(deckManifests)) {
      expect(leaderPrior(manifest.leader).size).toBeGreaterThan(0);
    }
    expect(LEADER_PRIORS["OP18-060"]?.[0]).toBeGreaterThan(0);
    expect(leaderPrior("OP18-060").size).toBeGreaterThan(5);
    expect(
      [...leaderPrior("ST38-001").keys()].some(
        (card) => card.startsWith("OP14-") || card.startsWith("OP18-"),
      ),
    ).toBe(true);
  });

  it("is read by a version-4 model exactly as the version-4 decision", () => {
    const game = sunnyPosition();
    game.play({ type: "activate-main", sourceCardNumber: "ST31-005" });
    game.play({ optionId: "p1-leader" });
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const stage = zoneOf("my-stage");
    const v4 = {
      ...decision,
      global: decision.global.slice(0, V4_GLOBAL_NUMBERS),
      cards: decision.cards.map((row) =>
        row
          .slice(0, 2 + V4_CARD_NUMBERS)
          .map((v, i) => (row[1] === stage && (i === 5 || i === 11) ? 0 : v)),
      ),
    };
    expect(v4.cards.some((row) => row[1] === stage)).toBe(true);
    const model = tinyModel(
      ZONES.length,
      V4_GLOBAL_NUMBERS,
      OPTION_NUMBERS,
      V4_CARD_NUMBERS,
    );
    expect(model.score(decision).probs).toEqual(model.score(v4).probs);
    const v5 = tinyModel();
    const unrested = {
      ...decision,
      cards: decision.cards.map((row) =>
        row[1] === stage ? row.map((v, i) => (i === 5 ? 0 : v)) : row,
      ),
    };
    expect(v5.score(decision).probs).not.toEqual(v5.score(unrested).probs);
  });
});

function lifeTopPosition(life: ReturnType<typeof instance>[]) {
  return scenario()
    .decks(
      "(Red) Monkey.D.Luffy - Starter Deck 31",
      "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
    )
    .seed("scorer-compact-life-top")
    .atTurn(7, { active: "p1" })
    .withBoard("p1", [
      character("luffy", "ST31-004", { playedTurn: 7 }),
      character("brook", "ST31-003", { playedTurn: 1 }),
    ])
    .withStage("p1", { instanceId: "sunny", cardNumber: "ST31-005" })
    .withDon("p1", { rested: 7 })
    .withLife("p1", [
      instance("my-top", "ST31-002", { faceUp: true }),
      instance("my-next", "ST31-003"),
    ])
    .withLife("p2", life)
    .build();
}

function lifeUpTokens(
  observation: ReturnType<typeof observe>,
  zone: "my-life-up" | "op-life-up",
): [string | undefined, number, number][] {
  return compactDecision(observation, observation.legalActions, ROWS)
    .cards.filter((row) => row[1] === zoneOf(zone))
    .map((row) => [
      CARDS[row[0]!],
      row[2 + 8]!,
      row[2 + CARD_LIFE_TOP_COLUMN]!,
    ]);
}

describe("compact scorer encoding, version 6", () => {
  it("flags the face-up card on top of each side's Life, seen from either seat", () => {
    const game = lifeTopPosition([
      instance("their-top", "OP18-109", { faceUp: true }),
      instance("their-next", "OP18-103"),
      instance("their-third", "OP18-101", { faceUp: true }),
    ]);
    const mine = observe(game.state, "p1");
    expect(lifeUpTokens(mine, "my-life-up")).toEqual([["ST31-002", 1, 1]]);
    expect(lifeUpTokens(mine, "op-life-up")).toEqual([
      ["OP18-109", 1, 1],
      ["OP18-101", 1, 0],
    ]);
    const theirs = observe(game.state, "p2");
    expect(lifeUpTokens(theirs, "op-life-up")).toEqual([["ST31-002", 1, 1]]);
    expect(lifeUpTokens(theirs, "my-life-up")).toEqual([
      ["OP18-109", 1, 1],
      ["OP18-101", 1, 0],
    ]);
  });

  it("flags nothing when the face-up card is below a face-down top card", () => {
    const game = lifeTopPosition([
      instance("their-top", "OP18-103"),
      instance("their-next", "OP18-109", { faceUp: true }),
    ]);
    const observation = observe(game.state, "p1");
    expect(observation.opponent.life[0]?.faceUp).toBe(false);
    expect(lifeUpTokens(observation, "op-life-up")).toEqual([
      ["OP18-109", 1, 0],
    ]);
  });

  it("flags the shared token when the top card's number is face up lower down too", () => {
    const game = lifeTopPosition([
      instance("their-top", "OP18-109", { faceUp: true }),
      instance("their-next", "OP18-103"),
      instance("their-third", "OP18-109", { faceUp: true }),
    ]);
    expect(lifeUpTokens(observe(game.state, "p1"), "op-life-up")).toEqual([
      ["OP18-109", 2, 1],
    ]);
  });

  it("writes the flag nowhere but a life-up token", () => {
    const game = lifeTopPosition([
      instance("their-top", "OP18-109", { faceUp: true }),
    ]);
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    for (const row of decision.cards) {
      expect(row).toHaveLength(2 + CARD_NUMBERS);
      if (row[1] !== zoneOf("my-life-up") && row[1] !== zoneOf("op-life-up"))
        expect(row[2 + CARD_LIFE_TOP_COLUMN]).toBe(0);
    }
  });

  it("is read by a version-5 model exactly as the version-5 decision", () => {
    const game = lifeTopPosition([
      instance("their-top", "OP18-109", { faceUp: true }),
      instance("their-next", "OP18-103"),
      instance("their-third", "OP18-109", { faceUp: true }),
    ]);
    game.play({ type: "activate-main", sourceCardNumber: "ST31-005" });
    game.play({ optionId: "p1-leader" });
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const v5 = {
      ...decision,
      cards: decision.cards.map((row) => row.slice(0, 2 + V5_CARD_NUMBERS)),
    };
    const stage = v5.cards.find((row) => row[1] === zoneOf("my-stage"));
    expect(stage?.[2 + 3]).toBe(1);
    expect(
      decision.cards.filter((row) => row[2 + CARD_LIFE_TOP_COLUMN] === 1),
    ).toHaveLength(2);
    const model = tinyModel(
      ZONES.length,
      GLOBAL_NUMBERS,
      OPTION_NUMBERS,
      V5_CARD_NUMBERS,
    );
    expect(model.score(decision)).toEqual(model.score(v5));
    const unrested = {
      ...v5,
      cards: v5.cards.map((row) =>
        row[1] === zoneOf("my-stage")
          ? row.map((v, i) => (i === 2 + 3 ? 0 : v))
          : row,
      ),
    };
    expect(model.score(v5).probs).not.toEqual(model.score(unrested).probs);
    const v6 = tinyModel();
    const unflagged = {
      ...decision,
      cards: decision.cards.map((row) =>
        row.map((v, i) => (i === 2 + CARD_LIFE_TOP_COLUMN ? 0 : v)),
      ),
    };
    expect(v6.score(decision).probs).not.toEqual(v6.score(unflagged).probs);
  });
});

describe("compact scorer encoding, version 8", () => {
  const LUFFY = "(Green/Blue) Monkey.D.Luffy - Official Feature Deck";
  const ZORO = "(Green) Roronoa Zoro - Starter Deck 32";
  function lockedPosition() {
    const game = scenario()
      .decks(LUFFY, ZORO)
      .seed("compact-v8-board-fields")
      .atTurn(5, { active: "p1" })
      .bareTable()
      .withHand("p1", [])
      .withBoard("p1", [character("mr3", "OP16-056")])
      .withDeckTop("p1", [
        instance("draw-1", "OP16-042"),
        instance("draw-2", "OP16-042"),
      ])
      .withBoard("p2", [character("luffy", "ST31-004")])
      .withDon("p1", { rested: 3 })
      .build();
    game.play({ type: "activate-main", cardNumber: "OP16-056" });
    game.play({ type: "resolve-effect", optionId: "luffy" });
    return game;
  }
  const boardRow = (decision: CompactDecision, zone: (typeof ZONES)[number]) =>
    decision.cards.find((row) => row[1] === zoneOf(zone));

  it("keeps an attack lock on a Character that is not summoning sick", () => {
    const observation = observe(lockedPosition().state, "p2");
    expect(observation.self.board[0]?.summoningSick).toBeUndefined();
    expect(observation.self.board[0]?.cannotAttackUntilTurn).toBe(6);
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    expect(boardRow(decision, "my-board")?.[2 + 5]).toBe(1);
  });

  it("keeps a negation on a Character that is not summoning sick", () => {
    const game = scenario()
      .decks("(Red) Monkey.D.Luffy - Starter Deck 31", ZORO)
      .seed("compact-v8-negated")
      .atTurn(5, { active: "p1" })
      .bareTable()
      .withBoard("p2", [character("jinbe", "ST31-002")])
      .withNegated("jinbe")
      .build();
    const observation = observe(game.state, "p1");
    expect(observation.opponent.board[0]).toMatchObject({ negated: true });
    expect(observation.opponent.board[0]?.summoningSick).toBeUndefined();
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    expect(boardRow(decision, "op-board")?.[2 + 6]).toBe(1);
  });

  it("writes every token's printed cost, power, Counter and category", () => {
    const game = scenario()
      .decks("(Red) Monkey.D.Luffy - Starter Deck 31", ZORO)
      .seed("compact-v8-printed")
      .atTurn(5, { active: "p1" })
      .build();
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const number = new Map([...ROWS].map(([n, r]) => [r, n]));
    for (const row of decision.cards) {
      const facts = cardFacts(number.get(row[0]!)!);
      expect(
        row.slice(2 + CARD_PRINTED_COLUMN, 2 + CARD_PRINTED_COLUMN + 7),
      ).toEqual([
        facts.cost,
        facts.power / 1000,
        facts.counter / 1000,
        ...["leader", "character", "event", "stage"].map((c) =>
          facts.category === c ? 1 : 0,
        ),
      ]);
    }
    const hand = decision.cards.filter((row) => row[1] === zoneOf("my-hand"));
    expect(hand.some((row) => row[2 + CARD_PRINTED_COLUMN + 1]! > 0)).toBe(
      true,
    );
  });

  it("splits a per-card mode into its action and a pointer at the card", () => {
    expect(modeParts("ko:p2-card-45")).toEqual({
      action: "ko",
      instanceId: "p2-card-45",
    });
    expect(modeParts("draw")).toEqual({ action: "draw" });
    const { observation, offered } = battlePosition();
    const source = offered.find((a) => a.type === "resolve-effect");
    const base = { ...offered[0]!, type: "resolve-effect" } as LegalAction;
    const mode = (id: string) =>
      ({
        ...base,
        ...source,
        sourceCardNumber: "OP16-056",
        option: { kind: "mode", mode: id },
      }) as LegalAction;
    const decision = compactDecision(
      observation,
      [mode("ko:defender"), mode("ko:other"), mode("draw")],
      ROWS,
    );
    const [first, second, third] = decision.options;
    expect(first![1]).toBe(KIND_MODE);
    expect(first![2]).toBe(
      decision.cards.findIndex((row) => row[1] === zoneOf("op-board")),
    );
    expect(second![2]).toBeGreaterThanOrEqual(0);
    expect(third![2]).toBe(-1);
    const bits = (row: number[]) =>
      row.slice(5 + OPTION_MODE_COLUMN, 5 + OPTION_MODE_COLUMN + 8);
    expect(bits(first!)).toEqual(bits(second!));
    expect(bits(first!)).not.toEqual(bits(third!));
  });

  it("names a face-down pick rather than writing it as other", () => {
    const { observation, offered } = battlePosition();
    const base = { ...offered[0]!, type: "resolve-effect" } as LegalAction;
    const pick = {
      ...base,
      sourceCardNumber: "OP16-056",
      option: {
        kind: "face-down",
        owner: "opponent",
        zone: "hand",
        position: 0,
        of: 3,
      },
    } as LegalAction;
    const decision = compactDecision(observation, [pick], ROWS);
    expect(decision.options[0]![1]).toBe(KIND_FACE_DOWN);
    expect(decision.options[0]![5 + 21]).toBe(-1);
  });

  it("is read by a version-6 model exactly as the version-6 decision", () => {
    const observation = observe(lockedPosition().state, "p2");
    const base = {
      ...observation.legalActions[0]!,
      type: "resolve-effect",
    } as LegalAction;
    const offered = [
      ...observation.legalActions,
      {
        ...base,
        sourceCardNumber: "OP16-056",
        option: { kind: "mode", mode: "ko:luffy" },
      },
      {
        ...base,
        sourceCardNumber: "OP16-056",
        option: {
          kind: "face-down",
          owner: "opponent",
          zone: "hand",
          position: 0,
          of: 3,
        },
      },
    ] as LegalAction[];
    const decision = compactDecision(observation, offered, ROWS);
    const v6: CompactDecision = {
      ...decision,
      cards: decision.cards.map((row) =>
        row
          .slice(0, 2 + V6_CARD_NUMBERS)
          .map((v, i) =>
            (row[1] === zoneOf("my-board") || row[1] === zoneOf("op-board")) &&
            row[2 + SICK_COLUMN] === 0 &&
            BOARD_FIELD_COLUMNS.includes(i - 2)
              ? 0
              : v,
          ),
      ),
      options: decision.options.map((row) => {
        const old = row.slice(0, 5 + V4_OPTION_NUMBERS);
        if (row[1] === KIND_MODE) old[2] = -1;
        if (row[1] === KIND_FACE_DOWN) {
          old[1] = KIND_OTHER;
          old[5 + 21] = 0;
          old[5 + 23] = 0;
        }
        return old;
      }),
    };
    expect(boardRow(decision, "my-board")?.[2 + 5]).toBe(1);
    expect(boardRow(v6, "my-board")?.[2 + 5]).toBe(0);
    const model = tinyModel(
      ZONES.length,
      GLOBAL_NUMBERS,
      V4_OPTION_NUMBERS,
      V6_CARD_NUMBERS,
    );
    expect(model.score(decision)).toEqual(model.score(v6));
    const v8 = tinyModel();
    const unlocked = {
      ...decision,
      cards: decision.cards.map((row) =>
        row[1] === zoneOf("my-board")
          ? row.map((v, i) => (i === 2 + 5 ? 0 : v))
          : row,
      ),
    };
    expect(v8.score(decision).probs).not.toEqual(v8.score(unlocked).probs);
  });
});

describe("compact scorer model", () => {
  const model = tinyModel();
  const { observation, offered } = battlePosition();
  const decision = compactDecision(observation, offered, ROWS);

  it("gives a probability to each offered option, summing to one", () => {
    const { probs, value } = model.score(decision);
    expect(probs).toHaveLength(offered.length);
    expect(probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(Math.abs(value)).toBeLessThanOrEqual(1);
  });

  it("scores a batch as it scores each decision alone", async () => {
    const other = compactDecision(observation, offered.slice(0, 2), ROWS);
    const batch = await model.scoreMany([decision, other, decision], (stage) =>
      runStageReference(model, stage),
    );
    for (const [k, one] of [decision, other, decision].entries()) {
      const alone = model.score(one);
      expect(batch[k]!.value).toBeCloseTo(alone.value, 6);
      batch[k]!.probs.forEach((p, i) => {
        expect(p).toBeCloseTo(alone.probs[i]!, 6);
      });
    }
  });

  it("is unchanged by the order of the options and of the cards", () => {
    const { probs } = model.score(decision);
    const reversed: CompactDecision = {
      ...decision,
      options: [...decision.options].reverse(),
    };
    const back = [...probs].reverse();
    model.score(reversed).probs.forEach((p, k) => {
      expect(p).toBeCloseTo(back[k]!, 6);
    });
    const C = decision.cards.length;
    const moved = (ptr: number) => (ptr < 0 ? ptr : C - 1 - ptr);
    const shuffled: CompactDecision = {
      ...decision,
      cards: [...decision.cards].reverse(),
      options: decision.options.map((row) => [
        row[0]!,
        row[1]!,
        moved(row[2]!),
        moved(row[3]!),
        ...row.slice(4),
      ]),
    };
    model.score(shuffled).probs.forEach((p, k) => {
      expect(p).toBeCloseTo(probs[k]!, 6);
    });
  });

  it("rounds its inputs to float16, as the training corpus stored them", () => {
    expect(roundHalf(0.1)).toBe(0.0999755859375);
    expect(roundHalf(3.8)).toBe(3.80078125);
    expect(roundHalf(2139)).toBe(2140);
    expect(roundHalf(-0.5)).toBe(-0.5);
    expect(roundHalf(0)).toBe(0);
  });
});

describe("compact scorer seat", () => {
  it("finishes a real game on both seats with only legal actions", async () => {
    const agent = new CompactScorerAgent(tinyModel());
    let state = createGame({
      gameId: "scorer-compact-seat",
      p1: resolveDeck("(Red) Monkey.D.Luffy - Starter Deck 31"),
      p2: resolveDeck("(Green) Roronoa Zoro - Starter Deck 32"),
      seed: "scorer-compact-seat",
      startingPlayer: "p1",
    });
    let actions = 0;
    while (state.phase !== "finished" && actions < 1500) {
      const view = observe(state, state.activePlayer);
      const chosen = await agent.chooseAction(view);
      expect(view.legalActions).toContain(chosen);
      state = submit(state, chosen);
      actions += 1;
    }
    expect(state.phase).toBe("finished");
  });
});

function halfBits(x: number): number {
  if (x === 0) return 0;
  const sign = x < 0 ? 0x8000 : 0;
  const v = Math.abs(x);
  const exponent = Math.floor(Math.log2(v));
  if (exponent < -14) return sign | Math.round(v / 2 ** -24);
  return (
    sign | ((exponent + 15) << 10) | Math.round((v / 2 ** exponent - 1) * 1024)
  );
}

function packed(tensors: Map<string, Tensor>) {
  const entries: Record<string, { offset: number; shape: number[] }> = {};
  let offset = 0;
  for (const [name, { data, shape }] of tensors) {
    entries[name] = { offset, shape };
    offset += data.length;
  }
  const halves = new Uint16Array(offset);
  for (const [name, { data }] of tensors)
    data.forEach((x, i) => {
      halves[entries[name]!.offset + i] = halfBits(x);
    });
  const bytes = new Uint8Array(halves.buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { tensors: entries, data: btoa(binary) };
}

const MON = { leader: "OP09-061", cards: { "OP09-069": 4, "OP09-072": 4 } };

describe("compact scorer deck adapter", () => {
  const pack: CompactPack = {
    kind: "compact",
    version: 1,
    compactVersion: 2,
    source: "base",
    config: TINY_CONFIG,
    cards: CARDS,
    ...packed(tinyTensors()),
  };
  const a = new Float32Array(8).map((_, i) => (i - 3) / 8);
  const b = new Float32Array(24).map((_, j) => ((j % 5) - 2) / 4);
  const adapter = (over: Partial<CompactAdapter> = {}): CompactAdapter => ({
    kind: "compact-adapter",
    version: 1,
    deck: { id: "mon", ...MON },
    base: "base",
    source: "lora-mon",
    rank: 1,
    ...packed(
      new Map([
        ["blocks.0.qkv.a", { data: a, shape: [8, 1] }],
        ["blocks.0.qkv.b", { data: b, shape: [1, 24] }],
      ]),
    ),
    ...over,
  });
  const { observation, offered } = battlePosition();
  const decision = compactDecision(observation, offered, ROWS);

  it("plays as the base with its layer's weight plus a @ b", () => {
    const merged = tinyTensors();
    const w = merged.get("blocks.0.qkv.w")!;
    const data = new Float32Array(w.data);
    for (let i = 0; i < 8; i += 1)
      for (let j = 0; j < 24; j += 1) data[i * 24 + j]! += a[i]! * b[j]!;
    merged.set("blocks.0.qkv.w", { data, shape: w.shape });
    const expected = new CompactModel(TINY_CONFIG, merged, CARDS).score(
      decision,
    );
    const adapted = loadCompact(pack, adapter()).score(decision);
    const base = loadCompact(pack).score(decision);
    adapted.probs.forEach((p, k) => {
      expect(p).toBeCloseTo(expected.probs[k]!, 6);
    });
    expect(adapted.value).toBeCloseTo(expected.value, 6);
    expect(adapted.probs).not.toEqual(base.probs);
  });

  it("plays its own card rows in place of the base's, only where it is applied", () => {
    const row = new Float32Array(8).map((_, j) => (j - 4) / 16);
    const at = CARDS.indexOf("ST31-003");
    const merged = tinyTensors();
    const w = merged.get("blocks.0.qkv.w")!;
    const data = new Float32Array(w.data);
    for (let i = 0; i < 8; i += 1)
      for (let j = 0; j < 24; j += 1) data[i * 24 + j]! += a[i]! * b[j]!;
    merged.set("blocks.0.qkv.w", { data, shape: w.shape });
    const table = merged.get("card.weight")!;
    const rows = new Float32Array(table.data);
    rows.set(row, at * 8);
    merged.set("card.weight", { data: rows, shape: table.shape });
    const expected = new CompactModel(TINY_CONFIG, merged, CARDS).score(
      decision,
    );
    const withRows: CompactAdapter = adapter({
      cardRows: ["ST31-003"],
      ...packed(
        new Map([
          ["blocks.0.qkv.a", { data: a, shape: [8, 1] }],
          ["blocks.0.qkv.b", { data: b, shape: [1, 24] }],
          ["card.rows", { data: row, shape: [1, 8] }],
        ]),
      ),
    });
    const adapted = loadCompact(pack, withRows).score(decision);
    adapted.probs.forEach((p, k) => {
      expect(p).toBeCloseTo(expected.probs[k]!, 6);
    });
    expect(adapted.value).toBeCloseTo(expected.value, 6);
    expect(adapted.probs).not.toEqual(
      loadCompact(pack, adapter()).score(decision).probs,
    );
    expect(loadCompact(pack).score(decision)).toEqual(
      new CompactModel(TINY_CONFIG, tinyTensors(), CARDS).score(decision),
    );
  });

  it("applies Leader AdaLN-Zero identically at zero init and invariantly under card permutation", async () => {
    const baseTensors = tinyTensors();
    const zeroAdaln = new Map(baseTensors);
    const d = TINY_CONFIG.d;
    zeroAdaln.set("blocks.0.adaln.w", {
      data: new Float32Array(d * 4 * d),
      shape: [d, 4 * d],
    });
    zeroAdaln.set("blocks.0.adaln.b", {
      data: new Float32Array(4 * d),
      shape: [4 * d],
    });
    const baseModel = new CompactModel(TINY_CONFIG, baseTensors, CARDS);
    const zeroModel = new CompactModel(
      { ...TINY_CONFIG, leaderAdaln: true },
      zeroAdaln,
      CARDS,
    );
    const baseScore = baseModel.score(decision);
    const zeroScore = zeroModel.score(decision);
    zeroScore.probs.forEach((p, k) => {
      expect(p).toBeCloseTo(baseScore.probs[k]!, 6);
    });
    expect(zeroScore.value).toBeCloseTo(baseScore.value, 6);

    const activeTensors = new Map(baseTensors);
    const w = new Float32Array(d * 4 * d);
    for (let i = 0; i < w.length; i += 1) w[i] = ((i % 7) - 3) / 32;
    const b = new Float32Array(4 * d);
    for (let i = 0; i < b.length; i += 1) b[i] = ((i % 5) - 2) / 16;
    activeTensors.set("blocks.0.adaln.w", { data: w, shape: [d, 4 * d] });
    activeTensors.set("blocks.0.adaln.b", { data: b, shape: [4 * d] });
    const activeModel = new CompactModel(
      { ...TINY_CONFIG, leaderAdaln: true },
      activeTensors,
      CARDS,
    );
    const activeScore = activeModel.score(decision);
    expect(activeScore.value).not.toBeCloseTo(baseScore.value, 4);

    const C = decision.cards.length;
    const moved = (ptr: number) => (ptr < 0 ? ptr : C - 1 - ptr);
    const shuffled: CompactDecision = {
      ...decision,
      cards: [...decision.cards].reverse(),
      options: decision.options.map((row) => [
        row[0]!,
        row[1]!,
        moved(row[2]!),
        moved(row[3]!),
        ...row.slice(4),
      ]),
    };
    const shuffledScore = activeModel.score(shuffled);
    shuffledScore.probs.forEach((p, k) => {
      expect(p).toBeCloseTo(activeScore.probs[k]!, 6);
    });
    expect(shuffledScore.value).toBeCloseTo(activeScore.value, 6);

    const otherLeader: CompactDecision = {
      ...decision,
      cards: decision.cards.map((row) =>
        row[1] === 0 ? [(row[0]! + 5) % CARDS.length, ...row.slice(1)] : row,
      ),
    };
    const batched = await activeModel.scoreMany(
      [decision, otherLeader],
      (stage) => runStageReference(activeModel, stage),
    );
    expect(batched[0]!.value).toBeCloseTo(activeScore.value, 6);
    expect(batched[1]!.value).toBeCloseTo(
      activeModel.score(otherLeader).value,
      6,
    );
  });

  it("applies Matchup AdaLN-Zero preserving Leader AdaLN-Zero when opponent columns are zero", async () => {
    const baseTensors = tinyTensors();
    const d = TINY_CONFIG.d;
    const srcW = new Float32Array(d * 4 * d);
    for (let i = 0; i < srcW.length; i += 1) srcW[i] = ((i % 7) - 3) / 32;
    const srcB = new Float32Array(4 * d);
    for (let i = 0; i < srcB.length; i += 1) srcB[i] = ((i % 5) - 2) / 16;

    const leaderTensors = new Map(baseTensors);
    leaderTensors.set("blocks.0.adaln.w", { data: srcW, shape: [d, 4 * d] });
    leaderTensors.set("blocks.0.adaln.b", { data: srcB, shape: [4 * d] });
    const leaderModel = new CompactModel(
      { ...TINY_CONFIG, leaderAdaln: true },
      leaderTensors,
      CARDS,
    );

    const paddedW = new Float32Array(2 * d * 4 * d);
    paddedW.set(srcW, 0);
    const paddedTensors = new Map(baseTensors);
    paddedTensors.set("blocks.0.adaln.w", {
      data: paddedW,
      shape: [2 * d, 4 * d],
    });
    paddedTensors.set("blocks.0.adaln.b", { data: srcB, shape: [4 * d] });
    const paddedModel = new CompactModel(
      { ...TINY_CONFIG, leaderAdaln: true, oppLeaderAdaln: true },
      paddedTensors,
      CARDS,
    );
    const autoDetectedModel = new CompactModel(
      { ...TINY_CONFIG },
      paddedTensors,
      CARDS,
    );

    const leaderScore = leaderModel.score(decision);
    const paddedScore = paddedModel.score(decision);
    expect(paddedScore.probs).toEqual(leaderScore.probs);
    expect(paddedScore.value).toBe(leaderScore.value);
    expect(autoDetectedModel.score(decision)).toEqual(leaderScore);

    const activeW = new Float32Array(paddedW);
    for (let i = d * 4 * d; i < activeW.length; i += 1)
      activeW[i] = ((i % 9) - 4) / 32;
    const activeTensors = new Map(baseTensors);
    activeTensors.set("blocks.0.adaln.w", {
      data: activeW,
      shape: [2 * d, 4 * d],
    });
    activeTensors.set("blocks.0.adaln.b", { data: srcB, shape: [4 * d] });
    const activeModel = new CompactModel(
      { ...TINY_CONFIG, leaderAdaln: true, oppLeaderAdaln: true },
      activeTensors,
      CARDS,
    );

    const activeScore = activeModel.score(decision);
    expect(activeScore.probs).not.toEqual(leaderScore.probs);

    const C = decision.cards.length;
    const moved = (ptr: number) => (ptr < 0 ? ptr : C - 1 - ptr);
    const shuffled: CompactDecision = {
      ...decision,
      cards: [...decision.cards].reverse(),
      options: decision.options.map((row) => [
        row[0]!,
        row[1]!,
        moved(row[2]!),
        moved(row[3]!),
        ...row.slice(4),
      ]),
    };
    const shuffledScore = activeModel.score(shuffled);
    shuffledScore.probs.forEach((p, k) => {
      expect(p).toBeCloseTo(activeScore.probs[k]!, 6);
    });
    expect(shuffledScore.value).toBeCloseTo(activeScore.value, 6);

    const otherOppLeader: CompactDecision = {
      ...decision,
      cards: decision.cards.map((row) =>
        row[1] === 4 ? [(row[0]! + 7) % CARDS.length, ...row.slice(1)] : row,
      ),
    };
    expect(decision.cards.some((row) => row[1] === 4)).toBe(true);
    const otherOppScore = activeModel.score(otherOppLeader);
    expect(otherOppScore.probs).not.toEqual(activeScore.probs);

    const batched = await activeModel.scoreMany(
      [decision, otherOppLeader],
      (stage) => runStageReference(activeModel, stage),
    );
    expect(batched[0]!.value).toBeCloseTo(activeScore.value, 6);
    expect(batched[1]!.value).toBeCloseTo(otherOppScore.value, 6);
  });

  it("refuses a base pack it was not trained over", () => {
    expect(() => loadCompact(pack, adapter({ base: "other" }))).toThrow(
      "ADAPTER_BASE_MISMATCH",
    );
  });

  it("is chosen for any seat with its Leader, the closest list first", () => {
    const mon = adapter().deck;
    const list = (shared: number) => ({
      leader: mon.leader,
      cards: {
        "OP09-069": Math.min(4, shared),
        "OP09-072": Math.max(0, shared - 4),
        "ST26-003": 50 - shared,
      },
    });
    const wide: CompactAdapter = adapter({
      deck: {
        id: "mon",
        leader: mon.leader,
        cards: { "OP09-069": 4, "OP09-072": 46 },
      },
    });
    expect(adapterFor([wide], list(50))).toBe(wide);
    expect(adapterFor([wide], list(0))).toBe(wide);
    expect(
      adapterFor([wide], { ...list(50), leader: "ST21-001" }),
    ).toBeUndefined();
    const narrower = adapter({
      deck: {
        id: "mon-old",
        leader: mon.leader,
        cards: { "OP09-069": 4, "OP09-072": 40, "OP09-076": 6 },
      },
    });
    expect(adapterFor([narrower, wide], list(50))).toBe(wide);
  });

  it("scoped to its list, is chosen only for a seat playing exactly that list", () => {
    const mon = adapter().deck;
    const own = { "OP09-069": 4, "OP09-072": 46 };
    const scoped: CompactAdapter = adapter({
      deck: { id: "mon", leader: mon.leader, cards: own },
      scope: "list",
    });
    expect(adapterFor([scoped], { leader: mon.leader, cards: own })).toBe(
      scoped,
    );
    expect(
      adapterFor([scoped], {
        leader: mon.leader,
        cards: { "OP09-069": 4, "OP09-072": 45, "ST26-003": 1 },
      }),
    ).toBeUndefined();
    expect(
      adapterFor([scoped], {
        leader: mon.leader,
        cards: { ...own, "ST26-003": 1 },
      }),
    ).toBeUndefined();
    const wide = adapter({
      deck: { id: "mon-wide", leader: mon.leader, cards: { "OP09-069": 4 } },
    });
    expect(
      adapterFor([scoped, wide], {
        leader: mon.leader,
        cards: { "OP09-069": 4, "ST26-003": 46 },
      }),
    ).toBe(wide);
    expect(adapterFor([scoped, wide], { leader: mon.leader, cards: own })).toBe(
      scoped,
    );
  });

  it("distinguishes activating an untargeted [Trigger] from adding the Life card to hand", () => {
    const game = scenario()
      .decks(
        "(Red) Monkey.D.Luffy - Starter Deck 31",
        "(Green) Roronoa Zoro - Starter Deck 32",
      )
      .seed("compact-trigger-kind")
      .atTurn(3, { active: "p1" })
      .withLife("p2", [instance("p2-life-trig", "OP06-116")])
      .withHand("p2", [])
      .build();
    game.play({
      type: "attack",
      attackerInstanceId: "p1-leader",
      targetInstanceId: "p2-leader",
    });
    if (game.state.phase === "block") game.play({ type: "pass" });
    if (game.state.phase === "counter") game.play({ type: "pass" });
    const observation = observe(game.state, "p2");
    const offered = observation.legalActions;
    const activateIdx = offered.findIndex(
      (a) => a.type === "resolve-trigger" && a.optionId === "activate",
    );
    const skipIdx = offered.findIndex(
      (a) => a.type === "resolve-trigger" && a.optionId === "skip",
    );
    expect(activateIdx).toBeGreaterThanOrEqual(0);
    expect(skipIdx).toBeGreaterThanOrEqual(0);

    const decision = compactDecision(observation, offered, ROWS);
    expect(decision.options[activateIdx]).not.toEqual(
      decision.options[skipIdx],
    );
    expect(decision.options[activateIdx]![5 + OPTION_TRIGGER_COLUMN]).toBe(1);
    expect(decision.options[skipIdx]![5 + OPTION_TRIGGER_COLUMN]).toBe(-1);
  });
});

describe("compact scorer encoding, version 9", () => {
  it("marks [On K.O.] cards in CARD_ON_KO_COLUMN and encodes nonlinear low-deck cliff globals", () => {
    const game = scenario()
      .decks(
        "(Blue) Rocks.D.Xebec - Official Feature Deck",
        "(Blue/Black) Mr.0(Crocodile) - Starter Deck 38",
      )
      .seed("compact-v9-features")
      .atTurn(11, { active: "p1" })
      .bareTable()
      .withDeckTop("p1", [
        instance("d1", "OP17-045"),
        instance("d2", "OP17-045"),
        instance("d3", "OP17-045"),
      ])
      .withDeckTop("p2", [])
      .withBoard("p1", [character("my-shiki", "OP17-048", { playedTurn: 9 })])
      .withBoard("p2", [
        character("op-imu", "OP18-119", { playedTurn: 9 }),
        character("op-croc", "OP14-120", { playedTurn: 9 }),
        character("op-sakazuki", "OP16-065", { playedTurn: 9 }),
      ])
      .build();
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const boardFlag = (zone: "my-board" | "op-board", cardNumber: string) =>
      decision.cards.find(
        (row) => row[1] === zoneOf(zone) && row[0] === ROWS.get(cardNumber),
      )?.[2 + CARD_ON_KO_COLUMN];
    expect(boardFlag("op-board", "OP18-119")).toBe(1);
    expect(boardFlag("op-board", "OP14-120")).toBe(1);
    expect(boardFlag("op-board", "OP16-065")).toBe(0);
    expect(boardFlag("my-board", "OP17-048")).toBe(0);
    expect(decision.global[V8_GLOBAL_NUMBERS]).toBeCloseTo(1 / 3, 6);
    expect(decision.global[V8_GLOBAL_NUMBERS + 1]).toBe(1);
  });

  it("is read by a version-8 model identically to the sliced version-8 decision", () => {
    const game = scenario()
      .decks(
        "(Red) Monkey.D.Luffy - Starter Deck 31",
        "(Green) Roronoa Zoro - Starter Deck 32",
      )
      .seed("compact-v9-backcompat")
      .atTurn(5, { active: "p1" })
      .withBoard("p2", [character("op-imu", "OP18-119", { playedTurn: 3 })])
      .build();
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const v8Pack: CompactPack = {
      kind: "compact",
      version: 1,
      compactVersion: 8,
      source: "base",
      config: TINY_CONFIG,
      cards: CARDS,
      ...packed(
        tinyTensors(
          ZONES.length,
          V8_GLOBAL_NUMBERS,
          V8_OPTION_NUMBERS,
          V8_CARD_NUMBERS,
        ),
      ),
    };
    const model = loadCompact(v8Pack);
    const v8Decision = {
      global: decision.global.slice(0, V8_GLOBAL_NUMBERS),
      cards: decision.cards.map((row) => row.slice(0, 2 + V8_CARD_NUMBERS)),
      options: decision.options.map((row) =>
        row.slice(0, 5 + V8_OPTION_NUMBERS),
      ),
    };
    expect(model.score(decision)).toEqual(model.score(v8Decision));
  });

  it("reads version-10 modal, counter, and replacement decisions identically on a version-9 pack", () => {
    const game = scenario()
      .decks(
        "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release",
        "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
      )
      .seed("compact-v10-v9-backcompat")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withBoard("p1", [
        character("shamrock", "OP18-119", { playedTurn: 7 }),
        character("cerb", "OP18-085", { playedTurn: 9 }),
      ])
      .build();
    game.play({ type: "activate-main", optionId: "mechanic-main:cerb" });
    const observation = observe(game.state, "p1");
    const decision = compactDecision(
      observation,
      observation.legalActions,
      ROWS,
    );
    const v9Pack: CompactPack = {
      kind: "compact",
      version: 1,
      compactVersion: 9,
      source: "base",
      config: { ...TINY_CONFIG, playPayoff: true },
      cards: CARDS,
      ...packed(
        tinyTensors(
          ZONES.length,
          V9_GLOBAL_NUMBERS,
          V9_OPTION_NUMBERS,
          V9_CARD_NUMBERS,
        ),
      ),
    };
    const model = loadCompact(v9Pack);
    const v9Sliced = {
      global: decision.global.slice(0, V9_GLOBAL_NUMBERS),
      cards: decision.cards.map((row) => row.slice(0, 2 + V9_CARD_NUMBERS)),
      options: decision.options.map((row) => {
        const sliced = row.slice(0, 5 + V9_OPTION_NUMBERS);
        sliced[3] = -1;
        return sliced;
      }),
    };
    expect(model.score(decision)).toEqual(model.score(v9Sliced));
  });
});

describe("compact scorer encoding, experimental version 7", () => {
  it.runIf(Object.values(COMPACT_FEATURES).some(Boolean))(
    "is read by a v6 model exactly as the v6 decision",
    () => {
      const game = scenario()
        .decks(
          "(Red) Monkey.D.Luffy - Starter Deck 31",
          "(Green) Roronoa Zoro - Starter Deck 32",
        )
        .seed("compact-v7-backcompat")
        .atTurn(5, { active: "p1" })
        .withLife("p2", [
          instance("life-top", "ST32-004", { faceUp: true }),
          instance("life-third", "ST32-003", { faceUp: true }),
        ])
        .build();
      const observation = observe(game.state, "p1");
      const decision = compactDecision(
        observation,
        observation.legalActions,
        ROWS,
      );
      const model = tinyModel(28, 45, OPTION_NUMBERS, V6_CARD_NUMBERS);
      const v6 = {
        ...decision,
        global: decision.global.slice(0, 45),
        cards: decision.cards
          .filter((row) => row[1]! < 28)
          .map((row) => row.slice(0, 2 + V6_CARD_NUMBERS)),
      };
      expect(model.score(decision)).toEqual(model.score(v6));
    },
  );
});

describe("play-card live combo annotations", () => {
  const playActionFor = (
    obs: ReturnType<typeof observe>,
    instanceId: string,
  ) => {
    const found = obs.legalActions.find(
      (a) => a.type === "play-card" && a.cardInstanceId === instanceId,
    );
    if (!found || found.type !== "play-card") {
      throw new Error(`Missing play-card action for ${instanceId}`);
    }
    return found;
  };

  it("gates OP18-085 Cerberus grant payoff on Saint Shamrock being on board", () => {
    const build = (boardCard: string) =>
      scenario()
        .decks(
          "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release",
          "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
        )
        .seed(`play-payoff-cerb-${boardCard}`)
        .atTurn(9, { active: "p1" })
        .bareTable()
        .withBoard("p1", [character("ally", boardCard, { playedTurn: 7 })])
        .withHand("p1", [instance("cerb", "OP18-085")])
        .build();
    const live = build("OP18-119");
    const dead = build("OP18-088");
    const liveAct = playActionFor(observe(live.state, "p1"), "cerb");
    const deadAct = playActionFor(observe(dead.state, "p1"), "cerb");
    expect(liveAct.selectsNothing).toBeUndefined();
    expect(liveAct.payoff).toContain("keyword");
    expect(deadAct.selectsNothing).toBe(true);
    expect(deadAct.payoff).toBeUndefined();
  });

  it("gates ST21-003 Sanji Unblockable grant on a >=6000 Straw Hat target", () => {
    const build = (given: number) => {
      const g = scenario()
        .decks(
          "(Red) Monkey.D.Luffy - Starter Deck 31",
          "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
        )
        .seed(`play-payoff-sanji-${given}`)
        .atTurn(7, { active: "p1" })
        .bareTable()
        .withBoard("p1", [character("luffy4", "OP12-015", { playedTurn: 5 })])
        .withHand("p1", [instance("sanji2k", "ST21-003")])
        .build();
      if (given > 0) {
        const pool = [...g.state.players.p1.activeDon.splice(0, given)];
        g.state.players.p1.board[0]!.attachedDon = pool;
      }
      return g;
    };
    const deadAct = playActionFor(observe(build(0).state, "p1"), "sanji2k");
    const liveAct = playActionFor(observe(build(2).state, "p1"), "sanji2k");
    expect(deadAct.selectsNothing).toBe(true);
    expect(deadAct.grants).toBeUndefined();
    expect(liveAct.selectsNothing).toBeUndefined();
    expect(liveAct.grants?.keyword).toBe("Unblockable");
  });

  it("gates EB05-061 Nami play payoff on a <=2c Red Character in hand", () => {
    const build = (extra: string) =>
      scenario()
        .decks(
          "(Red) Monkey.D.Luffy - Starter Deck 31",
          "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
        )
        .seed(`play-payoff-nami-${extra}`)
        .atTurn(3, { active: "p1" })
        .bareTable()
        .withHand("p1", [
          instance("nami3", "EB05-061"),
          instance("extra", extra),
        ])
        .build();
    const liveAct = playActionFor(
      observe(build("ST01-011").state, "p1"),
      "nami3",
    );
    const deadAct = playActionFor(
      observe(build("ST31-004").state, "p1"),
      "nami3",
    );
    expect(liveAct.selectsNothing).toBeUndefined();
    expect(liveAct.payoff).toContain("play");
    expect(deadAct.selectsNothing).toBe(true);
    expect(deadAct.payoff).toBeUndefined();
  });

  it("gates OP12-015 Luffy payoff on 2 Events in hand", () => {
    const build = (handExtras: string[]) =>
      scenario()
        .decks(
          "(Red) Monkey.D.Luffy - Starter Deck 31",
          "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
        )
        .seed(`play-payoff-luffy4-${handExtras.join("-")}`)
        .atTurn(5, { active: "p1" })
        .bareTable()
        .withHand("p1", [
          instance("luffy4", "OP12-015"),
          ...handExtras.map((c, i) => instance(`e${i}`, c)),
        ])
        .build();
    const liveAct = playActionFor(
      observe(build(["EB05-009", "OP13-021", "ST01-011"]).state, "p1"),
      "luffy4",
    );
    const deadAct = playActionFor(
      observe(build(["OP18-004", "ST01-011"]).state, "p1"),
      "luffy4",
    );
    expect(liveAct.selectsNothing).toBeUndefined();
    expect(liveAct.payoff).toContain("play");
    expect(deadAct.selectsNothing).toBe(true);
    expect(deadAct.payoff).toBeUndefined();
  });

  it("gates EB05-033 Robin ramp payoff on trailing opponent DON by 6", () => {
    const build = (myRested: number, oppRested: number) => {
      const g = scenario()
        .decks(
          "(Red/Purple) Monkey.D.Luffy - OP18 Ladder List",
          "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1",
        )
        .seed(`play-payoff-robin-${myRested}-${oppRested}`)
        .atTurn(5, { active: "p1" })
        .bareTable()
        .withHand("p1", [instance("robin", "EB05-033")])
        .build();
      for (const [pid, act, res] of [
        ["p1", 1, myRested],
        ["p2", 2, oppRested],
      ] as const) {
        const p = g.state.players[pid];
        const pool = [...p.donDeck, ...p.activeDon, ...p.restedDon];
        p.donDeck = pool;
        p.activeDon = p.donDeck.splice(0, act);
        p.restedDon = p.donDeck.splice(0, res);
      }
      return g;
    };
    const liveAct = playActionFor(observe(build(1, 6).state, "p1"), "robin");
    const deadAct = playActionFor(observe(build(5, 6).state, "p1"), "robin");
    expect(liveAct.selectsNothing).toBeUndefined();
    expect(liveAct.ramps).toEqual({ active: 0, rested: 4 });
    expect(deadAct.selectsNothing).toBe(true);
    expect(deadAct.ramps).toBeUndefined();
  });

  it("encodes play-card payoff and selectsNothing by default in compactDecision", () => {
    const build = (myRested: number, oppRested: number) => {
      const g = scenario()
        .decks(
          "(Red/Purple) Monkey.D.Luffy - OP18 Ladder List",
          "(Blue) Rocks.D.Xebec - TCG Match Making EB05 2026-11-12 #1",
        )
        .seed(`compact-default-play-payoff-${myRested}-${oppRested}`)
        .atTurn(5, { active: "p1" })
        .bareTable()
        .withHand("p1", [instance("robin", "EB05-033")])
        .build();
      for (const [pid, act, res] of [
        ["p1", 1, myRested],
        ["p2", 2, oppRested],
      ] as const) {
        const p = g.state.players[pid];
        const pool = [...p.donDeck, ...p.activeDon, ...p.restedDon];
        p.donDeck = pool;
        p.activeDon = p.donDeck.splice(0, act);
        p.restedDon = p.donDeck.splice(0, res);
      }
      return observe(g.state, "p1");
    };
    const rows = new Map<string, number>();
    const liveObs = build(1, 6);
    const deadObs = build(5, 6);
    const liveIdx = liveObs.legalActions.findIndex(
      (a) => a.type === "play-card" && a.cardInstanceId === "robin",
    );
    const deadIdx = deadObs.legalActions.findIndex(
      (a) => a.type === "play-card" && a.cardInstanceId === "robin",
    );
    const liveRow = compactDecision(liveObs, liveObs.legalActions, rows)
      .options[liveIdx]!;
    const deadRow = compactDecision(deadObs, deadObs.legalActions, rows)
      .options[deadIdx]!;
    expect(liveRow[0]).toBe(PLAY_CARD_TYPE);
    expect(liveRow[5 + 10]).toBe(4);
    expect(liveRow[5 + 15]).toBe(0);
    expect(deadRow[5 + 10]).toBe(0);
    expect(deadRow[5 + 15]).toBe(1);
  });

  it("masks play-card payoff columns for legacy packs without playPayoff", () => {
    const tensors = tinyTensors(
      ZONES.length,
      GLOBAL_NUMBERS,
      OPTION_NUMBERS,
      CARD_NUMBERS,
    );
    const legacy = new CompactModel(TINY_CONFIG, tensors, CARDS);
    const enabled = new CompactModel(
      { ...TINY_CONFIG, playPayoff: true },
      tensors,
      CARDS,
    );
    const baseOption = (type: number) => [
      type,
      0,
      -1,
      -1,
      -1,
      ...new Array<number>(OPTION_NUMBERS).fill(0),
    ];
    const playClean = baseOption(PLAY_CARD_TYPE);
    const playDirty = baseOption(PLAY_CARD_TYPE);
    for (const col of PLAY_PAYOFF_COLUMNS) playDirty[5 + col] = 1;
    const other = baseOption(0);
    const mk = (row: number[]): CompactDecision => ({
      global: new Array<number>(GLOBAL_NUMBERS).fill(0),
      cards: [],
      options: [row, other],
    });
    expect(legacy.score(mk(playDirty))).toEqual(legacy.score(mk(playClean)));
    expect(enabled.score(mk(playDirty)).probs).not.toEqual(
      enabled.score(mk(playClean)).probs,
    );
  });
});
