import { dealDamage, flipLife } from "./life.js";
import {
  damageReplacementOption,
  damageReplacementProtectors,
} from "./damage-replacement.js";
import {
  boardCardNames,
  eligibleReplacements,
  replacementCoveredTargets,
  replacementCostEffect,
} from "./replacement-eligibility.js";
import {
  cardAttributes,
  cards as defaultCardDatabase,
  hasCardName,
  hasCardType,
  hasCardTypeIncluding,
  type CardDatabase,
} from "@one-piece-sim/cards";
import type { PlayerId, PublicEvent } from "@one-piece-sim/protocol";
import {
  type BoardCard,
  type CardInstance,
  type GameState,
  forgetOncePerTurnUses,
  retargetAttack,
} from "./model.js";
import {
  currentPower,
  donPowerApplies,
  effectiveCost,
  recordDeckTopKnowledge,
  searchRevealIsPublic,
} from "./queries.js";
import { knockOut } from "./removal.js";
import {
  charactersArriveRested,
  effectPlayBarred,
  effectsNegated,
  faceUpLifeBanksToDeck,
  trashPlayGrantsRush,
  isRemovalImmune,
  isRestImmune,
  negateEffects,
} from "./static-abilities.js";
import { activeDonOwner, fieldDonCount, returnDonToDeck } from "./don.js";
import { nextInt, shuffle } from "@one-piece-sim/protocol";
import { shuffleCards } from "./recorded-shuffle.js";
import {
  type PlayerRef,
  type CardZone,
  type ZonePosition,
  type MechanicContext,
  battleParticipant,
  battleTargetMatches,
  type MechanicEffect,
  type MechanicProgram,
  type MechanicInvocation,
  type MechanicExecution,
  type MechanicPendingChoice,
  type MechanicResult,
  type MechanicSignal,
} from "./mechanic-dsl.js";
import {
  givenDonOfBinding,
  printedCostOfBinding,
  stagePlay,
  eventPlay,
  selectCards,
  baseCardPower,
  addBasePowerSetter,
  setBaseCardPower,
  conditionMatches,
  boardCardAttributes,
} from "./mechanic-conditions.js";
import {
  getMechanicChoiceOptions,
  takeForcedChoices,
} from "./mechanic-choices.js";
export {
  getMechanicChoiceOptions,
  resolveMechanicChoice,
} from "./mechanic-choices.js";
export {
  whenRestedCards,
  registerWhenRestedCards,
  effectSelectsNothing,
  programChangesNothing,
  programBuffsOwnPowerForTheTurn,
  programKeywordGrant,
  programRestedDonGift,
  programUsesBattlePower,
  programRedirectSelectors,
  programBattlePower,
} from "./program-analysis.js";
export {
  boardCardAttributes,
  selectCards,
  conditionMatches,
  bareGateCondition,
  programSelectsNothing,
} from "./mechanic-conditions.js";
export {
  registerReplacementPrograms,
  type EligibleReplacement,
  type RemovalCause,
  eligibleReplacements,
  replacementCostEffect,
} from "./replacement-eligibility.js";
export {
  type PlayerRef,
  leaderBattledCharacterKey,
  type MoveDestination,
  describeMoveDestination,
  type CardZone,
  type ZonePosition,
  OWN_CARDS_ZONES,
  restableCards,
  type MechanicContext,
  type CardSelector,
  type BattleTargetFilter,
  type BattleParticipant,
  battleParticipant,
  battleTargetMatches,
  type MechanicCondition,
  type MechanicEffect,
  type MechanicProgram,
  type MechanicProgramInvocation,
  type OnPlayHandlerInvocation,
  type MechanicInvocation,
  type MechanicPendingChoice,
  type MechanicResult,
  type MechanicSignal,
} from "./mechanic-dsl.js";

export const opponentOf = (playerId: PlayerId): PlayerId =>
  playerId === "p1" ? "p2" : "p1";

export function resolvePlayer(
  context: MechanicContext,
  ref: PlayerRef,
): PlayerId {
  return ref === "self"
    ? context.sourcePlayerId
    : opponentOf(context.sourcePlayerId);
}

export function zoneCards(
  state: GameState,
  playerId: PlayerId,
  zone: CardZone,
): CardInstance[] {
  if (zone === "stage") {
    const stage = state.players[playerId].stage;
    return stage ? [stage] : [];
  }
  return state.players[playerId][zone];
}

// Uses card indices rather than instance IDs so hidden card IDs never leak to options.
const ORDER_OPTION_PREFIX = "order:";

export function formatOrderOption(order: readonly number[]): string {
  return `${ORDER_OPTION_PREFIX}${order.join(",")}`;
}

// Bandai ST21-015 Q&A 2: 'opponent's next turn' resolved off-turn means that current turn, so off-turn grants expire 1 turn sooner.
function ownTurnExpiry(
  state: GameState,
  execution: MechanicExecution,
  afterTurns: number,
): number {
  if (afterTurns === 0) return state.turn;
  const offTurn = state.turnPlayerId !== execution.context.sourcePlayerId;
  return state.turn + afterTurns - (offTurn ? 1 : 0);
}

// Bandai OP15-066 Q&A 1: 'top or bottom' placement never splits cards, so atPrimary is only 0 or order.length (in one option id).
export function formatSplitOrderOption(
  order: readonly number[],
  atPrimary: number,
): string {
  return `${formatOrderOption(order)}|${atPrimary}`;
}

export function parseOrderSplit(
  optionId: string,
  count: number,
): number | undefined {
  const separator = optionId.lastIndexOf("|");
  if (separator === -1) return undefined;
  const payload = optionId.slice(separator + 1);
  if (!/^\d+$/.test(payload)) return undefined;
  const atPrimary = Number(payload);
  return atPrimary <= count ? atPrimary : undefined;
}

export function parseOrderOption(
  optionId: string,
  count: number,
): number[] | undefined {
  if (!optionId.startsWith(ORDER_OPTION_PREFIX)) return undefined;
  const separator = optionId.lastIndexOf("|");
  const body = separator === -1 ? optionId : optionId.slice(0, separator);
  const parts = body.slice(ORDER_OPTION_PREFIX.length).split(",");
  if (parts.length !== count) return undefined;
  // Guard against Number('') === 0 and Number(' 1') === 1 coercing malformed option strings into valid permutations.
  if (!parts.every((part) => /^\d+$/.test(part))) return undefined;
  const order = parts.map((part) => Number(part));
  if (order.some((index) => index >= count)) return undefined;
  if (new Set(order).size !== count) return undefined;
  return order;
}

// Uses index rather than instance ID so the hidden card ID does not leak to the picker.
const FACE_DOWN_OPTION_PREFIX = "face-down:";

export function faceDownOption(index: number): string {
  return `${FACE_DOWN_OPTION_PREFIX}${index}`;
}

export function parseFaceDownOption(
  optionId: string,
  count: number,
): number | undefined {
  if (!optionId.startsWith(FACE_DOWN_OPTION_PREFIX)) return undefined;
  const payload = optionId.slice(FACE_DOWN_OPTION_PREFIX.length);
  if (!/^\d+$/.test(payload)) return undefined;
  const index = Number(payload);
  return index < count ? index : undefined;
}

export function findInstanceCardNumber(
  state: GameState,
  instanceId: string,
): string | undefined {
  const zones: readonly CardZone[] = [
    "deck",
    "hand",
    "life",
    "board",
    "trash",
    "stage",
  ];
  for (const playerId of ["p1", "p2"] as const) {
    for (const zone of zones) {
      const found = zoneCards(state, playerId, zone).find(
        (card) => card.instanceId === instanceId,
      );
      if (found) return found.cardNumber;
    }
  }
  return undefined;
}

let eventMainRegistry: ReadonlyMap<
  string,
  {
    cost: number;
    donMinus?: number;
    restDon?: number;
    program: MechanicProgram;
  }
> = new Map();

let triggerProgramRegistry: ReadonlyMap<string, MechanicProgram> = new Map();

export function registerTriggerPrograms(
  registry: ReadonlyMap<string, MechanicProgram>,
): void {
  triggerProgramRegistry = registry;
}

export function registerEventMainPrograms(
  registry: ReadonlyMap<
    string,
    {
      cost: number;
      donMinus?: number;
      restDon?: number;
      program: MechanicProgram;
    }
  >,
): void {
  eventMainRegistry = registry;
}

export const REMOVABLE_ZONES = [
  "deck",
  "hand",
  "life",
  "board",
  "trash",
  "stage",
] as const;

export function findCardZone(
  state: GameState,
  instanceId: string,
): { playerId: PlayerId; zone: CardZone } | undefined {
  for (const playerId of ["p1", "p2"] as const) {
    for (const zone of REMOVABLE_ZONES) {
      if (
        zoneCards(state, playerId, zone).some(
          (card) => card.instanceId === instanceId,
        )
      ) {
        return { playerId, zone };
      }
    }
  }
  return undefined;
}

function moveSource(
  state: GameState,
  execution: MechanicExecution,
  sourceBinding: string | undefined,
): { cardNumber: string; playerId: PlayerId } {
  const instanceId =
    sourceBinding === undefined
      ? undefined
      : execution.bindings[sourceBinding]?.[0];
  if (instanceId !== undefined) {
    const leaderOf = (["p1", "p2"] as const).find(
      (playerId) => instanceId === `${playerId}-leader`,
    );
    if (leaderOf) {
      return {
        cardNumber: state.players[leaderOf].leaderCardNumber,
        playerId: leaderOf,
      };
    }
    const found = findCardZone(state, instanceId);
    const card =
      found &&
      zoneCards(state, found.playerId, found.zone).find(
        (candidate) => candidate.instanceId === instanceId,
      );
    if (found && card) {
      return { cardNumber: card.cardNumber, playerId: found.playerId };
    }
  }
  return {
    cardNumber: execution.context.source.cardNumber,
    playerId: execution.context.sourcePlayerId,
  };
}

function playsBinding(effect: MechanicEffect, bind: string): boolean {
  if (effect.kind === "play") return effect.binding === bind;
  if (effect.kind === "sequence") {
    return effect.effects.some((step) => playsBinding(step, bind));
  }
  return false;
}

export function effectPlayableCandidates<T extends CardInstance>(
  state: GameState,
  candidates: T[],
  effect: MechanicEffect,
  bind: string,
  db: CardDatabase,
): T[] {
  if (!playsBinding(effect, bind)) return candidates;
  return candidates.filter(
    (card) => !effectPlayBarredFromHand(state, card.instanceId, db),
  );
}

export function choiceCandidates<T extends { instanceId: string }>(
  state: GameState,
  effect: { already?: "negated" },
  candidates: T[],
): T[] {
  if (effect.already !== "negated") return candidates;
  return candidates.filter((card) => !effectsNegated(state, card.instanceId));
}

function effectPlayBarredFromHand(
  state: GameState,
  instanceId: string,
  db: CardDatabase,
): boolean {
  const located = findCardZone(state, instanceId);
  if (located?.zone !== "hand") return false;
  const card = state.players[located.playerId].hand.find(
    (candidate) => candidate.instanceId === instanceId,
  );
  return (
    card !== undefined &&
    effectPlayBarred(state, located.playerId, card.cardNumber, db)
  );
}

