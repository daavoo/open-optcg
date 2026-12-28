import { cardRegistry } from "@one-piece-sim/cards";
import { deckManifests } from "@one-piece-sim/decks";
import {
  GRANTABLE_KEYWORDS,
  PAYOFF_KINDS,
  RESTRICTION_TAGS,
  TIME_LIMIT_ADDITIONAL_TURNS,
  type ActionCost,
  type CardZoneName,
  type EffectDuration,
  type GameObservation,
  type LegalAction,
  type PayoffKind,
} from "@one-piece-sim/protocol";
import { LEADER_PRIORS } from "./leader-priors.js";
import { historyFacts, turnStart } from "./render.js";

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
const CARD_ZONES = [
  "hand",
  "board",
  "trash",
  "deck",
  "life",
  "stage",
  "leader",
  "don",
];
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
const DURATIONS: readonly EffectDuration[] = ["battle", "turn", "multi-turn"];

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

type Side = GameObservation["self"] | GameObservation["opponent"];
type BoardCard = GameObservation["self"]["board"][number];
type Leader = GameObservation["self"]["leader"];

const k = (n: number | undefined) => (n ?? 0) / 1000;

function modifierTotal(entry: BoardCard | Leader): number {
  return [...entry.staticPowerModifiers, ...entry.powerModifiers].reduce(
    (sum, m) => sum + m.amount,
    0,
  );
}
function lockRemaining(until: number | undefined, turn: number): number {
  return Math.min(4, Math.max(0, (until ?? turn - 1) - turn + 1));
}

function inPlay(
  entry: BoardCard | Leader,
  instanceId: string,
  turn: number,
  battle: GameObservation["activeBattle"],
  mine: boolean,
): number[] {
  const board = "instanceId" in entry ? entry : undefined;
  const lasting = entry.powerModifiers.some((m) => m.expiresAtTurn > turn);
  return [
    k(entry.currentPower),
    entry.attachedDon,
    k(modifierTotal(entry)),
    entry.rested ? 1 : 0,
    board?.summoningSick ? 1 : 0,
    board &&
    board.cannotAttackUntilTurn !== undefined &&
    board.cannotAttackUntilTurn >= turn
      ? 1
      : 0,
    board?.negated ? 1 : 0,
    board ? board.currentCost - board.cost : 0,
    1,
    "dormantAbility" in entry ? 1 : 0,
    battle?.attackerInstanceId === instanceId ? 1 : 0,
    battle?.targetInstanceId === instanceId ? 1 : 0,
    mine ? 1 : 0,
    lasting ? 1 : 0,
    ...KEYWORDS.map((keyword) =>
      entry.effectiveKeywords.includes(keyword as never) ? 1 : 0,
    ),
    ...KEYWORDS.map((keyword) =>
      entry.conditionalKeywords?.includes(keyword as never) ? 1 : 0,
    ),
    0,
    0,
    ...new Array<number>(CARD_REST_LOCK_COLUMN - CARD_PRINTED_COLUMN).fill(0),
    lockRemaining(board?.cannotRestUntilTurn, turn),
    lockRemaining(board?.cannotRefreshUntilTurn, turn),
    0,
    ...(COMPACT_FEATURES.lifeOrder ? [0] : []),
  ];
}

function stageRow(stage: NonNullable<Side["stage"]>, mine: boolean): number[] {
  const row = plain(1, mine);
  row[STAGE_COLUMNS[0]!] = stage.rested ? 1 : 0;
  row[STAGE_COLUMNS[1]!] = "dormantAbility" in stage ? 1 : 0;
  return row;
}

function plain(count: number, mine: boolean, costDelta = 0): number[] {
  const row = new Array<number>(CARD_NUMBERS).fill(0);
  row[7] = costDelta;
  row[8] = count;
  row[12] = mine ? 1 : 0;
  return row;
}

function resources(side: Side, hand: number): number[] {
  return [
    side.lifeCount,
    side.deckCount / 10,
    hand,
    side.activeDon,
    side.restedDon,
    side.donDeckCount,
    side.trash.length / 10,
  ];
}

function sideFlags(side: Side): number[] {
  return [
    side.donHeldFromRefresh ?? 0,
    side.extraTurns ?? 0,
    side.onPlayNegated ? 1 : 0,
  ];
}

