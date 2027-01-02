import {
  PROTOCOL_VERSION,
  seedRng,
  type EffectOption,
  type LegalAction,
  type PlayerId,
  type ResolvedDeck,
  type TimeLimit,
} from "@one-piece-sim/protocol";
import {
  CARD_NUMBER_PATTERN,
  canonicalJson,
  diffActionSets,
  leaderId,
  isExtensionEffect,
  locateCards,
  otherSeat,
  parseConformanceCase,
  parseGameRecord,
  parsePosition,
  samePosition,
  SEATS,
  STATE_FORMAT_VERSION,
  type AbilityUse,
  type Action,
  type ActionSetDiff,
  type Battle,
  type CharacterPosition,
  type Choice,
  type ConformanceCase,
  type Effect,
  type GameRecord,
  type PlayerPosition,
  type Position,
  type RecordedAction,
  type SettledPosition,
  type Step,
  type TurnFacts,
} from "@one-piece-sim/state-format";
import { applyAction, createGame, getLegalActions } from "./engine.js";
import type {
  BoardCard,
  CardInstance,
  GameState,
  PlayerState,
  PowerModifier,
} from "./model.js";
import { findOfferedAction, reorderAction } from "./offered-action.js";
import { RULES_VERSION } from "./rules-version.js";
import { rustAssertInvariants } from "./rust-runtime.js";
import { toGameAction } from "./simulate.js";

type Pending = NonNullable<Position["pending"]>;
type Shuffles = { p1: string[][]; p2: string[][] };

// The extension namespace for state this engine keeps that the core format
// has no vocabulary for.
export const ENGINE_NAMESPACE = "open-optcg";
const ns = (name: string) => `${ENGINE_NAMESPACE}:${name}`;

export type PositionExport =
  { ok: true; position: Position } | { ok: false; reasons: string[] };

// Fields the exporter reads, and the value each takes when it carries nothing.
// Anything else on the state is engine state the format cannot represent, so
// an unknown field refuses the export instead of vanishing from it.
const STATE_FIELDS = new Set([
  "protocolVersion",
  "rulesVersion",
  "gameId",
  "revision",
  "seed",
  "rngState",
  "turn",
  "activePlayer",
  "turnPlayerId",
  "phase",
  "players",
  "winner",
  "resultReason",
  "timeLimit",
  "recordedShuffles",
  "activeAttack",
  "pendingTrigger",
  "negatedEffects",
  "characterKoedOnTurn",
  "handTrashedByEffectOnTurn",
  "eventsActivatedOnTurn",
  "oncePerTurn",
  "eventSequence",
  "events",
  // What is still resolving; a settled position refuses them.
  "pendingEffect",
  "pendingContinuations",
  "pendingDamageReactions",
  "pendingBattleDamage",
  "startOfTurnSuspended",
  "donReturn",
  "pendingEffectResume",
  "endOfTurnDonActivation",
]);

const PENDING_STATE_FIELDS = [
  "pendingEffect",
  "pendingContinuations",
  "pendingDamageReactions",
  "pendingBattleDamage",
  "startOfTurnSuspended",
  "donReturn",
  "pendingEffectResume",
  "endOfTurnDonActivation",
] as const;

const PLAYER_FIELDS = new Set([
  "leaderCardNumber",
  "deck",
  "hand",
  "life",
  "board",
  "stage",
  "trash",
  "donDeck",
  "activeDon",
  "restedDon",
  "leaderAttachedDon",
  "leaderPowerModifiers",
  "leaderRested",
  "activateDonAtEndOfTurn",
  "mulliganDecision",
  "playDiscount",
  "leaderBasePowers",
  "leaderUnblockableUntilTurn",
  "leaderDoubleAttackUntilTurn",
  "leaderBlockerUntilTurn",
  "leaderBanishUntilTurn",
  "leaderAttacksActiveUntilTurn",
  "leaderCannotRefreshUntilTurn",
  "leaderCannotAttackUntilTurn",
  "leaderCannotAttackCharactersUntilTurn",
  "leaderCannotAttackCharactersMaxBaseCost",
  "cannotActivateDonByCharacterUntilTurn",
  "cannotAttackLeadersUntilTurn",
  "cannotLifeToHandUntilTurn",
  "cannotPlayCharactersUntilTurn",
  "cannotPlayCharactersMinCost",
  "cannotDrawByEffectUntilTurn",
  "onPlayNegatedUntilTurn",
  "cannotPlayFromHandUntilTurn",
  "knownOwnDeckTop",
  "knownOpponentDeckTop",
]);

const BOARD_FIELDS = new Set([
  "instanceId",
  "cardNumber",
  "rested",
  "playedTurn",
  "attachedDon",
  "powerModifiers",
  "costModifiers",
  "cannotRestUntilTurn",
  "cannotRestSourceCardNumber",
  "cannotRefreshUntilTurn",
  "cannotAttackUntilTurn",
  "cannotAttackSourceCardNumber",
  "attackTaxUntilTurn",
  "attackTaxHandCards",
  "attackTaxSourceCardNumber",
  "blockerUntilTurn",
  "unblockableUntilTurn",
  "rushUntilTurn",
  "banishUntilTurn",
  "attacksActiveUntilTurn",
  "koImmuneToOpponentEffectsUntilTurn",
  "koImmuneToEffectsUntilTurn",
  "basePowerOverrides",
  "battleKoImmuneUntilTurn",
  "blockerDisabledUntilTurn",
  "doubleAttackUntilTurn",
  "rushCharacterUntilTurn",
  "grantedAttributes",
  "rememberedTarget",
]);

// Set only while the battle's damage or an attack reaction is resolving.
const PENDING_ATTACK_FIELDS = [
  "koReplacementOffered",
  "damageReplacementOffered",
  "onOpponentAttackPending",
  "leaderWatcherPending",
] as const;

const ATTACK_FIELDS = new Set([
  "attackerPlayerId",
  "defenderPlayerId",
  "attackerInstanceId",
  "targetInstanceId",
  "battleAttackBonus",
  "counterPower",
  "blockersDisabled",
  "defenderLeaderDonAtDeclaration",
  "onOpponentAttackOffered",
  "leaderWatcherOffered",
  ...PENDING_ATTACK_FIELDS,
]);

const CARD_KEYWORD_FIELDS = [
  ["blockerUntilTurn", "Blocker"],
  ["rushUntilTurn", "Rush"],
  ["rushCharacterUntilTurn", "Rush: Character"],
  ["banishUntilTurn", "Banish"],
  ["unblockableUntilTurn", "Unblockable"],
  ["doubleAttackUntilTurn", "Double Attack"],
] as const;

const LEADER_KEYWORD_FIELDS = [
  ["leaderBlockerUntilTurn", "Blocker"],
  ["leaderBanishUntilTurn", "Banish"],
  ["leaderUnblockableUntilTurn", "Unblockable"],
  ["leaderDoubleAttackUntilTurn", "Double Attack"],
] as const;

const KO_IMMUNITY_FIELDS = [
  ["battleKoImmuneUntilTurn", "battle"],
  ["koImmuneToEffectsUntilTurn", "effects"],
  ["koImmuneToOpponentEffectsUntilTurn", "opponent-effects"],
] as const;

const PLAYER_RESTRICTION_FIELDS = [
  ["cannotPlayFromHandUntilTurn", "cannot-play-from-hand"],
  ["cannotDrawByEffectUntilTurn", "cannot-draw-by-effect"],
  ["cannotActivateDonByCharacterUntilTurn", "cannot-activate-don-by-character"],
  ["onPlayNegatedUntilTurn", "on-play-negated"],
  ["cannotAttackLeadersUntilTurn", "cannot-attack-leaders"],
  ["cannotLifeToHandUntilTurn", "cannot-life-to-hand"],
] as const;

// Suffixes of per-card [Once Per Turn] keys; the first three are the printed
// timings the core format names.
const CORE_ABILITY_SUFFIXES: Record<string, string> = {
  "activate-main": "activate-main",
  "on-opponent-attack": "on-opponent-attack",
  "on-block": "on-block",
};
const ENGINE_ABILITY_SUFFIXES = [
  "reaction",
  "leader-watcher",
  "don-returned-reaction",
  "don-return",
  "replacement",
];
const PROGRAM_KEY_PREFIX = ns("key/");
const END_OF_TURN_ABILITY = "end-of-your-turn";

