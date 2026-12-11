/**
 * OPlayTCG's state as a `TableSnapshot`, and a `SimMove` as OPlayTCG's intent.
 *
 * The two halves of the adapter between OPlayTCG and the table bridge
 * (`tools/table-bridge/`): everything that knows OPlayTCG's field names is
 * here, and everything that knows this engine is the bridge's. OPlayTCG
 * already names every card by a stable instance id (`p0-c12`), so its ids are
 * the snapshot's ids unchanged and a move needs no id table of its own.
 */
import type { PlayerId } from "@one-piece-sim/protocol";
import type {
  SimCard,
  SimFieldCard,
  SimMove,
  SimSide,
  SimStep,
  TableSnapshot,
} from "../table-bridge/snapshot.js";
import { SNAPSHOT_VERSION } from "../table-bridge/snapshot.js";
import {
  openDecision,
  type OplayCard,
  type OplayDecision,
  type OplayIntent,
  type OplaySeat,
  type OplayState,
  type OplayTicket,
  type OplayView,
  type PendingKind,
} from "./protocol.js";

/** What one match tells the adapter once, before its first state. */
export interface OplayMatch {
  /** The seat this client plays. */
  seat: OplaySeat;
  ticket: OplayTicket;
  /** Every card in the match by printed number, from `welcome`. */
  cards: ReadonlyMap<string, OplayCard>;
}

export function playerId(seat: OplaySeat): PlayerId {
  return seat === 0 ? "p1" : "p2";
}

function visible(view: OplayView, id: string): SimCard | undefined {
  const code = view.instances[id]?.code;
  if (!code || code === "hidden") return undefined;
  return { id, cardNumber: code };
}

function field(state: OplayState, id: string): SimFieldCard {
  const view = state.view;
  const instance = view.instances[id];
  if (!instance) throw new Error(`the state has no instance ${id}`);
  const power = state.offers?.facts?.[id]?.p;
  return {
    id,
    cardNumber: instance.code,
    rested: instance.orientation === "rested",
    don: instance.attachedDon.length,
    ...(power === undefined ? {} : { power }),
    ...(instance.enteredTurn === view.turnNumber
      ? { playedThisTurn: true }
      : {}),
    ...(activatedThisTurn(view, id) ? { activatedThisTurn: true } : {}),
    ...(state.offers?.facts?.[id]?.atkVeto ? { cannotAttack: true } : {}),
  };
}

/**
 * Whether one of the card's abilities is spent this turn: the server keeps
 * them as `<instance>#<ability index>`, and adds an [Activate: Main] once it
 * is used.
 */
function activatedThisTurn(view: OplayView, id: string): boolean {
  const used = view.activatedThisTurn;
  return (
    Array.isArray(used) &&
    used.some(
      (entry) => typeof entry === "string" && entry.startsWith(`${id}#`),
    )
  );
}

function side(state: OplayState, match: OplayMatch, seat: OplaySeat): SimSide {
  const view = state.view;
  const player = view.players[String(seat) as "0" | "1"];
  const ticket = seat === match.seat ? match.ticket.human : match.ticket.cpu;
  const known = (ids: readonly string[]): SimCard[] =>
    ids.flatMap((id) => {
      const card = visible(view, id);
      return card ? [card] : [];
    });
  const hand = known(player.hand);
  const stage = player.stage ? visible(view, player.stage) : undefined;
  const don = player.costArea.map((id) => view.instances[id]);
  return {
    deckList: ticket.deck,
    leader: field(state, player.leaderInstanceId),
    // The seat's own hand is all named; the other seat's is a count, because
    // that is all a player at the table knows of it.
    hand: hand.length === player.hand.length ? hand : player.hand.length,
    characters: player.characters.map((id) => field(state, id)),
    stage:
      stage && player.stage
        ? {
            ...stage,
            rested: view.instances[player.stage]?.orientation === "rested",
            ...(activatedThisTurn(view, player.stage)
              ? { activatedThisTurn: true }
              : {}),
          }
        : null,
    trash: known(player.trash),
    life: player.life.length,
    deckCount: player.deck.length,
    don: {
      active: don.filter((card) => card?.orientation !== "rested").length,
      rested: don.filter((card) => card?.orientation === "rested").length,
    },
  };
}

type Facts = NonNullable<NonNullable<OplayState["offers"]>["facts"]>;

