/**
 * Wire types, Socket.IO v4 framing codec, decision detector, and per-turn
 * event-history tracker for optcgwebsim.com's server-authoritative game engine.
 *
 * The shapes below are derived from optcgwebsim's client bundle
 * (`wss://optcgwebsim.com/socket.io/?EIO=4&transport=websocket`, single `"msg"`
 * event channel).
 */

export type WebSimSeat = 0 | 1;

export type WebSimAiLevel = "easy" | "medium" | "hard" | "pro" | "ultra";

export interface WebSimDeck {
  leader: string;
  cards: string[];
}

export interface WebSimMods {
  powerTurn: number;
  powerBattle: number;
  powerToOwnersStart: number;
  powerToOwnersEnd: number;
  powerToOppEnd: number;
  basePower: number;
  basePowerToStart: number;
  basePowerToOppEnd: number;
  cost: number;
  costToOppEnd: number;
}

export interface WebSimCardFlags {
  banish?: boolean;
  blocker?: boolean;
  blockerToOppEnd?: boolean;
  canAttackActive?: boolean;
  cantAttack?: boolean;
  cantRest?: boolean;
  combatImmune?: boolean;
  doubleAttack?: boolean;
  effectImmune?: boolean;
  fieldUnblockable?: boolean;
  loseBlocker?: boolean;
  noOnPlayToTurnEnd?: boolean;
  rush?: boolean;
  rushCharacters?: boolean;
  unblockable?: boolean;
  [key: string]: unknown;
}

export interface WebSimCardView {
  uid: number;
  cardId: string | null;
  rested: boolean;
  faceUp: boolean;
  summonSick: boolean;
  attachedDon: number;
  mods: WebSimMods;
  flags: WebSimCardFlags;
  granted: unknown[];
  usedActions: boolean[];
  silenced: boolean;
  skipNextActive?: boolean;
  power?: number;
  cost?: number;
}

export interface WebSimDonView {
  uid: number;
  rested: boolean;
}

export interface WebSimPlayerView {
  name: string;
  leader: WebSimCardView;
  characters: WebSimCardView[];
  stage: WebSimCardView | null;
  life: WebSimCardView[];
  deckCount: number;
  deckTop?: WebSimCardView | null;
  trash: WebSimCardView[];
  hand: WebSimCardView[];
  handCount: number;
  donDeck: number;
  don: WebSimDonView[];
  limboCount: number;
}

export interface WebSimTurn {
  goesFirst: WebSimSeat;
  player: WebSimSeat;
  /** Turn-pair number (1, 1, 2, 2, ...). Use `playerTurn` for total turns. */
  round: number;
  /** 1-based count of both players' turns, matching `TableSnapshot.turn`. */
  playerTurn: number;
  pipeline: string | null;
}

export interface WebSimBattle {
  attacker: number;
  defender: number;
  originalTarget?: number;
  attackingPlayer: WebSimSeat;
  counterPower: number;
  secondHitPending?: boolean;
  unblockable?: boolean;
}

export interface WebSimRevealedView {
  owner: WebSimSeat;
  viewer: WebSimSeat;
  source: string;
  count: number;
  cards: WebSimCardView[];
}

export interface WebSimEffectInfo {
  controller: WebSimSeat;
  actorUid: number;
  actorCardId: string;
  timing: string;
}

export type WebSimPrompt =
  | { kind: "chooseFirst"; player: WebSimSeat }
  | { kind: "mulligan"; player: WebSimSeat }
  | { kind: "drawStep"; player: WebSimSeat }
  | { kind: "donStep"; player: WebSimSeat; count: number }
  | { kind: "swapDeploy"; player: WebSimSeat; incoming: number }
  | { kind: "block"; player: WebSimSeat }
  | { kind: "counter"; player: WebSimSeat }
  | { kind: "trigger"; player: WebSimSeat; lifeUid: number }
  | {
      kind: "selectTargets";
      player: WebSimSeat;
      listIdx: number;
      min: number;
      max: number;
      candidates: number[];
      cancelable: boolean;
    }
  | {
      kind: "chooseOption";
      player: WebSimSeat;
      labels: string[];
      cancelable?: boolean;
    }
  | { kind: "confirmAction"; player: WebSimSeat; cancelable: boolean }
  | {
      kind: "arrangeView";
      player: WebSimSeat;
      cards: number[];
      leftover: string;
    }
  | { kind: "orderPending"; player: WebSimSeat; count: number }
  | { kind: "guessNumber"; player: WebSimSeat }
  | { kind: "declareName"; player: WebSimSeat };

