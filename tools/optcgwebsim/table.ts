/**
 * optcgwebsim's state as a `TableSnapshot`, and a `SimMove` as optcgwebsim's
 * wire action.
 *
 * Every card already carries a stable numeric `uid`, encoded as `String(uid)`
 * in `SimCard.id` and parsed back with `Number(id)` on the way out.
 */
import { cards as cardDb } from "@one-piece-sim/cards";
import type { PlayerId } from "@one-piece-sim/protocol";
import { engineCardNumber } from "../table-bridge/position.js";
import {
  SNAPSHOT_VERSION,
  type SimBattle,
  type SimCard,
  type SimFieldCard,
  type SimKeyword,
  type SimModifier,
  type SimMove,
  type SimSide,
  type SimStep,
  type TableLegalOffers,
  type TableSnapshot,
} from "../table-bridge/snapshot.js";
import {
  openDecision,
  type TurnHistory,
  type WebSimAction,
  type WebSimCardView,
  type WebSimDeck,
  type WebSimDecision,
  type WebSimMods,
  type WebSimPrompt,
  type WebSimSeat,
  type WebSimStateMessage,
  type WebSimView,
} from "./protocol.js";

/** Match-level metadata known once before the first state. */
export interface WebSimMatch {
  seat: WebSimSeat;
  deckLists?: Partial<Record<WebSimSeat, string[]>>;
}

export function playerId(seat: WebSimSeat): PlayerId {
  return seat === 0 ? "p1" : "p2";
}

function otherSeat(seat: WebSimSeat): WebSimSeat {
  return seat === 0 ? 1 : 0;
}

function safeCardDef(cardId: string | null | undefined) {
  if (!cardId) return undefined;
  try {
    return cardDb.get(engineCardNumber(cardId));
  } catch {
    return undefined;
  }
}

export function cardCostLookup(
  cardId: string,
): { isEvent: boolean; cost: number } | undefined {
  const def = safeCardDef(cardId);
  if (!def) return undefined;
  return {
    isEvent: def.category.toUpperCase() === "EVENT",
    cost: def.cost ?? 0,
  };
}

function sumMods(mods: WebSimMods): number {
  return (
    mods.powerTurn +
    mods.powerBattle +
    mods.powerToOwnersStart +
    mods.powerToOwnersEnd +
    mods.powerToOppEnd +
    mods.basePower +
    mods.basePowerToStart +
    mods.basePowerToOppEnd
  );
}

function findCard(
  view: WebSimView,
  uid: number,
): { card: WebSimCardView; owner: WebSimSeat } | undefined {
  for (const owner of [0, 1] as const) {
    const p = view.players[owner];
    if (p.leader.uid === uid) return { card: p.leader, owner };
    const char = p.characters.find((c) => c.uid === uid);
    if (char) return { card: char, owner };
    if (p.stage?.uid === uid) return { card: p.stage, owner };
    const hand = p.hand.find((c) => c.uid === uid);
    if (hand) return { card: hand, owner };
    const trash = p.trash.find((c) => c.uid === uid);
    if (trash) return { card: trash, owner };
    const life = p.life.find((c) => c.uid === uid);
    if (life) return { card: life, owner };
    if (p.deckTop?.uid === uid) return { card: p.deckTop, owner };
  }
  if (view.view) {
    const found = view.view.cards.find((c) => c.uid === uid);
    if (found) return { card: found, owner: view.view.owner };
  }
  return undefined;
}

function visible(card: WebSimCardView): SimCard | undefined {
  if (!card.cardId) return undefined;
  return { id: String(card.uid), cardNumber: card.cardId };
}

function revealedCards(view: WebSimView): SimCard[] {
  if (!view.view || view.view.cards.length === 0) return [];
  const out: SimCard[] = [];
  for (const card of view.view.cards) {
    const sim = visible(card);
    if (!sim) return [];
    out.push(sim);
  }
  return out;
}

function mapPowerModifiers(
  mods: WebSimMods,
  turn: number,
  isOwnerTurn: boolean,
): SimModifier[] {
  const ownerEndTurn = isOwnerTurn ? turn : turn + 1;
  const oppEndTurn = isOwnerTurn ? turn + 1 : turn;
  const out: SimModifier[] = [];
  if (mods.powerTurn !== 0) {
    out.push({ amount: mods.powerTurn, expiresAtTurn: turn });
  }
  if (mods.powerBattle !== 0) {
    out.push({
      amount: mods.powerBattle,
      expiresAtTurn: turn,
      battleScoped: true,
    });
  }
  if (mods.powerToOwnersEnd !== 0) {
    out.push({ amount: mods.powerToOwnersEnd, expiresAtTurn: ownerEndTurn });
  }
  if (mods.powerToOppEnd !== 0) {
    out.push({ amount: mods.powerToOppEnd, expiresAtTurn: oppEndTurn });
  }
  if (mods.powerToOwnersStart !== 0) {
    out.push({ amount: mods.powerToOwnersStart, expiresAtTurn: oppEndTurn });
  }
  return out;
}

