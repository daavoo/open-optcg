/**
 * One decision as fixed-width numbers rather than text: the input of the small
 * scorer (`compact-model.ts` here, `ml/sys1/compact.py` in
 * training). Training and play share this file, so the model reads in the app
 * exactly what it was trained on.
 *
 * The text scorer reads ~220 BPE tokens a decision through a 17M encoder, and
 * that cost per decision is what caps how many games training can afford. Here
 * a decision is one global token, one token per visible card, and one token
 * per offered option -- about 40 tokens of a few dozen numbers each -- built
 * from `observe()` alone, so hidden information stays withheld by the engine.
 *
 * Every row of `cards` is [card row, zone, ...CARD_NUMBERS]; every row of
 * `options` is [type, kind, ptr1, ptr2, card row, ...OPTION_NUMBERS], where a
 * pointer is the index of a card token (-1 when none) and the card row names a
 * card the option shows that has no token (a searched card, a Trigger's
 * source). Card rows index `cards.json` sorted by number, as `data.py` does.
 */
import { cardRegistry } from "@one-piece-sim/cards";
import { deckManifests } from "@one-piece-sim/decks";
import {
  PAYOFF_KINDS,
  TIME_LIMIT_ADDITIONAL_TURNS,
  type ActionCost,
  type GameObservation,
  type LegalAction,
  type PayoffKind,
} from "@one-piece-sim/protocol";
import { LEADER_PRIORS } from "./leader-priors.js";
import { historyFacts, turnStart } from "./render.js";

// The experiment arms are chosen by the training bridge's environment. The
// scorer also runs in the browser's AI worker, where there is no `process`:
// reading it bare there throws on load and leaves the seat silent.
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
  // A control, not an arm: version 9's own inputs held at 0, so a checkpoint
  // widened from version 8 stays exactly the version-8 model and its zero
  // columns get no gradient. Never part of "all".
  v8Inputs: requestedFeatures.split(",").includes("v8-inputs"),
} as const;
/** Version 9. The experiment arms above stay off unless selected, and append
    their columns after version 9's, so they no longer have a version of their
    own: a checkpoint records the widths it was trained on. */
export const COMPACT_VERSION = 9;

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
  // Version 2. Every token in these zones comes after every version-1 token,
  // so a decision with them dropped is the version-1 decision, pointers and
  // all: a version-1 model reads a version-2 decision unchanged.
  "my-unseen",
  "op-unseen",
  "op-attacker",
  "my-ko",
  "my-removed",
  "op-activated",
  "op-don-target",
  "op-blocker",
  // Version 3: what I have done so far this turn, on my own turn only.
  "my-played",
  "my-activated",
  "my-attacker",
  "my-don-returned",
  ...(COMPACT_FEATURES.lifeOrder
    ? (["my-life-order", "op-life-order"] as const)
    : []),
];

/** The zones a version-1 model was trained on: the first 16. */
export const V1_ZONES = 16;
/** The zones a version-2 model was trained on: the first 24. */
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
  // Version 8: a face-down card picked by position (a random hand discard).
  // Older models read it as "other" (`CompactModel`'s `#known`).
  "face-down",
];
/** The option kinds a model before version 8 was trained on: the first 12. */
export const V7_KINDS = 12;
export const KIND_MODE = KINDS.indexOf("mode");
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

/** The card numbers a version-1 to -4 model was trained on: the first 20.
    Version 5 appends the keywords a card's own text can switch on
    (`CARD_CONDITIONAL_COLUMN`) and a hand card's Counter change
    (`CARD_COUNTER_COLUMN`), so dropping them is the older decision. Version 5
    also fills a Stage's rested (column 3) and dormant (column 9) flags, which
    every earlier version left 0; an older model reads them as 0 again
    (`CompactModel`'s `#known`). */
export const V4_CARD_NUMBERS = 14 + KEYWORDS.length;
/** Version 5: one column per `KEYWORDS` entry, 1 where the card prints it
    conditionally (`conditionalKeywords`). */