export interface WebSimWinner {
  player: WebSimSeat;
  reason: string;
}

export interface WebSimView {
  viewer: WebSimSeat;
  players: [WebSimPlayerView, WebSimPlayerView];
  turn: WebSimTurn;
  phase: string;
  prompt: WebSimPrompt | null;
  battle: WebSimBattle | null;
  view: WebSimRevealedView | null;
  pendingEffects: WebSimEffectInfo[];
  activeEffect?: WebSimEffectInfo;
  winner: WebSimWinner | null;
}

export type WebSimEffectResponse =
  | { kind: "targets"; uids: number[] }
  | { kind: "cancel" }
  | { kind: "option"; idx: number }
  | { kind: "arrange"; order: number[] }
  | { kind: "order"; pendingIdx: number }
  | { kind: "guess"; n: number }
  | { kind: "name"; name: string };

export type WebSimAction =
  | { type: "chooseFirst"; player: WebSimSeat; goFirst: boolean }
  | { type: "mulligan"; player: WebSimSeat; redraw: boolean }
  | { type: "drawForTurn"; player: WebSimSeat }
  | { type: "donForTurn"; player: WebSimSeat }
  | { type: "playCard"; player: WebSimSeat; uid: number }
  | { type: "swapDeploy"; player: WebSimSeat; trashUid: number }
  | { type: "attachDon"; player: WebSimSeat; target: number; count: number }
  | {
      type: "activateMain";
      player: WebSimSeat;
      uid: number;
      actionIdx: number;
    }
  | {
      type: "declareAttack";
      player: WebSimSeat;
      attacker: number;
      target: number;
    }
  | { type: "block"; player: WebSimSeat; blocker: number | null }
  | { type: "playCounter"; player: WebSimSeat; uid: number }
  | { type: "resolveAttack"; player: WebSimSeat }
  | { type: "trigger"; player: WebSimSeat; use: boolean }
  | { type: "endTurn"; player: WebSimSeat }
  | { type: "concede"; player: WebSimSeat }
  | {
      type: "respondEffect";
      player: WebSimSeat;
      response: WebSimEffectResponse;
    };

export interface WebSimEvent {
  type: string;
  player?: WebSimSeat;
  uid?: number;
  cardId?: string;
  from?: string;
  to?: string;
  timing?: string;
  [key: string]: unknown;
}

export interface WebSimStateMessage {
  t: "state";
  seq?: number;
  view: WebSimView;
  legal?: WebSimAction[] | null;
  events?: WebSimEvent[];
}

export interface WebSimRoomJoinedMessage {
  t: "roomJoined";
  code: string;
  seat: WebSimSeat;
  sessionToken?: string;
  names?: [string, string];
}

export interface WebSimActionRejectedMessage {
  t: "actionRejected";
  reason: string;
  seq?: number;
}

export interface WebSimGameOverMessage {
  t: "gameOver";
  winner: WebSimWinner | WebSimSeat | null;
  reason?: string;
}

export interface WebSimMembershipRequiredMessage {
  t: "membershipRequired";
  gate?: { reason?: string; membership?: unknown };
}

export interface WebSimErrorMessage {
  t: "error";
  message: string;
}

export interface WebSimUltraLineMessage {
  t: "ultraLine";
  place?: number | null;
  note?: string | null;
}

export type WebSimServerMessage =
  | WebSimStateMessage
  | WebSimRoomJoinedMessage
  | WebSimActionRejectedMessage
  | WebSimGameOverMessage
  | WebSimMembershipRequiredMessage
  | WebSimErrorMessage
  | WebSimUltraLineMessage
  | { t: string; [key: string]: unknown };

export type WebSimClientMessage =
  | { t: "guest"; id: string }
  | { t: "auth"; token: string }
  | {
      t: "createAiRoom";
      name: string;
      deck: WebSimDeck;
      aiDeck: WebSimDeck;
      pro: boolean;
      level: Exclude<WebSimAiLevel, "ultra">;
      grandLine?: Record<string, unknown>;
    }
  | {
      t: "createUltraRoom";
      name: string;
      deck: WebSimDeck;
      aiDeck: WebSimDeck;
      op18?: boolean;
      postban?: boolean;
    }
  | { t: "leaveUltraLine" }
  | { t: "aiPace"; slow: boolean; learn: boolean }
  | { t: "action"; action: WebSimAction }
  | { t: "rematch" }
  | { t: string; [key: string]: unknown };