function removeCard(
  state: GameState,
  instanceId: string,
): { card: CardInstance; playerId: PlayerId; zone: CardZone } {
  for (const playerId of ["p1", "p2"] as const) {
    for (const zone of REMOVABLE_ZONES) {
      if (zone === "stage") {
        const stage = state.players[playerId].stage;
        if (!stage || stage.instanceId !== instanceId) continue;
        state.players[playerId].stage = null;
        return { card: stage, playerId, zone };
      }
      const cards = zoneCards(state, playerId, zone);
      const index = cards.findIndex((card) => card.instanceId === instanceId);
      if (index < 0) continue;
      const [card] = cards.splice(index, 1);
      if (!card) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
      if (zone === "board") {
        state.players[playerId].restedDon.push(
          ...((card as BoardCard).attachedDon ?? []),
        );
      }
      return { card, playerId, zone };
    }
  }
  throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
}

function insertCard(
  state: GameState,
  playerId: PlayerId,
  zone: CardZone,
  card: CardInstance,
  position: ZonePosition,
): void {
  const cards = zoneCards(state, playerId, zone);
  if (position === "top") cards.unshift(card);
  else cards.push(card);
}

function orderedZonePositionOf(
  state: GameState,
  instanceId: string,
): "top" | "bottom" | undefined {
  for (const playerId of ["p1", "p2"] as const) {
    for (const zone of ["deck", "life"] as const) {
      const cards = zoneCards(state, playerId, zone);
      const index = cards.findIndex((card) => card.instanceId === instanceId);
      if (index >= 0) return index === 0 ? "top" : "bottom";
    }
  }
  return undefined;
}

function movePosition(
  from: CardZone,
  to: CardZone,
  toPosition: ZonePosition | undefined,
  originPosition: "top" | "bottom" | undefined,
): { position?: "top" | "bottom" } {
  if (to === "life" || to === "deck") {
    // insertCard treats any position other than "top" (including "edge") as "bottom", so the reported step position matches.
    return { position: toPosition === "top" ? "top" : "bottom" };
  }
  if ((from === "life" || from === "deck") && originPosition) {
    return { position: originPosition };
  }
  return {};
}

function visibilityOf(
  card: CardInstance,
  from: CardZone,
  zone: CardZone,
  destinationPlayerId: PlayerId,
  faceUp: boolean | undefined,
): {
  cardInstanceId: string | null;
  cardNumber: string | null;
  identityVisibleTo?: PlayerId;
} {
  const { instanceId: cardInstanceId, cardNumber } = card;
  // Only redact cards entering hidden zones if they came from hidden zones; cards moved from public zones stay public knowledge.
  const wasHidden = from === "deck" || from === "hand" || from === "life";
  if (wasHidden && (zone === "deck" || (zone === "life" && faceUp !== true))) {
    return { cardInstanceId: null, cardNumber: null };
  }
  if (zone === "hand") {
    return {
      cardInstanceId,
      cardNumber,
      identityVisibleTo: destinationPlayerId,
    };
  }
  return { cardInstanceId, cardNumber };
}

export function flatten(effect: MechanicEffect, queue: MechanicEffect[]): void {
  if (effect.kind === "sequence") queue.unshift(...effect.effects);
  else queue.unshift(effect);
}

function playSource(
  context: MechanicContext,
  db: CardDatabase,
): { bySourceCategory?: string } {
  // Bandai OP12-081 ruling 1: a play via [Trigger] is not a play by a Character effect even when printed on a Character.
  if (context.viaTrigger) return {};
  const category = db.get(context.source.cardNumber)?.category;
  return category === undefined ? {} : { bySourceCategory: category };
}

export function playOntoBoard(
  state: GameState,
  playerId: PlayerId,
  instanceId: string,
  rested: boolean,
  context: MechanicContext,
  db: CardDatabase = defaultCardDatabase,
): { events: PublicEvent[]; signals: MechanicSignal[] } {
  const player = state.players[playerId];
  const located = findCardZone(state, instanceId);
  if (!located && instanceId === context.source.instanceId) {
    forgetOncePerTurnUses(state, context.source.instanceId);
    player.board.push({
      instanceId: context.source.instanceId,
      cardNumber: context.source.cardNumber,
      rested,
      playedTurn: state.turn,
      attachedDon: [],
      powerModifiers: [],
    });
    return {
      events: [
        {
          type: "card-played",
          playerId,
          cardInstanceId: context.source.instanceId,
          cardNumber: context.source.cardNumber,
        },
      ],
      signals: [
        {
          kind: "card-played",
          card: context.source,
          playerId,
          ...playSource(context, db),
        },
      ],
    };
  }
  const { card, playerId: ownerId, zone: from } = removeCard(state, instanceId);
  if (ownerId !== playerId)
    throw new Error(`INVALID_PLAY_OWNER: ${instanceId}`);
  forgetOncePerTurnUses(state, card.instanceId);
  player.board.push({
    instanceId: card.instanceId,
    cardNumber: card.cardNumber,
    rested,
    playedTurn: state.turn,
    attachedDon: [],
    powerModifiers: [],
    ...(from === "trash" &&
    trashPlayGrantsRush(state, playerId, card.cardNumber, db)
      ? { rushUntilTurn: state.turn }
      : {}),
  });
  const movedCard = {
    instanceId: card.instanceId,
    cardNumber: card.cardNumber,
  };
  return {
    events: [
      ...(from === "hand"
        ? []
        : [
            {
              type: "card-moved" as const,
              playerId,
              cardInstanceId: card.instanceId,
              cardNumber: card.cardNumber,
              from,
              to: "board" as const,
              sourceCardNumber: context.source.cardNumber,
            },
          ]),
      {
        type: "card-played",
        playerId,
        cardInstanceId: card.instanceId,
        cardNumber: card.cardNumber,
      },
    ],
    signals: [
      { kind: "card-moved", card: movedCard, ownerId, from, to: "board" },
      {
        kind: "card-played",
        card: movedCard,
        playerId,
        ...playSource(context, db),
      },
    ],
  };
}