function isBlank(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    (Array.isArray(value) && value.length === 0)
  );
}

function unknownFields(
  record: object,
  known: ReadonlySet<string>,
  path: string,
): string[] {
  return Object.entries(record)
    .filter(([key, value]) => !known.has(key) && !isBlank(value))
    .map(([key]) => `unsupported-field:${path}.${key}`);
}

function activeUntil(until: number | undefined, turn: number): boolean {
  return until !== undefined && until >= turn;
}

const PHASE_TO_STEP: Record<GameState["phase"], Step> = {
  mulligan: "mulligan",
  main: "main",
  block: "block",
  counter: "counter",
  trigger: "trigger",
  finished: "game-over",
};

const STEP_TO_PHASE: Record<Step, GameState["phase"]> = {
  mulligan: "mulligan",
  main: "main",
  block: "block",
  counter: "counter",
  trigger: "trigger",
  "game-over": "finished",
};

function powerEffects(
  card: string,
  modifiers: readonly PowerModifier[] | undefined,
  turn: number,
  reasons: string[],
): Effect[] {
  const effects: Effect[] = [];
  for (const modifier of modifiers ?? []) {
    if (modifier.expiresAtTurn < turn) continue;
    if (
      modifier.sourceInstanceId !== undefined &&
      modifier.sourceCardNumber === undefined
    ) {
      reasons.push(`power-source-without-card:${card}`);
    }
    effects.push({
      type: "power",
      card,
      amount: modifier.amount,
      until: modifier.expiresAtTurn,
      ...(modifier.battleScoped ? { battle: true as const } : {}),
      ...(modifier.sourceCardNumber === undefined
        ? {}
        : {
            source: {
              card: modifier.sourceCardNumber,
              ...(modifier.sourceInstanceId === undefined
                ? {}
                : { id: modifier.sourceInstanceId }),
            },
          }),
    });
  }
  return effects;
}

function basePowerEffects(
  card: string,
  setters: GameState["players"]["p1"]["leaderBasePowers"],
  turn: number,
): Effect[] {
  return (setters ?? [])
    .filter((setter) => setter.expiresAtTurn >= turn)
    .map((setter) => ({
      type: "base-power" as const,
      card,
      value: setter.value,
      until: setter.expiresAtTurn,
      ...(setter.battleScoped ? { battle: true as const } : {}),
    }));
}

function withSource(cardNumber: string | undefined) {
  return cardNumber === undefined ? {} : { source: { card: cardNumber } };
}

function boardCardEffects(
  card: BoardCard,
  turn: number,
  reasons: string[],
): Effect[] {
  const id = card.instanceId;
  const effects: Effect[] = [
    ...powerEffects(id, card.powerModifiers, turn, reasons),
    ...basePowerEffects(id, card.basePowerOverrides, turn),
  ];
  for (const modifier of card.costModifiers ?? []) {
    if (modifier.expiresAtTurn < turn) continue;
    effects.push({
      type: "cost",
      card: id,
      amount: modifier.amount,
      until: modifier.expiresAtTurn,
    });
  }
  for (const [field, keyword] of CARD_KEYWORD_FIELDS) {
    const until = card[field];
    if (activeUntil(until, turn)) {
      effects.push({ type: "keyword", card: id, keyword, until: until! });
    }
  }
  if (activeUntil(card.attacksActiveUntilTurn, turn)) {
    effects.push({
      type: "can-attack-active",
      card: id,
      until: card.attacksActiveUntilTurn!,
    });
  }
  if (activeUntil(card.cannotAttackUntilTurn, turn)) {
    effects.push({
      type: "cannot-attack",
      card: id,
      until: card.cannotAttackUntilTurn!,
      ...withSource(card.cannotAttackSourceCardNumber),
    });
  }
  if (activeUntil(card.cannotRestUntilTurn, turn)) {
    effects.push({
      type: "cannot-rest",
      card: id,
      until: card.cannotRestUntilTurn!,
      ...withSource(card.cannotRestSourceCardNumber),
    });
  }
  if (activeUntil(card.cannotRefreshUntilTurn, turn)) {
    effects.push({
      type: "stays-rested",
      card: id,
      until: card.cannotRefreshUntilTurn!,
    });
  }
  if (activeUntil(card.blockerDisabledUntilTurn, turn)) {
    effects.push({
      type: "blocker-disabled",
      card: id,
      until: card.blockerDisabledUntilTurn!,
    });
  }
  for (const [field, scope] of KO_IMMUNITY_FIELDS) {
    const until = card[field];
    if (activeUntil(until, turn)) {
      effects.push({ type: "ko-immune", card: id, scope, until: until! });
    }
  }
  if (activeUntil(card.attackTaxUntilTurn, turn)) {
    if (!card.attackTaxHandCards || card.attackTaxHandCards < 1) {
      reasons.push(`attack-tax-without-count:${id}`);
    } else {
      effects.push({
        type: "attack-tax",
        card: id,
        handCards: card.attackTaxHandCards,
        until: card.attackTaxUntilTurn!,
        ...withSource(card.attackTaxSourceCardNumber),
      });
    }
  }
  if (card.grantedAttributes && card.grantedAttributes.expiresAtTurn >= turn) {
    effects.push({
      type: "attributes",
      card: id,
      attributes: [...card.grantedAttributes.attributes],
      until: card.grantedAttributes.expiresAtTurn,
    });
  }
  if (card.rememberedTarget && card.rememberedTarget.turn === turn) {
    effects.push({
      type: ns("remembered-target"),
      card: id,
      target: card.rememberedTarget.instanceId,
      until: turn,
    });
  }
  return effects;
}

function leaderEffects(
  seat: PlayerId,
  player: PlayerState,
  turn: number,
  reasons: string[],
): Effect[] {
  const id = leaderId(seat);
  const effects: Effect[] = [
    ...powerEffects(id, player.leaderPowerModifiers, turn, reasons),
    ...basePowerEffects(id, player.leaderBasePowers, turn),
  ];
  for (const [field, keyword] of LEADER_KEYWORD_FIELDS) {
    const until = player[field];
    if (activeUntil(until, turn)) {
      effects.push({ type: "keyword", card: id, keyword, until: until! });
    }
  }
  if (activeUntil(player.leaderAttacksActiveUntilTurn, turn)) {
    effects.push({
      type: "can-attack-active",
      card: id,
      until: player.leaderAttacksActiveUntilTurn!,
    });
  }
  if (activeUntil(player.leaderCannotAttackUntilTurn, turn)) {
    effects.push({
      type: "cannot-attack",
      card: id,
      until: player.leaderCannotAttackUntilTurn!,
    });
  }
  if (activeUntil(player.leaderCannotAttackCharactersUntilTurn, turn)) {
    effects.push({
      type: "cannot-attack-characters",
      card: id,
      until: player.leaderCannotAttackCharactersUntilTurn!,
      // The engine reads an unset ceiling as 0.
      maxBaseCost: player.leaderCannotAttackCharactersMaxBaseCost ?? 0,
    });
  }
  if (activeUntil(player.leaderCannotRefreshUntilTurn, turn)) {
    effects.push({
      type: "stays-rested",
      card: id,
      until: player.leaderCannotRefreshUntilTurn!,
    });
  }
  return effects;
}

function playerEffects(
  seat: PlayerId,
  player: PlayerState,
  turn: number,
): Effect[] {
  const effects: Effect[] = [];
  if (activeUntil(player.cannotPlayCharactersUntilTurn, turn)) {
    const minCost = player.cannotPlayCharactersMinCost;
    effects.push({
      type: "cannot-play-characters",
      player: seat,
      until: player.cannotPlayCharactersUntilTurn!,
      ...(minCost === undefined ? {} : { minCost }),
    });
  }
  for (const [field, type] of PLAYER_RESTRICTION_FIELDS) {
    const until = player[field];
    if (activeUntil(until, turn)) {
      effects.push({ type, player: seat, until: until! });
    }
  }
  const discount = player.playDiscount;
  if (discount && discount.turn === turn) {
    effects.push({
      type: "play-discount",
      player: seat,
      name: discount.name,
      minCost: discount.minCost,
      amount: discount.amount,
      until: turn,
    });
  }
  return effects;
}

function zoneCard(card: CardInstance, reasons: string[], zone: string) {
  if (card.faceUp !== undefined) {
    reasons.push(`face-up-outside-life:${zone}`);
  }
  return { id: card.instanceId, card: card.cardNumber };
}