export const CARD_CONDITIONAL_COLUMN = V4_CARD_NUMBERS;
/** Version 5: a hand card's Counter less its printed Counter, in thousands. */
export const CARD_COUNTER_COLUMN = CARD_CONDITIONAL_COLUMN + KEYWORDS.length;
export const V5_CARD_NUMBERS = CARD_COUNTER_COLUMN + 1;
/** Version 6: 1 on the face-up Life token whose card number is the top card of
    that side's Life: the next one damage takes, so a face-up [Trigger] there
    is known to answer the next hit on that Leader. A face-down top card
    flags nothing -- `observe` gives it no number. */
export const CARD_LIFE_TOP_COLUMN = V5_CARD_NUMBERS;
export const V6_CARD_NUMBERS = V5_CARD_NUMBERS + 1;
/** Version 8: every card token's printed cost, power and Counter (thousands)
    and its category, one flag each for leader, character, event and stage.
    The card vector knew these only as well as it was trained to; a hand card
    had no power figure at all. */
export const CARD_PRINTED_COLUMN = V6_CARD_NUMBERS;
const CATEGORIES = ["leader", "character", "event", "stage"];
/** Version 8: turns left on a board card's rest lock and refresh lock (an
    effect that keeps it from being rested, or from standing up in its
    owner's next Refresh Phase), capped at 4. */
export const CARD_REST_LOCK_COLUMN =
  CARD_PRINTED_COLUMN + 3 + CATEGORIES.length;
export const CARD_REFRESH_LOCK_COLUMN = CARD_REST_LOCK_COLUMN + 1;
export const V8_CARD_NUMBERS = CARD_REFRESH_LOCK_COLUMN + 1;
/** Version 9: 1 when the card's printed rules include an `[On K.O.]` clause. */
export const CARD_ON_KO_COLUMN = V8_CARD_NUMBERS;
export const V9_CARD_NUMBERS = CARD_ON_KO_COLUMN + 1;
/** Columns of a board token that version 8 fills on every Character and that
    earlier versions filled only on a summoning-sick one: the attack lock,
    effects negated and the cost change. `inPlay` read them only when the
    observation carried a `summoningSick` key, which `observe` writes only
    when it is true. */
export const BOARD_FIELD_COLUMNS: readonly number[] = [5, 6, 7];
export const SICK_COLUMN = 4;

/** Experiment arms: each env-selected input is appended after the version-9
    row, and off by default. Older packs drop these columns. */
export const CARD_LIFE_ORDER_COLUMN = V9_CARD_NUMBERS;
export const CARD_NUMBERS =
  V9_CARD_NUMBERS + Number(COMPACT_FEATURES.lifeOrder);
/** The card number columns a Stage fills from version 5: rested, dormant. */
export const STAGE_COLUMNS: readonly number[] = [3, 9];
/** The option number that is a card row (a searched card's), not a quantity. */
export const OPTION_ROW_COLUMN = 22;
/** Zones a model sums into one token each instead of reading a token a card:
    my-unseen and op-unseen. */
export const POOLED_ZONES: readonly number[] = [16, 17];
/** The option numbers a version-1 to -3 model was trained on: the first 28.
    Version 4 appends what an optional costs, by amount, and what it buys
    (`OPTION_COST_COLUMN`, `OPTION_PAYOFF_COLUMN`), so dropping them is the
    older decision. */
export const V3_OPTION_NUMBERS = 28;
/** Version 4: DON!! returned, hand cards trashed and DON!! rested. */
export const OPTION_COST_COLUMN = V3_OPTION_NUMBERS;
/** Version 4: one column per `PAYOFF_KINDS` entry, 1 where the option buys it. */
export const OPTION_PAYOFF_COLUMN = OPTION_COST_COLUMN + 3;
/** The option numbers a version-4 to -7 model was trained on. */
export const V4_OPTION_NUMBERS = OPTION_PAYOFF_COLUMN + PAYOFF_KINDS.length;
/** Version 8: a mode's name as signed hash bits, so each name the engine
    offers has its own pattern rather than one of 32 shared buckets. The name
    is the mode's action alone: a mode that names a card ("ko:p2-card-45")
    points at that card's token instead (`modeParts`). */
