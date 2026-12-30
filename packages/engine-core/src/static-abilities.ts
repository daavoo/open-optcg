import {
  cards,
  hasCardTypeIncluding,
  type CardDatabase,
  type CardDefinition,
} from "@one-piece-sim/cards";
import { storedBasePower } from "./base-power.js";
import type { PlayerId } from "@one-piece-sim/protocol";
import type { BoardCard, CardInstance, GameState } from "./model.js";
import {
  evalStaticCondition,
  evalStaticSetBase,
  evalStaticValue,
  matchesDefFilter,
  type StaticBattleKoAttacker,
  type StaticCondition,
  type StaticDefFilter,
  type StaticEvalContext,
  type StaticEvalHooks,
  type StaticSetBaseExpr,
  type StaticValueExpr,
} from "./static-dsl.js";

export type Keyword =
  | "Blocker"
  | "Rush"
  | "Rush: Character"
  | "Unblockable"
  | "Double Attack"
  | "Banish";

export type PowerLayer =
  | { kind: "set-base"; value: StaticSetBaseExpr }
  | { kind: "add"; value: StaticValueExpr };

export interface StaticHandCounter {
  filter: StaticDefFilter;
  when?: StaticCondition;
  setTo?: number;
  add?: number;
  zeroCounterOnly?: true;
}

export interface StaticAbility {
  cardNumber: string;
  scope:
    | "self"
    | "controller-aura"
    | "board-aura"
    | "opponent-aura"
    | "opponent-board-aura"
    | "stage-aura"
    | "opponent-stage-aura";
  // Read by card-support tests for continuous rows implementing timed clauses.
  implementsClause?: "[When Attacking]";
  power?: PowerLayer;
  // Per Bandai OP-17 Q&A, scope: "self" cost layers apply only on the controller's field unless costZone is set.
  cost?: StaticValueExpr;
  costZone?: "hand";
  handCounter?: StaticHandCounter;
  keyword?: { keyword: Keyword; when: StaticCondition };
  readsDon?: readonly DonCountRead[];
  attacksActive?: StaticCondition;
  charactersPlayRested?: StaticCondition;
  trashPlayRush?: StaticCondition;
  // Applies only to rules-based Life damage (not effects that add a Life card to hand).
  faceUpLifeGoesToDeckBottom?: StaticCondition;
  donPhaseDonToLeader?: StaticCondition;
  battleKoImmune?: StaticCondition;
  winsOnOpponentBlock?: StaticCondition;
  onPlayNegated?: StaticCondition;
  attackBlocked?: StaticCondition;
  blocksRefresh?: StaticCondition;
  handPlayDiscount?: StaticValueExpr;
  effectPlayFromHandBarred?: StaticCondition;
  restImmune?: StaticCondition;
  negatesOwnExceptTypeIncluding?: string;
  selfNegatedWhen?: StaticCondition;
  blocksOwnRemovalOfOpponent?: StaticCondition;
  taunt?: StaticCondition;
}

export interface RemovalImmunity {
  cardNumber: string;
  from: "opponent" | "any";
  koOnly?: true;
  protects?: StaticDefFilter;
  when?: StaticCondition;
  readsDon?: readonly DonCountRead[];
  bySource?: StaticDefFilter;
}

type DonCountRead = "own-ceiling" | "opponent";

export const opponentOf = (playerId: PlayerId): PlayerId =>
  playerId === "p1" ? "p2" : "p1";

const HOOKS: StaticEvalHooks = {
  costOf,
  baseEffectiveCost,
  leaderEffectsNegated,
  staticPower,
  boardCardPower,
  cardBasePower,
  costStaysAtLeast,
};

function evalCtx(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  isLeader: boolean,
  db: CardDatabase,
  extra?: Partial<StaticEvalContext>,
): StaticEvalContext {
  return { state, playerId, card, isLeader, db, ...extra };
}

function sourceOwnerFor(
  ability: StaticAbility,
  context: StaticEvalContext,
): PlayerId {
  return ability.scope === "opponent-aura" ||
    ability.scope === "opponent-board-aura" ||
    ability.scope === "opponent-stage-aura"
    ? opponentOf(context.playerId)
    : context.playerId;
}

function withSourceOwner(
  ability: StaticAbility,
  context: StaticEvalContext,
): StaticEvalContext {
  return { ...context, sourceOwnerId: sourceOwnerFor(ability, context) };
}

