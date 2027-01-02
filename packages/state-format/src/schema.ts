import { z } from "zod";

export const STATE_FORMAT_VERSION = "0.1" as const;

export const SEATS = ["p1", "p2"] as const;
export type Seat = (typeof SEATS)[number];

// Instance ids are opaque labels, stable while the card stays in the game. The
// character set leaves ':', ',' and '|' free for engines that build composite
// keys out of ids.
export const INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Official card numbers (OP01-001, P-101); engines may mint others for cards
// Bandai never printed, in the same alphabet.
export const CARD_NUMBER_PATTERN = /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/;
// `<namespace>:<name>`: a value outside the core vocabulary. Readers that do not
// understand one must reject the document (see README, "Extensions").
export const EXTENSION_VALUE_PATTERN = /^[a-z0-9-]+:[A-Za-z0-9._/-]+$/;

export function leaderId(seat: Seat): string {
  return `${seat}-leader`;
}

const seat = z.enum(SEATS);
const count = z.number().int().min(0);
const turn = z.number().int().min(1);
const instanceId = z
  .string()
  .regex(INSTANCE_ID_PATTERN)
  .refine((id) => id !== "p1" && id !== "p2", "p1 and p2 name seats");
const cardNumber = z.string().regex(CARD_NUMBER_PATTERN);
const extensionValue = z.string().regex(EXTENSION_VALUE_PATTERN);
// null only in a redacted view: the card exists but the viewer cannot see it.
const maybeHidden = cardNumber.nullable();

export const STEPS = [
  "mulligan",
  "main",
  "block",
  "counter",
  "trigger",
  "game-over",
] as const;
export const stepSchema = z.enum(STEPS);
export type Step = z.infer<typeof stepSchema>;

const hiddenZoneCard = z.strictObject({
  id: instanceId,
  card: maybeHidden,
  revealedTo: z.array(seat).min(1).max(2).optional(),
});

const publicZoneCard = z.strictObject({
  id: instanceId,
  card: cardNumber,
});

const lifeCard = z.strictObject({
  id: instanceId,
  card: maybeHidden,
  faceUp: z.literal(true).optional(),
  revealedTo: z.array(seat).min(1).max(2).optional(),
});

export const leaderSchema = z.strictObject({
  card: cardNumber,
  rested: z.boolean(),
  don: count,
});

export const characterSchema = z.strictObject({
  id: instanceId,
  card: cardNumber,
  rested: z.boolean(),
  don: count,
  playedOnTurn: turn.optional(),
});

export const stageSchema = z.strictObject({
  id: instanceId,
  card: cardNumber,
  rested: z.boolean(),
});

export const MULLIGAN_DECISIONS = ["pending", "keep", "mulligan"] as const;

export const playerSchema = z.strictObject({
  leader: leaderSchema,
  characters: z.array(characterSchema).max(5),
  stage: stageSchema.nullable(),
  hand: z.array(hiddenZoneCard),
  // Top card first.
  deck: z.array(hiddenZoneCard),
  // Top card first.
  life: z.array(lifeCard),
  // Oldest first: the most recently trashed card is last.
  trash: z.array(publicZoneCard),
  don: z.strictObject({ deck: count, active: count, rested: count }),
  mulligan: z.enum(MULLIGAN_DECISIONS).optional(),
});

const source = z.strictObject({
  card: cardNumber,
  id: instanceId.optional(),
});

const lasting = {
  // The effect applies through the end of this turn number.
  until: turn,
  source: source.optional(),
};

export const GRANTABLE_KEYWORDS = [
  "Blocker",
  "Rush",
  "Rush: Character",
  "Banish",
  "Unblockable",
  "Double Attack",
] as const;

export const KO_IMMUNITY_SCOPES = [
  "battle",
  "effects",
  "opponent-effects",
] as const;

const cardEffect = <T extends string, S extends z.ZodRawShape>(
  type: T,
  shape: S,
) =>
  z.strictObject({
    type: z.literal(type),
    card: instanceId,
    ...lasting,
    ...shape,
  });

const playerEffect = <T extends string, S extends z.ZodRawShape>(
  type: T,
  shape: S,
) =>
  z.strictObject({
    type: z.literal(type),
    player: seat,
    ...lasting,
    ...shape,
  });

const endsWithBattle = { battle: z.literal(true).optional() };