function mapBasePowerOverrides(
  cardId: string,
  mods: WebSimMods,
  turn: number,
  isOwnerTurn: boolean,
): { value: number; expiresAtTurn: number }[] {
  const oppEndTurn = isOwnerTurn ? turn + 1 : turn;
  const printedPower = safeCardDef(cardId)?.power ?? 0;
  const out: { value: number; expiresAtTurn: number }[] = [];
  // optcgwebsim stores basePower* modifiers as deltas (target - printedPower),
  // whereas TableSnapshot.basePowerOverrides expects absolute values.
  if (mods.basePower !== 0) {
    out.push({ value: printedPower + mods.basePower, expiresAtTurn: turn });
  }
  if (mods.basePowerToStart !== 0) {
    out.push({
      value: printedPower + mods.basePowerToStart,
      expiresAtTurn: oppEndTurn,
    });
  }
  if (mods.basePowerToOppEnd !== 0) {
    out.push({
      value: printedPower + mods.basePowerToOppEnd,
      expiresAtTurn: oppEndTurn,
    });
  }
  return out;
}

function mapCostModifiers(
  mods: WebSimMods,
  turn: number,
  isOwnerTurn: boolean,
): SimModifier[] {
  const oppEndTurn = isOwnerTurn ? turn + 1 : turn;
  const out: SimModifier[] = [];
  if (mods.cost !== 0) {
    out.push({ amount: mods.cost, expiresAtTurn: turn });
  }
  if (mods.costToOppEnd !== 0) {
    out.push({ amount: mods.costToOppEnd, expiresAtTurn: oppEndTurn });
  }
  return out;
}

function mapFieldCard(
  state: WebSimStateMessage,
  card: WebSimCardView,
  owner: WebSimSeat,
  legalBlockers: ReadonlySet<number> | undefined,
  activeAttackers: ReadonlySet<number>,
): SimFieldCard {
  if (!card.cardId) {
    throw new Error(`field card ${card.uid} has no cardId`);
  }
  const view = state.view;
  const turn = view.turn.playerTurn;
  const isOwnerTurn = owner === view.turn.player;
  const oppEndTurn = isOwnerTurn ? turn + 1 : turn;

  const powerModifiers = mapPowerModifiers(card.mods, turn, isOwnerTurn);
  const basePowerOverrides = mapBasePowerOverrides(
    card.cardId,
    card.mods,
    turn,
    isOwnerTurn,
  );
  const costModifiers = mapCostModifiers(card.mods, turn, isOwnerTurn);

  // Granted keywords are surfaced via `card.flags`; `card.granted` holds
  // granted abilities (not keyword names).
  const keywords = new Set<SimKeyword>();
  const keywordExpiries: Partial<Record<SimKeyword, number>> = {};
  const flags = card.flags;
  if (flags.rush) keywords.add("Rush");
  if (flags.rushCharacters) keywords.add("Rush: Character");
  if (flags.blocker) keywords.add("Blocker");
  if (flags.blockerToOppEnd) {
    keywords.add("Blocker");
    keywordExpiries.Blocker = oppEndTurn;
  }
  if (flags.doubleAttack) keywords.add("Double Attack");
  if (flags.banish) keywords.add("Banish");
  if (flags.unblockable || flags.fieldUnblockable) keywords.add("Unblockable");

  const isOwnChar = view.players[owner].characters.some(
    (c) => c.uid === card.uid,
  );
  const cannotBlock =
    Boolean(flags.loseBlocker) ||
    (legalBlockers !== undefined &&
      view.prompt?.kind === "block" &&
      view.prompt.player === owner &&
      isOwnChar &&
      !legalBlockers.has(card.uid));
  const attacksActive =
    Boolean(flags.canAttackActive) || activeAttackers.has(card.uid);
  const activatedThisTurn = card.usedActions.some(Boolean);

  return {
    id: String(card.uid),
    cardNumber: card.cardId,
    rested: card.rested,
    don: card.attachedDon,
    ...(typeof card.power === "number" ? { power: card.power } : {}),
    ...(typeof card.cost === "number" ? { cost: card.cost } : {}),
    ...(powerModifiers.length > 0 ? { powerModifiers } : {}),
    ...(basePowerOverrides.length > 0 ? { basePowerOverrides } : {}),
    ...(costModifiers.length > 0 ? { costModifiers } : {}),
    ...(keywords.size > 0 ? { keywords: [...keywords] } : {}),
    ...(Object.keys(keywordExpiries).length > 0 ? { keywordExpiries } : {}),
    ...(card.summonSick ? { playedThisTurn: true } : {}),
    ...(activatedThisTurn ? { activatedThisTurn: true } : {}),
    ...(flags.cantAttack ? { cannotAttack: true } : {}),
    ...(flags.cantRest ? { cannotRestUntilTurn: turn } : {}),
    ...(card.skipNextActive ? { cannotRefresh: true } : {}),
    ...(cannotBlock ? { cannotBlock: true } : {}),
    ...(attacksActive ? { attacksActive: true } : {}),
    ...(card.silenced ? { effectsNegated: true } : {}),
  };
}