function timeLimit(observation: GameObservation): number[] {
  const limit = observation.timeLimit;
  if (!limit) return [0, 0, 0, 0];
  return [
    1,
    limit.called ? 1 : 0,
    limit.called ? (limit.turnsLeft ?? 0) / TIME_LIMIT_ADDITIONAL_TURNS : 0,
    limit.called ? 0 : Math.max(0, limit.calledOnTurn - observation.turn) / 10,
  ];
}

function leaderSpent(leader: Leader): number[] {
  return [
    k(leader.basePower ?? leader.power),
    leader.leaderReactionSpent ? 1 : 0,
  ];
}

function bucket(text: string, size: number): number {
  let hash = 7;
  for (let index = 0; index < text.length; index += 1)
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  return hash % size;
}

function modeBits(text: string): number[] {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1)
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  return Array.from({ length: MODE_BITS }, (_, bit) =>
    (hash >>> bit) & 1 ? 1 : -1,
  );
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

const printedCache = new Map<string, number[]>();
function printed(number: string): number[] {
  let row = printedCache.get(number);
  if (!row) {
    const card = cardRegistry.get(number);
    if (card) {
      row = [
        card.cost ?? 0,
        k(card.power ?? 0),
        k(card.counter ?? 0),
        ...CATEGORIES.map((category) => (card.category === category ? 1 : 0)),
      ];
    } else
      row = new Array<number>(CARD_REST_LOCK_COLUMN - CARD_PRINTED_COLUMN).fill(
        0,
      );
    printedCache.set(number, row);
  }
  return row;
}

const onKoCache = new Map<string, number>();
function hasOnKo(number: string): number {
  let flag = onKoCache.get(number);
  if (flag === undefined) {
    flag = cardRegistry.get(number)?.rules.clauses.includes("[On K.O.]")
      ? 1
      : 0;
    onKoCache.set(number, flag);
  }
  return flag;
}

function unseen(
  observation: GameObservation,
  context: CompactContext,
  known: string[],
): [string, { zone: (typeof ZONES)[number]; copies: number; mine: boolean }][] {
  const { self, opponent } = observation;
  const out: [
    string,
    { zone: (typeof ZONES)[number]; copies: number; mine: boolean },
  ][] = [];
  const less = (
    list: Map<string, number>,
    seen: (string | null | undefined)[],
    zone: (typeof ZONES)[number],
    mine: boolean,
    floor: number,
  ) => {
    const left = new Map(list);
    for (const number of seen)
      if (number && left.has(number)) left.set(number, left.get(number)! - 1);
    for (const number of [...left.keys()].sort()) {
      const copies = left.get(number)!;
      if (copies >= floor) out.push([number, { zone, copies, mine }]);
    }
  };
  if (context.ownDeck)
    less(
      new Map(Object.entries(context.ownDeck)),
      [
        ...self.hand.map((e) => e.cardNumber),
        ...self.board.map((e) => e.cardNumber),
        self.stage?.cardNumber,
        ...self.trash.map((e) => e.cardNumber),
        ...self.life.filter((e) => e.faceUp).map((e) => e.cardNumber),
      ],
      "my-unseen",
      true,
      1,
    );
  less(
    leaderPrior(opponent.leader.cardNumber),
    [
      ...opponent.board.map((e) => e.cardNumber),
      opponent.stage?.cardNumber,
      ...opponent.trash.map((e) => e.cardNumber),
      ...opponent.life.filter((e) => e.faceUp).map((e) => e.cardNumber),
      ...known,
    ],
    "op-unseen",
    false,
    0.25,
  );
  return out;
}