function costStaysAtLeast(
  context: StaticEvalContext,
  excludeCardNumber: string,
  min: number,
  delta: number,
): boolean {
  const onBoard = context.state.players[context.playerId].board.find(
    (card) => card.instanceId === context.card.instanceId,
  );
  if (!onBoard) return false;
  const printed = context.db.require(context.card.cardNumber).cost ?? 0;
  const others = (include: (ability: StaticAbility) => boolean) =>
    staticCostDeltaWhere(
      context.state,
      context.playerId,
      context.card,
      context.db,
      (ability) => ability.cardNumber !== excludeCardNumber && include(ability),
    );
  const first = others(
    (ability) =>
      ability.scope === "opponent-aura" ||
      ability.scope === "opponent-board-aura",
  );
  if (printed + first < min) return false;
  const temporary = (onBoard.costModifiers ?? [])
    .filter((modifier) => modifier.expiresAtTurn >= context.state.turn)
    .reduce((total, modifier) => total + modifier.amount, 0);
  return printed + others(() => true) + temporary + delta >= min;
}

// Lives here (not queries.ts) to avoid an import cycle; cost layers must never query card costs or staticCostDelta will recurse.
export function costOf(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): number {
  const printed = db.require(card.cardNumber).cost ?? 0;
  const temporary = ((card as BoardCard).costModifiers ?? [])
    .filter((modifier) => modifier.expiresAtTurn >= state.turn)
    .reduce((total, modifier) => total + modifier.amount, 0);
  // Bandai Basic Rules Q&A: a cost below 0 is treated as 0, so a "cost of 0" filter matches a card pushed negative.
  return Math.max(
    0,
    printed + temporary + staticCostDelta(state, playerId, card, db),
  );
}

export const trashEventCount = (
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase,
): number =>
  state.players[playerId].trash.filter(
    (card) => db.require(card.cardNumber).category === "event",
  ).length;

export function effectsNegated(state: GameState, instanceId: string): boolean {
  if (
    (state.negatedEffects ?? []).some(
      (entry) =>
        entry.instanceId === instanceId && entry.expiresAtTurn >= state.turn,
    )
  ) {
    return true;
  }
  return continuouslyNegated(state, instanceId);
}

function continuouslyNegated(state: GameState, instanceId: string): boolean {
  if (continuousNegators.length === 0) return false;
  for (const playerId of ["p1", "p2"] as const) {
    const player = state.players[playerId];
    for (const ability of continuousNegators) {
      const present = player.board.some(
        (card) => card.cardNumber === ability.cardNumber,
      );
      if (!present) continue;
      // The type exclusion qualifies Characters only; the Leader is negated regardless of its type.
      if (instanceId === `${playerId}-leader`) return true;
      const own = player.board.find((card) => card.instanceId === instanceId);
      if (own) {
        return !hasCardTypeIncluding(
          own.cardNumber,
          ability.negatesOwnExceptTypeIncluding!,
        );
      }
    }
  }
  return false;
}

export function leaderEffectsNegated(
  state: GameState,
  playerId: PlayerId,
): boolean {
  return effectsNegated(state, `${playerId}-leader`);
}

export function negateEffects(
  state: GameState,
  instanceId: string,
  expiresAtTurn: number,
): void {
  if (effectsNegated(state, instanceId)) return;
  state.negatedEffects = [
    ...(state.negatedEffects ?? []),
    { instanceId, expiresAtTurn },
  ];
}

// Delete negatedEffects when empty (rather than keeping []) so state hashing matches a game where negation never occurred.
export function clearExpiredNegations(state: GameState): void {
  if (!state.negatedEffects) return;
  const live = state.negatedEffects.filter(
    (entry) => entry.expiresAtTurn > state.turn,
  );
  if (live.length === 0) delete state.negatedEffects;
  else state.negatedEffects = live;
}

export let REMOVAL_IMMUNITIES: readonly RemovalImmunity[] = [];

export let STATIC_OWN_DON_CEILING_CARDS: ReadonlySet<string> = new Set();

export let STATIC_OPPONENT_DON_READERS: ReadonlySet<string> = new Set();

function collectDonReaders(): void {
  const own = new Set<string>();
  const opponent = new Set<string>();
  for (const row of [...STATIC_ABILITIES, ...REMOVAL_IMMUNITIES]) {
    for (const read of row.readsDon ?? []) {
      (read === "own-ceiling" ? own : opponent).add(row.cardNumber);
    }
  }
  STATIC_OWN_DON_CEILING_CARDS = own;
  STATIC_OPPONENT_DON_READERS = opponent;
}

export function registerRemovalImmunities(
  immunities: readonly RemovalImmunity[],
): void {
  REMOVAL_IMMUNITIES = immunities;
  collectDonReaders();
}