/** How many cards a pending must be answered with: its `amount`, else its `min`. */
function requiredCount(value: Record<string, unknown>): number {
  if (typeof value.amount === "number") return value.amount;
  if (typeof value.min === "number") return value.min;
  if (typeof value.trashFromHand === "number") return value.trashFromHand;
  return 0;
}

/** The fields a pending names its choices in, as OPlayTCG's server sends them. */
const CANDIDATE_FIELDS = [
  "candidateInstanceIds",
  "legalTargets",
  "handOptions",
] as const;

/**
 * The instance ids a pending decision offers. Most pendings list them under
 * one of `CANDIDATE_FIELDS`; making room for a Character an effect plays is
 * a choice among the seat's own Characters and an activation cost one among
 * its hand, which those pendings do not list; any other is read by shape -- every list of ids it carries that names cards
 * on the table, bar the ones already chosen -- and a pending misread that way
 * is answered by the bridge's guess (`decide.ts`) or refused and declined,
 * rather than stopping the game.
 */
export function pendingCandidates(
  view: OplayView,
  pending: Record<string, unknown>,
  kind?: PendingKind,
): string[] {
  const onTable = (value: unknown): string[] =>
    (Array.isArray(value) ? value : [value]).filter(
      (entry): entry is string =>
        typeof entry === "string" && entry in view.instances,
    );
  const own =
    typeof pending.player === "number"
      ? view.players[String(pending.player) as "0" | "1"]
      : undefined;
  if (kind === "pendingEffectPlayRoom" && own) return own.characters;
  if (kind === "pendingDiscard" && own) return own.hand;
  if (kind === "pendingActivationCost") {
    // The cost is paid from hand when the pending says how many to trash;
    // otherwise there is nothing to pick, only whether to pay.
    const fromHand =
      typeof pending.trashFromHand === "number" ? pending.trashFromHand : 0;
    return fromHand > 0 && own
      ? own.hand.filter((id) => id !== pending.sourceInstanceId)
      : [];
  }
  for (const field of CANDIDATE_FIELDS) {
    if (Array.isArray(pending[field])) return onTable(pending[field]);
  }
  const ids = new Set<string>();
  for (const [key, value] of Object.entries(pending)) {
    // What it has already chosen, and the cards whose effect it is, are not
    // among its choices.
    if (/^(chosen|selected|picked)|source|granter/i.test(key)) continue;
    for (const id of onTable(value)) ids.add(id);
  }
  return [...ids];
}

/** The pending's source card, when it names one. */
function pendingSource(
  view: OplayView,
  pending: Record<string, unknown>,
): string | undefined {
  for (const key of [
    "sourceInstanceId",
    "effectSourceInstanceId",
    "instanceId",
  ]) {
    const id = pending[key];
    if (typeof id === "string" && view.instances[id]) return id;
  }
  return undefined;
}

function step(state: OplayState, decision: OplayDecision): SimStep | undefined {
  const view = state.view;
  switch (decision.kind) {
    case "mulligan":
      return { kind: "mulligan" };
    case "main":
      return { kind: "main" };
    case "block":
    case "counter": {
      const { attackerInstanceId, targetInstanceId } = decision.battle;
      return {
        kind: decision.kind,
        attacker: attackerInstanceId,
        target: targetInstanceId,
        attackPower: state.offers?.facts?.[attackerInstanceId]?.p ?? 0,
      };
    }
    case "pending": {
      if (decision.pending === "pendingLifeTrigger") {
        const id = decision.value.lifeCardInstanceId;
        const card = typeof id === "string" ? visible(view, id) : undefined;
        return { kind: "trigger", ...(card ? { card } : {}) };
      }
      const source = pendingSource(view, decision.value) ?? "";
      const candidates = pendingCandidates(
        view,
        decision.value,
        decision.pending,
      );
      const revealed = candidates
        .filter((id) => view.instances[id]?.zone === "deck")
        .flatMap((id) => {
          const card = visible(view, id);
          return card ? [card] : [];
        });
      const sourceCard = view.instances[source]?.code;
      return {
        kind: "effect",
        source,
        ...(sourceCard && sourceCard !== "hidden" ? { sourceCard } : {}),
        candidates,
        revealed,
        remaining:
          typeof decision.value.max === "number" ? decision.value.max : 1,
      };
    }
    case "turn-order":
    case "resolve-battle":
      return undefined;
  }
}