function exportPlayer(
  state: GameState,
  seat: PlayerId,
  reasons: string[],
): PlayerPosition {
  const player = state.players[seat];
  const opponent = state.players[otherSeat(seat)];
  reasons.push(...unknownFields(player, PLAYER_FIELDS, `players.${seat}`));
  if (player.activateDonAtEndOfTurn !== 0) {
    reasons.push(`unsupported-field:players.${seat}.activateDonAtEndOfTurn`);
  }
  const characters: CharacterPosition[] = player.board.map((card) => {
    reasons.push(...unknownFields(card, BOARD_FIELDS, `players.${seat}.board`));
    if (card.faceUp !== undefined) {
      reasons.push(`face-up-outside-life:character`);
    }
    return {
      id: card.instanceId,
      card: card.cardNumber,
      rested: card.rested,
      don: card.attachedDon?.length ?? 0,
      ...(card.playedTurn === undefined
        ? {}
        : { playedOnTurn: card.playedTurn }),
    };
  });
  if (player.stage?.faceUp !== undefined) {
    reasons.push("face-up-outside-life:stage");
  }
  // Deck-top knowledge lapses once that card leaves the top.
  const top = player.deck[0]?.instanceId;
  const knownBy: PlayerId[] = [];
  if (top !== undefined && player.knownOwnDeckTop?.instanceId === top) {
    knownBy.push(seat);
  }
  if (top !== undefined && opponent.knownOpponentDeckTop?.instanceId === top) {
    knownBy.push(otherSeat(seat));
  }
  return {
    leader: {
      card: player.leaderCardNumber,
      rested: player.leaderRested,
      don: player.leaderAttachedDon.length,
    },
    characters,
    stage: player.stage
      ? {
          id: player.stage.instanceId,
          card: player.stage.cardNumber,
          rested: player.stage.rested,
        }
      : null,
    hand: player.hand.map((card) => zoneCard(card, reasons, "hand")),
    deck: player.deck.map((card, index) => ({
      ...zoneCard(card, reasons, "deck"),
      ...(index === 0 && knownBy.length > 0
        ? { revealedTo: knownBy.sort() }
        : {}),
    })),
    life: player.life.map((card) => ({
      id: card.instanceId,
      card: card.cardNumber,
      ...(card.faceUp ? { faceUp: true as const } : {}),
    })),
    trash: player.trash.map((card) => zoneCard(card, reasons, "trash")),
    don: {
      deck: player.donDeck.length,
      active: player.activeDon.length,
      rested: player.restedDon.length,
    },
    ...(state.phase === "mulligan"
      ? { mulligan: player.mulliganDecision }
      : {}),
  };
}

interface ParsedUses {
  uses: AbilityUse[];
  leaderBattledCharacter: PlayerId[];
}

function parseOncePerTurn(
  state: GameState,
  owners: ReadonlyMap<string, PlayerId>,
  reasons: string[],
): ParsedUses {
  const uses = new Map<string, AbilityUse>();
  const leaderBattledCharacter: PlayerId[] = [];
  const add = (use: AbilityUse) => uses.set(canonicalJson(use), use);
  for (const key of state.oncePerTurn) {
    const endOfTurn = /^(\d+):([^:]+):end-of-turn$/.exec(key);
    const scoped = /^(\d+):(p1|p2):(.+)$/.exec(key);
    const turn = Number((endOfTurn ?? scoped)?.[1]);
    if (!endOfTurn && !scoped) {
      reasons.push(`once-per-turn-key:${key}`);
      continue;
    }
    if (turn < state.turn) continue;
    if (turn > state.turn) {
      reasons.push(`once-per-turn-future:${key}`);
      continue;
    }
    if (endOfTurn && endOfTurn[2] !== "p1" && endOfTurn[2] !== "p2") {
      const card = endOfTurn[2]!;
      const owner = owners.get(card);
      if (!owner) reasons.push(`once-per-turn-card:${key}`);
      else add({ player: owner, card, ability: END_OF_TURN_ABILITY });
      continue;
    }
    const player = scoped![2] as PlayerId;
    const rest = scoped![3]!;
    if (rest === "leader-battled-character") {
      leaderBattledCharacter.push(player);
      continue;
    }
    const cut = rest.lastIndexOf(":");
    if (cut < 0) {
      if (/^[A-Za-z0-9._-]+$/.test(rest)) {
        add({ player, ability: `${PROGRAM_KEY_PREFIX}${rest}` });
      } else {
        reasons.push(`once-per-turn-key:${key}`);
      }
      continue;
    }
    const subject = rest.slice(0, cut);
    const suffix = rest.slice(cut + 1);
    const ability =
      CORE_ABILITY_SUFFIXES[suffix] ??
      (ENGINE_ABILITY_SUFFIXES.includes(suffix) ? ns(suffix) : undefined);
    if (!ability) {
      reasons.push(`once-per-turn-key:${key}`);
    } else if (owners.has(subject)) {
      add({ player, card: subject, ability });
    } else if (CARD_NUMBER_PATTERN.test(subject)) {
      add({ player, cardNumber: subject, ability });
    } else {
      reasons.push(`once-per-turn-card:${key}`);
    }
  }
  return { uses: [...uses.values()], leaderBattledCharacter };
}

function exportBattle(
  state: GameState,
  settled: boolean,
  reasons: string[],
): Battle | null {
  const attack = state.activeAttack;
  if (!attack) return null;
  reasons.push(...unknownFields(attack, ATTACK_FIELDS, "activeAttack"));
  if (settled) {
    for (const field of PENDING_ATTACK_FIELDS) {
      if (!isBlank(attack[field])) {
        reasons.push(`unsupported-field:activeAttack.${field}`);
      }
    }
  }
  if (
    attack.attackerPlayerId !== state.turnPlayerId ||
    attack.defenderPlayerId !== otherSeat(state.turnPlayerId)
  ) {
    reasons.push("attack-by-non-turn-player");
  }
  const defenderLeaderDon =
    state.players[attack.defenderPlayerId].leaderAttachedDon.length;
  const offered = [
    ...(attack.onOpponentAttackOffered ?? []).map((card) => ({
      card,
      ability: "on-opponent-attack",
    })),
    ...(attack.leaderWatcherOffered ?? []).map((card) => ({
      card,
      ability: ns("leader-watcher"),
    })),
  ];
  const unique = [
    ...new Map(offered.map((entry) => [canonicalJson(entry), entry])).values(),
  ];
  return {
    attacker: attack.attackerInstanceId,
    target: attack.targetInstanceId,
    ...(attack.battleAttackBonus === 0
      ? {}
      : { attackBonus: attack.battleAttackBonus }),
    ...(attack.counterPower === 0 ? {} : { counterPower: attack.counterPower }),
    ...(attack.blockersDisabled ? { blockersDisabled: true as const } : {}),
    ...(attack.defenderLeaderDonAtDeclaration === undefined ||
    attack.defenderLeaderDonAtDeclaration === defenderLeaderDon
      ? {}
      : { defenderLeaderDon: attack.defenderLeaderDonAtDeclaration }),
    ...(unique.length === 0 ? {} : { offeredAbilities: unique }),
  };
}

function exportTurnFacts(
  state: GameState,
  leaderBattledCharacter: readonly PlayerId[],
): Position["turnFacts"] {
  const facts: Position["turnFacts"] = {};
  for (const seat of SEATS) {
    const entry: TurnFacts = {};
    if (state.characterKoedOnTurn?.[seat] === state.turn) {
      entry.characterKoed = true;
    }
    if (state.handTrashedByEffectOnTurn?.[seat] === state.turn) {
      entry.handTrashedByEffect = true;
    }
    if (leaderBattledCharacter.includes(seat)) {
      entry.leaderBattledCharacter = true;
    }
    const events = state.eventsActivatedOnTurn;
    if (events?.turn === state.turn && events[seat] !== undefined) {
      entry.maxEventCost = events[seat];
    }
    if (Object.keys(entry).length > 0) facts[seat] = entry;
  }
  return facts;
}

// The position this state is in, or the reasons it has none: a state in the
// middle of resolving an effect, or holding engine state the format has no
// vocabulary for, is refused rather than exported with something missing.
// The position `state` is in, when nothing is still resolving in it.
export function exportPosition(state: GameState): PositionExport {
  return exportState(state);
}