function immunityHolds(
  immunity: RemovalImmunity,
  state: GameState,
  ownerId: PlayerId,
  card: CardInstance,
  removalKind: "ko" | "off-field",
  source: CardDefinition | undefined,
  sourcePlayerId: PlayerId,
  sourceInstanceId: string | undefined,
  db: CardDatabase,
): boolean {
  if (immunity.koOnly === true && removalKind !== "ko") return false;
  if (immunity.bySource !== undefined) {
    if (source === undefined) return false;
    const sourceOnBoard =
      sourceInstanceId === undefined
        ? undefined
        : state.players[sourcePlayerId].board.find(
            (candidate) => candidate.instanceId === sourceInstanceId,
          );
    const sourceBasePower = sourceOnBoard
      ? cardBasePower(state, sourcePlayerId, sourceOnBoard, db)
      : (source.power ?? undefined);
    if (!matchesDefFilter(source, immunity.bySource, sourceBasePower)) {
      return false;
    }
  }
  if (immunity.when === undefined) return true;
  return evalStaticCondition(
    immunity.when,
    evalCtx(state, ownerId, card, false, db),
    HOOKS,
  );
}

export function isRestImmune(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): boolean {
  const own = bySelf.get(card.cardNumber);
  if (!own || effectsNegated(state, card.instanceId)) return false;
  const context = evalCtx(state, playerId, card, false, db);
  return own.some(
    (ability) =>
      ability.restImmune !== undefined &&
      evalStaticCondition(ability.restImmune, context, HOOKS),
  );
}

export function characterEffectsSwitchedOff(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): boolean {
  if (effectsNegated(state, card.instanceId)) return true;
  const own = bySelf.get(card.cardNumber);
  if (!own) return false;
  const context = evalCtx(state, playerId, card, false, db);
  return own.some(
    (ability) =>
      ability.selfNegatedWhen !== undefined &&
      evalStaticCondition(ability.selfNegatedWhen, context, HOOKS),
  );
}

export function isRemovalImmune(
  state: GameState,
  ownerId: PlayerId,
  card: CardInstance,
  sourcePlayerId: PlayerId,
  sourceCardNumber?: string,
  db: CardDatabase = cards,
  removalKind: "ko" | "off-field" = "ko",
  sourceInstanceId?: string,
): boolean {
  const source =
    sourceCardNumber === undefined ? undefined : db.get(sourceCardNumber);
  if (sourcePlayerId !== ownerId) {
    const sourceLeader = state.players[sourcePlayerId].leaderCardNumber;
    const sourceOwn = bySelf.get(sourceLeader);
    if (
      sourceOwn &&
      !leaderEffectsNegated(state, sourcePlayerId) &&
      sourceOwn.some(
        (ability) =>
          ability.blocksOwnRemovalOfOpponent !== undefined &&
          evalStaticCondition(
            ability.blocksOwnRemovalOfOpponent,
            evalCtx(
              state,
              sourcePlayerId,
              {
                instanceId: `${sourcePlayerId}-leader`,
                cardNumber: sourceLeader,
              },
              true,
              db,
            ),
            HOOKS,
          ),
      )
    ) {
      return true;
    }
  }
  // Checked before the own-source guard because "any" immunities (e.g. Denjiro) block the controller's own effects too.
  if (
    !effectsNegated(state, card.instanceId) &&
    REMOVAL_IMMUNITIES.some(
      (immunity) =>
        immunity.from === "any" &&
        immunity.protects === undefined &&
        immunity.cardNumber === card.cardNumber &&
        immunityHolds(
          immunity,
          state,
          ownerId,
          card,
          removalKind,
          source,
          sourcePlayerId,
          sourceInstanceId,
          db,
        ),
    )
  ) {
    return true;
  }
  // Checked before own-source and effectsNegated guards: Sabo's protection blocks own effects and isn't the target's own text.
  if (
    removalKind === "ko" &&
    "koImmuneToEffectsUntilTurn" in card &&
    ((card as BoardCard).koImmuneToEffectsUntilTurn ?? -1) >= state.turn
  ) {
    return true;
  }
  if (sourcePlayerId === ownerId) return false;
  // Checked before effectsNegated: Trebol's protection isn't the target's own text, so negating the target doesn't strip it.
  if (
    removalKind === "ko" &&
    "koImmuneToOpponentEffectsUntilTurn" in card &&
    ((card as BoardCard).koImmuneToOpponentEffectsUntilTurn ?? -1) >= state.turn
  ) {
    return true;
  }
  // Checked before effectsNegated: a teammate's aura isn't the target's own text, so negating the target doesn't strip it.
  if (
    REMOVAL_IMMUNITIES.some(
      (aura) =>
        aura.protects !== undefined &&
        matchesDefFilter(db.require(card.cardNumber), aura.protects) &&
        state.players[ownerId].board.some(
          (candidate) =>
            candidate.cardNumber === aura.cardNumber &&
            !effectsNegated(state, candidate.instanceId) &&
            immunityHolds(
              aura,
              state,
              ownerId,
              candidate,
              removalKind,
              source,
              sourcePlayerId,
              sourceInstanceId,
              db,
            ),
        ),
    )
  ) {
    return true;
  }
  if (effectsNegated(state, card.instanceId)) return false;
  return REMOVAL_IMMUNITIES.some(
    (immunity) =>
      immunity.from === "opponent" &&
      immunity.protects === undefined &&
      immunity.cardNumber === card.cardNumber &&
      immunityHolds(
        immunity,
        state,
        ownerId,
        card,
        removalKind,
        source,
        sourcePlayerId,
        sourceInstanceId,
        db,
      ),
  );
}