function buildBattle(view: WebSimView): SimBattle | undefined {
  const battle = view.battle;
  if (!battle) return undefined;
  const attackerEntry = findCard(view, battle.attacker);
  let attackPower = 0;
  if (attackerEntry) {
    const a = attackerEntry.card;
    if (typeof a.power === "number") {
      attackPower = a.power;
    } else {
      const printed = safeCardDef(a.cardId)?.power ?? 0;
      attackPower = printed + sumMods(a.mods) + a.attachedDon * 1000;
    }
  }
  return {
    attacker: String(battle.attacker),
    target: String(battle.defender),
    attackPower,
    counterPower: battle.counterPower,
  };
}

function buildLegalOffers(
  state: WebSimStateMessage,
  decision: WebSimDecision,
): TableLegalOffers | undefined {
  const legal = state.legal;
  if (!Array.isArray(legal)) return undefined;

  if (decision.kind === "main") {
    const playableHand: string[] = [];
    const attacks: Record<string, string[]> = {};
    const activations: Record<string, { index: number }[]> = {};
    for (const action of legal) {
      if (action.type === "playCard") {
        const id = String(action.uid);
        if (!playableHand.includes(id)) playableHand.push(id);
      } else if (action.type === "declareAttack") {
        const attacker = String(action.attacker);
        const target = String(action.target);
        const list = attacks[attacker] ?? [];
        if (!list.includes(target)) list.push(target);
        attacks[attacker] = list;
      } else if (action.type === "activateMain") {
        const id = String(action.uid);
        const list = activations[id] ?? [];
        if (!list.some((slot) => slot.index === action.actionIdx)) {
          list.push({ index: action.actionIdx });
        }
        activations[id] = list;
      }
    }
    return { playableHand, attacks, activations };
  }

  if (decision.prompt.kind === "block") {
    const blockers = legal.flatMap((action) =>
      action.type === "block" && action.blocker !== null
        ? [String(action.blocker)]
        : [],
    );
    return { blockers };
  }

  if (decision.prompt.kind === "counter") {
    const counters = legal.flatMap((action) =>
      action.type === "playCounter" ? [String(action.uid)] : [],
    );
    return { counters };
  }

  return undefined;
}

function buildSide(
  state: WebSimStateMessage,
  match: WebSimMatch,
  seat: WebSimSeat,
  excludedHandUid: number | undefined,
  history: TurnHistory | undefined,
  legalBlockers: ReadonlySet<number> | undefined,
  activeAttackers: ReadonlySet<number>,
): SimSide {
  const view = state.view;
  const player = view.players[seat];
  const deckList = match.deckLists?.[seat];
  const rawHand =
    excludedHandUid === undefined
      ? player.hand
      : player.hand.filter((card) => card.uid !== excludedHandUid);
  const namedHand: SimCard[] = [];
  let allNamed = true;
  for (const card of rawHand) {
    const sim = visible(card);
    if (!sim) {
      allNamed = false;
      break;
    }
    namedHand.push(sim);
  }
  const handCount = Math.max(
    0,
    excludedHandUid === undefined
      ? player.handCount
      : player.handCount - (player.hand.length - rawHand.length),
  );
  const hand: SimCard[] | number =
    allNamed && namedHand.length === handCount ? namedHand : handCount;

  const stage =
    player.stage && player.stage.cardId
      ? {
          id: String(player.stage.uid),
          cardNumber: player.stage.cardId,
          rested: player.stage.rested,
          ...(player.stage.usedActions.some(Boolean)
            ? { activatedThisTurn: true }
            : {}),
        }
      : null;

  const trash: SimCard[] = player.trash.flatMap((card) => {
    const sim = visible(card);
    return sim ? [sim] : [];
  });

  // optcgwebsim stores `life` bottom-first (top = `life.length - 1`), while
  // TableSnapshot.faceUpLife is 0-based from the top of Life.
  const faceUpLife = player.life.flatMap((card, i) => {
    if (!card.faceUp || !card.cardId) return [];
    return [
      {
        index: player.life.length - 1 - i,
        card: { id: String(card.uid), cardNumber: card.cardId },
      },
    ];
  });

  const knownDeckTop = player.deckTop ? visible(player.deckTop) : undefined;
  const activeDon = player.don.filter((d) => !d.rested).length;
  const restedDon = player.don.length - activeDon;
  const sideHistory =
    history && history.turn === view.turn.playerTurn
      ? history.sides[seat]
      : undefined;

  return {
    ...(deckList ? { deckList } : {}),
    leader: mapFieldCard(
      state,
      player.leader,
      seat,
      legalBlockers,
      activeAttackers,
    ),
    hand,
    characters: player.characters.map((card) =>
      mapFieldCard(state, card, seat, legalBlockers, activeAttackers),
    ),
    stage,
    trash,
    life: player.life.length,
    ...(faceUpLife.length > 0 ? { faceUpLife } : {}),
    ...(knownDeckTop ? { knownDeckTop } : {}),
    deckCount: player.deckCount,
    don: { active: activeDon, rested: restedDon },
    ...(player.leader.flags.noOnPlayToTurnEnd ? { onPlayNegated: true } : {}),
    ...(sideHistory?.handTrashedThisTurn ? { handTrashedThisTurn: true } : {}),
    ...(sideHistory?.characterKoedThisTurn
      ? { characterKoedThisTurn: true }
      : {}),
    ...(sideHistory && sideHistory.maxEventCostThisTurn > 0
      ? { maxEventCostThisTurn: sideHistory.maxEventCostThisTurn }
      : {}),
  };
}