function lastTurn(
  observation: GameObservation,
): Map<string, { count: number; power: number; atLeader: number }> {
  const viewer = observation.viewer;
  const opponent = viewer === "p1" ? "p2" : "p1";
  const events = observation.publicEvents;
  const numberOf = new Map<string, string>([
    [`${viewer}-leader`, observation.self.leader.cardNumber],
    [`${opponent}-leader`, observation.opponent.leader.cardNumber],
  ]);
  for (const event of events)
    if (
      "cardInstanceId" in event &&
      event.cardInstanceId &&
      "cardNumber" in event &&
      event.cardNumber
    )
      numberOf.set(event.cardInstanceId, event.cardNumber);
  for (const entry of [
    ...observation.self.board,
    ...observation.opponent.board,
  ])
    numberOf.set(entry.instanceId, entry.cardNumber);
  const out = new Map<
    string,
    { count: number; power: number; atLeader: number }
  >();
  const tally = (
    zone: (typeof ZONES)[number],
    number: string | undefined,
    count = 1,
    power = 0,
    atLeader = 0,
  ) => {
    if (!number) return;
    const key = `${zone}|${number}`;
    const entry = out.get(key) ?? { count: 0, power: 0, atLeader: 0 };
    entry.count += count;
    entry.power = Math.max(entry.power, power);
    entry.atLeader += atLeader;
    out.set(key, entry);
  };
  for (const event of events.slice(turnStart(events, opponent))) {
    switch (event.type) {
      case "attack-declared":
        if (event.playerId === opponent)
          tally(
            "op-attacker",
            numberOf.get(event.attackerInstanceId),
            1,
            event.power,
            event.targetInstanceId === `${viewer}-leader` ? 1 : 0,
          );
        break;
      case "character-ko":
        if (event.playerId === viewer) tally("my-ko", event.cardNumber);
        break;
      case "card-moved":
        if (
          event.playerId === viewer &&
          event.from === "board" &&
          event.to !== "trash" &&
          event.cardNumber
        )
          tally("my-removed", event.cardNumber);
        break;
      case "ability-triggered":
        if (event.playerId === opponent && !event.noEffect)
          tally("op-activated", event.sourceCardNumber);
        break;
      case "don-attached":
        if (event.playerId === opponent)
          tally(
            "op-don-target",
            numberOf.get(event.targetInstanceId),
            event.count,
          );
        break;
      case "attack-blocked":
        if (event.playerId === opponent)
          tally("op-blocker", numberOf.get(event.blockerInstanceId));
        break;
      default:
        break;
    }
  }
  if (observation.turnPlayer !== viewer) return out;
  for (const event of events.slice(turnStart(events, viewer))) {
    if (!("playerId" in event) || event.playerId !== viewer) continue;
    switch (event.type) {
      case "card-played":
      case "stage-played":
      case "event-activated":
        tally("my-played", event.cardNumber);
        break;
      case "ability-triggered":
      case "ability-activated":
        tally("my-activated", event.sourceCardNumber);
        break;
      case "attack-declared":
        tally(
          "my-attacker",
          numberOf.get(event.attackerInstanceId),
          1,
          event.power,
          event.targetInstanceId === `${opponent}-leader` ? 1 : 0,
        );
        break;
      case "don-returned":
        tally("my-don-returned", event.sourceCardNumber, event.count);
        break;
      default:
        break;
    }
  }
  return out;
}