export const coreEffectSchema = z.discriminatedUnion("type", [
  cardEffect("power", { amount: z.number().int(), ...endsWithBattle }),
  cardEffect("base-power", { value: count, ...endsWithBattle }),
  cardEffect("cost", { amount: z.number().int() }),
  cardEffect("keyword", { keyword: z.enum(GRANTABLE_KEYWORDS) }),
  cardEffect("can-attack-active", {}),
  cardEffect("cannot-attack", {}),
  cardEffect("cannot-attack-characters", { maxBaseCost: count }),
  cardEffect("cannot-rest", {}),
  cardEffect("stays-rested", {}),
  cardEffect("blocker-disabled", {}),
  cardEffect("ko-immune", { scope: z.enum(KO_IMMUNITY_SCOPES) }),
  cardEffect("attack-tax", { handCards: z.number().int().min(1) }),
  cardEffect("negated", {}),
  cardEffect("attributes", {
    attributes: z.array(z.string().min(1)).min(1),
  }),
  playerEffect("cannot-play-characters", { minCost: count.optional() }),
  playerEffect("cannot-play-from-hand", {}),
  playerEffect("cannot-draw-by-effect", {}),
  playerEffect("cannot-activate-don-by-character", {}),
  playerEffect("on-play-negated", {}),
  playerEffect("cannot-attack-leaders", {}),
  playerEffect("cannot-life-to-hand", {}),
  playerEffect("play-discount", {
    name: z.string().min(1),
    minCost: count,
    amount: z.number().int().min(1),
  }),
]);
export type CoreEffect = z.infer<typeof coreEffectSchema>;
export type CoreEffectType = CoreEffect["type"];

export const extensionEffectSchema = z.looseObject({
  type: extensionValue,
  card: instanceId.optional(),
  player: seat.optional(),
  until: turn.optional(),
});
export type ExtensionEffect = z.infer<typeof extensionEffectSchema>;

export const effectSchema = z.union([coreEffectSchema, extensionEffectSchema]);
export type Effect = z.infer<typeof effectSchema>;

export function isExtensionEffect(effect: Effect): effect is ExtensionEffect {
  return effect.type.includes(":");
}

export const CORE_ABILITIES = [
  "activate-main",
  "on-opponent-attack",
  "on-block",
  "end-of-your-turn",
] as const;
const ability = z.union([z.enum(CORE_ABILITIES), extensionValue]);

// A [Once Per Turn] ability already used this turn. Usually scoped to one card
// instance; `cardNumber` scopes it to every copy, and neither scopes it to the
// player alone.
export const abilityUseSchema = z
  .strictObject({
    player: seat,
    card: instanceId.optional(),
    cardNumber: cardNumber.optional(),
    ability,
  })
  .refine(
    (use) => use.card === undefined || use.cardNumber === undefined,
    "an ability use names a card or a card number, not both",
  );
export type AbilityUse = z.infer<typeof abilityUseSchema>;

export const battleSchema = z.strictObject({
  attacker: instanceId,
  target: instanceId,
  // Power added to the attacker for this battle only.
  attackBonus: z.number().int().optional(),
  // Power the defender has added with Counters this battle.
  counterPower: count.optional(),
  blockersDisabled: z.literal(true).optional(),
  // DON!! on the defending Leader when the attack was declared; absent means
  // the same as now.
  defenderLeaderDon: count.optional(),
  // Abilities whose window in this battle has passed, used or declined.
  offeredAbilities: z
    .array(z.strictObject({ card: instanceId, ability }))
    .optional(),
});
export type Battle = z.infer<typeof battleSchema>;

// The Life card whose [Trigger] the deciding player is choosing to activate.
// It has left the Life area and is in no other zone until it resolves.
export const triggerSchema = z.strictObject({
  id: instanceId,
  card: maybeHidden,
  faceUp: z.literal(true).optional(),
  // Where play returns once the Trigger resolves, when not the battle step.
  resume: z.strictObject({ step: stepSchema, decider: seat }).optional(),
});

export const turnFactsSchema = z.strictObject({
  characterKoed: z.literal(true).optional(),
  handTrashedByEffect: z.literal(true).optional(),
  leaderBattledCharacter: z.literal(true).optional(),
  maxEventCost: count.optional(),
});
export type TurnFacts = z.infer<typeof turnFactsSchema>;

export const GAME_RESULT_REASONS = ["life", "deck-exhaustion", "time"] as const;

export const resultSchema = z.strictObject({
  winner: seat.nullable(),
  reason: z.enum(GAME_RESULT_REASONS),
});

const extensions = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
  z.unknown(),
);

export const choiceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("skip") }),
  z.strictObject({
    kind: z.literal("confirm"),
    choice: z.enum(["apply", "done", "activate"]),
  }),
  z.strictObject({ kind: z.literal("cost"), cost: count }),
  z.strictObject({
    kind: z.literal("position"),
    position: z.enum(["top", "bottom"]),
  }),
  z.strictObject({
    kind: z.literal("resource"),
    resource: z.enum(["leader", "don"]),
  }),
  z.strictObject({ kind: z.literal("don-return-count"), count }),
  z.strictObject({
    kind: z.literal("face-down"),
    player: seat,
    position: count,
    of: z.number().int().min(1),
  }),
  // A branch of a modal effect, named by the card's program. `card` is the
  // card the branch is about, when it is about one.
  z.strictObject({
    kind: z.literal("mode"),
    mode: z.string().min(1),
    card: instanceId.optional(),
  }),
  z.strictObject({
    kind: z.literal("card"),
    card: instanceId,
    via: instanceId.optional(),
    amount: z.number().int().optional(),
  }),
  z.strictObject({
    kind: z.literal("don-return"),
    pool: z.enum(["active", "rested", "attached"]),
    card: instanceId.optional(),
  }),
  z.strictObject({
    kind: z.literal("order"),
    cards: z.array(instanceId).min(1),
    // How many of the ordered cards go to the primary destination when the
    // effect offers two; the rest go to the alternate one.
    split: count.optional(),
  }),
]);
export type Choice = z.infer<typeof choiceSchema>;