const CHOICE_LABELS: Readonly<Record<string, string>> = {
  "Choice.0RestedDon": "Don't add DON!!",
  "Choice.1RestedDon": "Add 1 rested DON!!",
  "Choice.2RestedDon": "Add 2 rested DON!!",
  "Choice.3RestedDon": "Add 3 rested DON!!",
  "Choice.5RestedDon": "Add all 5 as rested DON!!",
  "Choice.0ActiveDon": "Don't add DON!!",
  "Choice.1ActiveDon": "Add 1 active DON!!",
  "Choice.2ActiveDon": "Add 2 active DON!!",
  "Choice.MaxDon": "Add 2 active DON!!",
  "Choice.Gain0Life": "Don't add Life",
  "Choice.Gain1Life": "Add 1 Life card",
  "Choice.Gain2Life": "Add 2 Life cards",
  "Choice.Trash0Life": "Don't trash Life",
  "Choice.Trash1Life": "Trash 1 Life card",
  "Choice.TakeNoLife": "Don't take Life",
  "Choice.OppTake0Life": "Skip",
  "Choice.OppTake1Life": "Opponent takes 1 Life card",
  "Choice.Nothing": "Neither",
  "Choice.Cancel": "Skip",
  "Choice.NoMill": "Don't mill",
  "Choice.Mill0": "Don't mill",
  "Choice.Mill": "Mill",
  "Choice.Mill2": "Mill 2 cards",
  "Choice.Draw1Card": "Draw 1 card",
  "Choice.Draw2Cards": "Draw 2 cards",
  "Choice.Draw2": "Draw 2 cards",
  "Choice.RejectDamage": "Deal 1 damage",
  "Choice.ForcedTrashLife": "Trash 1 Life card",
  "Choice.ForcedGrantLife": "Opponent adds 1 Life card",
};

const SKIP_LABEL_KEYS = new Set([
  "Choice.Nothing",
  "Choice.Cancel",
  "Choice.NoMill",
  "Choice.Mill0",
  "Choice.TakeNoLife",
  "Choice.Gain0Life",
  "Choice.Trash0Life",
  "Choice.OppTake0Life",
  "Choice.0RestedDon",
  "Choice.0ActiveDon",
]);

function translateChoiceLabel(label: string): string {
  return CHOICE_LABELS[label] ?? label;
}