export let STATIC_ABILITIES: readonly StaticAbility[] = [];

const bySelf = new Map<string, StaticAbility[]>();
const aurasBySource = new Map<
  string,
  { ability: StaticAbility; position: number }[]
>();
const selfKeywordConditionals = new Set<string>();
let continuousNegators: StaticAbility[] = [];

export function registerStaticAbilities(
  abilities: readonly StaticAbility[],
): void {
  STATIC_ABILITIES = abilities;
  collectDonReaders();
  bySelf.clear();
  aurasBySource.clear();
  selfKeywordConditionals.clear();
  continuousNegators = [];
  for (const [position, ability] of abilities.entries()) {
    if (ability.negatesOwnExceptTypeIncluding !== undefined) {
      continuousNegators.push(ability);
    }
    if (ability.scope !== "self") {
      const list = aurasBySource.get(ability.cardNumber) ?? [];
      list.push({ ability, position });
      aurasBySource.set(ability.cardNumber, list);
    } else {
      const list = bySelf.get(ability.cardNumber) ?? [];
      list.push(ability);
      bySelf.set(ability.cardNumber, list);
      if (ability.keyword) {
        selfKeywordConditionals.add(
          `${ability.cardNumber}\u0000${ability.keyword.keyword}`,
        );
      }
    }
  }
}

export function tauntTargetIds(
  state: GameState,
  defenderPlayerId: PlayerId,
  db: CardDatabase = cards,
): Set<string> {
  const result = new Set<string>();
  for (const card of state.players[defenderPlayerId].board) {
    const own = bySelf.get(card.cardNumber);
    if (!own || effectsNegated(state, card.instanceId)) continue;
    const context = evalCtx(state, defenderPlayerId, card, false, db);
    if (
      own.some(
        (ability) =>
          ability.taunt !== undefined &&
          evalStaticCondition(ability.taunt, context, HOOKS),
      )
    ) {
      result.add(card.instanceId);
    }
  }
  return result;
}

export function conditionalSelfKeywords(
  cardNumber: string,
): readonly Keyword[] {
  return (bySelf.get(cardNumber) ?? [])
    .map((ability) => ability.keyword?.keyword)
    .filter((keyword): keyword is Keyword => keyword !== undefined);
}

function auraReaches(aura: StaticAbility, context: StaticEvalContext): boolean {
  const { state, playerId } = context;
  switch (aura.scope) {
    // Leader auras still apply to negated Characters; only negating the Leader stops them.
    case "controller-aura":
      return (
        state.players[playerId].leaderCardNumber === aura.cardNumber &&
        !leaderEffectsNegated(state, playerId)
      );
    case "opponent-aura": {
      const auraPlayerId = opponentOf(playerId);
      return (
        state.players[auraPlayerId].leaderCardNumber === aura.cardNumber &&
        !leaderEffectsNegated(state, auraPlayerId)
      );
    }
    case "stage-aura":
    case "opponent-stage-aura": {
      const stage =
        state.players[
          aura.scope === "opponent-stage-aura" ? opponentOf(playerId) : playerId
        ].stage;
      return (
        stage?.cardNumber === aura.cardNumber &&
        !effectsNegated(state, stage.instanceId)
      );
    }
    case "board-aura":
    case "opponent-board-aura":
      return boardAuraCopies(aura, context) > 0;
    case "self":
      return false;
  }
}

function boardAuraCopies(
  aura: StaticAbility,
  context: StaticEvalContext,
): number {
  const { state, playerId } = context;
  const board =
    state.players[
      aura.scope === "opponent-board-aura" ? opponentOf(playerId) : playerId
    ].board;
  return board.filter(
    (card) =>
      card.cardNumber === aura.cardNumber &&
      !effectsNegated(state, card.instanceId),
  ).length;
}

