import { deckManifests } from "@one-piece-sim/decks";
import {
  getEngineBackend,
  syncCompactLeaderPriors,
} from "@one-piece-sim/engine-core";
import {
  GRANTABLE_KEYWORDS,
  PAYOFF_KINDS,
  RESTRICTION_TAGS,
  type CardZoneName,
  type GameObservation,
  type LegalAction,
} from "@one-piece-sim/protocol";
import { LEADER_PRIORS } from "./leader-priors.js";

// Browser AI worker has no global process; guard process.env read to avoid throwing on module load.
const requestedFeatures =
  (typeof process === "undefined"
    ? undefined
    : process.env.SYS1_COMPACT_FEATURES) ?? "";
const featureSelected = (name: string): boolean =>
  requestedFeatures === "all" || requestedFeatures.split(",").includes(name);
export const COMPACT_FEATURES = {
  nextDon: featureSelected("next-don"),
  lifeOrder: featureSelected("life-order"),
  replacements: featureSelected("replacements"),
  // Control flag only (zeroes v9 inputs for v8-widened checkpoints); never include in "all".
  v8Inputs: requestedFeatures.split(",").includes("v8-inputs"),
} as const;
export const COMPACT_VERSION = 10;

export const ZONES = [
  "my-leader",
  "my-hand",
  "my-board",
  "my-stage",
  "op-leader",
  "op-board",
  "op-stage",
  "my-trash",
  "op-trash",
  "my-life-up",
  "op-life-up",
  "my-deck-top",
  "op-deck-top",
  "op-played",
  "op-used",
  "op-hand-known",
  // Append-only after v1 zones: tokens here must follow v1 tokens so dropping them preserves v1 card pointer indices.
  "my-unseen",
  "op-unseen",
  "op-attacker",
  "my-ko",
  "my-removed",
  "op-activated",
  "op-don-target",
  "op-blocker",
  "my-played",
  "my-activated",
  "my-attacker",
  "my-don-returned",
  ...(COMPACT_FEATURES.lifeOrder
    ? (["my-life-order", "op-life-order"] as const)
    : []),
];

export const V1_ZONES = 16;
export const V2_ZONES = 24;

const KEYWORDS = [
  "Blocker",
  "Rush",
  "Rush: Character",
  "Banish",
  "Unblockable",
  "Double Attack",
];
const PHASES = ["mulligan", "main", "block", "counter", "trigger"];
export const TYPES = [
  "mulligan-decision",
  "play-card",
  "attach-don",
  "attack",
  "block",
  "counter",
  "activate-counter-event",
  "activate-main",
  "resolve-effect",
  "resolve-trigger",
  "pass",
];
export const KINDS = [
  "none",
  "skip",
  "confirm",
  "cost",
  "position",
  "resource",
  "don-return-count",
  "mode",
  "card",
  "don-return",
  "order",
  "other",
  "face-down",
];
export const V7_KINDS = 12;
export const KIND_CONFIRM = KINDS.indexOf("confirm");
export const KIND_POSITION = KINDS.indexOf("position");
export const KIND_MODE = KINDS.indexOf("mode");
export const KIND_CARD = KINDS.indexOf("card");
export const KIND_ORDER = KINDS.indexOf("order");
export const KIND_OTHER = KINDS.indexOf("other");
export const KIND_FACE_DOWN = KINDS.indexOf("face-down");
export const SEMANTIC_ZONES: readonly CardZoneName[] = [
  "hand",
  "board",
  "trash",
  "deck",
  "life",
  "stage",
  "leader",
  "revealed",
];

export const V4_CARD_NUMBERS = 14 + KEYWORDS.length;
export const CARD_CONDITIONAL_COLUMN = V4_CARD_NUMBERS;
export const CARD_COUNTER_COLUMN = CARD_CONDITIONAL_COLUMN + KEYWORDS.length;
export const V5_CARD_NUMBERS = CARD_COUNTER_COLUMN + 1;
export const CARD_LIFE_TOP_COLUMN = V5_CARD_NUMBERS;
export const V6_CARD_NUMBERS = V5_CARD_NUMBERS + 1;
export const CARD_PRINTED_COLUMN = V6_CARD_NUMBERS;
const CATEGORIES = ["leader", "character", "event", "stage"];
export const CARD_REST_LOCK_COLUMN =
  CARD_PRINTED_COLUMN + 3 + CATEGORIES.length;