export function compactDecision(
  observation: GameObservation,
  offered: LegalAction[],
  rows: Map<string, number>,
  context: CompactContext = {},
): CompactDecision {
  const row = (number: string | undefined | null) =>
    number ? (rows.get(number) ?? -1) : -1;
  const { self, opponent } = observation;
  const battle = observation.activeBattle;
  const cards: number[][] = [];
  const index = new Map<string, number>();
  const add = (
    instanceId: string | undefined,
    number: string,
    zone: (typeof ZONES)[number],
    numbers: number[],
  ) => {
    if (instanceId) index.set(instanceId, cards.length);
    numbers.splice(
      CARD_PRINTED_COLUMN,
      CARD_REST_LOCK_COLUMN - CARD_PRINTED_COLUMN,
      ...printed(number),
    );
    numbers[CARD_ON_KO_COLUMN] = COMPACT_FEATURES.v8Inputs
      ? 0
      : hasOnKo(number);
    cards.push([row(number), ZONES.indexOf(zone), ...numbers]);
  };
  const turn = observation.turn;
  // Leaders have no instanceId in GameObservation; options reference them as "${viewer}-leader".
  const myLeader = `${observation.viewer}-leader`;
  const opLeader = `${observation.viewer === "p1" ? "p2" : "p1"}-leader`;
  add(
    myLeader,
    self.leader.cardNumber,
    "my-leader",
    inPlay(self.leader, myLeader, turn, battle, true),
  );
  for (const entry of self.hand) {
    const numbers = plain(1, true, entry.currentCost - entry.cost);
    numbers[CARD_COUNTER_COLUMN] = k(entry.currentCounter - entry.counter);
    add(entry.instanceId, entry.cardNumber, "my-hand", numbers);
  }
  for (const entry of self.board)
    add(
      entry.instanceId,
      entry.cardNumber,
      "my-board",
      inPlay(entry, entry.instanceId, turn, battle, true),
    );
  if (self.stage)
    add(
      self.stage.instanceId,
      self.stage.cardNumber,
      "my-stage",
      stageRow(self.stage, true),
    );
  add(
    opLeader,
    opponent.leader.cardNumber,
    "op-leader",
    inPlay(opponent.leader, opLeader, turn, battle, false),
  );
  for (const entry of opponent.board)
    add(
      entry.instanceId,
      entry.cardNumber,
      "op-board",
      inPlay(entry, entry.instanceId, turn, battle, false),
    );
  if (opponent.stage)
    add(
      opponent.stage.instanceId,
      opponent.stage.cardNumber,
      "op-stage",
      stageRow(opponent.stage, false),
    );
  const counted = (
    list: { cardNumber: string }[],
    zone: (typeof ZONES)[number],
    mine: boolean,
  ) => {
    const counts = new Map<string, number>();
    for (const entry of list)
      counts.set(entry.cardNumber, (counts.get(entry.cardNumber) ?? 0) + 1);
    for (const [number, count] of counts)
      add(undefined, number, zone, plain(count, mine));
  };
  counted(self.trash, "my-trash", true);
  counted(opponent.trash, "op-trash", false);
  // observe() orders Life top-first, so side.life[0] maps to cards[first]; mutating it preserves v5 token order.
  const lifeUp = (side: Side, zone: "my-life-up" | "op-life-up") => {
    const first = cards.length;
    counted(
      side.life
        .filter((e) => e.faceUp && e.cardNumber)
        .map((e) => ({ cardNumber: e.cardNumber! })),
      zone,
      zone === "my-life-up",
    );
    if (side.life[0]?.faceUp && first < cards.length)
      // After [row, zone].
      cards[first]![2 + CARD_LIFE_TOP_COLUMN] = 1;
  };
  lifeUp(self, "my-life-up");
  lifeUp(opponent, "op-life-up");
  if (self.knowledge.ownDeckTop)
    add(
      undefined,
      self.knowledge.ownDeckTop.cardNumber,
      "my-deck-top",
      plain(1, true),
    );
  if (self.knowledge.opponentDeckTop)
    add(
      undefined,
      self.knowledge.opponentDeckTop.cardNumber,
      "op-deck-top",
      plain(1, false),
    );
  const history = historyFacts(observation);
  counted(
    history.played.map((cardNumber) => ({ cardNumber })),
    "op-played",
    false,
  );
  counted(
    history.used.map((cardNumber) => ({ cardNumber })),
    "op-used",
    false,
  );
  counted(
    history.known.map((cardNumber) => ({ cardNumber })),
    "op-hand-known",
    false,
  );
  // Version 2 from here on; nothing below may be a pointer target.
  for (const [number, count] of unseen(observation, context, history.known))
    add(undefined, number, count.zone, plain(count.copies, count.mine));
  for (const [key, entry] of lastTurn(observation)) {
    const [zone, number] = key.split("|") as [(typeof ZONES)[number], string];
    const numbers = plain(entry.count, zone.startsWith("my-"));
    numbers[0] = k(entry.power);
    numbers[11] = entry.atLeader;
    add(undefined, number, zone, numbers);
  }
  if (COMPACT_FEATURES.lifeOrder) {
    const orderedLife = (
      side: Side,
      zone: "my-life-order" | "op-life-order",
      mine: boolean,
    ) => {
      for (const [index, entry] of side.life.entries()) {
        if (!entry.faceUp || !entry.cardNumber) continue;
        const numbers = plain(1, mine);
        numbers[CARD_LIFE_ORDER_COLUMN] = (index + 1) / side.life.length;
        add(undefined, entry.cardNumber, zone, numbers);
      }
    };
    orderedLife(self, "my-life-order", true);
    orderedLife(opponent, "op-life-order", false);
  }

  const global = [
    turn / 10,
    observation.turnPlayer === observation.viewer ? 1 : 0,
    ...PHASES.map((phase) => (observation.phase === phase ? 1 : 0)),
    ...resources(self, self.hand.length),
    ...resources(opponent, opponent.handCount),
    battle ? 1 : 0,
    k(battle?.attackPower),
    k(battle?.targetPower),
    k(battle?.counterPower),
    k(battle?.counterShortfall),
    battle?.lifeCost ?? 0,
    offered.length / 10,
    self.board.length,
    opponent.board.length,
    history.known.length,
    ...leaderSpent(self.leader),
    ...leaderSpent(opponent.leader),
    ...timeLimit(observation),
    ...sideFlags(self),
    ...sideFlags(opponent),
    COMPACT_FEATURES.v8Inputs ? 0 : 1 / Math.max(1, self.deckCount),
    COMPACT_FEATURES.v8Inputs ? 0 : 1 / Math.max(1, opponent.deckCount),
    ...(COMPACT_FEATURES.nextDon
      ? [self.donRestedAtNextMain ?? 0, opponent.donRestedAtNextMain ?? 0]
      : []),
    ...(COMPACT_FEATURES.replacements
      ? [
          self.installedReplacements?.length ?? 0,
          opponent.installedReplacements?.length ?? 0,
        ]
      : []),
  ];

  const ptr = (instanceId: string | undefined) =>
    instanceId ? (index.get(instanceId) ?? -1) : -1;
  const options = offered.map((action) => {
    const n = new Array<number>(OPTION_NUMBERS).fill(0);
    n[OPTION_ROW_COLUMN] = -1;
    let kind = "none";
    let p1 = -1;
    let p2 = -1;
    let cardRow = -1;
    const shared = (a: {
      ramps?: { active: number; rested: number };
      donGift?: { count: number };
      grants?: { keyword: string };
      cost?: ActionCost;
      payoff?: readonly PayoffKind[];
    }) => {
      if (a.ramps) n[10] = a.ramps.active + a.ramps.rested;
      if (a.donGift) n[11] = a.donGift.count;
      if (a.grants) n[12] = 1 + KEYWORDS.indexOf(a.grants.keyword);
      if (a.cost) {
        n[13] = 1;
        n[OPTION_COST_COLUMN] = a.cost.returnsDon ?? 0;
        n[OPTION_COST_COLUMN + 1] = a.cost.trashesFromHand ?? 0;
        n[OPTION_COST_COLUMN + 2] = a.cost.restsDon ?? 0;
      }
      for (const kind of a.payoff ?? [])
        n[OPTION_PAYOFF_COLUMN + PAYOFF_KINDS.indexOf(kind)] = 1;
    };
    switch (action.type) {
      case "mulligan-decision":
        n[0] = action.decision === "keep" ? 1 : 0;
        break;
      case "play-card":
        p1 = ptr(action.cardInstanceId);
        if (!COMPACT_FEATURES.v8Inputs) {
          n[15] = action.selectsNothing ? 1 : 0;
          shared(action);
        }
        break;
      case "attach-don":
        p1 = ptr(action.targetInstanceId);
        break;
      case "attack":
        p1 = ptr(action.attackerInstanceId);
        p2 = ptr(action.targetInstanceId);
        n[1] = k(action.attackPower);
        n[2] = k(action.targetPower);
        n[3] = k(action.counterShortfall);
        n[4] = action.donToReach ?? 0;
        n[5] = action.donToWinBattle ?? 0;
        n[6] = action.unspentActiveDon ?? 0;
        n[7] = action.attackerIsBlocker ? 1 : 0;
        n[8] = action.attackerIsLeader ? 1 : 0;
        n[9] = k(action.effectiveTargetPower);
        break;
      case "block":
        p1 = ptr(action.blockerInstanceId);
        break;
      case "counter":
        p1 = ptr(action.cardInstanceId);
        n[1] = k(action.counterPower);
        break;
      case "activate-counter-event":
        p1 = ptr(action.eventInstanceId);
        cardRow = row(action.sourceCardNumber);
        n[1] = k(action.counterPower);
        break;
      case "activate-main":
        p1 = ptr(action.sourceInstanceId);
        p2 = ptr(action.targetInstanceId);
        cardRow = row(action.sourceCardNumber);
        n[1] = action.amount ?? 0;
        n[14] =
          action.position === "top" ? 1 : action.position === "bottom" ? -1 : 0;
        n[15] = action.selectsNothing ? 1 : 0;
        shared(action);
        break;
      case "resolve-trigger":
        p2 = ptr(action.targetInstanceId);
        cardRow = row(action.sourceCardNumber);
        if (!COMPACT_FEATURES.v8Inputs)
          n[OPTION_TRIGGER_COLUMN] = action.optionId === "skip" ? -1 : 1;
        n[15] = action.selectsNothing ? 1 : 0;
        n[16] = action.selfPowerForTheTurn ? 1 : 0;
        shared(action);
        break;
      case "resolve-effect": {
        const option = action.option;
        kind = KINDS.includes(option.kind) ? option.kind : "other";
        cardRow = row(action.sourceCardNumber);
        shared(action);
        if (action.modifiesPower) {
          n[17] = k(action.modifiesPower.amount);
          n[18] = action.modifiesPower.expiresThisTurn ? 1 : 0;
        }
        if (action.destination) {
          n[19] = 1 + CARD_ZONES.indexOf(action.destination.zone);
          n[20] =
            action.destination.player === "self"
              ? 1
              : action.destination.player === "opponent"
                ? -1
                : 0;
        }
        switch (option.kind) {
          case "confirm":
            n[21] = ["apply", "done", "activate"].indexOf(option.choice) + 1;
            break;
          case "cost":
            n[21] = option.cost;
            break;
          case "position":
            n[21] = option.position === "top" ? 1 : -1;
            break;
          case "resource":
            n[21] = option.resource === "leader" ? 1 : -1;
            break;
          case "don-return-count":
            n[21] = option.count;
            break;
          case "mode": {
            const { action: name, instanceId } = modeParts(option.mode);
            p1 = ptr(instanceId);
            n[21] = 1 + bucket(name, 32);
            modeBits(name).forEach((bit, i) => {
              n[OPTION_MODE_COLUMN + i] = bit;
            });
            break;
          }
          case "face-down":
            n[21] = option.owner === "self" ? 1 : -1;
            n[23] = 1 + CARD_ZONES.indexOf(option.zone);
            break;
          case "card": {
            const own = ptr(option.card.instanceId);
            if (own >= 0) p1 = own;
            else n[22] = row(option.card.cardNumber);
            n[21] = option.owner === "self" ? 1 : -1;
            n[23] = 1 + CARD_ZONES.indexOf(option.zone);
            n[24] = option.amount ?? 0;
            n[25] = k(option.currentPower);
            n[26] = option.rested ? 1 : 0;
            if (option.via) p2 = ptr(option.via.instanceId);
            break;
          }
          case "don-return":
            n[21] = ["active", "rested", "attached"].indexOf(option.pool) + 1;
            if (option.card) p1 = ptr(option.card.instanceId);
            n[24] = option.available;
            n[25] = option.remaining;
            break;
          case "order":
            n[21] = option.cards.length;
            break;
          default:
            break;
        }
        break;
      }
      case "pass":
        n[1] = action.unspentActiveDon ?? 0;
        n[2] = action.availablePlayCount ?? 0;
        n[3] = action.availableActivationCount ?? 0;
        n[4] = action.eligibleAttackCount ?? 0;
        break;
      default:
        break;
    }
    n[27] = 1;
    if (!COMPACT_FEATURES.v8Inputs) {
      if (
        action.type === "resolve-effect" &&
        (action.option.kind === "card" || action.option.kind === "face-down")
      ) {
        const zIdx = SEMANTIC_ZONES.indexOf(action.option.zone);
        if (zIdx >= 0) n[OPTION_V10_SOURCE_ZONE_COLUMN + zIdx] = 1;
      }
      const sem = "semantics" in action ? action.semantics : undefined;
      if (sem) {
        if (
          p1 < 0 &&
          (action.type === "resolve-trigger" ||
            (action.type === "resolve-effect" &&
              (kind === "confirm" || kind === "position" || kind === "order")))
        ) {
          p1 = ptr(sem.sourceInstanceId);
        }
        if (
          p2 < 0 &&
          (action.type === "block" ||
            action.type === "counter" ||
            action.type === "activate-counter-event" ||
            (action.type === "resolve-effect" && kind !== "card"))
        ) {
          p2 = ptr(sem.targetInstanceId);
        }
        if (
          n[OPTION_ROW_COLUMN] < 0 &&
          sem.incomingCardNumber &&
          (action.type !== "resolve-effect" || kind !== "card" || p1 >= 0)
        ) {
          n[OPTION_ROW_COLUMN] = row(sem.incomingCardNumber);
        }
        for (const pk of sem.payoff ?? []) {
          const at = PAYOFF_KINDS.indexOf(pk);
          if (at >= 0) n[OPTION_V10_PAYOFF_COLUMN + at] = 1;
        }
        for (const kw of sem.keywords ?? []) {
          const at = GRANTABLE_KEYWORDS.indexOf(kw);
          if (at >= 0) n[OPTION_V10_KEYWORD_COLUMN + at] = 1;
        }
        if (sem.grantsAttackActive) n[OPTION_V10_ATTACK_ACTIVE_COLUMN] = 1;
        if (sem.duration) {
          const dAt = DURATIONS.indexOf(sem.duration);
          if (dAt >= 0) n[OPTION_V10_DURATION_COLUMN + dAt] = 1;
        }
        if (sem.powerDelta !== undefined) {
          n[OPTION_V10_POWER_COLUMN] = k(sem.powerDelta);
        }
        if (sem.setsBasePower) n[OPTION_V10_POWER_COLUMN + 1] = 1;
        if (sem.costDelta !== undefined) {
          n[OPTION_V10_POWER_COLUMN + 2] = sem.costDelta / 10;
        }
        if (sem.ramps) {
          n[OPTION_V10_DON_COLUMN] = sem.ramps.active;
          n[OPTION_V10_DON_COLUMN + 1] = sem.ramps.rested;
        }
        if (sem.donGift) {
          n[OPTION_V10_DON_COLUMN + 2] = sem.donGift.count;
          n[OPTION_V10_DON_COLUMN + 3] = sem.donGift.active ? 1 : 0;
        }
        if (sem.cost) {
          n[OPTION_V10_COST_COLUMN] = sem.cost.returnsDon ?? 0;
          n[OPTION_V10_COST_COLUMN + 1] = sem.cost.restsDon ?? 0;
          n[OPTION_V10_COST_COLUMN + 2] = sem.cost.trashesFromHand ?? 0;
          n[OPTION_V10_COST_COLUMN + 3] = sem.cost.restsCards ?? 0;
          n[OPTION_V10_COST_COLUMN + 4] = sem.cost.bouncesOwn ?? 0;
          n[OPTION_V10_COST_COLUMN + 5] = sem.cost.takesOrTrashesLife ?? 0;
          n[OPTION_V10_COST_COLUMN + 6] = sem.cost.millsDeck ?? 0;
        }
        if (sem.destination) {
          const dz = SEMANTIC_ZONES.indexOf(sem.destination.zone);
          if (dz >= 0) n[OPTION_V10_DEST_ZONE_COLUMN + dz] = 1;
          n[OPTION_V10_DEST_META_COLUMN] =
            sem.destination.player === "self"
              ? 1
              : sem.destination.player === "opponent"
                ? -1
                : 0;
          n[OPTION_V10_DEST_META_COLUMN + 1] =
            sem.destination.position === "top"
              ? 1
              : sem.destination.position === "bottom"
                ? -1
                : 0;
          n[OPTION_V10_DEST_META_COLUMN + 2] =
            sem.destination.faceUp === true
              ? 1
              : sem.destination.faceUp === false
                ? -1
                : 0;
        }
        for (const rTag of sem.restrictions ?? []) {
          const at = RESTRICTION_TAGS.indexOf(rTag);
          if (at >= 0) n[OPTION_V10_RESTRICTION_COLUMN + at] = 1;
        }
        n[OPTION_V10_SIGNALS_COLUMN] = sem.dealsLifeDamage ?? 0;
        n[OPTION_V10_SIGNALS_COLUMN + 1] = sem.deniesOpponentDon ?? 0;
        n[OPTION_V10_SIGNALS_COLUMN + 2] = sem.replacementPolarity ?? 0;
        n[OPTION_V10_SIGNALS_COLUMN + 3] = sem.counterProtectsTarget ?? 0;
        n[OPTION_V10_SIGNALS_COLUMN + 4] = sem.extraTurn ? 1 : 0;
        n[OPTION_V10_SIGNALS_COLUMN + 5] = sem.redirectsAttack ? 1 : 0;
        n[OPTION_V10_SIGNALS_COLUMN + 6] = sem.playsRested ? 1 : 0;
        n[OPTION_V10_SIGNALS_COLUMN + 7] = sem.inert ? 1 : 0;
      }
    }
    return [
      TYPES.indexOf(action.type),
      KINDS.indexOf(kind),
      p1,
      p2,
      cardRow,
      ...n,
    ];
  });
  return { global, cards, options };
}