/**
 * The table at `state` as the bridge reads it, when the decision it waits on
 * is `match.seat`'s and is one the bridge can be asked; otherwise undefined.
 */
export function tableSnapshot(
  state: OplayState,
  match: OplayMatch,
): { snapshot: TableSnapshot; decision: OplayDecision } | undefined {
  const decision = openDecision(state.view);
  if (!decision || decision.player !== match.seat) return undefined;
  const kind = step(state, decision);
  if (!kind) return undefined;
  const view = state.view;
  return {
    decision,
    snapshot: {
      version: SNAPSHOT_VERSION,
      turn: view.turnNumber,
      turnPlayer: playerId(view.turnPlayer),
      seat: playerId(match.seat),
      step: kind,
      first: playerId(view.firstPlayer),
      players: {
        p1: side(state, match, 0),
        p2: side(state, match, 1),
      },
    },
  };
}

/**
 * Which DON!! to return to the DON!! deck: one from the cost area, rested
 * before active, or else one given to a card, a rested Character's before an
 * active one's and the Leader's last. The server takes a DON!! by its id, or
 * a card by its id for one of the DON!! given to it.
 */
function donToReturn(
  view: OplayView,
  player: OplaySeat,
): Record<string, string> {
  const own = view.players[String(player) as "0" | "1"];
  const rested = (id: string): boolean =>
    view.instances[id]?.orientation === "rested";
  const free = [...own.costArea].sort(
    (a, b) => Number(rested(b)) - Number(rested(a)),
  );
  if (free[0]) return { donInstanceId: free[0] };
  const hosts = [...own.characters]
    .sort((a, b) => Number(rested(b)) - Number(rested(a)))
    .concat(own.leaderInstanceId)
    .filter((id) => (view.instances[id]?.attachedDon.length ?? 0) > 0);
  return hosts[0] ? { hostInstanceId: hosts[0] } : {};
}

/**
 * The intent that answers a pending decision with `cards` chosen, or declines
 * it when `cards` is empty: one entry per pending kind, from the payloads the
 * client sends for each.
 */