export const CARD_REFRESH_LOCK_COLUMN = CARD_REST_LOCK_COLUMN + 1;
export const V8_CARD_NUMBERS = CARD_REFRESH_LOCK_COLUMN + 1;
export const CARD_ON_KO_COLUMN = V8_CARD_NUMBERS;
export const V9_CARD_NUMBERS = CARD_ON_KO_COLUMN + 1;
export const BOARD_FIELD_COLUMNS: readonly number[] = [5, 6, 7];
export const SICK_COLUMN = 4;

export const CARD_LIFE_ORDER_COLUMN = V9_CARD_NUMBERS;
export const CARD_NUMBERS =
  V9_CARD_NUMBERS + Number(COMPACT_FEATURES.lifeOrder);
export const STAGE_COLUMNS: readonly number[] = [3, 9];
export const OPTION_ROW_COLUMN = 22;
export const POOLED_ZONES: readonly number[] = [16, 17];
export const V3_OPTION_NUMBERS = 28;
export const OPTION_COST_COLUMN = V3_OPTION_NUMBERS;
export const OPTION_PAYOFF_COLUMN = OPTION_COST_COLUMN + 3;
export const PLAY_CARD_TYPE = TYPES.indexOf("play-card");
export const BLOCK_TYPE = TYPES.indexOf("block");
export const COUNTER_TYPE = TYPES.indexOf("counter");
export const COUNTER_EVENT_TYPE = TYPES.indexOf("activate-counter-event");
export const RESOLVE_EFFECT_TYPE = TYPES.indexOf("resolve-effect");
export const RESOLVE_TRIGGER_TYPE = TYPES.indexOf("resolve-trigger");
export const PLAY_PAYOFF_COLUMNS: readonly number[] = [
  10,
  11,
  12,
  13,
  15,
  OPTION_COST_COLUMN,
  OPTION_COST_COLUMN + 1,
  OPTION_COST_COLUMN + 2,
  ...PAYOFF_KINDS.map((_, i) => OPTION_PAYOFF_COLUMN + i),
];
export const V4_OPTION_NUMBERS = OPTION_PAYOFF_COLUMN + PAYOFF_KINDS.length;
export const OPTION_MODE_COLUMN = V4_OPTION_NUMBERS;
const MODE_BITS = 8;
export const V8_OPTION_NUMBERS = OPTION_MODE_COLUMN + MODE_BITS;
export const OPTION_TRIGGER_COLUMN = V8_OPTION_NUMBERS;
export const V9_OPTION_NUMBERS = OPTION_TRIGGER_COLUMN + 1;
export const OPTION_V10_PAYOFF_COLUMN = V9_OPTION_NUMBERS;
export const OPTION_V10_KEYWORD_COLUMN =
  OPTION_V10_PAYOFF_COLUMN + PAYOFF_KINDS.length;
export const OPTION_V10_ATTACK_ACTIVE_COLUMN =
  OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS.length;
export const OPTION_V10_DURATION_COLUMN = OPTION_V10_ATTACK_ACTIVE_COLUMN + 1;
export const OPTION_V10_POWER_COLUMN = OPTION_V10_DURATION_COLUMN + 3;
export const OPTION_V10_DON_COLUMN = OPTION_V10_POWER_COLUMN + 3;
export const OPTION_V10_COST_COLUMN = OPTION_V10_DON_COLUMN + 4;
export const OPTION_V10_DEST_ZONE_COLUMN = OPTION_V10_COST_COLUMN + 7;
export const OPTION_V10_DEST_META_COLUMN =
  OPTION_V10_DEST_ZONE_COLUMN + SEMANTIC_ZONES.length;
export const OPTION_V10_SOURCE_ZONE_COLUMN = OPTION_V10_DEST_META_COLUMN + 3;
export const OPTION_V10_RESTRICTION_COLUMN =
  OPTION_V10_SOURCE_ZONE_COLUMN + SEMANTIC_ZONES.length;