function abilitiesFor(context: StaticEvalContext): StaticAbility[] {
  const own = bySelf.get(context.card.cardNumber);
  const abilities: StaticAbility[] =
    own && !effectsNegated(context.state, context.card.instanceId)
      ? [...own]
      : [];
  const candidates = presentAuras(context.state);
  if (candidates.length === 0) return abilities;
  const reaching = candidates.filter(({ ability }) =>
    auraReaches(ability, context),
  );
  if (reaching.length > 1)
    reaching.sort((left, right) => left.position - right.position);
  for (const { ability } of reaching) {
    const copies =
      ability.scope === "board-aura" || ability.scope === "opponent-board-aura"
        ? boardAuraCopies(ability, context)
        : 1;
    for (let copy = 0; copy < copies; copy += 1) abilities.push(ability);
  }
  return abilities;
}

function presentAuras(
  state: GameState,
): { ability: StaticAbility; position: number }[] {
  const found: { ability: StaticAbility; position: number }[] = [];
  for (const playerId of ["p1", "p2"] as const) {
    const player = state.players[playerId];
    collectAuras(found, player.leaderCardNumber);
    if (player.stage) collectAuras(found, player.stage.cardNumber);
    for (const card of player.board) collectAuras(found, card.cardNumber);
  }
  return found;
}

function collectAuras(
  found: { ability: StaticAbility; position: number }[],
  cardNumber: string,
): void {
  const list = aurasBySource.get(cardNumber);
  if (!list) return;
  for (const entry of list) if (!found.includes(entry)) found.push(entry);
}

// Omits temporary costModifiers and auras to prevent infinite recursion when called from an aura predicate.
export function baseEffectiveCost(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): number {
  const printed = db.require(card.cardNumber).cost ?? 0;
  if (effectsNegated(state, card.instanceId)) return printed;
  const context = evalCtx(state, playerId, card, false, db);
  return (bySelf.get(card.cardNumber) ?? []).reduce(
    (total, ability) =>
      total +
      (ability.cost !== undefined && selfCostReads(ability, context)
        ? evalStaticValue(
            ability.cost,
            withSourceOwner(ability, context),
            HOOKS,
          )
        : 0),
    printed,
  );
}

// Bandai P-032 Q&A: cost auras apply only on the field ("board"), never to Character cards in hand or trash.
function selfCostReads(
  ability: StaticAbility,
  context: StaticEvalContext,
): boolean {
  if (ability.cost === undefined) return true;
  const player = context.state.players[context.playerId];
  const id = context.card.instanceId;
  if (ability.scope === "self" && ability.costZone === "hand")
    return player.hand.some((card) => card.instanceId === id);
  return (
    player.board.some((card) => card.instanceId === id) ||
    player.stage?.instanceId === id
  );
}

function staticCostDelta(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): number {
  const context = evalCtx(state, playerId, card, false, db);
  return abilitiesFor(context).reduce(
    (total, ability) =>
      total +
      (ability.cost !== undefined && selfCostReads(ability, context)
        ? evalStaticValue(
            ability.cost,
            withSourceOwner(ability, context),
            HOOKS,
          )
        : 0),
    0,
  );
}

// Filters admitted abilities to avoid self-recursion when a cost layer's condition queries other cost layers (e.g. OP10-042).
export function staticCostDeltaWhere(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase,
  include: (ability: StaticAbility) => boolean,
): number {
  const context = evalCtx(state, playerId, card, false, db);
  return abilitiesFor(context).reduce(
    (total, ability) =>
      total +
      (ability.cost !== undefined &&
      include(ability) &&
      selfCostReads(ability, context)
        ? evalStaticValue(
            ability.cost,
            withSourceOwner(ability, context),
            HOOKS,
          )
        : 0),
    0,
  );
}

interface StaticPowerContribution {
  cardNumber: string;
  amount: number;
}

// Rule 4-9-2-1: when baseIsSet is true (stored setter), set-base only raises power (highest wins); otherwise it replaces printed power.
export function staticPowerContributions(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  isLeader: boolean,
  printed: number,
  db: CardDatabase = cards,
  baseIsSet = false,
): StaticPowerContribution[] {
  const context = evalCtx(state, playerId, card, isLeader, db);
  const abilities = abilitiesFor(context);
  const contributions: StaticPowerContribution[] = [];
  const setBase = highestStaticSetBase(abilities, context);
  if (setBase && (!baseIsSet || setBase.value > printed)) {
    if (setBase.value !== printed) {
      contributions.push({
        cardNumber: setBase.cardNumber,
        amount: setBase.value - printed,
      });
    }
  }
  for (const ability of abilities) {
    if (ability.power?.kind !== "add") continue;
    const amount = evalStaticValue(
      ability.power.value,
      withSourceOwner(ability, context),
      HOOKS,
    );
    if (amount !== 0)
      contributions.push({ cardNumber: ability.cardNumber, amount });
  }
  return contributions;
}