export type WebSimDecision =
  { kind: "prompt"; prompt: WebSimPrompt } | { kind: "main" };

/**
 * Whose decision a state waits on, matching the client's `b$` / `ebe` / `h9`
 * logic: nothing once the game is won, otherwise the active prompt if it
 * belongs to `seat`, otherwise the main phase if it is `seat`'s turn with no
 * battle open.
 */
export function openDecision(
  view: WebSimView,
  seat: WebSimSeat,
): WebSimDecision | null {
  if (view.winner) return null;
  if (view.prompt) {
    return view.prompt.player === seat
      ? { kind: "prompt", prompt: view.prompt }
      : null;
  }
  if (!view.battle && view.phase === "main" && view.turn.player === seat) {
    return { kind: "main" };
  }
  return null;
}

/**
 * Decodes a Socket.IO v4 EVENT packet carrying the `"msg"` event
 * (`42["msg", {...}]`). Non-event Engine.IO packets (`"2"`, `"3"`, `"0..."`,
 * `"40..."`) and other event names return `undefined`.
 */
export function decodeSocketIoMsg(
  frame: string,
): WebSimServerMessage | WebSimClientMessage | undefined {
  if (!frame.startsWith("42")) return undefined;
  let rest = frame.slice(2);
  // Skip an optional Socket.IO namespace prefix (`42/nsp,...`) or ack id (`42123[...]`).
  if (rest.startsWith("/")) {
    const comma = rest.indexOf(",");
    if (comma < 0) return undefined;
    rest = rest.slice(comma + 1);
  }
  const bracket = rest.indexOf("[");
  if (bracket < 0) return undefined;
  const prefix = rest.slice(0, bracket);
  if (prefix !== "" && !/^\d+$/.test(prefix)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rest.slice(bracket));
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length < 2 || parsed[0] !== "msg") {
    return undefined;
  }
  const payload: unknown = parsed[1];
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { t?: unknown }).t !== "string"
  ) {
    return undefined;
  }
  return payload as WebSimServerMessage | WebSimClientMessage;
}

/** Encodes a `"msg"` event frame in Socket.IO v4 format. */
export function encodeSocketIoMsg(
  msg: WebSimClientMessage | WebSimServerMessage,
): string {
  return `42${JSON.stringify(["msg", msg])}`;
}

export interface SideTurnHistory {
  characterKoedThisTurn: boolean;
  handTrashedThisTurn: boolean;
  maxEventCostThisTurn: number;
}

export interface TurnHistory {
  turn: number;
  sides: [SideTurnHistory, SideTurnHistory];
}

export function emptyTurnHistory(turn = 0): TurnHistory {
  return {
    turn,
    sides: [
      {
        characterKoedThisTurn: false,
        handTrashedThisTurn: false,
        maxEventCostThisTurn: 0,
      },
      {
        characterKoedThisTurn: false,
        handTrashedThisTurn: false,
        maxEventCostThisTurn: 0,
      },
    ],
  };
}

export type CardCostLookup = (
  cardId: string,
) => { isEvent: boolean; cost: number } | undefined;

/**
 * Tracks per-turn facts that optcgwebsim emits as events rather than keeping
 * directly on `view` (`characterKOd`, `cardTrashed` from hand, and Event
 * `abilityActivated` base cost).
 */
export function updateTurnHistory(
  prev: TurnHistory,
  view: WebSimView,
  events: readonly WebSimEvent[] | undefined,
  lookup: CardCostLookup,
): TurnHistory {
  const turn = view.turn.playerTurn;
  const base = prev.turn === turn ? prev : emptyTurnHistory(turn);
  if (!events || events.length === 0) return base;
  const sides: [SideTurnHistory, SideTurnHistory] = [
    { ...base.sides[0] },
    { ...base.sides[1] },
  ];
  for (const event of events) {
    const p = event.player;
    if (p !== 0 && p !== 1) continue;
    if (event.type === "characterKOd") {
      sides[p].characterKoedThisTurn = true;
    } else if (event.type === "cardTrashed" && event.from === "hand") {
      sides[p].handTrashedThisTurn = true;
    } else if (event.type === "abilityActivated" && event.cardId) {
      const info = lookup(event.cardId);
      if (info?.isEvent) {
        sides[p].maxEventCostThisTurn = Math.max(
          sides[p].maxEventCostThisTurn,
          info.cost,
        );
      }
    }
  }
  return { turn, sides };
}