export const OPTION_V10_SIGNALS_COLUMN =
  OPTION_V10_RESTRICTION_COLUMN + RESTRICTION_TAGS.length;
export const V10_OPTION_NUMBERS = OPTION_V10_SIGNALS_COLUMN + 8;
export const OPTION_NUMBERS = V10_OPTION_NUMBERS;
export const V2_GLOBAL_NUMBERS = 26 + PHASES.length;
export const V4_GLOBAL_NUMBERS = 30 + PHASES.length;
export const V8_GLOBAL_NUMBERS = V4_GLOBAL_NUMBERS + 10;
export const V9_GLOBAL_NUMBERS = V8_GLOBAL_NUMBERS + 2;
export const GLOBAL_NUMBERS =
  V9_GLOBAL_NUMBERS +
  (COMPACT_FEATURES.nextDon ? 2 : 0) +
  (COMPACT_FEATURES.replacements ? 2 : 0);

export interface CompactContext {
  ownDeck?: Record<string, number>;
}

const priors = new Map<string, Map<string, number>>();

export function leaderPrior(leader: string): Map<string, number> {
  let prior = priors.get(leader);
  if (!prior) {
    prior = new Map();
    const known = LEADER_PRIORS[leader];
    if (known) {
      for (const pair of known[1].split(" ")) {
        const [number, copies] = pair.split(":");
        if (number && copies) prior.set(number, Number(copies));
      }
    } else {
      const lists = Object.values(deckManifests).filter(
        (manifest) => manifest.leader === leader,
      );
      for (const list of lists)
        for (const [number, count] of Object.entries(list.cards))
          prior.set(number, (prior.get(number) ?? 0) + count / lists.length);
    }
    priors.set(leader, prior);
  }
  return prior;
}

export interface CompactDecision {
  global: number[];
  cards: number[][];
  options: number[][];
}

export function modeParts(mode: string): {
  action: string;
  instanceId?: string;
} {
  const at = mode.indexOf(":");
  return at < 0
    ? { action: mode }
    : { action: mode.slice(0, at), instanceId: mode.slice(at + 1) };
}

const rowsJsonCache = new WeakMap<Map<string, number>, string>();

function serializeRows(rows: Map<string, number>): string {
  let cached = rowsJsonCache.get(rows);
  if (cached === undefined) {
    cached = JSON.stringify(Object.fromEntries(rows));
    rowsJsonCache.set(rows, cached);
  }
  return cached;
}

let leaderPriorsLoaded = false;

export function ensureLeaderPriorsSynced(): void {
  if (leaderPriorsLoaded) return;
  const allLeaders = new Set<string>(Object.keys(LEADER_PRIORS));
  for (const manifest of Object.values(deckManifests)) {
    allLeaders.add(manifest.leader);
  }
  const payload: Record<string, [string, number][]> = {};
  for (const leader of allLeaders) {
    payload[leader] = [...leaderPrior(leader).entries()];
  }
  syncCompactLeaderPriors(payload);
  leaderPriorsLoaded = true;
}

function reshape(flat: number[], width: number): number[][] {
  if (width <= 0 || flat.length === 0) return [];
  const rows: number[][] = [];
  for (let i = 0; i < flat.length; i += width) {
    rows.push(flat.slice(i, i + width));
  }
  return rows;
}

export function compactDecision(
  observation: GameObservation,
  offered: LegalAction[],
  rows: Map<string, number>,
  context: CompactContext = {},
): CompactDecision {
  ensureLeaderPriorsSynced();
  const raw = JSON.parse(
    getEngineBackend().compactDecisionJson(
      JSON.stringify(observation),
      JSON.stringify(offered),
      serializeRows(rows),
      context.ownDeck ? JSON.stringify(context.ownDeck) : null,
      JSON.stringify(COMPACT_FEATURES),
    ),
  ) as {
    global: number[];
    cards: number[];
    options: number[];
    cardWidth: number;
    optionWidth: number;
  };
  return {
    global: raw.global,
    cards: reshape(raw.cards, raw.cardWidth),
    options: reshape(raw.options, raw.optionWidth),
  };
}