function highestStaticSetBase(
  abilities: readonly StaticAbility[],
  context: StaticEvalContext,
): { cardNumber: string; value: number } | undefined {
  let highest: { cardNumber: string; value: number } | undefined;
  for (const ability of abilities) {
    if (ability.power?.kind !== "set-base") continue;
    const value = evalStaticSetBase(
      ability.power.value,
      withSourceOwner(ability, context),
      HOOKS,
    );
    if (value === undefined) continue;
    if (!highest || value > highest.value)
      highest = { cardNumber: ability.cardNumber, value };
  }
  return highest;
}

export function boardCardPower(
  state: GameState,
  playerId: PlayerId,
  card: BoardCard,
  includeAttachedDon = true,
  db: CardDatabase = cards,
): number {
  const override = storedBasePower(card.basePowerOverrides, state.turn);
  const printed = override ?? db.require(card.cardNumber).power ?? 0;
  const modifiers = (card.powerModifiers ?? [])
    .filter((modifier) => modifier.expiresAtTurn >= state.turn)
    .reduce((total, modifier) => total + modifier.amount, 0);
  return (
    staticPower(
      state,
      playerId,
      card,
      false,
      printed,
      db,
      override !== undefined,
    ) +
    modifiers +
    (includeAttachedDon ? (card.attachedDon?.length ?? 0) * 1000 : 0)
  );
}

export function cardBasePower(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): number | undefined {
  const player = state.players[playerId];
  if (card.instanceId === `${playerId}-leader`) {
    const override = storedBasePower(player.leaderBasePowers, state.turn);
    const printed = override ?? db.require(player.leaderCardNumber).power ?? 0;
    return staticBasePower(
      state,
      playerId,
      card,
      true,
      printed,
      db,
      override !== undefined,
    );
  }
  const printed = db.require(card.cardNumber).power ?? undefined;
  const onBoard = player.board.find(
    (candidate) => candidate.instanceId === card.instanceId,
  );
  if (!onBoard) return printed;
  const override = storedBasePower(onBoard.basePowerOverrides, state.turn);
  const base = override ?? printed;
  if (base === undefined) return undefined;
  return staticBasePower(
    state,
    playerId,
    onBoard,
    false,
    base,
    db,
    override !== undefined,
  );
}

// Bandai OP14-053 Q&A: K.O. triggers check the base power the Character had on the field, not its printed power in trash.
export function departedCardBasePower(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): number | undefined {
  const printed = db.require(card.cardNumber).power ?? undefined;
  const override =
    "basePowerOverrides" in card
      ? storedBasePower((card as BoardCard).basePowerOverrides, state.turn)
      : undefined;
  const base = override ?? printed;
  if (base === undefined) return undefined;
  return staticBasePower(
    state,
    playerId,
    card,
    false,
    base,
    db,
    override !== undefined,
  );
}

function staticBasePower(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  isLeader: boolean,
  printed: number,
  db: CardDatabase,
  baseIsSet: boolean,
): number {
  const context = evalCtx(state, playerId, card, isLeader, db);
  const setBase = highestStaticSetBase(abilitiesFor(context), context);
  if (!setBase) return printed;
  return baseIsSet ? Math.max(printed, setBase.value) : setBase.value;
}

export function staticPower(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  isLeader: boolean,
  printed: number,
  db: CardDatabase = cards,
  baseIsSet = false,
): number {
  return staticPowerContributions(
    state,
    playerId,
    card,
    isLeader,
    printed,
    db,
    baseIsSet,
  ).reduce((total, contribution) => total + contribution.amount, printed);
}

// OP-17 Q&A: setTo replaces Character counter (short-circuiting zero-counter bonuses).
export function handCounterPower(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase = cards,
): number {
  const definition = db.require(cardNumber);
  const context = evalCtx(
    state,
    playerId,
    { instanceId: `${playerId}-hand-counter`, cardNumber },
    false,
    db,
  );
  const aura = leaderHandCounterBonus(context, definition);
  if (definition.category !== "character") return aura;
  return aura + characterHandCounterPower(context, definition);
}