// With `pending`, the board as it stands mid-effect, and the replay that is
// the only account of what is still resolving.
function exportState(state: GameState, pending?: Pending): PositionExport {
  const reasons: string[] = [];
  reasons.push(...unknownFields(state, STATE_FIELDS, "state"));
  const settled = pending === undefined;
  if (settled) {
    for (const field of PENDING_STATE_FIELDS) {
      if (!isBlank(state[field]))
        reasons.push(`unsupported-field:state.${field}`);
    }
  }
  if (
    state.timeLimit &&
    (state.timeLimit.lifeDrawnLast || state.timeLimit.decidedBy)
  ) {
    reasons.push("unsupported-field:state.timeLimit");
  }
  const trigger = state.pendingTrigger;
  if (trigger && settled) {
    if (trigger.fromEffect)
      reasons.push("unsupported-field:state.pendingTrigger.fromEffect");
    if (state.phase !== "trigger" || state.activePlayer !== trigger.playerId) {
      reasons.push("trigger-outside-trigger-step");
    }
  }
  if (state.phase === "finished" && state.resultReason === null) {
    reasons.push("finished-without-result");
  }

  const players = {
    p1: exportPlayer(state, "p1", reasons),
    p2: exportPlayer(state, "p2", reasons),
  };
  const owners = new Map<string, PlayerId>();
  for (const seat of SEATS) {
    owners.set(leaderId(seat), seat);
    const player = state.players[seat];
    for (const zone of [
      player.deck,
      player.hand,
      player.life,
      player.trash,
      player.board,
    ]) {
      for (const card of zone) owners.set(card.instanceId, seat);
    }
    if (player.stage) owners.set(player.stage.instanceId, seat);
  }
  if (trigger) owners.set(trigger.card.instanceId, trigger.playerId);

  const effects: Effect[] = [];
  for (const seat of SEATS) {
    const player = state.players[seat];
    effects.push(...leaderEffects(seat, player, state.turn, reasons));
    for (const card of player.board) {
      effects.push(...boardCardEffects(card, state.turn, reasons));
    }
    effects.push(...playerEffects(seat, player, state.turn));
  }
  const negated = new Set<string>();
  for (const entry of state.negatedEffects ?? []) {
    if (entry.expiresAtTurn < state.turn) continue;
    if (!owners.has(entry.instanceId)) {
      reasons.push(`negated-unknown-card:${entry.instanceId}`);
      continue;
    }
    if (negated.has(`${entry.instanceId}:${entry.expiresAtTurn}`)) continue;
    negated.add(`${entry.instanceId}:${entry.expiresAtTurn}`);
    effects.push({
      type: "negated",
      card: entry.instanceId,
      until: entry.expiresAtTurn,
    });
  }

  const { uses, leaderBattledCharacter } = parseOncePerTurn(
    state,
    owners,
    reasons,
  );
  const battle = exportBattle(state, settled, reasons);
  if (reasons.length > 0) return { ok: false, reasons: [...new Set(reasons)] };

  const finished = state.phase === "finished";
  const position: Position = {
    format: "optcg-position",
    version: STATE_FORMAT_VERSION,
    turn: state.turn,
    turnPlayer: state.turnPlayerId,
    step: PHASE_TO_STEP[state.phase],
    decider: finished ? null : state.activePlayer,
    ...(finished
      ? { result: { winner: state.winner, reason: state.resultReason! } }
      : {}),
    ...(state.timeLimit ? { timeLimit: { turns: state.timeLimit.turns } } : {}),
    players,
    battle,
    trigger: trigger
      ? {
          id: trigger.card.instanceId,
          card: trigger.card.cardNumber,
          ...(trigger.card.faceUp ? { faceUp: true as const } : {}),
          ...(trigger.resume
            ? {
                resume: {
                  step: PHASE_TO_STEP[trigger.resume.phase],
                  decider: trigger.resume.playerId,
                },
              }
            : {}),
        }
      : null,
    effects,
    usedAbilities: uses,
    turnFacts: exportTurnFacts(state, leaderBattledCharacter),
    ...(pending ? { pending } : {}),
  };
  try {
    return { ok: true, position: parsePosition(position) };
  } catch (error) {
    return { ok: false, reasons: [`invalid:${(error as Error).message}`] };
  }
}

export interface ImportOptions {
  gameId?: string;
  // Seeds shuffles and random picks from here on; a position does not say.
  seed?: string;
  // Require each player to own exactly their Leader's DON!! deck size, as a
  // real game does. Off for hand-built scenarios that leave DON!! out.
  exactDonCount?: boolean;
}

function fail(message: string): never {
  throw new Error(`POSITION_NOT_SUPPORTED: ${message}`);
}

const ENGINE_EFFECTS = new Set([ns("remembered-target")]);

function abilityKey(turn: number, use: AbilityUse): string {
  if (use.ability === END_OF_TURN_ABILITY) {
    if (use.card === undefined) fail("end-of-your-turn needs a card");
    return `${turn}:${use.card}:end-of-turn`;
  }
  if (use.ability.startsWith(PROGRAM_KEY_PREFIX)) {
    if (use.card !== undefined || use.cardNumber !== undefined) {
      fail(`${use.ability} names no card`);
    }
    return `${turn}:${use.player}:${use.ability.slice(PROGRAM_KEY_PREFIX.length)}`;
  }
  const suffix = use.ability.startsWith(`${ENGINE_NAMESPACE}:`)
    ? use.ability.slice(ENGINE_NAMESPACE.length + 1)
    : use.ability;
  if (
    !(suffix in CORE_ABILITY_SUFFIXES) &&
    !(
      use.ability.startsWith(`${ENGINE_NAMESPACE}:`) &&
      ENGINE_ABILITY_SUFFIXES.includes(suffix)
    )
  ) {
    fail(`unknown ability ${use.ability}`);
  }
  const subject = use.card ?? use.cardNumber;
  if (subject === undefined) fail(`${use.ability} needs a card`);
  return `${turn}:${use.player}:${subject}:${suffix}`;
}

function setUntil<T extends object>(
  target: T,
  field: keyof T,
  until: number,
): void {
  const current = target[field] as number | undefined;
  target[field] = Math.max(current ?? 0, until) as T[keyof T];
}

// A game state in exactly this position. The inverse of `exportPosition`:
// exporting the result gives back the same position.
export function importPosition(
  input: unknown,
  options: ImportOptions = {},
): GameState {
  return resumePosition(input, options).state;
}

export interface ResumedPosition {
  state: GameState;
  // Exports the states play reaches from `state`, pending ones included.
  history: PositionHistory;
}

// `importPosition`, plus the history that carries on from it. A pending
// position is its settled one replayed, and the board it shows must be the
// board the replay reaches.
export function resumePosition(
  input: unknown,
  options: ImportOptions = {},
): ResumedPosition {
  const position = parsePosition(input);
  const history = new PositionHistory();
  const pending = position.pending;
  if (!pending) {
    // Shuffles are logged from here on, so the history can export them.
    const state: GameState = {
      ...importSettled(position, options),
      recordedShuffles: {
        orders: { p1: [], p2: [] },
        dealt: { p1: [], p2: [] },
      },
    };
    return { state, history };
  }
  if (!pending.from || !pending.actions) {
    fail(`a redacted (${position.view}) view has hidden cards`);
  }
  const shuffles = pending.shuffles ?? { p1: [], p2: [] };
  const located = locateCards(pending.from);
  for (const seat of SEATS) {
    shuffles[seat].forEach((shuffle, index) => {
      // A recorded order the engine cannot deal aborts it, so at least each
      // id must be one of this player's cards, once.
      if (
        new Set(shuffle).size !== shuffle.length ||
        shuffle.some((id) => located.get(id)?.seat !== seat)
      ) {
        fail(`pending shuffle ${index} names cards that are not ${seat}'s`);
      }
    });
  }
  let state: GameState = {
    ...importSettled(pending.from, options),
    // Every shuffle is logged, so one the position does not list shows up
    // when the board is compared, and later ones can be exported.
    recordedShuffles: {
      orders: { p1: shuffles.p1, p2: shuffles.p2 },
      dealt: { p1: [], p2: [] },
    },
  };
  pending.actions.forEach((step, index) => {
    if (step.player !== state.activePlayer) {
      fail(
        `pending action ${index} is ${step.player}'s, ${state.activePlayer} decides`,
      );
    }
    const legal = getLegalActions(state, state.activePlayer);
    const offered = findLegalAction(step.action, legal, state);
    const next = applyAction(
      state,
      toGameAction(offered, state.revision),
    ).state;
    history.record(state, offered, next);
    state = next;
  });
  const reached = history.export(state);
  if (!reached.ok) {
    fail(`its replay reaches a state with ${reached.reasons.join(", ")}`);
  }
  if (!samePosition(reached.position, position)) {
    fail("its board is not the one its replay reaches");
  }
  return { state, history };
}