function answerPending(
  pending: PendingKind,
  player: OplaySeat,
  chosen: string[],
  view: OplayView,
  value: Record<string, unknown>,
  decline: boolean,
  facts: Facts = {},
): OplayIntent {
  // A pending that names a count ("discard exactly 2") takes no fewer: the
  // engine's pick is topped up with the cheapest of the other candidates,
  // the cards a forced discard costs least to lose. Declining an optional
  // one (not paying a cost) still declines; a discard cannot be declined.
  const forced = pending === "pendingDiscard";
  const needed = decline && !forced ? 0 : requiredCount(value);
  const cards =
    chosen.length >= needed
      ? chosen
      : [
          ...chosen,
          ...pendingCandidates(view, value, pending)
            .filter((id) => !chosen.includes(id))
            .sort((a, b) => (facts[a]?.c ?? 0) - (facts[b]?.c ?? 0))
            .slice(0, needed - chosen.length),
        ];
  const take = cards.length > 0 && (!decline || forced);
  const intent = (type: string, fields: Record<string, unknown> = {}) => ({
    type,
    player,
    ...fields,
  });
  switch (pending) {
    case "pendingEffect":
      return intent("chooseTargets", { targetInstanceIds: take ? cards : [] });
    case "pendingOrderChoice": {
      const options = Array.isArray(value.optionIds) ? value.optionIds : [];
      return intent("chooseEffectOrder", { effectId: options[0] });
    }
    case "pendingLifeTrigger":
      return intent("resolveLifeTrigger", {
        activate: !decline && value.hasTrigger === true,
      });
    case "pendingDeckLook":
      return intent("resolveDeckLook", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingDeckSearch":
      return intent("resolveDeckSearch", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingHandPlay":
      return intent("resolveHandPlay", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingVariableSelect":
      return intent("resolveVariableSelect", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingTrashEventActivate":
      return intent("resolveTrashEventActivate", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingHandToLife":
      return intent("resolveHandToLife", {
        chosenInstanceIds: take ? cards : [],
      });
    case "pendingDiscard":
      return intent("resolveDiscard", { cardInstanceIds: cards });
    case "pendingAttackTax":
      return intent("resolveAttackTax", { cardInstanceIds: cards });
    case "pendingOpponentTrashToDeck":
      return intent("resolveOpponentTrashToDeck", {
        cardInstanceIds: take ? cards : [],
      });
    case "pendingScry":
      return intent("resolveScry", { toBottomInstanceIds: [] });
    case "pendingModalChoice": {
      const options = Array.isArray(value.options)
        ? (value.options as { available?: boolean }[])
        : [];
      const open = options.findIndex((option) => option.available !== false);
      return intent("chooseMode", { optionIndex: Math.max(open, 0) });
    }
    case "pendingCostGuess":
      return intent("chooseCostGuess", { cost: 0 });
    case "pendingActivationCost":
      return take
        ? intent("resolveActivationCost", {
            pay: true,
            costCardInstanceIds: cards,
          })
        : intent("resolveActivationCost", { pay: !decline });
    case "pendingKOReplacement":
      return take
        ? intent("resolveKOReplacement", {
            use: true,
            lifeCardInstanceIds: cards,
          })
        : intent("resolveKOReplacement", { use: false });
    case "pendingRestReplacement":
      return intent(
        "resolveRestReplacement",
        take ? { chosenInstanceId: cards[0] } : {},
      );
    case "pendingDamageReplacement":
      return intent(
        "resolveDamageReplacement",
        take ? { chosenInstanceId: cards[0] } : {},
      );
    case "pendingOpponentBounce":
      return intent("resolveOpponentBounce", {
        instanceId: cards[0] ?? pendingCandidates(view, value, pending)[0],
      });
    case "pendingOpponentPlay":
      return intent(
        "resolveOpponentPlay",
        take ? { instanceId: cards[0] } : {},
      );
    case "pendingStartGameStage":
      return intent(
        "resolveStartGameStage",
        take ? { instanceId: cards[0] } : {},
      );
    case "pendingConditionalReturn":
      return intent("resolveConditionalReturn", {
        returnInstanceIds: take ? cards : [],
      });
    case "pendingEffectPlayRoom":
      return intent(
        "resolveEffectPlayRoom",
        take ? { trashInstanceId: cards[0] } : {},
      );
    case "pendingDeckBottomOrder":
      return intent("resolveDeckBottomOrder", {
        order: Array.isArray(value.cards)
          ? value.cards
          : pendingCandidates(view, value, pending),
      });
    case "pendingLifeScry":
      return intent("resolveLifeScry", { pile: "none", placement: "top" });
    case "pendingLifeReorder": {
      const life = Array.isArray(value.lifeInstanceIds)
        ? (value.lifeInstanceIds as string[])
        : [];
      const toTop = typeof value.toDeckTop === "number" ? value.toDeckTop : 0;
      return intent("resolveLifeReorder", {
        deckTop: life.slice(0, toTop),
        lifeOrder: life.slice(toTop),
      });
    }
    case "pendingLifePlacement":
      return intent("resolveLifePlacement", { placement: "top" });
    case "pendingLifeEndToHand":
      return intent("resolveLifeEndToHand", { choice: "none" });
    case "pendingStartOfTurn":
      return intent("resolveStartOfTurn", { activate: !decline });
    case "pendingDonChoice":
      return intent("resolveDonChoice", {
        amount: typeof value.max === "number" ? value.max : 0,
      });
    case "pendingOpponentDonChoice":
      return intent("resolveOpponentDonChoice", { returnDon: false });
    case "pendingMill":
      return intent("resolveMill", { accept: !decline });
    case "pendingLifeToHand":
      return intent("resolveLifeToHand", { accept: !decline });
    case "pendingRevealLifePlay":
      return intent("resolveRevealLifePlay", { accept: !decline });
    case "pendingOpponentAddDon":
      return intent("resolveOpponentAddDon", { accept: !decline });
    case "pendingOpponentReturnDon":
      return intent("resolveOpponentReturnDon", donToReturn(view, player));
    case "pendingSelfReturnDon":
      return intent("resolveSelfReturnDon", donToReturn(view, player));
    case "pendingDeckToLife":
      return intent("resolveDeckToLife", {
        count: decline ? 0 : typeof value.max === "number" ? value.max : 0,
      });
    case "pendingOpponentLifeToHand":
      return intent("resolveOpponentLifeToHand", { count: 0 });
    case "pendingTrashLife":
      return intent("resolveTrashLife", { count: 0 });
  }
}

/**
 * The intent that performs `move` at `state`, or undefined for a move with
 * nothing to send (`defer`).
 */
export function oplayIntent(
  move: SimMove,
  state: OplayState,
  match: OplayMatch,
  decision: OplayDecision,
): OplayIntent | undefined {
  const view = state.view;
  const player = match.seat;
  const typeOf = (id: string): OplayCard["type"] | undefined => {
    const code = view.instances[id]?.code;
    return code ? match.cards.get(code)?.type : undefined;
  };
  switch (move.kind) {
    case "keep":
    case "mulligan":
      return { type: "mulligan", player, keep: move.kind === "keep" };
    case "play": {
      const type = typeOf(move.card);
      if (type === "EVENT" || type === "STAGE") {
        return {
          type: type === "EVENT" ? "playEvent" : "playStage",
          player,
          cardInstanceId: move.card,
        };
      }
      // A sixth Character replaces one, and OPlayTCG takes which in the play
      // itself where the engine asks after it: the weakest goes.
      const board = view.players[String(player) as "0" | "1"].characters;
      const facts = state.offers?.facts ?? {};
      const replaced =
        board.length >= 5
          ? [...board].sort(
              (a, b) =>
                (facts[a]?.p ?? 0) - (facts[b]?.p ?? 0) ||
                (facts[a]?.c ?? 0) - (facts[b]?.c ?? 0),
            )[0]
          : undefined;
      return {
        type: "playCharacter",
        player,
        cardInstanceId: move.card,
        ...(replaced ? { replaceInstanceId: replaced } : {}),
      };
    }
    case "attach-don": {
      const own = view.players[String(player) as "0" | "1"];
      const don = own.costArea.find(
        (id) => view.instances[id]?.orientation !== "rested",
      );
      if (!don) return undefined;
      return {
        type: "giveDon",
        player,
        donInstanceId: don,
        targetInstanceId: move.target,
      };
    }
    case "activate":
      // The engine activates an Event's [Main] from hand; OPlayTCG plays it.
      if (view.instances[move.card]?.zone === "hand") {
        return { type: "playEvent", player, cardInstanceId: move.card };
      }
      return {
        type: "activateAbility",
        player,
        instanceId: move.card,
        // OPlayTCG counts every ability printed on the card, which the
        // engine does not number; the session finds the [Activate: Main]
        // one by trying (`OplaySession`).
        abilityIndex: 0,
      };
    case "attack":
      return {
        type: "declareAttack",
        player,
        attackerInstanceId: move.attacker,
        targetInstanceId: move.target,
      };
    case "block":
      return {
        type: "declareBlocker",
        player,
        blockerInstanceId: move.blocker,
      };
    case "no-block":
      return { type: "declareBlocker", player, blockerInstanceId: null };
    case "counter":
      // A Character's Counter and an Event's [Counter] alike.
      return { type: "playCounter", player, cardInstanceId: move.card };
    case "no-counter":
      return { type: "declareCounter", player, done: true };
    case "end-turn":
      return { type: "endTurn", player };
    case "trigger":
    case "choose": {
      if (decision.kind !== "pending") return undefined;
      const cards = move.kind === "choose" ? move.cards : [];
      const decline =
        move.kind === "trigger" ? !move.activate : move.decline === true;
      return answerPending(
        decision.pending,
        player,
        cards,
        view,
        decision.value,
        decline,
        state.offers?.facts,
      );
    }
    case "defer":
      return undefined;
  }
}

/**
 * The answer to give when the bridge has none: the end of the turn in the
 * main phase, no block and no Counter in a battle, and the decline of a
 * pending. It keeps a game moving past a decision the engine cannot be asked,
 * and is never better than the engine's own answer.
 */
export function fallbackIntent(
  decision: OplayDecision,
  view: OplayView,
  facts?: Facts,
): OplayIntent {
  const player = decision.player;
  switch (decision.kind) {
    case "turn-order":
      return { type: "chooseTurnOrder", player, goFirst: true };
    case "mulligan":
      return { type: "mulligan", player, keep: true };
    case "main":
      return { type: "endTurn", player };
    case "resolve-battle":
      return { type: "resolveBattle", player };
    case "block":
      return { type: "declareBlocker", player, blockerInstanceId: null };
    case "counter":
      return { type: "declareCounter", player, done: true };
    case "pending":
      return answerPending(
        decision.pending,
        player,
        [],
        view,
        decision.value,
        true,
        facts,
      );
  }
}