function leaderHandCounterBonus(
  context: StaticEvalContext,
  definition: CardDefinition,
): number {
  const leader = context.state.players[context.playerId].leaderCardNumber;
  let bonus = 0;
  for (const { ability } of aurasBySource.get(leader) ?? []) {
    const hc = ability.handCounter;
    if (
      ability.scope === "controller-aura" &&
      hc &&
      hc.add !== undefined &&
      !leaderEffectsNegated(context.state, context.playerId) &&
      matchesDefFilter(definition, hc.filter) &&
      (hc.when === undefined || evalStaticCondition(hc.when, context, HOOKS))
    ) {
      bonus += hc.add;
    }
  }
  return bonus;
}

function handCounterEntriesFor(
  context: StaticEvalContext,
): StaticHandCounter[] {
  const found: StaticHandCounter[] = [];
  const board = context.state.players[context.playerId].board;
  for (const card of board) {
    if (effectsNegated(context.state, card.instanceId)) continue;
    for (const { ability } of aurasBySource.get(card.cardNumber) ?? []) {
      if (ability.scope === "board-aura" && ability.handCounter) {
        found.push(ability.handCounter);
      }
    }
  }
  for (const ability of bySelf.get(context.card.cardNumber) ?? []) {
    if (ability.handCounter) found.push(ability.handCounter);
  }
  return found;
}

function characterHandCounterPower(
  context: StaticEvalContext,
  definition: CardDefinition,
): number {
  const entries = handCounterEntriesFor(context);
  const printedCounter = definition.counter ?? 0;
  for (const hc of entries) {
    if (
      hc.setTo !== undefined &&
      matchesDefFilter(definition, hc.filter) &&
      (hc.when === undefined || evalStaticCondition(hc.when, context, HOOKS))
    ) {
      return hc.setTo - printedCounter;
    }
  }
  let bonus = 0;
  const seenZeroBonus = new Set<StaticHandCounter>();
  for (const hc of entries) {
    if (hc.add === undefined) continue;
    if (hc.zeroCounterOnly && printedCounter > 0) continue;
    if (hc.zeroCounterOnly && seenZeroBonus.has(hc)) continue;
    if (
      matchesDefFilter(definition, hc.filter) &&
      (hc.when === undefined || evalStaticCondition(hc.when, context, HOOKS))
    ) {
      bonus += hc.add;
      if (hc.zeroCounterOnly) seenZeroBonus.add(hc);
    }
  }
  return bonus;
}