function importSettled(
  position: Position | SettledPosition,
  options: ImportOptions,
): GameState {
  if ((position.view ?? "full") !== "full") {
    fail(`a redacted (${position.view}) view has hidden cards`);
  }
  const turn = position.turn;
  const seed = options.seed ?? "position";
  const players = {} as Record<PlayerId, PlayerState>;
  for (const seat of SEATS) {
    const p = position.players[seat];
    let donSerial = 0;
    const takeDon = (count: number) =>
      Array.from({ length: count }, () => `${seat}-don-${++donSerial}`);
    const card = (entry: {
      id: string;
      card: string | null;
    }): CardInstance => ({
      instanceId: entry.id,
      cardNumber: entry.card!,
    });
    const leaderAttachedDon = takeDon(p.leader.don);
    const board: BoardCard[] = p.characters.map((character) => ({
      instanceId: character.id,
      cardNumber: character.card,
      rested: character.rested,
      ...(character.playedOnTurn === undefined
        ? {}
        : { playedTurn: character.playedOnTurn }),
      ...(character.don > 0 ? { attachedDon: takeDon(character.don) } : {}),
    }));
    players[seat] = {
      leaderCardNumber: p.leader.card,
      deck: p.deck.map(card),
      hand: p.hand.map(card),
      life: p.life.map((entry) => ({
        ...card(entry),
        ...(entry.faceUp ? { faceUp: true } : {}),
      })),
      board,
      stage: p.stage
        ? {
            instanceId: p.stage.id,
            cardNumber: p.stage.card,
            rested: p.stage.rested,
          }
        : null,
      trash: p.trash.map(card),
      activeDon: takeDon(p.don.active),
      restedDon: takeDon(p.don.rested),
      donDeck: takeDon(p.don.deck),
      leaderAttachedDon,
      leaderPowerModifiers: [],
      leaderRested: p.leader.rested,
      activateDonAtEndOfTurn: 0,
      mulliganDecision: p.mulligan ?? "keep",
    };
  }
  for (const seat of SEATS) {
    const top = position.players[seat].deck[0];
    if (!top?.revealedTo) continue;
    const seen = { instanceId: top.id, cardNumber: top.card! };
    if (top.revealedTo.includes(seat)) players[seat].knownOwnDeckTop = seen;
    const other = otherSeat(seat);
    if (top.revealedTo.includes(other)) {
      players[other].knownOpponentDeckTop = seen;
    }
  }

  const located = locateCards(position);
  const boardCard = (id: string): BoardCard => {
    const where = located.get(id);
    const found =
      where?.zone === "character"
        ? players[where.seat].board.find((c) => c.instanceId === id)
        : undefined;
    if (!found) fail(`${id} is not a Character`);
    return found;
  };
  const leaderSeat = (id: string): PlayerId | undefined =>
    id === leaderId("p1") ? "p1" : id === leaderId("p2") ? "p2" : undefined;

  const state: GameState = {
    protocolVersion: PROTOCOL_VERSION,
    rulesVersion: RULES_VERSION,
    gameId: options.gameId ?? "position",
    revision: 0,
    seed,
    rngState: seedRng(seed),
    turn,
    activePlayer: position.decider ?? position.turnPlayer,
    turnPlayerId: position.turnPlayer,
    phase: STEP_TO_PHASE[position.step],
    players,
    winner: position.result?.winner ?? null,
    resultReason: position.result?.reason ?? null,
    ...(position.timeLimit
      ? { timeLimit: { turns: position.timeLimit.turns } }
      : {}),
    pendingEffect: null,
    donReturn: null,
    pendingEffectResume: null,
    activeAttack: null,
    pendingTrigger: null,
    oncePerTurn: [],
    eventSequence: 0,
    events: [],
  };

  for (const effect of position.effects) {
    if (isExtensionEffect(effect)) {
      if (!ENGINE_EFFECTS.has(effect.type))
        fail(`unknown effect ${effect.type}`);
      const target = effect["target"];
      if (
        typeof target !== "string" ||
        !located.has(target) ||
        effect.card === undefined
      ) {
        fail(`${effect.type} needs a card and a target in the position`);
      }
      if (effect.until !== turn) fail(`${effect.type} lasts this turn only`);
      boardCard(effect.card).rememberedTarget = { instanceId: target, turn };
      continue;
    }
    const until = effect.until;
    if ("player" in effect) {
      const player = players[effect.player];
      switch (effect.type) {
        case "cannot-play-characters":
          setUntil(player, "cannotPlayCharactersUntilTurn", until);
          if (effect.minCost !== undefined) {
            player.cannotPlayCharactersMinCost = effect.minCost;
          }
          break;
        case "play-discount":
          if (until !== turn) fail("a play discount lasts this turn only");
          player.playDiscount = {
            name: effect.name,
            minCost: effect.minCost,
            amount: effect.amount,
            turn,
          };
          break;
        default: {
          const field = PLAYER_RESTRICTION_FIELDS.find(
            ([, type]) => type === effect.type,
          )?.[0];
          if (!field) fail(`effect ${effect.type} needs a card`);
          setUntil(player, field, until);
        }
      }
      continue;
    }
    const seat = leaderSeat(effect.card);
    if (effect.type === "negated") {
      (state.negatedEffects ??= []).push({
        instanceId: effect.card,
        expiresAtTurn: until,
      });
      continue;
    }
    if (seat) {
      const player = players[seat];
      switch (effect.type) {
        case "power":
          player.leaderPowerModifiers.push(powerModifier(effect, until));
          break;
        case "base-power":
          (player.leaderBasePowers ??= []).push({
            value: effect.value,
            expiresAtTurn: until,
            ...(effect.battle ? { battleScoped: true as const } : {}),
          });
          break;
        case "keyword": {
          const field = LEADER_KEYWORD_FIELDS.find(
            ([, keyword]) => keyword === effect.keyword,
          )?.[0];
          if (!field) fail(`a Leader cannot be granted ${effect.keyword}`);
          setUntil(player, field, until);
          break;
        }
        case "can-attack-active":
          setUntil(player, "leaderAttacksActiveUntilTurn", until);
          break;
        case "cannot-attack":
          setUntil(player, "leaderCannotAttackUntilTurn", until);
          break;
        case "cannot-attack-characters":
          setUntil(player, "leaderCannotAttackCharactersUntilTurn", until);
          player.leaderCannotAttackCharactersMaxBaseCost = effect.maxBaseCost;
          break;
        case "stays-rested":
          setUntil(player, "leaderCannotRefreshUntilTurn", until);
          break;
        default:
          fail(`effect ${effect.type} on a Leader`);
      }
      continue;
    }
    const target = boardCard(effect.card);
    switch (effect.type) {
      case "power":
        (target.powerModifiers ??= []).push(powerModifier(effect, until));
        break;
      case "base-power":
        (target.basePowerOverrides ??= []).push({
          value: effect.value,
          expiresAtTurn: until,
          ...(effect.battle ? { battleScoped: true as const } : {}),
        });
        break;
      case "cost":
        (target.costModifiers ??= []).push({
          amount: effect.amount,
          expiresAtTurn: until,
        });
        break;
      case "keyword": {
        const field = CARD_KEYWORD_FIELDS.find(
          ([, keyword]) => keyword === effect.keyword,
        )![0];
        setUntil(target, field, until);
        break;
      }
      case "can-attack-active":
        setUntil(target, "attacksActiveUntilTurn", until);
        break;
      case "cannot-attack":
        setUntil(target, "cannotAttackUntilTurn", until);
        if (effect.source)
          target.cannotAttackSourceCardNumber = effect.source.card;
        break;
      case "cannot-rest":
        setUntil(target, "cannotRestUntilTurn", until);
        if (effect.source)
          target.cannotRestSourceCardNumber = effect.source.card;
        break;
      case "stays-rested":
        setUntil(target, "cannotRefreshUntilTurn", until);
        break;
      case "blocker-disabled":
        setUntil(target, "blockerDisabledUntilTurn", until);
        break;
      case "ko-immune": {
        const field = KO_IMMUNITY_FIELDS.find(
          ([, scope]) => scope === effect.scope,
        )![0];
        setUntil(target, field, until);
        break;
      }
      case "attack-tax":
        setUntil(target, "attackTaxUntilTurn", until);
        target.attackTaxHandCards = effect.handCards;
        if (effect.source)
          target.attackTaxSourceCardNumber = effect.source.card;
        break;
      case "attributes":
        target.grantedAttributes = {
          attributes: [...effect.attributes],
          expiresAtTurn: until,
        };
        break;
      case "cannot-attack-characters":
        fail("only a Leader can be barred from attacking Characters");
    }
  }

  for (const use of position.usedAbilities) {
    state.oncePerTurn.push(abilityKey(turn, use));
  }
  for (const seat of SEATS) {
    const facts = position.turnFacts[seat];
    if (!facts) continue;
    if (facts.characterKoed) {
      (state.characterKoedOnTurn ??= {})[seat] = turn;
    }
    if (facts.handTrashedByEffect) {
      (state.handTrashedByEffectOnTurn ??= {})[seat] = turn;
    }
    if (facts.leaderBattledCharacter) {
      state.oncePerTurn.push(`${turn}:${seat}:leader-battled-character`);
    }
    if (facts.maxEventCost !== undefined) {
      (state.eventsActivatedOnTurn ??= { turn })[seat] = facts.maxEventCost;
    }
  }

  const battle = position.battle;
  if (battle) {
    const defender = otherSeat(position.turnPlayer);
    const offered = battle.offeredAbilities ?? [];
    const offeredTo = (ability: string) =>
      offered
        .filter((entry) => entry.ability === ability)
        .map((entry) => entry.card);
    const unknown = offered.find(
      (entry) =>
        entry.ability !== "on-opponent-attack" &&
        entry.ability !== ns("leader-watcher"),
    );
    if (unknown) fail(`unknown battle ability ${unknown.ability}`);
    const onOpponentAttack = offeredTo("on-opponent-attack");
    const leaderWatcher = offeredTo(ns("leader-watcher"));
    state.activeAttack = {
      attackerPlayerId: position.turnPlayer,
      defenderPlayerId: defender,
      attackerInstanceId: battle.attacker,
      targetInstanceId: battle.target,
      battleAttackBonus: battle.attackBonus ?? 0,
      counterPower: battle.counterPower ?? 0,
      ...(battle.blockersDisabled ? { blockersDisabled: true } : {}),
      defenderLeaderDonAtDeclaration:
        battle.defenderLeaderDon ?? players[defender].leaderAttachedDon.length,
      ...(onOpponentAttack.length > 0
        ? { onOpponentAttackOffered: onOpponentAttack }
        : {}),
      ...(leaderWatcher.length > 0
        ? { leaderWatcherOffered: leaderWatcher }
        : {}),
    };
  }
  const trigger = position.trigger;
  if (trigger) {
    state.pendingTrigger = {
      playerId: position.decider!,
      card: {
        instanceId: trigger.id,
        cardNumber: trigger.card!,
        ...(trigger.faceUp ? { faceUp: true } : {}),
      },
      ...(trigger.resume
        ? {
            resume: {
              phase: STEP_TO_PHASE[trigger.resume.step] as
                "main" | "block" | "counter",
              playerId: trigger.resume.decider,
            },
          }
        : {}),
    };
  }

  rustAssertInvariants(state, options.exactDonCount ?? true, true);
  return state;
}