export function continueExecution(
  state: GameState,
  execution: MechanicExecution,
  db: CardDatabase = defaultCardDatabase,
): MechanicResult {
  const events: PublicEvent[] = [];
  const signals: MechanicSignal[] = [];
  while (execution.queue.length > 0) {
    const effect = execution.queue.shift()!;
    if (effect.kind === "sequence") {
      execution.queue.unshift(...effect.effects);
      continue;
    }
    if (effect.kind === "if") {
      const selected = conditionMatches(
        state,
        execution.context,
        effect.condition,
        execution.bindings,
        db,
      )
        ? effect.then
        : effect.else;
      if (selected) flatten(selected, execution.queue);
      continue;
    }
    if (effect.kind === "optional") {
      const chooserPlayerId =
        effect.chooser === undefined || effect.chooser === "self"
          ? undefined
          : resolvePlayer(execution.context, effect.chooser);
      return {
        pending: {
          kind: "optional",
          execution,
          effect: effect.effect,
          ...(chooserPlayerId ? { chooserPlayerId } : {}),
        },
        events,
        signals,
      };
    }
    if (effect.kind === "choice") {
      const chooserPlayerId =
        effect.chooser === undefined || effect.chooser === "self"
          ? undefined
          : resolvePlayer(execution.context, effect.chooser);
      return {
        pending: {
          kind: "choice",
          execution,
          branches: effect.branches,
          ...(chooserPlayerId ? { chooserPlayerId } : {}),
        },
        events,
        signals,
      };
    }
    if (effect.kind === "select") {
      const eligible = selectCards(
        state,
        execution.context,
        effect.selector,
        execution.bindings,
        db,
      );
      execution.bindings[effect.bind] = (
        effect.count === "all" ? eligible : eligible.slice(0, effect.count)
      ).map((card) => card.instanceId);
      flatten(effect.effect, execution.queue);
      continue;
    }
    if (effect.kind === "look-at") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const pile = zoneCards(state, playerId, effect.zone ?? "deck");
      const looked =
        effect.count === "all" ? [...pile] : pile.slice(0, effect.count);
      execution.bindings[effect.bind] = looked.map((card) => card.instanceId);
      events.push(
        ...looked.map((card) => ({
          type: "card-revealed" as const,
          playerId,
          cardNumber: card.cardNumber,
          sourceCardNumber: execution.context.source.cardNumber,
          visibleTo: execution.context.sourcePlayerId,
        })),
      );
      continue;
    }
    if (effect.kind === "deal-damage") {
      const targetPlayerId = resolvePlayer(execution.context, effect.player);
      // Bandai EB05-052 ruling 3: damage-replacement protectors also intercept effect damage; protector self-trash skips removal replacements.
      const protectors =
        effect.skipReplacements === true
          ? []
          : damageReplacementProtectors(state, targetPlayerId);
      if (protectors.length > 0) {
        for (const protector of protectors) {
          execution.bindings[damageReplacementOption(protector.instanceId)] = [
            protector.instanceId,
          ];
        }
        execution.queue.unshift({
          kind: "choice",
          chooser:
            targetPlayerId === execution.context.sourcePlayerId
              ? "self"
              : "opponent",
          branches: [
            ...protectors.map((protector) => ({
              id: damageReplacementOption(protector.instanceId),
              label: `Trash ${db.require(protector.cardNumber).name} instead of taking the damage`,
              effect: {
                kind: "move" as const,
                binding: damageReplacementOption(protector.instanceId),
                to: { player: "owner" as const, zone: "trash" as const },
                skipReplacements: true as const,
                sourceBinding: damageReplacementOption(protector.instanceId),
              },
            })),
            {
              id: "take-damage",
              label: "Take the damage",
              effect: { ...effect, skipReplacements: true as const },
            },
          ],
        });
        continue;
      }
      events.push(...dealDamage(state, targetPlayerId));
      const damaged = state.pendingTrigger?.card;
      if (damaged) {
        signals.push({
          kind: "card-moved",
          card: damaged,
          ownerId: targetPlayerId,
          from: "life",
          to: "hand",
        });
      }
      continue;
    }
    if (effect.kind === "choose") {
      const eligible = choiceCandidates(
        state,
        effect,
        effectPlayableCandidates(
          state,
          selectCards(
            state,
            execution.context,
            effect.selector,
            execution.bindings,
            db,
          ),
          effect.effect,
          effect.bind,
          db,
        ),
      );
      if (eligible.length < effect.min) continue;
      if (
        eligible.length === 0 ||
        (effect.min === 0 &&
          effect.effect.kind === "play" &&
          (state.players[execution.context.sourcePlayerId]
            .cannotPlayCharactersUntilTurn ?? -1) >= state.turn &&
          eligible.every(
            (card) =>
              db.require(card.cardNumber).category !== "stage" &&
              (db.require(card.cardNumber).cost ?? 0) >=
                (state.players[execution.context.sourcePlayerId]
                  .cannotPlayCharactersMinCost ?? 0),
          ))
      ) {
        execution.bindings[effect.bind] = [];
        flatten(effect.effect, execution.queue);
        continue;
      }
      const chooserPlayerId =
        effect.chooser === undefined || effect.chooser === "self"
          ? undefined
          : resolvePlayer(execution.context, effect.chooser);
      const pending: MechanicPendingChoice = {
        kind: "cards",
        execution,
        selector: effect.selector,
        bind: effect.bind,
        min: effect.min,
        max: effect.max,
        selected: [],
        ...(chooserPlayerId ? { chooserPlayerId } : {}),
        ...(effect.maxTotalCost !== undefined
          ? { maxTotalCost: effect.maxTotalCost }
          : {}),
        ...(effect.maxTotalPower !== undefined
          ? { maxTotalPower: effect.maxTotalPower }
          : {}),
        ...(effect.distinctNames ? { distinctNames: true } : {}),
        ...(effect.exhaustive ? { exhaustive: true } : {}),
        effect: effect.effect,
      };
      takeForcedChoices(state, pending, db);
      if (
        !getMechanicChoiceOptions(state, pending, db).some(
          (option) => option !== "done",
        )
      ) {
        execution.bindings[effect.bind] = [...pending.selected];
        flatten(effect.effect, execution.queue);
        continue;
      }
      return { pending, events, signals };
    }
    if (effect.kind === "draw") {
      if (
        resolvePlayer(execution.context, effect.player) ===
          execution.context.sourcePlayerId &&
        (state.players[execution.context.sourcePlayerId]
          .cannotDrawByEffectUntilTurn ?? -1) >= state.turn
      ) {
        continue;
      }
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const perCards = effect.perCards;
      const count =
        effect.count +
        (perCards
          ? (execution.bindings[perCards.binding] ?? []).length * perCards.each
          : 0);
      const drawn = player.deck.splice(0, count);
      player.hand.push(...drawn);
      if (drawn.length > 0) {
        events.push({
          type: "cards-drawn",
          playerId,
          count: drawn.length,
          sourceCardNumber: execution.context.source.cardNumber,
        });
        signals.push({ kind: "card-drawn", playerId, count: drawn.length });
      }
      continue;
    }
    if (effect.kind === "install-replacement") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const expiresAtTurn = state.turn + effect.expiresAfterTurns;
      // Replace an active entry from the same cardNumber so a second cast updates covered Characters without doubling replacement offers.
      const earlier = (player.installedReplacements ?? []).find(
        (entry) =>
          entry.cardNumber === effect.cardNumber &&
          entry.expiresAtTurn >= state.turn,
      );
      const protects = [
        ...new Set([
          ...(earlier?.protects ?? []),
          ...player.board.map((card) => card.instanceId),
        ]),
      ];
      player.installedReplacements = [
        ...(player.installedReplacements ?? []).filter(
          (entry) => entry.cardNumber !== effect.cardNumber,
        ),
        { cardNumber: effect.cardNumber, expiresAtTurn, protects },
      ];
      continue;
    }
    if (effect.kind === "extra-turn") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      player.extraTurns = (player.extraTurns ?? 0) + 1;
      events.push({
        type: "extra-turn-granted",
        playerId,
        sourceCardNumber: execution.context.source.cardNumber,
      });
      continue;
    }
    if (effect.kind === "trash-top") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const trashed = player.deck.splice(0, effect.count);
      player.trash.push(...trashed);
      for (const card of trashed) {
        signals.push({
          kind: "card-moved",
          card: { instanceId: card.instanceId, cardNumber: card.cardNumber },
          ownerId: playerId,
          from: "deck",
          to: "trash",
        });
        events.push({
          type: "card-moved",
          playerId,
          cardInstanceId: card.instanceId,
          cardNumber: card.cardNumber,
          from: "deck",
          to: "trash",
          position: "top",
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "attach-don") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const givenPool: string[] = [];
      if (effect.from === "given") {
        if (effect.target !== "leader" && effect.target.each) {
          throw new Error("ATTACH_DON_GIVEN_EACH_UNSUPPORTED");
        }
        const excluded =
          effect.target === "leader"
            ? `${playerId}-leader`
            : (execution.bindings[effect.target.binding]?.[0] ?? "");
        // Skip gathering if target is off-field; putDonBack writes to local givenPool, which would otherwise delete taken DON!! from the game.
        if (
          excluded !== `${playerId}-leader` &&
          !player.board.some((card) => card.instanceId === excluded)
        ) {
          continue;
        }
        let remaining = effect.count;
        const take = (pile: string[]) => {
          givenPool.push(...pile.splice(0, Math.min(remaining, pile.length)));
          remaining = effect.count - givenPool.length;
        };
        for (const card of player.board) {
          if (remaining <= 0) break;
          if (card.instanceId === excluded) continue;
          take(card.attachedDon ?? []);
        }
        if (remaining > 0 && excluded !== `${playerId}-leader`) {
          take(player.leaderAttachedDon);
        }
      }
      const sourcePiles =
        effect.from === "given"
          ? [givenPool]
          : effect.from === "active"
            ? [player.activeDon]
            : effect.from === "rested"
              ? [player.restedDon]
              : [player.activeDon, player.restedDon];
      const cameFrom = new Map<string, string[]>();
      const takeDon = (count: number): string[] => {
        const taken: string[] = [];
        for (const pile of sourcePiles) {
          if (taken.length >= count) break;
          const share = pile.splice(0, count - taken.length);
          for (const card of share) cameFrom.set(card, pile);
          taken.push(...share);
        }
        return taken;
      };
      const putDonBack = (cards: readonly string[]): void => {
        for (const card of [...cards].reverse()) {
          (cameFrom.get(card) ?? sourcePiles[0]!).unshift(card);
        }
      };
      const moved = takeDon(effect.count);
      if (effect.target === "leader") {
        player.leaderAttachedDon.push(...moved);
        events.push({
          type: "don-attached",
          playerId,
          targetInstanceId: `${playerId}-leader`,
          count: moved.length,
        });
      } else if (effect.target.each) {
        putDonBack(moved);
        for (const instanceId of execution.bindings[effect.target.binding] ??
          []) {
          const target = player.board.find(
            (card) => card.instanceId === instanceId,
          );
          const pile =
            instanceId === `${playerId}-leader`
              ? player.leaderAttachedDon
              : target && (target.attachedDon ??= []);
          if (!pile) continue;
          const share = takeDon(effect.count);
          if (share.length === 0) break;
          pile.push(...share);
          events.push({
            type: "don-attached",
            playerId,
            targetInstanceId: instanceId,
            count: share.length,
          });
        }
      } else {
        const targetId = execution.bindings[effect.target.binding]?.[0];
        const target = player.board.find(
          (card) => card.instanceId === targetId,
        );
        const pile =
          targetId === `${playerId}-leader`
            ? player.leaderAttachedDon
            : target && (target.attachedDon ??= []);
        if (!pile) {
          putDonBack(moved);
          continue;
        }
        pile.push(...moved);
        events.push({
          type: "don-attached",
          playerId,
          targetInstanceId: targetId!,
          count: moved.length,
        });
      }
      continue;
    }
    if (effect.kind === "spend-once-per-turn") {
      if (state.oncePerTurn.includes(effect.key)) {
        execution.queue.length = 0;
        continue;
      }
      state.oncePerTurn.push(effect.key);
      events.push({
        type: "ability-triggered",
        playerId: execution.context.sourcePlayerId,
        sourceCardNumber: execution.context.source.cardNumber,
        sourceInstanceId: execution.context.source.instanceId,
      });
      continue;
    }
    if (effect.kind === "at-end-of-turn-effect") {
      const player = state.players[execution.context.sourcePlayerId];
      player.endOfTurnPrograms = [
        ...(player.endOfTurnPrograms ?? []),
        {
          turn: state.turn,
          source: {
            instanceId: execution.context.source.instanceId,
            cardNumber: execution.context.source.cardNumber,
          },
          effect: effect.effect,
        },
      ];
      continue;
    }
    if (effect.kind === "order-to-bottom") {
      if (effect.also) {
        const { also, ...placement } = effect;
        execution.bindings[effect.binding] = [effect.binding, ...also].flatMap(
          (bind) => execution.bindings[bind] ?? [],
        );
        execution.queue.unshift(placement);
        continue;
      }
      const instanceIds = execution.bindings[effect.binding] ?? [];
      const ownerOf = (instanceId: string): PlayerId =>
        effect.byOwner
          ? (findCardZone(state, instanceId)?.playerId ??
            execution.context.sourcePlayerId)
          : execution.context.sourcePlayerId;
      const owners = [...new Set(instanceIds.map(ownerOf))];
      if (owners.length > 1) {
        const first = state.turnPlayerId;
        for (const owner of [opponentOf(first), first]) {
          const bind = `${effect.binding}-${owner}`;
          execution.bindings[bind] = instanceIds.filter(
            (instanceId) => ownerOf(instanceId) === owner,
          );
          execution.queue.unshift({ ...effect, binding: bind });
        }
        continue;
      }
      const owner = owners[0] ?? execution.context.sourcePlayerId;
      const placeAll = () => {
        execution.queue.unshift({
          kind: "move",
          binding: effect.binding,
          to: effect.to,
        });
      };
      if (instanceIds.length <= 1 && !effect.alternate) {
        placeAll();
        continue;
      }
      if (instanceIds.length === 0) {
        placeAll();
        continue;
      }
      const identities = new Set(
        instanceIds.map(
          (instanceId) => findInstanceCardNumber(state, instanceId) ?? "",
        ),
      );
      if (identities.size <= 1 && !effect.alternate) {
        placeAll();
        continue;
      }
      return {
        pending: {
          kind: "order-to-bottom",
          execution,
          binding: effect.binding,
          to: effect.to,
          ...(effect.alternate ? { alternate: effect.alternate } : {}),
          instanceIds: [...instanceIds],
          ...(owner !== execution.context.sourcePlayerId
            ? { chooserPlayerId: owner }
            : {}),
        },
        events,
        signals,
      };
    }
    if (effect.kind === "rest-opponent-cards") {
      const targetPlayerId = resolvePlayer(execution.context, effect.player);
      const target = state.players[targetPlayerId];
      const eligible = effect.match
        ? new Set(
            selectCards(
              state,
              execution.context,
              { ...effect.match, player: effect.player, zone: "board" },
              execution.bindings,
              db,
            ).map((card) => card.instanceId),
          )
        : undefined;
      const eligibleInstanceIds = (effect.donOnly === true ? [] : target.board)
        .filter(
          (card) =>
            !card.rested &&
            (card.cannotRestUntilTurn ?? -1) < state.turn &&
            !isRestImmune(state, targetPlayerId, card, db) &&
            (effect.maxCost === undefined ||
              effectiveCost(state, targetPlayerId, card, db) <=
                effect.maxCost) &&
            (eligible === undefined || eligible.has(card.instanceId)),
        )
        .map((card) => card.instanceId);
      if (eligibleInstanceIds.length === 0 && target.activeDon.length === 0) {
        continue;
      }
      return {
        pending: {
          kind: "rest-opponent-cards",
          execution,
          targetPlayerId,
          eligibleInstanceIds,
          remaining: effect.count,
        },
        events,
        signals,
      };
    }
    if (effect.kind === "give-rested-don") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const from = effect.from ?? "rested";
      const available = (ownerId: PlayerId): number => {
        const owner = state.players[ownerId];
        return from === "cost-area"
          ? owner.activeDon.length + owner.restedDon.length
          : from === "active"
            ? owner.activeDon.length
            : owner.restedDon.length;
      };
      const typeMatches = (
        cardNumber: string,
        attributes: () => readonly string[],
      ): boolean =>
        (effect.type === undefined || hasCardType(cardNumber, effect.type)) &&
        (effect.name === undefined || hasCardName(cardNumber, effect.name)) &&
        (effect.anyOfTypes === undefined ||
          effect.anyOfTypes.some((type) => hasCardType(cardNumber, type))) &&
        (effect.anyOfAttributes === undefined ||
          effect.anyOfAttributes.some((attribute) =>
            attributes().includes(attribute),
          )) &&
        (effect.typeIncluding === undefined ||
          hasCardTypeIncluding(cardNumber, effect.typeIncluding));
      const owners: PlayerId[] = effect.eitherOwner
        ? [playerId, opponentOf(playerId)]
        : [playerId];
      const eligibleInstanceIds = owners
        .filter((ownerId) => available(ownerId) > 0)
        .flatMap((ownerId) => {
          const owner = state.players[ownerId];
          return [
            ...(typeMatches(owner.leaderCardNumber, () =>
              cardAttributes(db.require(owner.leaderCardNumber)),
            )
              ? [`${ownerId}-leader`]
              : []),
            ...(effect.recipient === "leader" ? [] : owner.board)
              .filter((card) =>
                typeMatches(card.cardNumber, () =>
                  boardCardAttributes(state, card, db),
                ),
              )
              .map((card) => card.instanceId),
          ];
        });
      if (owners.every((ownerId) => available(ownerId) === 0)) continue;
      return {
        pending: {
          kind: "give-rested-don",
          execution,
          playerId,
          eligibleInstanceIds,
          count: effect.count,
          ...(effect.type === undefined ? {} : { type: effect.type }),
          ...(from === "rested" ? {} : { from }),
          ...(effect.eitherOwner ? { eitherOwner: true as const } : {}),
        },
        events,
        signals,
      };
    }
    if (effect.kind === "return-don") {
      signals.push({
        kind: "don-returned",
        playerId: resolvePlayer(execution.context, effect.player),
        count: effect.count,
      });
      returnDonToDeck(
        state,
        resolvePlayer(execution.context, effect.player),
        effect.count,
        execution.context.source,
        events,
        effect.from,
      );
      continue;
    }
    if (effect.kind === "return-don-choice") {
      const playerId = resolvePlayer(execution.context, effect.player);
      if (fieldDonCount(state, playerId) < effect.min) continue;
      return {
        pending: {
          kind: "return-don-choice",
          execution,
          player: effect.player,
          min: effect.min,
          effect: effect.effect,
        },
        events,
        signals,
      };
    }
    if (effect.kind === "shuffle-deck") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      player.deck = shuffleCards(state, playerId, player.deck);
      delete player.knownOwnDeckTop;
      delete state.players[opponentOf(playerId)].knownOpponentDeckTop;
      continue;
    }
    if (effect.kind === "pick-from-hand") {
      const targetPlayerId = resolvePlayer(execution.context, effect.player);
      const hand = state.players[targetPlayerId].hand;
      if (hand.length <= 1 || effect.pick === "random") {
        let picked = hand.map((card) => card.instanceId);
        if (hand.length > 1) {
          const drawn = nextInt(state.rngState, hand.length);
          state.rngState = drawn.state;
          picked = [hand[drawn.value]!.instanceId];
        }
        execution.bindings[effect.bind] = picked;
        flatten(effect.effect, execution.queue);
        continue;
      }
      const shuffled = shuffle(
        hand.map((card) => card.instanceId),
        state.rngState,
      );
      state.rngState = shuffled.state;
      return {
        pending: {
          kind: "blind-hand-pick",
          execution,
          targetPlayerId,
          bind: effect.bind,
          instanceIds: shuffled.items,
          effect: effect.effect,
        },
        events,
        signals,
      };
    }
    if (effect.kind === "rest-don") {
      const player =
        state.players[resolvePlayer(execution.context, effect.player)];
      player.restedDon.push(...player.activeDon.splice(0, effect.count));
      continue;
    }
    if (effect.kind === "return-given-don") {
      const player =
        state.players[resolvePlayer(execution.context, effect.player)];
      if (effect.binding !== undefined) {
        const playerId = resolvePlayer(execution.context, effect.player);
        for (const holder of execution.bindings[effect.binding] ?? []) {
          const pile =
            holder === `${playerId}-leader`
              ? player.leaderAttachedDon
              : player.board.find((card) => card.instanceId === holder)
                  ?.attachedDon;
          player.restedDon.push(...(pile?.splice(0, 1) ?? []));
        }
        continue;
      }
      let remaining = effect.count;
      const take = (pile: string[]) => {
        const moved = pile.splice(0, Math.min(remaining, pile.length));
        player.restedDon.push(...moved);
        remaining -= moved.length;
      };
      for (const card of player.board) {
        if (remaining <= 0) break;
        take(card.attachedDon ?? []);
      }
      if (remaining > 0) take(player.leaderAttachedDon);
      continue;
    }
    if (effect.kind === "activate-don") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const fromCharacter =
        db.get(execution.context.source.cardNumber)?.category === "character";
      if (
        fromCharacter &&
        (player.cannotActivateDonByCharacterUntilTurn ?? -1) >= state.turn
      ) {
        continue;
      }
      const activated = player.restedDon.splice(0, effect.count);
      player.activeDon.push(...activated);
      if (activated.length > 0) {
        events.push({
          type: "don-activated",
          playerId,
          count: activated.length,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "add-don-at-end-of-turn") {
      const target =
        state.players[resolvePlayer(execution.context, effect.player)];
      target.addDonAtEndOfTurn = (target.addDonAtEndOfTurn ?? 0) + effect.count;
      continue;
    }
    if (effect.kind === "equalize-don-at-end-of-turn") {
      const target =
        state.players[resolvePlayer(execution.context, effect.player)];
      target.endOfTurnDonEqualize = [
        ...(target.endOfTurnDonEqualize ?? []),
        {
          turn: state.turn,
          sourceCardNumber: execution.context.source.cardNumber,
          sourceInstanceId: execution.context.source.instanceId,
        },
      ];
      continue;
    }
    if (effect.kind === "deck-top-to-life-at-end-of-turn") {
      const target =
        state.players[resolvePlayer(execution.context, effect.player)];
      target.endOfTurnLifeFromDeck = [
        ...(target.endOfTurnLifeFromDeck ?? []),
        { turn: state.turn, count: effect.count },
      ];
      continue;
    }
    if (effect.kind === "restrict-player") {
      const targetPlayerId = resolvePlayer(execution.context, effect.player);
      const target = state.players[targetPlayerId];
      const until = state.turn + effect.expiresAfterTurns;
      if (effect.restriction === "cannot-activate-don-by-character") {
        target.cannotActivateDonByCharacterUntilTurn = until;
      } else if (effect.restriction === "leader-cannot-attack-characters") {
        target.leaderCannotAttackCharactersUntilTurn = until;
        if (effect.maxBaseCost === undefined) {
          delete target.leaderCannotAttackCharactersMaxBaseCost;
        } else {
          target.leaderCannotAttackCharactersMaxBaseCost = effect.maxBaseCost;
        }
      } else if (effect.restriction === "cannot-attack-leaders") {
        target.cannotAttackLeadersUntilTurn = until;
      } else if (effect.restriction === "cannot-life-to-hand") {
        target.cannotLifeToHandUntilTurn = until;
      } else if (effect.restriction === "cannot-draw-by-effect") {
        target.cannotDrawByEffectUntilTurn = until;
      } else if (effect.restriction === "cannot-play-from-hand") {
        target.cannotPlayFromHandUntilTurn = until;
      } else if (effect.restriction === "on-play-negated") {
        target.onPlayNegatedUntilTurn = until;
      } else {
        target.cannotPlayCharactersUntilTurn = until;
        if (effect.minBaseCost !== undefined) {
          target.cannotPlayCharactersMinCost = effect.minBaseCost;
        } else {
          delete target.cannotPlayCharactersMinCost;
        }
      }
      // triggerProgramCanAct dry-runs Triggers and requires an emitted event to offer a restriction-only Trigger.
      events.push({
        type: "player-restricted",
        playerId: targetPlayerId,
        restriction: effect.restriction,
        untilTurn: until,
        ...(effect.minBaseCost === undefined
          ? {}
          : { minBaseCost: effect.minBaseCost }),
        ...(effect.maxBaseCost === undefined
          ? {}
          : { maxBaseCost: effect.maxBaseCost }),
        sourceCardNumber: execution.context.source.cardNumber,
      });
      continue;
    }
    if (effect.kind === "rest-don-at-next-main") {
      const target =
        state.players[resolvePlayer(execution.context, effect.player)];
      target.donRestedAtNextMain =
        (target.donRestedAtNextMain ?? 0) + effect.count;
      continue;
    }
    if (effect.kind === "hold-don-from-refresh") {
      const target =
        state.players[resolvePlayer(execution.context, effect.player)];
      target.donHeldFromRefresh = Math.min(
        effect.count,
        target.restedDon.length,
      );
      continue;
    }
    if (effect.kind === "discount-next-play") {
      state.players[
        resolvePlayer(execution.context, effect.player)
      ].playDiscount = {
        name: effect.name,
        minCost: effect.minCost,
        amount: effect.amount,
        turn: state.turn,
      };
      continue;
    }
    if (effect.kind === "add-don") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const player = state.players[playerId];
      const moved = player.donDeck.splice(0, effect.count);
      if (effect.rested) player.restedDon.push(...moved);
      else player.activeDon.push(...moved);
      if (moved.length > 0) {
        events.push({
          type: "don-added",
          playerId,
          count: moved.length,
          rested: effect.rested,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "battle-power") {
      const attack = state.activeAttack;
      const playerId = resolvePlayer(execution.context, effect.player);
      const participant = battleParticipant(state, playerId);
      if (
        !attack ||
        !participant ||
        !battleTargetMatches(effect.target, participant)
      ) {
        continue;
      }
      const amount =
        effect.perCard === undefined
          ? effect.amount
          : effect.amount * (execution.bindings[effect.perCard]?.length ?? 0);
      if (amount === 0) continue;
      if (playerId === attack.attackerPlayerId) {
        attack.battleAttackBonus += amount;
      } else {
        attack.counterPower += amount;
      }
      events.push({
        type: "power-changed",
        playerId,
        targetInstanceId: participant.instanceId,
        amount,
        expiresAtTurn: state.turn,
        sourceCardNumber: execution.context.source.cardNumber,
        sourceInstanceId: execution.context.source.instanceId,
      });
      continue;
    }
    if (effect.kind === "copy-power") {
      const sourceId = (execution.bindings[effect.from] ?? [])[0];
      if (sourceId === undefined) continue;
      const sourceLeaderPlayerId = (["p1", "p2"] as const).find(
        (candidate) => sourceId === `${candidate}-leader`,
      );
      const sourceOwner =
        sourceLeaderPlayerId ??
        (["p1", "p2"] as const).find((candidate) =>
          state.players[candidate].board.some(
            (card) => card.instanceId === sourceId,
          ),
        );
      if (!sourceOwner) continue;
      // CR 6-5-5-2 and 6-2-3: attached DON!! stays until Refresh but only grants +1000 on owner's turn, so pass donPowerApplies.
      const copied = effect.base
        ? (baseCardPower(state, sourceId, db) ?? 0)
        : currentPower(
            state,
            sourceOwner,
            sourceId,
            donPowerApplies(state, sourceOwner),
            db,
          );
      for (const instanceId of execution.bindings[effect.to] ?? []) {
        const owner = (["p1", "p2"] as const).find((candidate) =>
          state.players[candidate].board.some(
            (card) => card.instanceId === instanceId,
          ),
        );
        if (!owner) continue;
        const target = state.players[owner].board.find(
          (card) => card.instanceId === instanceId,
        );
        if (!target) continue;
        addBasePowerSetter(
          state,
          instanceId,
          {
            value: copied,
            expiresAtTurn: state.turn + effect.expiresAfterTurns,
          },
          db,
        );
      }
      continue;
    }
    if (effect.kind === "set-base-power") {
      const expiresAtTurn = state.turn + effect.expiresAfterTurns;
      for (const instanceId of execution.bindings[effect.binding] ?? []) {
        const written = addBasePowerSetter(
          state,
          instanceId,
          { value: effect.value, expiresAtTurn },
          db,
        );
        if (!written) continue;
        events.push({
          type: "base-power-set",
          playerId: written.owner,
          targetInstanceId: instanceId,
          basePower: effect.value,
          ...(written.outrankedBy === undefined
            ? {}
            : { outrankedBy: written.outrankedBy }),
          expiresAtTurn,
          sourceCardNumber: execution.context.source.cardNumber,
          sourceInstanceId: execution.context.source.instanceId,
        });
      }
      continue;
    }
    if (effect.kind === "activate-don-at-end-of-turn") {
      const playerId = resolvePlayer(execution.context, effect.player);
      state.endOfTurnDonActivation = [
        ...(state.endOfTurnDonActivation ?? []),
        { playerId, turn: state.turn, count: effect.count },
      ];
      continue;
    }
    if (effect.kind === "trash-life-down-to") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const excess = state.players[playerId].life.length - effect.size;
      if (excess <= 0) continue;
      flatten(
        {
          kind: "select",
          selector: {
            player: effect.player,
            zone: "life",
            position: "top",
            positionCount: excess,
          },
          bind: "trash-life-down-to",
          count: "all",
          effect: {
            kind: "move",
            binding: "trash-life-down-to",
            to: { player: effect.player, zone: "trash" },
          },
        },
        execution.queue,
      );
      continue;
    }
    if (effect.kind === "trash-hand-down-to") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const excess = state.players[playerId].hand.length - effect.size;
      if (excess <= 0) continue;
      flatten(
        {
          kind: "choose",
          selector: {
            player: effect.player,
            zone: "hand",
          },
          bind: "trash-hand-down-to",
          min: excess,
          max: excess,
          ...(effect.player === "opponent"
            ? { chooser: "opponent" as const }
            : {}),
          effect: {
            kind: "move",
            binding: "trash-hand-down-to",
            to: { player: effect.player, zone: "trash" },
          },
        },
        execution.queue,
      );
      continue;
    }
    if (effect.kind === "bind-battle-target") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const participant = battleParticipant(state, playerId);
      execution.bindings[effect.bind] = participant
        ? [participant.instanceId]
        : [];
      flatten(effect.effect, execution.queue);
      continue;
    }
    if (effect.kind === "swap-base-power") {
      const first = execution.bindings[effect.first]?.[0];
      const second =
        effect.second === undefined
          ? execution.bindings[effect.first]?.[1]
          : execution.bindings[effect.second]?.[0];
      if (!first || !second || first === second) continue;
      const firstBase = baseCardPower(state, first, db);
      const secondBase = baseCardPower(state, second, db);
      if (firstBase === undefined || secondBase === undefined) continue;
      for (const [targetInstanceId, basePower] of [
        [first, secondBase],
        [second, firstBase],
      ] as const) {
        const written = setBaseCardPower(
          state,
          targetInstanceId,
          basePower,
          effect.scope,
          db,
        );
        if (!written) continue;
        events.push({
          type: "base-power-set",
          playerId: written.owner,
          targetInstanceId,
          basePower,
          ...(written.outrankedBy === undefined
            ? {}
            : { outrankedBy: written.outrankedBy }),
          expiresAtTurn: state.turn,
          sourceCardNumber: execution.context.source.cardNumber,
          sourceInstanceId: execution.context.source.instanceId,
        });
      }
      continue;
    }
    if (effect.kind === "reveal-deck-top") {
      const ownerId = resolvePlayer(execution.context, effect.player);
      const top = state.players[ownerId].deck[0];
      if (top) {
        recordDeckTopKnowledge(
          state,
          execution.context.sourcePlayerId,
          ownerId,
        );
        recordDeckTopKnowledge(state, ownerId, ownerId);
        events.push({
          type: "card-revealed",
          playerId: ownerId,
          cardNumber: top.cardNumber,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "disable-blockers") {
      if (state.activeAttack) state.activeAttack.blockersDisabled = true;
      continue;
    }
    if (effect.kind === "set-leader-base-power") {
      const playerId = resolvePlayer(execution.context, effect.player);
      const expiresAtTurn = state.turn + effect.expiresAfterTurns;
      const written = addBasePowerSetter(
        state,
        `${playerId}-leader`,
        { value: effect.value, expiresAtTurn },
        db,
      );
      events.push({
        type: "base-power-set",
        playerId,
        targetInstanceId: `${playerId}-leader`,
        basePower: effect.value,
        ...(written?.outrankedBy === undefined
          ? {}
          : { outrankedBy: written.outrankedBy }),
        expiresAtTurn,
        sourceCardNumber: execution.context.source.cardNumber,
        sourceInstanceId: execution.context.source.instanceId,
      });
      continue;
    }
    const instanceIds = execution.bindings[effect.binding] ?? [];
    if (effect.kind === "reveal") {
      for (const instanceId of instanceIds) {
        const located = findCardZone(state, instanceId);
        if (!located) continue;
        const owner = located.playerId;
        const card = zoneCards(state, owner, located.zone).find(
          (candidate) => candidate.instanceId === instanceId,
        );
        if (!card) continue;
        events.push({
          type: "card-revealed",
          playerId: owner,
          cardNumber: card.cardNumber,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "play") {
      const playerId = resolvePlayer(
        execution.context,
        effect.player ?? "self",
      );
      const player = state.players[playerId];
      if (
        (player.cannotPlayCharactersUntilTurn ?? -1) >= state.turn &&
        instanceIds.every((instanceId) => {
          if (stagePlay(state, instanceId, execution.context, db)) return false;
          const located = findCardZone(state, instanceId);
          const card = located
            ? zoneCards(state, located.playerId, located.zone).find(
                (candidate) => candidate.instanceId === instanceId,
              )
            : undefined;
          const cost = card ? (db.require(card.cardNumber).cost ?? 0) : 0;
          return cost >= (player.cannotPlayCharactersMinCost ?? 0);
        })
      ) {
        continue;
      }
      for (const instanceId of instanceIds) {
        if (effectPlayBarredFromHand(state, instanceId, db)) continue;
        if (eventPlay(state, instanceId, db)) continue;
        if (stagePlay(state, instanceId, execution.context, db)) {
          const previous = player.stage;
          if (previous) {
            player.trash.push({
              instanceId: previous.instanceId,
              cardNumber: previous.cardNumber,
            });
          }
          // A Trigger's own card sits outside all zones during resolution, so fall back to execution.context.source when !located.
          const located = findCardZone(state, instanceId);
          const card = located
            ? removeCard(state, instanceId).card
            : {
                instanceId: execution.context.source.instanceId,
                cardNumber: execution.context.source.cardNumber,
              };
          forgetOncePerTurnUses(state, card.instanceId);
          player.stage = {
            instanceId: card.instanceId,
            cardNumber: card.cardNumber,
            rested: effect.rested ?? false,
          };
          if (located && located.zone !== "hand") {
            events.push({
              type: "card-moved",
              playerId,
              cardInstanceId: card.instanceId,
              cardNumber: card.cardNumber,
              from: located.zone,
              to: "stage",
              sourceCardNumber: execution.context.source.cardNumber,
            });
          }
          events.push({
            type: "stage-played",
            playerId,
            cardInstanceId: card.instanceId,
            cardNumber: card.cardNumber,
          });
          signals.push({
            kind: "card-played",
            card: { instanceId: card.instanceId, cardNumber: card.cardNumber },
            playerId,
            ...playSource(execution.context, db),
          });
          continue;
        }
        if (player.board.length >= 5) {
          const located = findCardZone(state, instanceId);
          const ownTrigger =
            !located && instanceId === execution.context.source.instanceId;
          if (!located && !ownTrigger) break;
          return {
            pending: {
              kind: "area-replacement",
              execution,
              playerId,
              card: {
                instanceId,
                cardNumber: located
                  ? zoneCards(state, located.playerId, located.zone).find(
                      (card) => card.instanceId === instanceId,
                    )!.cardNumber
                  : execution.context.source.cardNumber,
              },
              rested: effect.rested ?? false,
              ...(ownTrigger ? { ownTrigger: true as const } : {}),
            },
            events,
            signals,
          };
        }
        const placed = playOntoBoard(
          state,
          playerId,
          instanceId,
          (effect.rested ?? false) ||
            charactersArriveRested(state, playerId, db),
          execution.context,
        );
        events.push(...placed.events);
        signals.push(...placed.signals);
      }
      continue;
    }
    if (effect.kind === "move") {
      const destination = effect.to.player;
      const mover = moveSource(state, execution, effect.sourceBinding);
      if (effect.to.zone === "hand") {
        const moverId = execution.context.sourcePlayerId;
        const barred =
          (state.players[moverId].cannotLifeToHandUntilTurn ?? -1) >=
          state.turn;
        if (
          barred &&
          instanceIds.some((instanceId) =>
            state.players[moverId].life.some(
              (card) => card.instanceId === instanceId,
            ),
          )
        ) {
          continue;
        }
      }
      for (const [index, instanceId] of instanceIds.entries()) {
        if (
          instanceId === execution.context.source.instanceId &&
          findCardZone(state, instanceId) === undefined
        ) {
          const playerId =
            destination === "owner" || destination === "self"
              ? execution.context.sourcePlayerId
              : resolvePlayer(execution.context, destination);
          const card: CardInstance = {
            instanceId,
            cardNumber: execution.context.source.cardNumber,
            ...(effect.faceUp === undefined ? {} : { faceUp: effect.faceUp }),
          };
          insertCard(
            state,
            playerId,
            effect.to.zone,
            card,
            effect.to.position ?? "bottom",
          );
          events.push({
            type: "card-moved",
            playerId,
            cardInstanceId: instanceId,
            cardNumber: card.cardNumber,
            from: "life",
            to: effect.to.zone,
          });
          continue;
        }
        if (!effect.skipReplacements) {
          const boardOwner = (["p1", "p2"] as const).find((candidate) =>
            state.players[candidate].board.some(
              (card) => card.instanceId === instanceId,
            ),
          );
          const threatened = boardOwner
            ? state.players[boardOwner].board.find(
                (card) => card.instanceId === instanceId,
              )
            : undefined;
          if (
            boardOwner &&
            threatened &&
            isRemovalImmune(
              state,
              boardOwner,
              threatened,
              execution.context.sourcePlayerId,
              execution.context.source.cardNumber,
              db,
              "off-field",
              execution.context.source.instanceId,
            )
          ) {
            continue;
          }
          const excluded = effect.excludeProtectors ?? [];
          const eligible =
            boardOwner && threatened
              ? eligibleReplacements(
                  state,
                  execution.context.sourcePlayerId,
                  boardOwner,
                  threatened,
                  db,
                  "effect",
                  "off-field",
                ).filter(
                  ({ protector }) => !excluded.includes(protector.instanceId),
                )
              : [];
          if (boardOwner && threatened && eligible.length > 0) {
            const remaining = instanceIds.slice(index + 1);
            const thenRest = (
              effectNow: MechanicEffect,
              restBind: string,
              rest: readonly string[],
              restExcluded?: readonly string[],
            ): MechanicEffect => {
              if (rest.length === 0) return effectNow;
              execution.bindings[restBind] = [...rest];
              return {
                kind: "sequence",
                effects: [
                  effectNow,
                  {
                    ...effect,
                    binding: restBind,
                    ...(restExcluded === undefined
                      ? {}
                      : { excludeProtectors: restExcluded }),
                  },
                ],
              };
            };
            const moveBind = `${effect.binding}-move-${instanceId}`;
            execution.bindings[moveBind] = [instanceId];
            const declinedNames = boardCardNames(
              state,
              boardOwner,
              [
                ...new Set([
                  instanceId,
                  ...eligible.flatMap(({ protector, entry }) =>
                    replacementCoveredTargets(
                      state,
                      execution.context.sourcePlayerId,
                      boardOwner,
                      { protector, entry },
                      remaining,
                      db,
                      "off-field",
                    ),
                  ),
                ]),
              ],
              db,
            );
            return {
              pending: {
                kind: "choice",
                execution,
                chooserPlayerId: boardOwner,
                branches: [
                  {
                    id: `remove:${instanceId}`,
                    label: `Remove ${declinedNames} from the field`,
                    effect: thenRest(
                      {
                        ...effect,
                        binding: moveBind,
                        skipReplacements: true,
                      },
                      `${effect.binding}-after-replacement`,
                      remaining,
                      [
                        ...excluded,
                        ...eligible.map(
                          ({ protector }) => protector.instanceId,
                        ),
                      ],
                    ),
                  },
                  ...eligible.map(({ protector, entry }) => {
                    const bind = `${effect.binding}-replace-${protector.instanceId}`;
                    execution.bindings[bind] = [protector.instanceId];
                    const covered = replacementCoveredTargets(
                      state,
                      execution.context.sourcePlayerId,
                      boardOwner,
                      { protector, entry },
                      remaining,
                      db,
                      "off-field",
                    );
                    // Bandai OP05-001 Q&A 3: when one replacement saves multiple targets, a penalty on "that Character" applies to all covered cards.
                    execution.bindings[`${bind}-threatened`] = [
                      instanceId,
                      ...covered,
                    ];
                    return {
                      id: `replace:${protector.instanceId}`,
                      label: `${entry.label} to save ${boardCardNames(state, boardOwner, [instanceId, ...covered], db)}`,
                      effect: thenRest(
                        replacementCostEffect(
                          { protector, entry },
                          boardOwner === execution.context.sourcePlayerId,
                          bind,
                        ),
                        `${bind}-after-replacement`,
                        remaining.filter((rest) => !covered.includes(rest)),
                      ),
                    };
                  }),
                ],
              },
              events,
              signals,
            };
          }
        }
        const originPosition = orderedZonePositionOf(state, instanceId);
        const {
          card,
          playerId: ownerId,
          zone: from,
        } = removeCard(state, instanceId);
        const banked =
          from === "life" &&
          effect.to.zone === "hand" &&
          card.faceUp === true &&
          faceUpLifeBanksToDeck(state, ownerId, db);
        const toZone = banked ? "deck" : effect.to.zone;
        const toPosition = banked ? "bottom" : effect.to.position;
        const playerId = banked
          ? ownerId
          : destination === "owner"
            ? ownerId
            : resolvePlayer(execution.context, destination);
        const moved = {
          instanceId: card.instanceId,
          cardNumber: card.cardNumber,
          // Omit faceUp when false so state hashes match setup; life-to-life preserves faceUp when undefined (OP10-116 Q&A 2).
          ...(effect.faceUp === true ||
          (effect.faceUp === undefined &&
            from === "life" &&
            effect.to.zone === "life" &&
            card.faceUp === true)
            ? { faceUp: true }
            : {}),
          ...(toZone === "board"
            ? {
                rested: effect.rested ?? false,
                playedTurn: state.turn,
                attachedDon: [],
                powerModifiers: [],
              }
            : {}),
        };
        insertCard(state, playerId, toZone, moved, toPosition ?? "bottom");
        if (from === "hand" && toZone === "trash") {
          state.handTrashedByEffectOnTurn = {
            ...state.handTrashedByEffectOnTurn,
            [ownerId]: state.turn,
          };
        }
        signals.push({
          kind: "card-moved",
          card: { instanceId: card.instanceId, cardNumber: card.cardNumber },
          ownerId,
          from,
          to: toZone,
          sourceCardNumber: mover.cardNumber,
          sourcePlayerId: mover.playerId,
        });
        events.push({
          type: "card-moved",
          playerId,
          ...visibilityOf(card, from, toZone, playerId, effect.faceUp),
          from,
          to: toZone,
          ...movePosition(from, toZone, toPosition, originPosition),
          ...(effect.faceUp === undefined ? {} : { faceUp: effect.faceUp }),
          sourceCardNumber: mover.cardNumber,
        });
        if (
          from === "deck" &&
          toZone === "hand" &&
          searchRevealIsPublic(execution.context.source.cardNumber, db)
        ) {
          events.push({
            type: "card-revealed" as const,
            playerId,
            cardNumber: card.cardNumber,
            sourceCardNumber: execution.context.source.cardNumber,
          });
        }
      }
      continue;
    }
    if (effect.kind === "restrict") {
      for (const instanceId of instanceIds) {
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (candidate) => instanceId === `${candidate}-leader`,
        );
        if (leaderPlayerId) {
          if (
            effect.restriction !== "cannot-refresh" &&
            effect.restriction !== "cannot-attack"
          ) {
            throw new Error(`LEADER_RESTRICTION_UNSUPPORTED: ${instanceId}`);
          }
          const expiresAtTurn = state.turn + effect.expiresAfterTurns;
          if (effect.restriction === "cannot-attack") {
            state.players[leaderPlayerId].leaderCannotAttackUntilTurn =
              expiresAtTurn;
            events.push({
              type: "attack-prevented",
              playerId: leaderPlayerId,
              targetInstanceId: instanceId,
              targetCardNumber: state.players[leaderPlayerId].leaderCardNumber,
              expiresAtTurn,
              sourceCardNumber: execution.context.source.cardNumber,
            });
            continue;
          }
          state.players[leaderPlayerId].leaderCannotRefreshUntilTurn =
            expiresAtTurn;
          events.push({
            type: "refresh-prevented",
            playerId: leaderPlayerId,
            targetInstanceId: instanceId,
            targetCardNumber: state.players[leaderPlayerId].leaderCardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
          continue;
        }
        const ownerId = (["p1", "p2"] as const).find((candidate) =>
          state.players[candidate].board.some(
            (card) => card.instanceId === instanceId,
          ),
        );
        const target = ownerId
          ? state.players[ownerId].board.find(
              (card) => card.instanceId === instanceId,
            )
          : undefined;
        if (!ownerId || !target) {
          throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        }
        const expiresAtTurn = state.turn + effect.expiresAfterTurns;
        if (effect.restriction === "cannot-attack") {
          target.cannotAttackUntilTurn = expiresAtTurn;
          target.cannotAttackSourceCardNumber =
            execution.context.source.cardNumber;
          events.push({
            type: "attack-prevented",
            playerId: ownerId,
            targetInstanceId: instanceId,
            targetCardNumber: target.cardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
        } else if (effect.restriction === "cannot-rest") {
          target.cannotRestUntilTurn = expiresAtTurn;
          target.cannotRestSourceCardNumber =
            execution.context.source.cardNumber;
          events.push({
            type: "rest-prevented",
            playerId: ownerId,
            targetInstanceId: instanceId,
            targetCardNumber: target.cardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
        } else if (effect.restriction === "attack-taxed") {
          target.attackTaxUntilTurn = expiresAtTurn;
          target.attackTaxHandCards = effect.handTrashCost ?? 1;
          target.attackTaxSourceCardNumber =
            execution.context.source.cardNumber;
          events.push({
            type: "attack-prevented",
            playerId: ownerId,
            targetInstanceId: instanceId,
            targetCardNumber: target.cardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
        } else if (effect.restriction === "cannot-block") {
          target.blockerDisabledUntilTurn = expiresAtTurn;
        } else if (effect.restriction === "battle-ko-immune") {
          target.battleKoImmuneUntilTurn = expiresAtTurn;
        } else if (effect.restriction === "ko-immune") {
          target.koImmuneToOpponentEffectsUntilTurn = expiresAtTurn;
        } else if (effect.restriction === "effect-ko-immune") {
          target.koImmuneToEffectsUntilTurn = expiresAtTurn;
        } else {
          target.cannotRefreshUntilTurn = expiresAtTurn;
          events.push({
            type: "refresh-prevented",
            playerId: ownerId,
            targetInstanceId: instanceId,
            targetCardNumber: target.cardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
        }
      }
      continue;
    }
    if (effect.kind === "rest") {
      for (const instanceId of instanceIds) {
        const donOwner = activeDonOwner(state, instanceId);
        if (donOwner) {
          const player = state.players[donOwner];
          player.activeDon = player.activeDon.filter((id) => id !== instanceId);
          player.restedDon.push(instanceId);
          continue;
        }
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (playerId) => instanceId === `${playerId}-leader`,
        );
        if (leaderPlayerId) {
          state.players[leaderPlayerId].leaderRested = true;
          continue;
        }
        const ownerId = (["p1", "p2"] as const).find(
          (candidate) =>
            state.players[candidate].board.some(
              (card) => card.instanceId === instanceId,
            ) || state.players[candidate].stage?.instanceId === instanceId,
        );
        const target = ownerId
          ? (state.players[ownerId].board.find(
              (card) => card.instanceId === instanceId,
            ) ??
            (state.players[ownerId].stage?.instanceId === instanceId
              ? state.players[ownerId].stage
              : undefined))
          : undefined;
        if (!ownerId || !target) {
          throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        }
        // Bandai Q&A EB02-011 (ruling 4): cannot-be-rested holds against either player's card effects, so skip regardless of source.
        if (
          ((target as Partial<BoardCard>).cannotRestUntilTurn ?? -1) >=
          state.turn
        ) {
          continue;
        }
        target.rested = true;
        if (state.players[ownerId].stage?.instanceId !== instanceId) {
          events.push({
            type: "character-rested",
            playerId: ownerId,
            cardInstanceId: target.instanceId,
            cardNumber: target.cardNumber,
            sourceCardNumber: execution.context.source.cardNumber,
          });
          signals.push({
            kind: "card-rested",
            card: {
              instanceId: target.instanceId,
              cardNumber: target.cardNumber,
            },
            ownerId,
            sourcePlayerId: execution.context.sourcePlayerId,
            sourceIsCharacter:
              db.get(execution.context.source.cardNumber)?.category ===
              "character",
          });
        }
      }
      continue;
    }
    if (effect.kind === "grant-attack-active") {
      const expiresAtTurn = state.turn + effect.expiresAfterTurns;
      for (const instanceId of instanceIds) {
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (playerId) => instanceId === `${playerId}-leader`,
        );
        if (leaderPlayerId) {
          state.players[leaderPlayerId].leaderAttacksActiveUntilTurn =
            expiresAtTurn;
          events.push({
            type: "attack-active-granted",
            playerId: leaderPlayerId,
            targetInstanceId: instanceId,
            targetCardNumber: state.players[leaderPlayerId].leaderCardNumber,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
          continue;
        }
        const target = [
          ...state.players.p1.board,
          ...state.players.p2.board,
        ].find((card) => card.instanceId === instanceId);
        if (!target) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        target.attacksActiveUntilTurn = expiresAtTurn;
        events.push({
          type: "attack-active-granted",
          playerId: state.players.p1.board.includes(target) ? "p1" : "p2",
          targetInstanceId: target.instanceId,
          targetCardNumber: target.cardNumber,
          expiresAtTurn,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "at-end-of-turn") {
      const playerId = execution.context.sourcePlayerId;
      const player = state.players[playerId];
      if (effect.action === "bury") {
        player.endOfTurnPrograms = [
          ...(player.endOfTurnPrograms ?? []),
          {
            turn: state.turn,
            source: {
              instanceId: execution.context.source.instanceId,
              cardNumber: execution.context.source.cardNumber,
            },
            effect: {
              kind: "move",
              binding: END_OF_TURN_OWED_BINDING,
              to: { player: "owner", zone: "deck", position: "bottom" },
            },
            bindings: { [END_OF_TURN_OWED_BINDING]: [...instanceIds] },
          },
        ];
        continue;
      }
      player.endOfTurnCardActions = [
        ...(player.endOfTurnCardActions ?? []),
        ...instanceIds.map((instanceId) => ({
          kind: "set-active" as const,
          instanceId,
          turn: state.turn,
        })),
      ];
      continue;
    }
    if (effect.kind === "grant-keyword") {
      for (const instanceId of instanceIds) {
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (playerId) => instanceId === `${playerId}-leader`,
        );
        if (leaderPlayerId) {
          const expiresAtTurn = ownTurnExpiry(
            state,
            execution,
            effect.expiresAfterTurns,
          );
          if (effect.keyword === "Unblockable") {
            state.players[leaderPlayerId].leaderUnblockableUntilTurn =
              expiresAtTurn;
          } else if (effect.keyword === "Double Attack") {
            state.players[leaderPlayerId].leaderDoubleAttackUntilTurn =
              expiresAtTurn;
          } else if (effect.keyword === "Banish") {
            state.players[leaderPlayerId].leaderBanishUntilTurn = expiresAtTurn;
          } else if (
            effect.keyword !== "Rush" &&
            effect.keyword !== "Rush: Character"
          ) {
            throw new Error(`LEADER_KEYWORD_UNSUPPORTED: ${effect.keyword}`);
          }
          events.push({
            type: "keyword-granted",
            playerId: leaderPlayerId,
            targetInstanceId: instanceId,
            targetCardNumber: state.players[leaderPlayerId].leaderCardNumber,
            keyword: effect.keyword,
            expiresAtTurn,
            sourceCardNumber: execution.context.source.cardNumber,
          });
          continue;
        }
        const target = [
          ...state.players.p1.board,
          ...state.players.p2.board,
        ].find((card) => card.instanceId === instanceId);
        // Target may leave the board during an earlier step (e.g. full-board replacement); skip rather than throwing.
        if (!target) continue;
        const expiresAtTurn = ownTurnExpiry(
          state,
          execution,
          effect.expiresAfterTurns,
        );
        if (effect.keyword === "Unblockable") {
          target.unblockableUntilTurn = expiresAtTurn;
        } else if (effect.keyword === "Rush") {
          target.rushUntilTurn = expiresAtTurn;
        } else if (effect.keyword === "Double Attack") {
          target.doubleAttackUntilTurn = expiresAtTurn;
        } else if (effect.keyword === "Rush: Character") {
          target.rushCharacterUntilTurn = expiresAtTurn;
        } else if (effect.keyword === "Banish") {
          target.banishUntilTurn = expiresAtTurn;
        } else {
          target.blockerUntilTurn = expiresAtTurn;
        }
        const targetOwnerId = state.players.p1.board.includes(target)
          ? "p1"
          : "p2";
        events.push({
          type: "keyword-granted",
          playerId: targetOwnerId,
          targetInstanceId: target.instanceId,
          targetCardNumber: target.cardNumber,
          keyword: effect.keyword,
          expiresAtTurn,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "activate-event") {
      const eventId = instanceIds[0];
      if (eventId === undefined) continue;
      const playerId = execution.context.sourcePlayerId;
      const player = state.players[playerId];
      const zone = (["hand", "trash"] as const).find((candidate) =>
        player[candidate].some((card) => card.instanceId === eventId),
      );
      if (!zone) continue;
      const index = player[zone].findIndex(
        (card) => card.instanceId === eventId,
      );
      const [eventCard] = player[zone].splice(index, 1);
      if (!eventCard) continue;
      const entry = eventMainRegistry.get(eventCard.cardNumber);
      player.trash.push(eventCard);
      events.push({
        type: "event-activated",
        playerId,
        cardNumber: eventCard.cardNumber,
        ...(effect.mainOnly === true ? { mainOnly: true as const } : {}),
      });
      if (!entry) continue;
      if (entry.donMinus) {
        returnDonToDeck(state, playerId, entry.donMinus, eventCard, events);
      }
      if (entry.restDon) {
        player.restedDon.push(...player.activeDon.splice(0, entry.restDon));
      }
      const nested = executeMechanicProgram(
        state,
        { sourcePlayerId: playerId, source: eventCard },
        entry.program,
        db,
      );
      events.push(...nested.events);
      signals.push(...nested.signals);
      if (nested.pending) return { pending: nested.pending, events, signals };
      continue;
    }
    if (effect.kind === "activate-trigger") {
      const playerId = execution.context.sourcePlayerId;
      const card = state.players[playerId].hand.find(
        (candidate) => candidate.instanceId === instanceIds[0],
      );
      const program = card
        ? triggerProgramRegistry.get(card.cardNumber)
        : undefined;
      if (!card || !program) continue;
      signals.push({ kind: "trigger-activated", playerId });
      const nested = executeMechanicProgram(
        state,
        { sourcePlayerId: playerId, source: card, viaTrigger: true },
        program,
        db,
      );
      events.push(...nested.events);
      signals.push(...nested.signals);
      if (nested.pending) return { pending: nested.pending, events, signals };
      continue;
    }
    if (effect.kind === "remember-target") {
      const remembered = instanceIds[0];
      const owner = state.players[execution.context.sourcePlayerId].board.find(
        (card) => card.instanceId === execution.context.source.instanceId,
      );
      if (owner && remembered !== undefined) {
        owner.rememberedTarget = { instanceId: remembered, turn: state.turn };
      }
      continue;
    }
    if (effect.kind === "redirect-attack") {
      const attack = state.activeAttack;
      const target = instanceIds[0];
      if (
        attack &&
        target !== undefined &&
        target !== attack.targetInstanceId
      ) {
        retargetAttack(attack, target);
        events.push({
          type: "attack-redirected",
          playerId: attack.defenderPlayerId,
          targetInstanceId: target,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "grant-attribute") {
      const expiresAtTurn = state.turn + effect.expiresAfterTurns;
      for (const instanceId of instanceIds) {
        const target = [
          ...state.players.p1.board,
          ...state.players.p2.board,
        ].find((card) => card.instanceId === instanceId);
        if (!target) continue;
        const live =
          (target.grantedAttributes?.expiresAtTurn ?? -1) >= state.turn
            ? (target.grantedAttributes?.attributes ?? [])
            : [];
        target.grantedAttributes = {
          attributes: [...new Set([...live, effect.attribute])],
          expiresAtTurn,
        };
      }
      continue;
    }
    if (effect.kind === "negate") {
      for (const instanceId of instanceIds) {
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (candidate) => instanceId === `${candidate}-leader`,
        );
        const ownerId =
          leaderPlayerId ??
          (["p1", "p2"] as const).find((candidate) =>
            state.players[candidate].board.some(
              (card) => card.instanceId === instanceId,
            ),
          );
        const target = leaderPlayerId
          ? {
              instanceId,
              cardNumber: state.players[leaderPlayerId].leaderCardNumber,
            }
          : ownerId
            ? state.players[ownerId].board.find(
                (card) => card.instanceId === instanceId,
              )
            : undefined;
        if (!ownerId || !target) {
          throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        }
        const expiresAtTurn = state.turn + effect.expiresAfterTurns;
        negateEffects(state, instanceId, expiresAtTurn);
        events.push({
          type: "effect-negated",
          playerId: ownerId,
          targetInstanceId: instanceId,
          targetCardNumber: target.cardNumber,
          expiresAtTurn,
          sourceCardNumber: execution.context.source.cardNumber,
        });
      }
      continue;
    }
    if (effect.kind === "modify-power") {
      const multiplier =
        effect.perGivenDonOf === undefined
          ? 1
          : givenDonOfBinding(state, execution, effect.perGivenDonOf);
      const steps =
        effect.perCards === undefined
          ? 1
          : Math.floor(
              (execution.bindings[effect.perCards.binding]?.length ?? 0) /
                effect.perCards.each,
            );
      const costOf =
        effect.perCostOf === undefined
          ? 1
          : printedCostOfBinding(state, execution, effect.perCostOf, db);
      const amount = effect.amount * multiplier * steps * costOf;
      if (amount === 0) continue;
      const expiresAtTurn = ownTurnExpiry(
        state,
        execution,
        effect.expiresAfterTurns,
      );
      const sourceCardNumber = execution.context.source.cardNumber;
      const sourceInstanceId = execution.context.source.instanceId;
      for (const instanceId of instanceIds) {
        const modifier = {
          amount,
          expiresAtTurn,
          sourceCardNumber,
          sourceInstanceId,
        };
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (playerId) => instanceId === `${playerId}-leader`,
        );
        let owner: PlayerId;
        if (leaderPlayerId) {
          state.players[leaderPlayerId].leaderPowerModifiers.push(modifier);
          owner = leaderPlayerId;
        } else {
          const onP1 = state.players.p1.board.find(
            (card) => card.instanceId === instanceId,
          );
          const target =
            onP1 ??
            state.players.p2.board.find(
              (card) => card.instanceId === instanceId,
            );
          if (!target) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
          target.powerModifiers ??= [];
          target.powerModifiers.push(modifier);
          owner = onP1 ? "p1" : "p2";
        }
        events.push({
          type: "power-changed",
          playerId: owner,
          targetInstanceId: instanceId,
          amount,
          expiresAtTurn,
          sourceCardNumber,
          sourceInstanceId,
        });
      }
      continue;
    }
    if (effect.kind === "modify-cost") {
      for (const instanceId of instanceIds) {
        const target = [
          ...state.players.p1.board,
          ...state.players.p2.board,
        ].find((card) => card.instanceId === instanceId);
        if (!target) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        target.costModifiers ??= [];
        target.costModifiers.push({
          amount: effect.amount,
          expiresAtTurn: ownTurnExpiry(
            state,
            execution,
            effect.expiresAfterTurns,
          ),
        });
      }
      continue;
    }
    if (effect.kind === "update") {
      for (const instanceId of instanceIds) {
        const leaderPlayerId = (["p1", "p2"] as const).find(
          (candidate) => instanceId === `${candidate}-leader`,
        );
        if (leaderPlayerId) {
          if (effect.rested !== undefined) {
            state.players[leaderPlayerId].leaderRested = effect.rested;
          }
          continue;
        }
        const target = [
          ...state.players.p1.life,
          ...state.players.p1.board,
          ...(state.players.p1.stage ? [state.players.p1.stage] : []),
          ...state.players.p2.life,
          ...state.players.p2.board,
          ...(state.players.p2.stage ? [state.players.p2.stage] : []),
        ].find((card) => card.instanceId === instanceId);
        if (!target) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        if (effect.faceUp !== undefined) {
          const owner = (["p1", "p2"] as const).find((candidate) =>
            state.players[candidate].life.some(
              (card) => card.instanceId === instanceId,
            ),
          );
          if (owner) {
            events.push(
              ...flipLife(
                state,
                owner,
                instanceId,
                effect.faceUp,
                execution.context.source.cardNumber,
              ),
            );
          } else {
            target.faceUp = effect.faceUp;
          }
        }
        if (effect.rested !== undefined && "rested" in target) {
          const boardOwner = (["p1", "p2"] as const).find((candidate) =>
            state.players[candidate].board.some(
              (card) => card.instanceId === instanceId,
            ),
          );
          const restsCharacter =
            effect.rested && boardOwner !== undefined && !target.rested;
          if (
            restsCharacter &&
            ((target as Partial<BoardCard>).cannotRestUntilTurn ?? -1) >=
              state.turn
          ) {
            continue;
          }
          target.rested = effect.rested;
          if (restsCharacter) {
            events.push({
              type: "character-rested",
              playerId: boardOwner,
              cardInstanceId: target.instanceId,
              cardNumber: target.cardNumber,
              sourceCardNumber: execution.context.source.cardNumber,
            });
            signals.push({
              kind: "card-rested",
              card: {
                instanceId: target.instanceId,
                cardNumber: target.cardNumber,
              },
              ownerId: boardOwner,
              sourcePlayerId: execution.context.sourcePlayerId,
              sourceIsCharacter:
                db.get(execution.context.source.cardNumber)?.category ===
                "character",
            });
          }
        }
      }
      continue;
    }
    // Simultaneous K.O. (OP10-032 Q&A 2, OP11-001 Q&A 3): snapshot protectors once up front and ask protected targets first.
    if (!effect.remainder && !effect.skipReplacements) {
      for (const instanceId of instanceIds) {
        const ownerId = (["p1", "p2"] as const).find((candidate) =>
          state.players[candidate].board.some(
            (card) => card.instanceId === instanceId,
          ),
        );
        const threatened = ownerId
          ? state.players[ownerId].board.find(
              (card) => card.instanceId === instanceId,
            )
          : undefined;
        execution.bindings[koProtectorsKey(instanceId)] =
          ownerId && threatened
            ? eligibleReplacements(
                state,
                execution.context.sourcePlayerId,
                ownerId,
                threatened,
                db,
              ).map(({ protector }) => protector.instanceId)
            : [];
      }
    }
    const koOrder = (() => {
      if (effect.skipReplacements || instanceIds.length < 2) return instanceIds;
      const offered = instanceIds.filter((instanceId) => {
        const ownerId = (["p1", "p2"] as const).find((candidate) =>
          state.players[candidate].board.some(
            (card) => card.instanceId === instanceId,
          ),
        );
        const threatened = ownerId
          ? state.players[ownerId].board.find(
              (card) => card.instanceId === instanceId,
            )
          : undefined;
        return (
          ownerId !== undefined &&
          threatened !== undefined &&
          eligibleReplacements(
            state,
            execution.context.sourcePlayerId,
            ownerId,
            threatened,
            db,
          ).length > 0
        );
      });
      return [
        ...offered,
        ...instanceIds.filter((instanceId) => !offered.includes(instanceId)),
      ];
    })();
    for (const [index, instanceId] of koOrder.entries()) {
      const ownerId = (["p1", "p2"] as const).find((candidate) =>
        state.players[candidate].board.some(
          (card) => card.instanceId === instanceId,
        ),
      );
      if (ownerId) {
        const immuneTarget = state.players[ownerId].board.find(
          (card) => card.instanceId === instanceId,
        );
        if (
          immuneTarget &&
          isRemovalImmune(
            state,
            ownerId,
            immuneTarget,
            execution.context.sourcePlayerId,
            execution.context.source.cardNumber,
            db,
            "ko",
            execution.context.source.instanceId,
          )
        ) {
          continue;
        }
        const threatened = state.players[ownerId].board.find(
          (card) => card.instanceId === instanceId,
        );
        const protectorsBefore =
          execution.bindings[koProtectorsKey(instanceId)];
        const excluded = effect.excludeProtectors ?? [];
        const eligible =
          effect.skipReplacements || !threatened
            ? []
            : eligibleReplacements(
                state,
                execution.context.sourcePlayerId,
                ownerId,
                threatened,
                db,
              ).filter(
                ({ protector }) =>
                  (protectorsBefore === undefined ||
                    protectorsBefore.includes(protector.instanceId)) &&
                  !excluded.includes(protector.instanceId),
              );
        if (eligible.length > 0 && threatened) {
          const remaining = koOrder.slice(index + 1);
          const thenRest = (
            effectNow: MechanicEffect,
            restBind: string,
            rest: readonly string[],
            restExcluded?: readonly string[],
          ): MechanicEffect => {
            if (rest.length === 0) return effectNow;
            execution.bindings[restBind] = [...rest];
            return {
              kind: "sequence",
              effects: [
                effectNow,
                {
                  kind: "knock-out",
                  binding: restBind,
                  remainder: true,
                  ...(restExcluded === undefined
                    ? {}
                    : { excludeProtectors: restExcluded }),
                },
              ],
            };
          };
          const koBind = `${effect.binding}-ko-${instanceId}`;
          execution.bindings[koBind] = [instanceId];
          const declinedNames = boardCardNames(
            state,
            ownerId,
            [
              ...new Set([
                instanceId,
                ...eligible.flatMap(({ protector, entry }) =>
                  replacementCoveredTargets(
                    state,
                    execution.context.sourcePlayerId,
                    ownerId,
                    { protector, entry },
                    remaining,
                    db,
                    "ko",
                  ),
                ),
              ]),
            ],
            db,
          );
          const prevented = eligible.some(({ entry }) => entry.mandatory);
          return {
            pending: {
              kind: "choice",
              execution,
              chooserPlayerId: ownerId,
              branches: [
                ...(prevented
                  ? []
                  : [
                      {
                        id: `ko:${instanceId}`,
                        label: `K.O. ${declinedNames}`,
                        effect: thenRest(
                          {
                            kind: "knock-out",
                            binding: koBind,
                            skipReplacements: true,
                          },
                          `${effect.binding}-after-replacement`,
                          remaining,
                          [
                            ...excluded,
                            ...eligible.map(
                              ({ protector }) => protector.instanceId,
                            ),
                          ],
                        ),
                      },
                    ]),
                ...eligible.map(({ protector, entry }) => {
                  const bind = `${effect.binding}-replace-${protector.instanceId}`;
                  execution.bindings[bind] = [protector.instanceId];
                  const covered = replacementCoveredTargets(
                    state,
                    execution.context.sourcePlayerId,
                    ownerId,
                    { protector, entry },
                    remaining,
                    db,
                    "ko",
                  );
                  // OP05-001 Q&A 3: bind all targets spared by this replacement so an "instead" penalty applies to each of them.
                  execution.bindings[`${bind}-threatened`] = [
                    instanceId,
                    ...covered,
                  ];
                  return {
                    id: `replace:${protector.instanceId}`,
                    label: `${entry.label} to save ${boardCardNames(state, ownerId, [instanceId, ...covered], db)}`,
                    effect: thenRest(
                      replacementCostEffect(
                        { protector, entry },
                        ownerId === execution.context.sourcePlayerId,
                        bind,
                      ),
                      `${bind}-after-replacement`,
                      remaining.filter((rest) => !covered.includes(rest)),
                    ),
                  };
                }),
              ],
            },
            events,
            signals,
          };
        }
        const removed = knockOut(
          state,
          ownerId,
          instanceId,
          execution.context.source.cardNumber,
        );
        if (!removed) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
        signals.push({
          kind: "card-moved",
          card: removed.card,
          ownerId,
          from: "board",
          to: "trash",
          ko: true,
          sourceCardNumber: execution.context.source.cardNumber,
          sourcePlayerId: execution.context.sourcePlayerId,
        });
        events.push(...removed.events);
        continue;
      }
      const stageOwnerId = (["p1", "p2"] as const).find(
        (candidate) =>
          state.players[candidate].stage?.instanceId === instanceId,
      );
      if (!stageOwnerId) {
        if (effect.remainder) continue;
        throw new Error(`INVALID_KO_SOURCE_ZONE: ${instanceId}`);
      }
      const stage = state.players[stageOwnerId].stage;
      if (!stage) throw new Error(`MISSING_MECHANIC_CARD: ${instanceId}`);
      state.players[stageOwnerId].stage = null;
      state.players[stageOwnerId].trash.push({
        instanceId: stage.instanceId,
        cardNumber: stage.cardNumber,
      });
      signals.push({
        kind: "card-moved",
        card: { instanceId: stage.instanceId, cardNumber: stage.cardNumber },
        ownerId: stageOwnerId,
        from: "board",
        to: "trash",
        ko: true,
      });
      // Protocol invariant: Stage K.O. intentionally emits character-ko rather than adding a separate event type.
      events.push({
        type: "character-ko",
        playerId: stageOwnerId,
        cardInstanceId: stage.instanceId,
        cardNumber: stage.cardNumber,
        sourceCardNumber: execution.context.source.cardNumber,
      });
    }
  }
  return { pending: null, events, signals };
}

export const SOURCE_BINDING = "source";

const END_OF_TURN_OWED_BINDING = "end-of-turn-owed";

const koProtectorsKey = (instanceId: string): string =>
  `knock-out-protectors:${instanceId}`;

export function executeMechanicProgram(
  state: GameState,
  context: MechanicContext,
  program: MechanicProgram,
  db: CardDatabase = defaultCardDatabase,
  initialBindings: Record<string, string[]> = {},
): MechanicResult {
  const queue: MechanicEffect[] = [];
  flatten(program.effect, queue);
  return continueExecution(
    state,
    {
      context,
      bindings: {
        ...initialBindings,
        [SOURCE_BINDING]: [context.source.instanceId],
      },
      queue,
    },
    db,
  );
}

export function orderReactionOptions(
  reactions: readonly MechanicInvocation[],
): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const reaction of reactions) {
    const { cardNumber, instanceId } = reaction.context.source;
    if (seen.has(cardNumber)) continue;
    seen.add(cardNumber);
    options.push(`reaction:${instanceId}`);
  }
  return options;
}

export function pickOrderedReaction(
  reactions: readonly MechanicInvocation[],
  optionId: string,
): {
  chosen: MechanicInvocation;
  rest: MechanicInvocation[];
} {
  if (!orderReactionOptions(reactions).includes(optionId)) {
    throw new Error(`INVALID_MECHANIC_OPTION: ${optionId}`);
  }
  const instanceId = optionId.slice("reaction:".length);
  const index = reactions.findIndex(
    (reaction) => reaction.context.source.instanceId === instanceId,
  );
  return {
    chosen: reactions[index]!,
    rest: reactions.filter((_, other) => other !== index),
  };
}