export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("mulligan"),
    decision: z.enum(["keep", "mulligan"]),
  }),
  z.strictObject({ type: z.literal("play"), card: instanceId }),
  z.strictObject({ type: z.literal("attach-don"), target: instanceId }),
  z.strictObject({ type: z.literal("activate"), card: instanceId }),
  z.strictObject({
    type: z.literal("attack"),
    attacker: instanceId,
    target: instanceId,
  }),
  z.strictObject({ type: z.literal("block"), blocker: instanceId }),
  z.strictObject({
    type: z.literal("counter"),
    card: instanceId,
    target: instanceId.optional(),
  }),
  z.strictObject({ type: z.literal("counter-event"), card: instanceId }),
  z.strictObject({
    type: z.literal("trigger"),
    choice: z.enum(["activate", "skip"]),
  }),
  z.strictObject({ type: z.literal("choose"), option: choiceSchema }),
  z.strictObject({ type: z.literal("pass") }),
]);
export type Action = z.infer<typeof actionSchema>;

export const recordedActionSchema = z.strictObject({
  player: seat,
  action: actionSchema,
});
export type RecordedAction = z.infer<typeof recordedActionSchema>;

export const VIEWS = ["full", "p1", "p2"] as const;

const positionFields = {
  format: z.literal("optcg-position"),
  version: z.literal(STATE_FORMAT_VERSION),
  view: z.enum(VIEWS).optional(),
  turn,
  turnPlayer: seat,
  step: stepSchema,
  decider: seat.nullable(),
  result: resultSchema.optional(),
  timeLimit: z.strictObject({ turns: z.number().int().min(1) }).optional(),
  players: z.strictObject({ p1: playerSchema, p2: playerSchema }),
  battle: battleSchema.nullable(),
  trigger: triggerSchema.nullable(),
  effects: z.array(effectSchema),
  usedAbilities: z.array(abilityUseSchema),
  turnFacts: z.strictObject({
    p1: turnFactsSchema.optional(),
    p2: turnFactsSchema.optional(),
  }),
  extensions: extensions.optional(),
};

// Every shuffle of each player's cards in the order it happened, as instance
// ids top first.
const shufflesSchema = z.strictObject({
  p1: z.array(z.array(instanceId)),
  p2: z.array(z.array(instanceId)),
});

// A position with nothing pending: the starting point of a pending one.
export const settledPositionSchema = z.strictObject(positionFields);
export type SettledPosition = z.infer<typeof settledPositionSchema>;

// What a position mid-effect still has to resolve, said as the way there: the
// last settled position and what happened since. Replaying it is the only
// definition of what is pending, so a full view must carry it and a redacted
// view, which could not replay it, carries none of it.
export const pendingSchema = z.strictObject({
  from: settledPositionSchema.optional(),
  actions: z.array(recordedActionSchema).min(1).optional(),
  shuffles: shufflesSchema.optional(),
});

export const positionSchema = z.strictObject({
  ...positionFields,
  pending: pendingSchema.optional(),
});
export type Position = z.infer<typeof positionSchema>;
export type PlayerPosition = z.infer<typeof playerSchema>;
export type CharacterPosition = z.infer<typeof characterSchema>;

export const gameRecordSchema = z.strictObject({
  format: z.literal("optcg-game"),
  version: z.literal(STATE_FORMAT_VERSION),
  // Deck card i is instance `<seat>-card-<i+1>`.
  players: z.strictObject({
    p1: z.strictObject({ leader: cardNumber, deck: z.array(cardNumber) }),
    p2: z.strictObject({ leader: cardNumber, deck: z.array(cardNumber) }),
  }),
  firstPlayer: seat,
  timeLimit: z.strictObject({ turns: z.number().int().min(1) }).optional(),
  // Every shuffle of each player's cards in the order it happened, as instance
  // ids top first; the first one is the opening shuffle.
  shuffles: z.strictObject({
    p1: z.array(z.array(instanceId)).min(1),
    p2: z.array(z.array(instanceId)).min(1),
  }),
  actions: z.array(recordedActionSchema),
  result: resultSchema.optional(),
  extensions: extensions.optional(),
});
export type GameRecord = z.infer<typeof gameRecordSchema>;

export const conformanceCaseSchema = z.strictObject({
  format: z.literal("optcg-case"),
  version: z.literal(STATE_FORMAT_VERSION),
  id: z.string().regex(/^[a-z0-9][a-z0-9._/-]*$/),
  description: z.string().optional(),
  position: positionSchema,
  // Compared as a set. An `order` choice stands for every ordering of its cards.
  legalActions: z.array(actionSchema).optional(),
  after: z
    .strictObject({ action: actionSchema, position: positionSchema })
    .optional(),
  extensions: extensions.optional(),
});
export type ConformanceCase = z.infer<typeof conformanceCaseSchema>;