function powerModifier(
  effect: {
    amount: number;
    battle?: true | undefined;
    source?: { card: string; id?: string | undefined } | undefined;
  },
  until: number,
): PowerModifier {
  return {
    amount: effect.amount,
    expiresAtTurn: until,
    ...(effect.source ? { sourceCardNumber: effect.source.card } : {}),
    ...(effect.source?.id ? { sourceInstanceId: effect.source.id } : {}),
    ...(effect.battle ? { battleScoped: true as const } : {}),
  };
}

function orderSplit(action: LegalAction): number | undefined {
  const tail = action.actionId.slice(action.actionId.lastIndexOf(":") + 1);
  const bar = tail.indexOf("|");
  return bar < 0 ? undefined : Number(tail.slice(bar + 1));
}

function toChoice(
  option: EffectOption,
  state: GameState,
  action: LegalAction,
): Choice {
  const decider = state.activePlayer;
  switch (option.kind) {
    case "skip":
      return { kind: "skip" };
    case "confirm":
      return { kind: "confirm", choice: option.choice };
    case "cost":
      return { kind: "cost", cost: option.cost };
    case "position":
      return { kind: "position", position: option.position };
    case "resource":
      return { kind: "resource", resource: option.resource };
    case "don-return-count":
      return { kind: "don-return-count", count: option.count };
    case "face-down":
      return {
        kind: "face-down",
        player: option.owner === "self" ? decider : otherSeat(decider),
        position: option.position,
        of: option.of,
      };
    case "mode": {
      // Replacement choices name their card inside the branch id (`ko:<id>`).
      const cut = option.mode.indexOf(":");
      const card = cut < 0 ? undefined : option.mode.slice(cut + 1);
      return card !== undefined && instanceIds(state).has(card)
        ? { kind: "mode", mode: option.mode.slice(0, cut), card }
        : { kind: "mode", mode: option.mode };
    }
    case "card":
      return {
        kind: "card",
        card: option.card.instanceId,
        ...(option.via ? { via: option.via.instanceId } : {}),
        ...(option.amount === undefined ? {} : { amount: option.amount }),
      };
    case "don-return":
      return {
        kind: "don-return",
        pool: option.pool,
        ...(option.card ? { card: option.card.instanceId } : {}),
      };
    case "order": {
      const split = orderSplit(action);
      return {
        kind: "order",
        cards: option.cards.map((card) => card.instanceId),
        ...(split === undefined ? {} : { split }),
      };
    }
    case "other":
      throw new Error(`UNMAPPED_ACTION: ${action.actionId}`);
  }
}

const idCache = new WeakMap<GameState, ReadonlySet<string>>();

function instanceIds(state: GameState): ReadonlySet<string> {
  let ids = idCache.get(state);
  if (!ids) {
    const all = new Set<string>([leaderId("p1"), leaderId("p2")]);
    for (const seat of SEATS) {
      const player = state.players[seat];
      for (const zone of [
        player.deck,
        player.hand,
        player.life,
        player.trash,
        player.board,
      ]) {
        for (const card of zone) all.add(card.instanceId);
      }
      if (player.stage) all.add(player.stage.instanceId);
    }
    if (state.pendingTrigger) all.add(state.pendingTrigger.card.instanceId);
    ids = all;
    idCache.set(state, ids);
  }
  return ids;
}

// The engine's offered action in the format's vocabulary, for the player
// deciding in `state`.
export function toPortableAction(
  action: LegalAction,
  state: GameState,
): Action {
  switch (action.type) {
    case "mulligan-decision":
      return { type: "mulligan", decision: action.decision };
    case "play-card":
      return { type: "play", card: action.cardInstanceId };
    case "attach-don":
      return { type: "attach-don", target: action.targetInstanceId };
    case "activate-main":
      return { type: "activate", card: action.sourceInstanceId };
    case "attack":
      return {
        type: "attack",
        attacker: action.attackerInstanceId,
        target: action.targetInstanceId,
      };
    case "block":
      return { type: "block", blocker: action.blockerInstanceId };
    case "counter":
      return {
        type: "counter",
        card: action.cardInstanceId,
        ...(action.targetInstanceId === undefined
          ? {}
          : { target: action.targetInstanceId }),
      };
    case "activate-counter-event":
      return { type: "counter-event", card: action.eventInstanceId };
    case "resolve-trigger":
      if (action.optionId !== "activate" && action.optionId !== "skip") {
        throw new Error(`UNMAPPED_ACTION: resolve-trigger ${action.optionId}`);
      }
      return { type: "trigger", choice: action.optionId };
    case "resolve-effect":
      return {
        type: "choose",
        option: toChoice(action.option, state, action),
      };
    case "pass":
      return { type: "pass" };
  }
}