export const OPTION_MODE_COLUMN = V4_OPTION_NUMBERS;
const MODE_BITS = 8;
export const V8_OPTION_NUMBERS = OPTION_MODE_COLUMN + MODE_BITS;
/** Version 9: +1 on `resolve-trigger` activate/target offers, -1 on `skip` (add Life to hand). */
export const OPTION_TRIGGER_COLUMN = V8_OPTION_NUMBERS;
export const V9_OPTION_NUMBERS = OPTION_TRIGGER_COLUMN + 1;
/** Width of an option row after [type, kind, ptr1, ptr2, row]. */
export const OPTION_NUMBERS = V9_OPTION_NUMBERS;
/** The global numbers a version-1 or -2 model was trained on: the first 31.
    Version 3 appends Leader numbers, so dropping them is the older decision. */
export const V2_GLOBAL_NUMBERS = 26 + PHASES.length;
/** The global numbers a version-3 or -4 model was trained on: the first 35.
    Version 5 appends the time limit and per-side state flags. */
export const V4_GLOBAL_NUMBERS = 30 + PHASES.length;
export const V8_GLOBAL_NUMBERS = V4_GLOBAL_NUMBERS + 10;
export const V9_GLOBAL_NUMBERS = V8_GLOBAL_NUMBERS + 2;
export const GLOBAL_NUMBERS =
  V9_GLOBAL_NUMBERS +
  (COMPACT_FEATURES.nextDon ? 2 : 0) +
  (COMPACT_FEATURES.replacements ? 2 : 0);

/**
 * What a seat knows that the observation does not carry: its own deck list,
 * which every player holds in their hand before the game. The opponent's list
 * is never passed -- it is hidden -- and is estimated from published lists
 * by their Leader instead (`leaderPrior`).
 */
export interface CompactContext {
  ownDeck?: Record<string, number>;
}

const priors = new Map<string, Map<string, number>>();

/**
 * The expected copies of each card in a deck fronted by `leader`: the mean of
 * every list we hold for that Leader -- the catalog's, the training pool's and
 * public tournament results (`leader-priors.ts`) -- or, for a Leader that file
 * does not name, of the catalog's lists, or empty when neither has one.
 * Public knowledge -- published decklists -- so a seat may read it.
 */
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

/** [power, don, modifiers, rested, sick, noattack, negated, cost delta, count, dormant, attacker, target, mine, lasting], keywords, conditional keywords, counter delta, Life top, printed figures. */
function inPlay(
  entry: BoardCard | Leader,
  instanceId: string,
  turn: number,
  battle: GameObservation["activeBattle"],
  mine: boolean,
): number[] {
  // Leaders carry no instance id; every board Character does.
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
    // Version 5: what the card's own text can switch on, whether or not it
    // holds now -- a [Blocker] the opponent's DON!! may still buy.
    ...KEYWORDS.map((keyword) =>
      entry.conditionalKeywords?.includes(keyword as never) ? 1 : 0,
    ),
    0,
    0,
    // Version 8's printed figures, filled for every token by `compactDecision`.
    ...new Array<number>(CARD_REST_LOCK_COLUMN - CARD_PRINTED_COLUMN).fill(0),
    lockRemaining(board?.cannotRestUntilTurn, turn),
    lockRemaining(board?.cannotRefreshUntilTurn, turn),
    0,
    ...(COMPACT_FEATURES.lifeOrder ? [0] : []),
  ];
}

/**
 * A Stage: `plain`, plus (version 5) its rested and dormant flags in the
 * columns `inPlay` gives them. A Stage such as ST31-005 Thousand Sunny is
 * activated by resting it, so rested is "already used this turn".
 */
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

/**
 * Version 5: [DON!! held through the next Refresh, extra turns owed, On Play
 * negated] of a side. The hold (OP10-033 Nami) is the one term of next turn's
 * DON!! the rest of the row cannot give; an owed extra turn (OP05-119) means
 * the side moves twice; a negated [On Play] (OP09-081's text or its
 * activation) makes every On Play body a vanilla one.
 */