function skipOptionIndex(labels: readonly string[]): number {
  if (labels.length < 2) return -1;
  const first = labels[0];
  if (!first) return -1;
  if (SKIP_LABEL_KEYS.has(first)) return 0;
  const translated = translateChoiceLabel(first);
  if (/^(?:skip|cancel|neither|don't\b|do not\b)/i.test(translated)) {
    return 0;
  }
  return -1;
}

function optionDirection(label: string): "top" | "bottom" | undefined {
  const cleaned = label.trim().toLowerCase();
  if (/(?:to)?bottom(?:life)?$/.test(cleaned)) return "bottom";
  if (/(?:to)?top(?:life)?$/.test(cleaned)) return "top";
  return undefined;
}

function isTopBottomOption(labels: readonly string[]): boolean {
  if (labels.length !== 2) return false;
  const [a, b] = labels;
  if (!a || !b) return false;
  const dirA = optionDirection(a);
  const dirB = optionDirection(b);
  return (
    (dirA === "top" && dirB === "bottom") ||
    (dirA === "bottom" && dirB === "top")
  );
}

function buildStep(
  view: WebSimView,
  seat: WebSimSeat,
  decision: WebSimDecision,
): { step: SimStep; excludedHandUid?: number } {
  if (decision.kind === "main") {
    return { step: { kind: "main" } };
  }
  const prompt = decision.prompt;
  const battle = buildBattle(view);
  const active = view.activeEffect;
  const source = active ? String(active.actorUid) : "";
  const sourceCard = active?.actorCardId;
  const revealed = revealedCards(view);

  switch (prompt.kind) {
    case "mulligan":
      return { step: { kind: "mulligan" } };
    case "block":
      if (!battle) throw new Error("block prompt has no active battle");
      return { step: { kind: "block", ...battle } };
    case "counter":
      if (!battle) throw new Error("counter prompt has no active battle");
      return { step: { kind: "counter", ...battle } };
    case "trigger": {
      const lifeCard = view.players[seat].hand.find(
        (c) => c.uid === prompt.lifeUid,
      );
      const card = lifeCard ? visible(lifeCard) : undefined;
      return {
        step: {
          kind: "trigger",
          ...(card ? { card } : {}),
          ...(battle ? { battle } : {}),
        },
        // Exclude the triggered card from hand so importPosition places it
        // solely in `pendingTrigger.card` without creating a duplicate instance.
        ...(card ? { excludedHandUid: prompt.lifeUid } : {}),
      };
    }
    case "swapDeploy": {
      const ownChars = view.players[seat].characters.map((c) => String(c.uid));
      const found = findCard(view, prompt.incoming);
      const playRoomCard = found
        ? visible(found.card)
        : active?.actorUid === prompt.incoming && active.actorCardId
          ? { id: String(prompt.incoming), cardNumber: active.actorCardId }
          : undefined;
      return {
        step: {
          kind: "effect",
          prompt: "play-room",
          source: String(prompt.incoming),
          ...(playRoomCard ? { sourceCard: playRoomCard.cardNumber } : {}),
          candidates: ownChars,
          revealed: [],
          remaining: 1,
          min: 1,
          optional: false,
          ...(playRoomCard ? { playRoomCard } : {}),
        },
      };
    }
    case "selectTargets": {
      const isSearch = Boolean(
        view.view &&
        (view.view.source === "deck" || view.view.cards.length > 0),
      );
      return {
        step: {
          kind: "effect",
          prompt: isSearch ? "search" : "target",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: prompt.candidates.map(String),
          revealed,
          remaining: prompt.max,
          min: prompt.min,
          optional: prompt.cancelable || prompt.min === 0,
          ...(battle ? { battle } : {}),
        },
      };
    }
    case "confirmAction": {
      const modes = [
        { text: "Use", available: true },
        ...(prompt.cancelable ? [{ text: "Cancel", available: true }] : []),
      ];
      return {
        step: {
          kind: "effect",
          prompt: "mode",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: [],
          revealed,
          remaining: 1,
          min: 1,
          optional: prompt.cancelable,
          modes,
          ...(battle ? { battle } : {}),
        },
      };
    }
    case "chooseOption": {
      if (isTopBottomOption(prompt.labels)) {
        return {
          step: {
            kind: "effect",
            prompt: "position",
            source,
            ...(sourceCard ? { sourceCard } : {}),
            candidates: [],
            revealed,
            remaining: 1,
            min: 1,
            optional: false,
            ...(battle ? { battle } : {}),
          },
        };
      }
      const skipIdx = skipOptionIndex(prompt.labels);
      const effectiveLabels =
        skipIdx === 0 ? prompt.labels.slice(1) : prompt.labels;
      return {
        step: {
          kind: "effect",
          prompt: "mode",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: [],
          revealed,
          remaining: 1,
          min: 1,
          optional: skipIdx === 0 || Boolean(prompt.cancelable),
          modes: effectiveLabels.map((text) => ({
            text: translateChoiceLabel(text),
            available: true,
          })),
          ...(battle ? { battle } : {}),
        },
      };
    }
    case "arrangeView":
      return {
        step: {
          kind: "effect",
          prompt: "order",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: prompt.cards.map(String),
          revealed,
          remaining: prompt.cards.length,
          min: prompt.cards.length,
          optional: false,
          ...(battle ? { battle } : {}),
        },
      };
    case "orderPending":
      return {
        step: {
          kind: "effect",
          prompt: "order",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: [],
          revealed,
          remaining: prompt.count,
          min: 1,
          optional: false,
          ...(battle ? { battle } : {}),
        },
      };
    case "guessNumber":
      return {
        step: {
          kind: "effect",
          prompt: "cost-guess",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: [],
          revealed,
          remaining: 1,
          min: 1,
          optional: false,
          ...(battle ? { battle } : {}),
        },
      };
    case "declareName":
      return {
        step: {
          kind: "effect",
          prompt: "mode",
          source,
          ...(sourceCard ? { sourceCard } : {}),
          candidates: [],
          revealed,
          remaining: 1,
          min: 1,
          optional: false,
          ...(battle ? { battle } : {}),
        },
      };
    case "chooseFirst":
    case "drawStep":
    case "donStep":
      throw new Error(
        `mechanical prompt ${prompt.kind} is answered by session, not tableSnapshot`,
      );
  }
}

export function tableSnapshot(
  state: WebSimStateMessage,
  match: WebSimMatch,
  options?: {
    history?: TurnHistory;
    withheld?: readonly string[];
    refused?: boolean;
  },
): TableSnapshot {
  const view = state.view;
  const seat = match.seat;
  const decision = openDecision(view, seat);
  if (!decision) {
    throw new Error("there is no open decision for this seat");
  }

  const { step, excludedHandUid } = buildStep(view, seat, decision);
  const legal = buildLegalOffers(state, decision);
  const legalBlockers =
    decision.kind === "prompt" &&
    decision.prompt.kind === "block" &&
    Array.isArray(state.legal)
      ? new Set(
          state.legal.flatMap((action) =>
            action.type === "block" && action.blocker !== null
              ? [action.blocker]
              : [],
          ),
        )
      : undefined;

  const opp = otherSeat(seat);
  const activeAttackers = new Set<number>();
  if (Array.isArray(state.legal)) {
    const oppActiveChars = new Set(
      view.players[opp].characters.filter((c) => !c.rested).map((c) => c.uid),
    );
    for (const action of state.legal) {
      if (
        action.type === "declareAttack" &&
        oppActiveChars.has(action.target)
      ) {
        activeAttackers.add(action.attacker);
      }
    }
  }

  const sides: Record<PlayerId, SimSide> = {
    p1: buildSide(
      state,
      match,
      0,
      seat === 0 ? excludedHandUid : undefined,
      options?.history,
      seat === 0 ? legalBlockers : undefined,
      seat === 0 ? activeAttackers : new Set(),
    ),
    p2: buildSide(
      state,
      match,
      1,
      seat === 1 ? excludedHandUid : undefined,
      options?.history,
      seat === 1 ? legalBlockers : undefined,
      seat === 1 ? activeAttackers : new Set(),
    ),
  };

  return {
    version: SNAPSHOT_VERSION,
    turn: view.turn.playerTurn,
    turnPlayer: playerId(view.turn.player),
    first: playerId(view.turn.goesFirst),
    seat: playerId(seat),
    step,
    players: sides,
    ...(options?.refused ? { refused: true } : {}),
    ...(options?.withheld && options.withheld.length > 0
      ? { withheld: [...options.withheld] }
      : {}),
    ...(legal ? { legal } : {}),
  };
}

function costOfUid(view: WebSimView, uid: number): number {
  const found = findCard(view, uid);
  if (!found) return 0;
  if (typeof found.card.cost === "number") return found.card.cost;
  return safeCardDef(found.card.cardId)?.cost ?? 0;
}

function resolveTargetUids(
  chosen: readonly string[],
  prompt: Extract<WebSimPrompt, { kind: "selectTargets" }>,
  view: WebSimView,
  decline: boolean,
): number[] {
  if (decline && prompt.min === 0) return [];
  const validSet = new Set(prompt.candidates);
  const picked: number[] = [];
  for (const raw of chosen) {
    const uid = Number(raw);
    if (Number.isInteger(uid) && validSet.has(uid) && !picked.includes(uid)) {
      picked.push(uid);
      if (picked.length >= prompt.max) break;
    }
  }
  if (picked.length < prompt.min) {
    const remaining = prompt.candidates
      .filter((uid) => !picked.includes(uid))
      .sort((a, b) => costOfUid(view, a) - costOfUid(view, b));
    for (const uid of remaining) {
      picked.push(uid);
      if (picked.length >= prompt.min) break;
    }
  }
  return picked.slice(0, prompt.max);
}

function validPermutation(
  chosen: readonly string[],
  cards: readonly number[],
): number[] {
  const allowed = new Set(cards);
  const order: number[] = [];
  for (const raw of chosen) {
    const uid = Number(raw);
    if (Number.isInteger(uid) && allowed.has(uid) && !order.includes(uid)) {
      order.push(uid);
    }
  }
  for (const uid of cards) {
    if (!order.includes(uid)) order.push(uid);
  }
  return order;
}

function resolveTopBottomIndex(
  labels: readonly string[],
  position: "top" | "bottom" | undefined,
): number {
  const wanted: "top" | "bottom" = position === "bottom" ? "bottom" : "top";
  const dirIdx = labels.findIndex((label) => optionDirection(label) === wanted);
  if (dirIdx >= 0) return dirIdx;
  const pattern = wanted === "bottom" ? /bottom/i : /top/i;
  const idx = labels.findIndex((label) => pattern.test(label));
  return idx >= 0 ? idx : 0;
}

function resolveCountOptionIndex(
  labels: readonly string[],
  count: number,
  skipIdx: number,
): number {
  if (count === 0 && skipIdx >= 0) return skipIdx;
  const exact = labels.findIndex((label) =>
    new RegExp(`^Choice\\.${count}(?:[A-Za-z]|$)`).test(label),
  );
  if (exact >= 0) return exact;
  const maxIdx = labels.findIndex((label) => label === "Choice.MaxDon");
  if (count > 0 && maxIdx >= 0) return maxIdx;
  return skipIdx >= 0
    ? Math.min(Math.max(0, count), labels.length - 1)
    : Math.min(Math.max(0, count), Math.max(0, labels.length - 1));
}

function resolveActivateIndex(
  uid: number,
  requested: number | undefined,
  legal: readonly WebSimAction[] | null | undefined,
): number {
  const offered: number[] = [];
  if (legal) {
    for (const action of legal) {
      if (action.type === "activateMain" && action.uid === uid) {
        offered.push(action.actionIdx);
      }
    }
  }
  if (requested !== undefined) {
    if (offered.length === 0 || offered.includes(requested)) return requested;
  }
  return offered[0] ?? 0;
}

/** Translates a `SimMove` into optcgwebsim's wire action, or `undefined` to defer. */
export function webSimAction(
  move: SimMove,
  state: WebSimStateMessage,
  match: WebSimMatch,
  decision: WebSimDecision,
): WebSimAction | undefined {
  if (move.kind === "defer") return undefined;
  const view = state.view;
  const player = match.seat;

  if (decision.kind === "main") {
    switch (move.kind) {
      case "play":
        return { type: "playCard", player, uid: Number(move.card) };
      case "attach-don":
        return {
          type: "attachDon",
          player,
          target: Number(move.target),
          count: 1,
        };
      case "activate": {
        const uid = Number(move.card);
        const inHand = view.players[player].hand.some((c) => c.uid === uid);
        // In optcgwebsim, activating an Event's [Main] from hand is `playCard`.
        if (inHand) return { type: "playCard", player, uid };
        return {
          type: "activateMain",
          player,
          uid,
          actionIdx: resolveActivateIndex(uid, move.abilityIndex, state.legal),
        };
      }
      case "attack":
        return {
          type: "declareAttack",
          player,
          attacker: Number(move.attacker),
          target: Number(move.target),
        };
      case "end-turn":
        return { type: "endTurn", player };
      default:
        return undefined;
    }
  }

  const prompt = decision.prompt;
  switch (prompt.kind) {
    case "mulligan":
      if (move.kind === "keep") {
        return { type: "mulligan", player, redraw: false };
      }
      if (move.kind === "mulligan") {
        return { type: "mulligan", player, redraw: true };
      }
      return undefined;
    case "block":
      if (move.kind === "block") {
        return { type: "block", player, blocker: Number(move.blocker) };
      }
      if (move.kind === "no-block") {
        return { type: "block", player, blocker: null };
      }
      return undefined;
    case "counter":
      if (move.kind === "counter") {
        return { type: "playCounter", player, uid: Number(move.card) };
      }
      if (move.kind === "no-counter") {
        return { type: "resolveAttack", player };
      }
      return undefined;
    case "trigger":
      if (move.kind === "trigger") {
        return { type: "trigger", player, use: move.activate };
      }
      return undefined;
    case "swapDeploy": {
      if (move.kind !== "choose") return undefined;
      const picked = Number(move.cards[0]);
      const valid = view.players[player].characters.map((c) => c.uid);
      if (Number.isInteger(picked) && valid.includes(picked)) {
        return { type: "swapDeploy", player, trashUid: picked };
      }
      return undefined;
    }
    case "selectTargets": {
      if (move.kind !== "choose") return undefined;
      if (move.decline && prompt.cancelable) {
        return { type: "respondEffect", player, response: { kind: "cancel" } };
      }
      const uids = resolveTargetUids(
        move.cards,
        prompt,
        view,
        Boolean(move.decline),
      );
      return {
        type: "respondEffect",
        player,
        response: { kind: "targets", uids },
      };
    }
    case "confirmAction": {
      if (move.kind !== "choose") return undefined;
      if ((move.decline || move.modeIndex === 1) && prompt.cancelable) {
        return { type: "respondEffect", player, response: { kind: "cancel" } };
      }
      return {
        type: "respondEffect",
        player,
        response: { kind: "option", idx: 0 },
      };
    }
    case "chooseOption": {
      if (move.kind !== "choose") return undefined;
      const skipIdx = skipOptionIndex(prompt.labels);
      if (move.decline) {
        if (skipIdx >= 0) {
          return {
            type: "respondEffect",
            player,
            response: { kind: "option", idx: skipIdx },
          };
        }
        if (prompt.cancelable) {
          return {
            type: "respondEffect",
            player,
            response: { kind: "cancel" },
          };
        }
      }
      if (isTopBottomOption(prompt.labels)) {
        return {
          type: "respondEffect",
          player,
          response: {
            kind: "option",
            idx: resolveTopBottomIndex(prompt.labels, move.position),
          },
        };
      }
      const maxIdx = Math.max(0, prompt.labels.length - 1);
      if (move.count !== undefined) {
        return {
          type: "respondEffect",
          player,
          response: {
            kind: "option",
            idx: resolveCountOptionIndex(prompt.labels, move.count, skipIdx),
          },
        };
      }
      if (skipIdx === 0) {
        // When the engine confirms/picks without declining (even without a
        // modeIndex, e.g. Spandam OP18-079 returning `position: "top"`),
        // default to the first non-skip option rather than the leading decline.
        const rawIdx = move.modeIndex !== undefined ? move.modeIndex + 1 : 1;
        const idx = Math.min(Math.max(1, rawIdx), maxIdx);
        return {
          type: "respondEffect",
          player,
          response: { kind: "option", idx },
        };
      }
      const rawIdx = move.modeIndex ?? 0;
      const idx = Math.min(Math.max(0, rawIdx), maxIdx);
      return {
        type: "respondEffect",
        player,
        response: { kind: "option", idx },
      };
    }
    case "arrangeView": {
      if (move.kind !== "choose") return undefined;
      return {
        type: "respondEffect",
        player,
        response: {
          kind: "arrange",
          order: validPermutation(move.cards, prompt.cards),
        },
      };
    }
    case "orderPending": {
      if (move.kind !== "choose") return undefined;
      const maxIdx = Math.max(0, prompt.count - 1);
      const rawIdx = move.modeIndex ?? 0;
      const pendingIdx = Math.min(Math.max(0, rawIdx), maxIdx);
      return {
        type: "respondEffect",
        player,
        response: { kind: "order", pendingIdx },
      };
    }
    case "guessNumber": {
      if (move.kind !== "choose") return undefined;
      return {
        type: "respondEffect",
        player,
        response: { kind: "guess", n: move.guess ?? 4 },
      };
    }
    case "declareName": {
      if (move.kind !== "choose") return undefined;
      return {
        type: "respondEffect",
        player,
        response: { kind: "name", name: "Monkey.D.Luffy" },
      };
    }
    case "chooseFirst":
    case "drawStep":
    case "donStep":
      return undefined;
  }
}

/** Deterministic safe answer when the model defers or is repeatedly refused. */
export function fallbackAction(
  decision: WebSimDecision,
  view: WebSimView,
  player: WebSimSeat,
): WebSimAction {
  if (decision.kind === "main") {
    return { type: "endTurn", player };
  }
  const prompt = decision.prompt;
  switch (prompt.kind) {
    case "chooseFirst":
      return { type: "chooseFirst", player, goFirst: true };
    case "mulligan":
      return { type: "mulligan", player, redraw: false };
    case "drawStep":
      return { type: "drawForTurn", player };
    case "donStep":
      return { type: "donForTurn", player };
    case "swapDeploy": {
      const sorted = [...view.players[player].characters].sort(
        (a, b) => costOfUid(view, a.uid) - costOfUid(view, b.uid),
      );
      const weakest = sorted[0];
      return weakest
        ? { type: "swapDeploy", player, trashUid: weakest.uid }
        : { type: "concede", player };
    }
    case "block":
      return { type: "block", player, blocker: null };
    case "counter":
      return { type: "resolveAttack", player };
    case "trigger":
      return { type: "trigger", player, use: false };
    case "selectTargets": {
      if (prompt.min === 0) {
        return prompt.cancelable
          ? { type: "respondEffect", player, response: { kind: "cancel" } }
          : {
              type: "respondEffect",
              player,
              response: { kind: "targets", uids: [] },
            };
      }
      const uids = [...prompt.candidates]
        .sort((a, b) => costOfUid(view, a) - costOfUid(view, b))
        .slice(0, prompt.min);
      return {
        type: "respondEffect",
        player,
        response: { kind: "targets", uids },
      };
    }
    case "confirmAction":
      return {
        type: "respondEffect",
        player,
        response: prompt.cancelable
          ? { kind: "cancel" }
          : { kind: "option", idx: 0 },
      };
    case "chooseOption":
      return {
        type: "respondEffect",
        player,
        response: prompt.cancelable
          ? { kind: "cancel" }
          : { kind: "option", idx: 0 },
      };
    case "arrangeView":
      return {
        type: "respondEffect",
        player,
        response: { kind: "arrange", order: [...prompt.cards] },
      };
    case "orderPending":
      return {
        type: "respondEffect",
        player,
        response: { kind: "order", pendingIdx: 0 },
      };
    case "guessNumber":
      return {
        type: "respondEffect",
        player,
        response: { kind: "guess", n: 4 },
      };
    case "declareName":
      return {
        type: "respondEffect",
        player,
        response: { kind: "name", name: "Monkey.D.Luffy" },
      };
  }
}

/** Parses `"1 OP17-039\n4 OP17-040..."` deck text into a `WebSimDeck`. */
export function parseDeckText(text: string): WebSimDeck {
  const leaderCandidates: string[] = [];
  const main: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(\d+)\s*[xX]?\s+([A-Za-z0-9]+-\d+)/.exec(line);
    if (!match) continue;
    const count = Number(match[1]);
    const code = match[2]!.toUpperCase();
    const def = safeCardDef(code);
    if (def?.category.toUpperCase() === "LEADER") {
      for (let i = 0; i < count; i++) leaderCandidates.push(code);
    } else {
      for (let i = 0; i < count; i++) main.push(code);
    }
  }
  const leader = leaderCandidates[0];
  if (!leader) {
    throw new Error("deck list has no Leader card");
  }
  return { leader, cards: main };
}