export function portableLegalActions(state: GameState): Action[] {
  if (state.phase === "finished") return [];
  return getLegalActions(state, state.activePlayer).map((action) =>
    toPortableAction(action, state),
  );
}

// The offered action `action` names. An `order` choice may list the offered
// cards in any order; the engine action comes back restamped with it.
export function findLegalAction(
  action: Action,
  legal: readonly LegalAction[],
  state: GameState,
): LegalAction {
  if (action.type === "choose" && action.option.kind === "order") {
    const wanted = action.option.cards;
    for (const offered of legal) {
      if (
        offered.type !== "resolve-effect" ||
        offered.option.kind !== "order"
      ) {
        continue;
      }
      const ids = offered.option.cards.map((card) => card.instanceId);
      if (ids.length !== wanted.length) continue;
      const order = wanted.map((id) => ids.indexOf(id));
      if (
        order.some((index) => index < 0) ||
        new Set(order).size !== order.length
      ) {
        continue;
      }
      return reorderAction(offered, order, action.option.split);
    }
    throw new Error(`NOT_LEGAL: ${canonicalJson(action)}`);
  }
  const key = canonicalJson(action);
  const matches = legal.filter(
    (offered) => canonicalJson(toPortableAction(offered, state)) === key,
  );
  if (matches.length === 0) throw new Error(`NOT_LEGAL: ${key}`);
  if (matches.length > 1) throw new Error(`AMBIGUOUS_ACTION: ${key}`);
  return matches[0]!;
}

// Rewrites every instance id an action names.
export function mapActionIds(
  action: Action,
  map: (id: string) => string,
): Action {
  switch (action.type) {
    case "play":
    case "activate":
    case "counter-event":
      return { ...action, card: map(action.card) };
    case "attach-don":
      return { ...action, target: map(action.target) };
    case "attack":
      return {
        ...action,
        attacker: map(action.attacker),
        target: map(action.target),
      };
    case "block":
      return { ...action, blocker: map(action.blocker) };
    case "counter":
      return {
        ...action,
        card: map(action.card),
        ...(action.target === undefined ? {} : { target: map(action.target) }),
      };
    case "choose": {
      const option = action.option;
      switch (option.kind) {
        case "card":
          return {
            ...action,
            option: {
              ...option,
              card: map(option.card),
              ...(option.via === undefined ? {} : { via: map(option.via) }),
            },
          };
        case "mode":
          return option.card === undefined
            ? action
            : { ...action, option: { ...option, card: map(option.card) } };
        case "don-return":
          return option.card === undefined
            ? action
            : { ...action, option: { ...option, card: map(option.card) } };
        case "order":
          return {
            ...action,
            option: { ...option, cards: option.cards.map(map) },
          };
        default:
          return action;
      }
    }
    default:
      return action;
  }
}

interface PendingWindow {
  from: SettledPosition;
  actions: RecordedAction[];
  shuffles: Shuffles;
  // Randomness other than a logged shuffle, whose outcome nothing records.
  unrecorded: boolean;
}

// Follows a game so that a state mid-effect, which `exportPosition` refuses,
// exports as the last settled position and the actions since. Record every
// action taken; a pending state exports only if it is the one the last
// recorded action led to. Shuffles in between are written down when the game
// logs them (`recordedShuffles`); other randomness refuses the export.
export class PositionHistory {
  #window: PendingWindow | undefined;
  #last: GameState | undefined;
  readonly #settled = new WeakMap<GameState, PositionExport>();

  #exportSettled(state: GameState): PositionExport {
    let exported = this.#settled.get(state);
    if (!exported) {
      exported = exportPosition(state);
      this.#settled.set(state, exported);
    }
    return exported;
  }

  export(state: GameState): PositionExport {
    const settled = this.#exportSettled(state);
    const window = this.#window;
    if (settled.ok || !window || state !== this.#last) return settled;
    if (window.unrecorded) {
      return { ok: false, reasons: ["pending-unrecorded-randomness"] };
    }
    const shuffled = window.shuffles.p1.length + window.shuffles.p2.length > 0;
    return exportState(state, {
      from: window.from,
      actions: [...window.actions],
      ...(shuffled
        ? {
            shuffles: {
              p1: [...window.shuffles.p1],
              p2: [...window.shuffles.p2],
            },
          }
        : {}),
    });
  }

  // `action`, offered in `before`, led to `after`.
  record(before: GameState, action: LegalAction, after: GameState): void {
    const settled = this.#exportSettled(before);
    if (settled.ok) {
      this.#window = {
        from: settled.position,
        actions: [],
        shuffles: { p1: [], p2: [] },
        unrecorded: false,
      };
    } else if (before !== this.#last) {
      this.#window = undefined;
    }
    this.#last = after;
    const window = this.#window;
    if (!window) return;
    window.actions.push({
      player: before.activePlayer,
      action: toPortableAction(action, before),
    });
    if (after.rngState.value === before.rngState.value) return;
    let logged = false;
    for (const seat of SEATS) {
      const earlier = before.recordedShuffles?.dealt[seat].length ?? 0;
      for (const shuffle of after.recordedShuffles?.dealt[seat].slice(
        earlier,
      ) ?? []) {
        window.shuffles[seat].push([...shuffle]);
        logged = true;
      }
    }
    if (!logged) window.unrecorded = true;
  }
}

export interface RecordableGame {
  p1: ResolvedDeck;
  p2: ResolvedDeck;
  seed: string;
  seedMode?: "seat" | "matchup";
  startingPlayer?: PlayerId | "random";
  timeLimit?: TimeLimit;
  // Engine action ids, as a replay fixture or trace stores them.
  actionIds: readonly string[];
}

export interface GameRecordExport {
  record: GameRecord;
  state: GameState;
  // Steps that drew on randomness other than a shuffle (a card picked at
  // random from a hand). The format does not record those outcomes yet, so
  // only this engine, replaying from the seed, reproduces them.
  unrecordedRandomness: number[];
}

function dealtCount(state: GameState): number {
  const dealt = state.recordedShuffles?.dealt;
  return dealt ? dealt.p1.length + dealt.p2.length : 0;
}

// Plays the game again with shuffle logging on and writes it down in the
// format's vocabulary.
export function exportGameRecord(game: RecordableGame): GameRecordExport {
  let state = createGame({
    gameId: "record",
    p1: game.p1,
    p2: game.p2,
    seed: game.seed,
    ...(game.seedMode ? { seedMode: game.seedMode } : {}),
    ...(game.startingPlayer ? { startingPlayer: game.startingPlayer } : {}),
    ...(game.timeLimit ? { timeLimit: game.timeLimit } : {}),
    recordedShuffles: { p1: [], p2: [] },
  });
  const firstPlayer = state.turnPlayerId;
  const actions: GameRecord["actions"] = [];
  const unrecordedRandomness: number[] = [];
  game.actionIds.forEach((actionId, index) => {
    const decider = state.activePlayer;
    const legal = getLegalActions(state, decider);
    const offered = findOfferedAction(legal, actionId);
    if (!offered)
      throw new Error(`REPLAY_ILLEGAL_ACTION: ${actionId} at step ${index}`);
    const action = toPortableAction(offered, state);
    const back = findLegalAction(action, legal, state);
    if (back.actionId !== offered.actionId) {
      throw new Error(
        `ACTION_NOT_ROUND_TRIPPED: ${actionId} became ${back.actionId}`,
      );
    }
    const rngBefore = state.rngState.value;
    const dealtBefore = dealtCount(state);
    state = applyAction(state, toGameAction(offered, state.revision)).state;
    if (
      state.rngState.value !== rngBefore &&
      dealtCount(state) === dealtBefore
    ) {
      unrecordedRandomness.push(index);
    }
    actions.push({ player: decider, action });
  });
  const dealt = state.recordedShuffles!.dealt;
  const record: GameRecord = {
    format: "optcg-game",
    version: STATE_FORMAT_VERSION,
    players: {
      p1: { leader: game.p1.leader, deck: [...game.p1.cards] },
      p2: { leader: game.p2.leader, deck: [...game.p2.cards] },
    },
    firstPlayer,
    ...(game.timeLimit ? { timeLimit: { turns: game.timeLimit.turns } } : {}),
    shuffles: {
      p1: dealt.p1.map((s) => [...s]),
      p2: dealt.p2.map((s) => [...s]),
    },
    actions,
    ...(state.phase === "finished" && state.resultReason
      ? { result: { winner: state.winner, reason: state.resultReason } }
      : {}),
    extensions: {
      [ENGINE_NAMESPACE]: {
        rulesVersion: state.rulesVersion,
        seed: game.seed,
        ...(game.seedMode ? { seedMode: game.seedMode } : {}),
        ...(game.p1.seedKey ? { p1SeedKey: game.p1.seedKey } : {}),
        ...(game.p2.seedKey ? { p2SeedKey: game.p2.seedKey } : {}),
      },
    },
  };
  return { record: parseGameRecord(record), state, unrecordedRandomness };
}