function sideFlags(side: Side): number[] {
  return [
    side.donHeldFromRefresh ?? 0,
    side.extraTurns ?? 0,
    side.onPlayNegated ? 1 : 0,
  ];
}

/**
 * Version 5: [timed, time called, turns left after the call / 3, turns until
 * time is called / 10]. A timed game ends on a fixed turn and is decided by
 * Life, then deck, then Characters -- each already in the row -- so how near
 * that turn is changes what a turn is worth. All 0 in an untimed game.
 */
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

/** [base power, once-per-turn reaction spent] of a Leader. */
function leaderSpent(leader: Leader): number[] {
  return [
    k(leader.basePower ?? leader.power),
    leader.leaderReactionSpent ? 1 : 0,
  ];
}

/** A small stable hash for strings with an open vocabulary (an effect's mode). */
function bucket(text: string, size: number): number {
  let hash = 7;
  for (let index = 0; index < text.length; index += 1)
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  return hash % size;
}

/** `MODE_BITS` signed bits of a second hash of `text`, independent of
    `bucket`'s, so two names that share a bucket still differ here. */
function modeBits(text: string): number[] {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1)
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  return Array.from({ length: MODE_BITS }, (_, bit) =>
    (hash >>> bit) & 1 ? 1 : -1,
  );
}

/** A mode id split into its action and the card instance it names, if any:
    the engine writes a per-card branch as "<action>:<instanceId>". */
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
/** Version 8's printed figures for a card number; zeros for one the card
    pool does not hold. */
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
/** Version 9's `[On K.O.]` clause flag for a card number. */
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

/**
 * The cards each deck still holds that the viewer cannot see: their own list
 * less every copy in view, and the opponent's expected list less every copy
 * in view. A count, or for the opponent an expected count, of what is left in
 * deck and face-down Life -- what a draw or a Trigger can still be.
 */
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
    // An expected count: below a quarter of a copy is noise from averaging
    // lists that differ.
    0.25,
  );
  return out;
}

/**
 * What happened since the opponent's last turn began that the board no
 * longer shows, keyed "zone|card number": who attacked (count, the highest
 * power, attacks on my Leader), which of my Characters were K.O.'d or
 * otherwise removed, which of their abilities fired, where their DON!! went,
 * and which of their Blockers blocked.
 *
 * On my own turn, also what I have done in it: the cards I played, the
 * abilities of mine that fired or were activated, my attackers, and the DON!!
 * I returned, by the card that returned them. The observation states a
 * once-per-turn as spent only for a Leader's reaction; a Character's -- an
 * OP06-076 Kamazo that already answered this turn's DON!! return -- is in
 * `my-activated` or nowhere. An ability that fired with nothing to do still
 * counts, because firing is what spends it.
 */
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
  // Leaders carry no instance id in the observation; the engine names them so.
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
    // Three cards grant Counter to cards still in hand (OP16-118, OP17-063,
    // OP17-118); the card vector knows only the printed figure.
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
  // Life arrives top first (`observe`), so a face-up top card's number is the
  // first life-up token of its side; the flag goes on that token rather than a
  // token of its own, so the tokens and their order are version 5's.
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
    // Version 3. What this turn has already spent, which nothing above
    // carries: a "becomes N" base power in force (ST26-005 sets 7000 until the
    // opponent's next End Phase, so a second payment this turn buys nothing),
    // and whether the Leader's once-per-turn reaction has paid out (OP09-061's
    // DON!! refund makes the turn's first two-DON!! return cheap and every
    // later one full price).
    ...leaderSpent(self.leader),
    ...leaderSpent(opponent.leader),
    ...timeLimit(observation),
    ...sideFlags(self),
    ...sideFlags(opponent),
    // Version 9: nonlinear low-deck cliff indicators for deckout awareness.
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
    // No searched card: -1, so no card's projection rides on every option.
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
            // The action alone: a per-card id differs every game, so hashed
            // whole it named nothing. The card it names is a pointer instead.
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