export function attacksActiveCharacters(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): boolean {
  if (effectsNegated(state, card.instanceId)) return false;
  const context = evalCtx(state, playerId, card, false, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.attacksActive !== undefined &&
      evalStaticCondition(
        ability.attacksActive,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function attackBannedByOwnText(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  db: CardDatabase = cards,
): boolean {
  if (effectsNegated(state, card.instanceId)) return false;
  const context = evalCtx(state, playerId, card, false, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.attackBlocked !== undefined &&
      evalStaticCondition(
        ability.attackBlocked,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

function leaderContext(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase,
): StaticEvalContext {
  return evalCtx(
    state,
    playerId,
    {
      instanceId: `${playerId}-leader`,
      cardNumber: state.players[playerId].leaderCardNumber,
    },
    true,
    db,
  );
}

export function survivesBattleKo(
  state: GameState,
  ownerId: PlayerId,
  card: CardInstance,
  attacker: StaticBattleKoAttacker,
  db: CardDatabase = cards,
): boolean {
  if (
    "battleKoImmuneUntilTurn" in card &&
    ((card as BoardCard).battleKoImmuneUntilTurn ?? -1) >= state.turn
  ) {
    return true;
  }
  const context = evalCtx(state, ownerId, card, false, db, { attacker });
  return abilitiesFor(context).some(
    (ability) =>
      ability.battleKoImmune !== undefined &&
      evalStaticCondition(
        ability.battleKoImmune,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function winsOnOpponentBlock(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase = cards,
): boolean {
  return state.players[playerId].board.some((card) => {
    const context = evalCtx(state, playerId, card, false, db);
    return abilitiesFor(context).some(
      (ability) =>
        ability.winsOnOpponentBlock !== undefined &&
        evalStaticCondition(
          ability.winsOnOpponentBlock,
          withSourceOwner(ability, context),
          HOOKS,
        ),
    );
  });
}

export function trashPlayGrantsRush(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase = cards,
): boolean {
  const context = evalCtx(
    state,
    playerId,
    {
      instanceId: `${playerId}-leader`,
      cardNumber: state.players[playerId].leaderCardNumber,
    },
    true,
    db,
    { targetCardNumber: cardNumber },
  );
  return abilitiesFor(context).some(
    (ability) =>
      ability.trashPlayRush !== undefined &&
      evalStaticCondition(
        ability.trashPlayRush,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function refreshBlocked(
  state: GameState,
  playerId: PlayerId,
  card: BoardCard,
  db: CardDatabase = cards,
): boolean {
  const context = evalCtx(state, playerId, card, false, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.blocksRefresh !== undefined &&
      evalStaticCondition(
        ability.blocksRefresh,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function staticHandPlayDiscount(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase = cards,
): number {
  const context = evalCtx(
    state,
    playerId,
    { instanceId: `${playerId}-hand-price`, cardNumber },
    false,
    db,
  );
  return abilitiesFor(context).reduce(
    (total, ability) =>
      total +
      (ability.handPlayDiscount !== undefined
        ? evalStaticValue(
            ability.handPlayDiscount,
            withSourceOwner(ability, context),
            HOOKS,
          )
        : 0),
    0,
  );
}

export function staticHandCostDelta(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase = cards,
): number {
  const context = evalCtx(
    state,
    playerId,
    { instanceId: `${playerId}-hand-price`, cardNumber },
    false,
    db,
  );
  return (bySelf.get(cardNumber) ?? []).reduce(
    (total, ability) =>
      ability.costZone === "hand" && ability.cost !== undefined
        ? total +
          evalStaticValue(
            ability.cost,
            withSourceOwner(ability, context),
            HOOKS,
          )
        : total,
    0,
  );
}

export function effectPlayBarred(
  state: GameState,
  playerId: PlayerId,
  cardNumber: string,
  db: CardDatabase = cards,
): boolean {
  const context = evalCtx(
    state,
    playerId,
    { instanceId: `${playerId}-hand-play`, cardNumber },
    false,
    db,
  );
  return abilitiesFor(context).some(
    (ability) =>
      ability.effectPlayFromHandBarred !== undefined &&
      evalStaticCondition(
        ability.effectPlayFromHandBarred,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function charactersArriveRested(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase = cards,
): boolean {
  const context = leaderContext(state, playerId, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.charactersPlayRested !== undefined &&
      evalStaticCondition(
        ability.charactersPlayRested,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function faceUpLifeBanksToDeck(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase = cards,
): boolean {
  const context = leaderContext(state, playerId, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.faceUpLifeGoesToDeckBottom !== undefined &&
      evalStaticCondition(
        ability.faceUpLifeGoesToDeckBottom,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function donPhaseGivesLeaderDon(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase = cards,
): boolean {
  const context = leaderContext(state, playerId, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.donPhaseDonToLeader !== undefined &&
      evalStaticCondition(
        ability.donPhaseDonToLeader,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function onPlayEffectsNegated(
  state: GameState,
  playerId: PlayerId,
  db: CardDatabase = cards,
): boolean {
  if ((state.players[playerId].onPlayNegatedUntilTurn ?? -1) >= state.turn) {
    return true;
  }
  const context = leaderContext(state, playerId, db);
  return abilitiesFor(context).some(
    (ability) =>
      ability.onPlayNegated !== undefined &&
      evalStaticCondition(
        ability.onPlayNegated,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}

export function hasStaticKeyword(
  state: GameState,
  playerId: PlayerId,
  card: CardInstance,
  keyword: Keyword,
  db: CardDatabase = cards,
  isLeader = false,
): boolean {
  // Negation strips the card's printed keywords, not keywords granted by another card's aura or turn-scoped flags.
  const negated = effectsNegated(state, card.instanceId);
  const context = evalCtx(state, playerId, card, isLeader, db);
  // Self conditionals override printed keywords; auras from other cards only add so an out-of-range aura cannot strip a printed keyword.
  const ownConditional = selfKeywordConditionals.has(
    `${card.cardNumber}\u0000${keyword}`,
  );
  const abilities = abilitiesFor(context);
  const own = negated
    ? false
    : ownConditional
      ? abilities.some(
          (ability) =>
            ability.scope === "self" &&
            ability.keyword?.keyword === keyword &&
            evalStaticCondition(
              ability.keyword.when,
              withSourceOwner(ability, context),
              HOOKS,
            ),
        )
      : context.db.facts(card.cardNumber).keywords.includes(keyword);
  if (own) return true;
  return abilities.some(
    (ability) =>
      ability.scope !== "self" &&
      ability.keyword?.keyword === keyword &&
      evalStaticCondition(
        ability.keyword.when,
        withSourceOwner(ability, context),
        HOOKS,
      ),
  );
}