interface EngineRecordExtension {
  seed?: string;
  seedMode?: "seat" | "matchup";
  p1SeedKey?: string;
  p2SeedKey?: string;
}

export interface GameRecordReplay {
  state: GameState;
  // Record id -> engine id for every card whose id differs between the two.
  // Identical copies are interchangeable, so a shuffle replayed by card number
  // can land them under each other's ids.
  aliases: ReadonlyMap<string, string>;
}

// A recorded order the engine cannot deal aborts it outright, so a mulligan's
// shuffle is checked first: it must name exactly the hand and deck.
function checkMulliganShuffle(
  state: GameState,
  record: GameRecord,
  slot: number,
  aliases: ReadonlyMap<string, string>,
): void {
  const seat = state.activePlayer;
  const recorded = record.shuffles[seat][slot];
  if (!recorded) return;
  const player = state.players[seat];
  const holding = new Set(
    [...player.hand, ...player.deck].map((card) => card.instanceId),
  );
  const named = recorded.map((id) => aliases.get(id) ?? id);
  if (named.length !== holding.size || named.some((id) => !holding.has(id))) {
    throw new Error(
      `SHUFFLE_MISMATCH: ${seat}'s shuffle ${slot} is not their hand and deck`,
    );
  }
}

export function replayGameRecord(
  input: unknown,
  onStep?: (state: GameState, index: number) => void,
): GameRecordReplay {
  const record = parseGameRecord(input);
  const extension = (record.extensions?.[ENGINE_NAMESPACE] ??
    {}) as EngineRecordExtension;
  const cardOf = (seat: PlayerId, id: string) =>
    record.players[seat].deck[Number(id.slice(`${seat}-card-`.length)) - 1]!;
  const deck = (seat: PlayerId, seedKey: string | undefined): ResolvedDeck => ({
    leader: record.players[seat].leader,
    cards: record.players[seat].deck,
    ...(seedKey ? { seedKey } : {}),
  });
  let state = createGame({
    gameId: "replay",
    p1: deck("p1", extension.p1SeedKey),
    p2: deck("p2", extension.p2SeedKey),
    seed: extension.seed ?? "optcg-game",
    ...(extension.seedMode ? { seedMode: extension.seedMode } : {}),
    startingPlayer: record.firstPlayer,
    ...(record.timeLimit ? { timeLimit: record.timeLimit } : {}),
    recordedShuffles: {
      p1: record.shuffles.p1.map((s) => s.map((id) => cardOf("p1", id))),
      p2: record.shuffles.p2.map((s) => s.map((id) => cardOf("p2", id))),
    },
  });
  const aliases = new Map<string, string>();
  const reconciled = { p1: 0, p2: 0 };
  const reconcile = () => {
    for (const seat of SEATS) {
      const dealt = state.recordedShuffles!.dealt[seat];
      if (dealt.length > record.shuffles[seat].length) {
        throw new Error(
          `SHUFFLE_NOT_RECORDED: ${seat} shuffle ${dealt.length}`,
        );
      }
      for (; reconciled[seat] < dealt.length; reconciled[seat]++) {
        const engineIds = dealt[reconciled[seat]]!;
        record.shuffles[seat][reconciled[seat]]!.forEach((id, i) => {
          if (engineIds[i] === id) aliases.delete(id);
          else aliases.set(id, engineIds[i]!);
        });
      }
    }
  };
  reconcile();
  record.actions.forEach((step, index) => {
    if (step.player !== state.activePlayer) {
      throw new Error(
        `WRONG_PLAYER: step ${index} is ${step.player}'s, ${state.activePlayer} decides`,
      );
    }
    const action = mapActionIds(step.action, (id) => aliases.get(id) ?? id);
    const legal = getLegalActions(state, state.activePlayer);
    const offered = findLegalAction(action, legal, state);
    if (action.type === "mulligan" && action.decision === "mulligan") {
      checkMulliganShuffle(state, record, reconciled[step.player], aliases);
    }
    state = applyAction(state, toGameAction(offered, state.revision)).state;
    reconcile();
    onStep?.(state, index);
  });
  for (const seat of SEATS) {
    if (reconciled[seat] !== record.shuffles[seat].length) {
      throw new Error(
        `SHUFFLE_UNUSED: ${seat} recorded ${record.shuffles[seat].length}, dealt ${reconciled[seat]}`,
      );
    }
  }
  if (record.result) {
    const finished =
      state.phase === "finished" &&
      state.winner === record.result.winner &&
      state.resultReason === record.result.reason;
    if (!finished) throw new Error("RESULT_MISMATCH");
  }
  return { state, aliases };
}

export interface ConformanceResult {
  legalActions?: ActionSetDiff;
  // The position this engine reached after `after.action`, when it differs.
  after?: { expected: Position; actual: Position | { reasons: string[] } };
}

export function conforms(result: ConformanceResult): boolean {
  return (
    (result.legalActions === undefined ||
      (result.legalActions.missing.length === 0 &&
        result.legalActions.unexpected.length === 0)) &&
    result.after === undefined
  );
}

// Runs one conformance case against this engine.
export function checkConformanceCase(input: unknown): ConformanceResult {
  const testCase = parseConformanceCase(input);
  const { state, history } = resumePosition(testCase.position, {
    exactDonCount: false,
  });
  const result: ConformanceResult = {};
  if (testCase.legalActions) {
    result.legalActions = diffActionSets(
      testCase.legalActions,
      portableLegalActions(state),
    );
  }
  if (testCase.after) {
    const legal = getLegalActions(state, state.activePlayer);
    const offered = findLegalAction(testCase.after.action, legal, state);
    const next = applyAction(
      state,
      toGameAction(offered, state.revision),
    ).state;
    history.record(state, offered, next);
    const exported = history.export(next);
    if (!exported.ok) {
      result.after = {
        expected: testCase.after.position,
        actual: { reasons: exported.reasons },
      };
    } else if (!samePosition(exported.position, testCase.after.position)) {
      result.after = {
        expected: testCase.after.position,
        actual: exported.position,
      };
    }
  }
  return result;
}

// A conformance case pinning down what this engine does in `state`: its legal
// actions and, given `action`, the position that follows. A state mid-effect
// needs the `history` that led to it.
export function createConformanceCase(
  id: string,
  state: GameState,
  options: {
    description?: string;
    action?: Action;
    history?: PositionHistory;
  } = {},
): ConformanceCase {
  const exported = (options.history ?? new PositionHistory()).export(state);
  if (!exported.ok) {
    throw new Error(
      `POSITION_NOT_REPRESENTABLE: ${exported.reasons.join(", ")}`,
    );
  }
  let after: ConformanceCase["after"];
  if (options.action) {
    // Played from the position itself, so the caller's history is untouched.
    const resumed = resumePosition(exported.position, { exactDonCount: false });
    const from = resumed.state;
    const legal = getLegalActions(from, from.activePlayer);
    const offered = findLegalAction(options.action, legal, from);
    const next = applyAction(from, toGameAction(offered, from.revision)).state;
    resumed.history.record(from, offered, next);
    const nextPosition = resumed.history.export(next);
    if (!nextPosition.ok) {
      throw new Error(
        `POSITION_NOT_REPRESENTABLE: ${nextPosition.reasons.join(", ")}`,
      );
    }
    after = { action: options.action, position: nextPosition.position };
  }
  return parseConformanceCase({
    format: "optcg-case",
    version: STATE_FORMAT_VERSION,
    id,
    ...(options.description ? { description: options.description } : {}),
    position: exported.position,
    legalActions: portableLegalActions(state),
    ...(after ? { after } : {}),
    extensions: { [ENGINE_NAMESPACE]: { rulesVersion: state.rulesVersion } },
  });
}
