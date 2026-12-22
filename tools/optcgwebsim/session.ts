/**
 * One optcgwebsim match, followed frame by frame over Socket.IO v4.
 *
 * Transport-free so it can be driven by the Playwright page (`play.ts`) or a
 * unit test feeding raw `42["msg", ...]` frames.
 */
import type { Decision } from "../table-bridge/decide-core.js";
import type { SimMove, TableSnapshot } from "../table-bridge/snapshot.js";
import {
  decodeSocketIoMsg,
  emptyTurnHistory,
  encodeSocketIoMsg,
  openDecision,
  updateTurnHistory,
  type TurnHistory,
  type WebSimAction,
  type WebSimActionRejectedMessage,
  type WebSimDecision,
  type WebSimDeck,
  type WebSimErrorMessage,
  type WebSimGameOverMessage,
  type WebSimMembershipRequiredMessage,
  type WebSimRoomJoinedMessage,
  type WebSimSeat,
  type WebSimStateMessage,
} from "./protocol.js";
import {
  cardCostLookup,
  fallbackAction,
  tableSnapshot,
  webSimAction,
  type WebSimMatch,
} from "./table.js";

export interface Decide {
  decide(snapshot: TableSnapshot): Promise<Decision>;
}

export interface SessionOptions {
  decider: Decide;
  /** Sends one raw Socket.IO v4 frame on the match socket. */
  send: (frame: string) => Promise<void> | void;
  /** Act (`auto`) or only display suggestions (`assist`). */
  mode: "auto" | "assist";
  /** Known seat override; otherwise taken from `roomJoined` or `view.viewer`. */
  seat?: WebSimSeat;
  /** Deck lists for either seat when known up front. */
  decks?: Partial<Record<WebSimSeat, WebSimDeck>>;
  /** Shown the model's pick in assist mode, and every pick in auto mode. */
  onSuggestion?: (line: string) => void;
  /** Every frame and decision, for the game's log. */
  onLog?: (entry: Record<string, unknown>) => void;
  log?: (line: string) => void;
  /** Returns printed card numbers the engine lacks; any triggers concede. */
  unknownCards?: (codes: readonly string[]) => string[];
  /** Called when this seat wins the pre-game roll. Defaults to `true`. */
  chooseGoFirst?: () => boolean;
  /**
   * Milliseconds to wait on mechanical `drawStep` / `donStep` prompts before
   * sending the action, letting the site's own Auto-Draw / Auto-DON act first
   * without producing a duplicate action on the wire. Defaults to `0`.
   */
  autoStepGraceMs?: number;
  /**
   * Optional randomized total delay range (ms) between receiving a decision and
   * sending an automated action, using `crypto.getRandomValues`. Defaults to
   * no extra delay.
   */
  actionDelayMs?: { min: number; max: number };
}

export interface MatchResult {
  roomCode: string;
  seat: WebSimSeat;
  winner: WebSimSeat | null;
  reason: string;
  turns: number;
  decisions: number;
  fallbacks: number;
  rejects: number;
  evaluated?: number;
  guesses?: number;
  chooser?: WebSimSeat;
  firstPlayer?: WebSimSeat;
  wentFirst?: boolean;
  mulliganed?: boolean;
  initialHand?: string[];
  openingHand?: string[];
  unknown?: string[];
}

/** Refusals at one decision before falling back to `fallbackAction`. */
const MAX_REFUSALS = 3;

const FATAL_ERRORS = new Set([
  "invalid token",
  "room not found",
  "invalid session",
  "room expired",
]);

function collectVisibleCodes(
  state: WebSimStateMessage,
  decks?: Partial<Record<WebSimSeat, WebSimDeck>>,
): string[] {
  const codes: string[] = [];
  if (decks) {
    for (const side of [0, 1] as const) {
      const deck = decks[side];
      if (!deck) continue;
      codes.push(deck.leader, ...deck.cards);
    }
  }
  const view = state.view;
  for (const side of view.players) {
    if (side.leader.cardId) codes.push(side.leader.cardId);
    for (const card of [
      ...side.characters,
      ...(side.stage ? [side.stage] : []),
      ...side.hand,
      ...side.trash,
      ...side.life,
      ...(side.deckTop ? [side.deckTop] : []),
    ]) {
      if (card.cardId) codes.push(card.cardId);
    }
  }
  for (const card of view.view?.cards ?? []) {
    if (card.cardId) codes.push(card.cardId);
  }
  return [...new Set(codes)];
}

function decisionKey(state: WebSimStateMessage, seat: WebSimSeat): string {
  if (typeof state.seq === "number") return `seq:${state.seq}`;
  const view = state.view;
  const promptKey = view.prompt ? JSON.stringify(view.prompt) : "main";
  const battleKey = view.battle ? JSON.stringify(view.battle) : "";
  const own = view.players[seat];
  const opp = view.players[seat === 0 ? 1 : 0];
  return [
    view.turn.playerTurn,
    view.phase,
    promptKey,
    battleKey,
    own.hand.map((c) => c.uid).join(","),
    own.characters
      .map((c) => `${c.uid}:${c.rested ? 1 : 0}:${c.attachedDon}`)
      .join(","),
    own.don.map((d) => (d.rested ? 1 : 0)).join(""),
    opp.characters
      .map((c) => `${c.uid}:${c.rested ? 1 : 0}:${c.attachedDon}`)
      .join(","),
    opp.life.length,
    own.life.length,
  ].join("|");
}

function randomDelayMs(range: { min: number; max: number }): number {
  const min = Math.max(0, range.min);
  const max = Math.max(min, range.max);
  if (max === min) return min;
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  const fraction = (buf[0] ?? 0) / 0x100000000;
  return min + Math.floor(fraction * (max - min + 1));
}

function describe(move: SimMove, summary: string): string {
  return (
    summary || (move.kind === "defer" ? `defer: ${move.reason}` : move.kind)
  );
}

export class WebSimSession {
  readonly #options: SessionOptions;
  #roomCode = "";
  #seat: WebSimSeat | undefined;
  #state: WebSimStateMessage | undefined;
  #history: TurnHistory = emptyTurnHistory();
  #answeredKey = "";
  #pageActedKey = "";
  #lastAction:
    | {
        key: string;
        seq?: number;
        fallback: boolean;
        mechanical: boolean;
        action: WebSimAction;
        summary?: string;
      }
    | undefined;
  #withheld = { turn: -1, moves: new Set<string>() };
  #refusals = 0;
  #pendingReplace: number | undefined;
  #working: Promise<void> = Promise.resolve();
  #decisions = 0;
  #fallbacks = 0;
  #rejects = 0;
  #evaluated = 0;
  #guesses = 0;
  #chooser: WebSimSeat | undefined;
  #firstPlayer: WebSimSeat | undefined;
  #mulliganed: boolean | undefined;
  #initialHand: string[] | undefined;
  #openingHand: string[] | undefined;
  #unknown: string[] = [];
  #concedingUnknown = false;
  #result: MatchResult | undefined;
  #resolveDone: ((result: MatchResult) => void) | undefined;
  readonly done: Promise<MatchResult>;

  constructor(options: SessionOptions) {
    this.#options = options;
    this.#seat = options.seat;
    this.done = new Promise((resolve) => {
      this.#resolveDone = resolve;
    });
  }

  get result(): MatchResult | undefined {
    return this.#result;
  }

  get roomCode(): string {
    return this.#roomCode;
  }

  get seat(): WebSimSeat | undefined {
    return this.#seat;
  }

  get seq(): number {
    return this.#state?.seq ?? -1;
  }

  /** A raw Socket.IO v4 frame sent by the page. */
  sent(frame: string): void {
    const msg = decodeSocketIoMsg(frame);
    if (!msg) return;
    if (msg.t === "action") {
      this.#log({ dir: "out", message: msg });
      if (this.#state && this.#seat !== undefined && !this.#isFinished()) {
        const key = decisionKey(this.#state, this.#seat);
        this.#pageActedKey = key;
        this.#answeredKey = key;
      }
    }
  }

  /** A raw Socket.IO v4 frame received from the server. */
  received(frame: string): void {
    const msg = decodeSocketIoMsg(frame);
    if (!msg) return;
    switch (msg.t) {
      case "roomJoined":
        this.#onRoomJoined(msg as WebSimRoomJoinedMessage);
        break;
      case "state":
        this.#onState(msg as WebSimStateMessage);
        break;
      case "actionRejected":
        this.#onRejected(msg as WebSimActionRejectedMessage);
        break;
      case "gameOver":
        this.#onGameOver(msg as WebSimGameOverMessage);
        break;
      case "membershipRequired":
        this.#onMembershipRequired(msg as WebSimMembershipRequiredMessage);
        break;
      case "error":
        this.#onError(msg as WebSimErrorMessage);
        break;
      default:
        break;
    }
  }

  #onRoomJoined(msg: WebSimRoomJoinedMessage): void {
    this.#roomCode = msg.code;
    if (this.#options.seat === undefined) this.#seat = msg.seat;
    this.#log({
      dir: "in",
      message: { t: "roomJoined", code: msg.code, seat: this.#seat },
    });
  }

  #onState(state: WebSimStateMessage): void {
    if (this.#result) return;
    this.#state = state;
    this.#lastAction = undefined;
    if (this.#seat === undefined) this.#seat = state.view.viewer;
    const seat = this.#seat;

    this.#history = updateTurnHistory(
      this.#history,
      state.view,
      state.events,
      cardCostLookup,
    );
    if (this.#withheld.turn !== state.view.turn.playerTurn) {
      this.#withheld = {
        turn: state.view.turn.playerTurn,
        moves: new Set<string>(),
      };
    }
    this.#observeDeal(state, seat);
    this.#log({
      dir: "in",
      message: {
        t: "state",
        ...(state.seq === undefined ? {} : { seq: state.seq }),
        turn: state.view.turn,
        phase: state.view.phase,
        prompt: state.view.prompt,
        battle: state.view.battle,
        winner: state.view.winner,
      },
    });

    if (state.view.winner) {
      this.#finish(state.view.winner.player, state.view.winner.reason);
      return;
    }

    if (this.#options.unknownCards && this.#unknown.length === 0) {
      const missing = this.#options.unknownCards(
        collectVisibleCodes(state, this.#options.decks),
      );
      if (missing.length > 0) {
        this.#unknown = missing;
        if (!this.#concedingUnknown && this.#options.mode === "auto") {
          this.#concedingUnknown = true;
          this.#options.log?.(
            `unknown cards in match (${missing.join(", ")}); conceding`,
          );
          void this.concede(`unknown cards: ${missing.join(", ")}`);
        }
        return;
      }
    }
    if (this.#concedingUnknown) return;

    this.#schedule();
  }

  #observeDeal(state: WebSimStateMessage, seat: WebSimSeat): void {
    const view = state.view;
    if (this.#chooser === undefined && view.prompt?.kind === "chooseFirst") {
      this.#chooser = view.prompt.player;
    }
    if (view.phase !== "setup" && this.#firstPlayer === undefined) {
      this.#firstPlayer = view.turn.goesFirst;
    }
    const handCodes = () =>
      view.players[seat].hand
        .map((c) => c.cardId)
        .filter((id): id is string => Boolean(id));
    if (
      this.#initialHand === undefined &&
      view.prompt?.kind === "mulligan" &&
      view.prompt.player === seat
    ) {
      const codes = handCodes();
      if (codes.length > 0) this.#initialHand = codes;
    }
    if (
      this.#openingHand === undefined &&
      view.phase !== "setup" &&
      view.turn.playerTurn >= 1
    ) {
      const codes = handCodes();
      if (codes.length > 0) this.#openingHand = codes;
    }
  }

  #onRejected(msg: WebSimActionRejectedMessage): void {
    this.#log({ dir: "in", message: msg });
    if (msg.reason === "no active game") return;
    this.#rejects++;
    const last = this.#lastAction;
    if (
      !last ||
      !this.#state ||
      this.#seat === undefined ||
      this.#isFinished()
    ) {
      return;
    }
    const currentKey = decisionKey(this.#state, this.#seat);
    if (last.key !== currentKey) return;
    if (
      msg.seq !== undefined &&
      this.#state.seq !== undefined &&
      msg.seq !== this.#state.seq
    ) {
      return;
    }
    this.#lastAction = undefined;
    if (last.mechanical) return;
    if (last.fallback) {
      this.#options.log?.(`fallback refused (${msg.reason}); conceding`);
      void this.concede(`stuck: fallback refused (${msg.reason})`);
      return;
    }
    if (last.summary) {
      this.#withheld.moves.add(last.summary);
    }
    this.#refusals++;
    this.#answeredKey = "";
    this.#schedule(true);
  }

  #onGameOver(msg: WebSimGameOverMessage): void {
    this.#log({ dir: "in", message: msg });
    if (typeof msg.winner === "object" && msg.winner !== null) {
      this.#finish(
        msg.winner.player,
        msg.winner.reason || msg.reason || "gameOver",
      );
      return;
    }
    this.#finish(msg.winner, msg.reason ?? "gameOver");
  }

  #onMembershipRequired(msg: WebSimMembershipRequiredMessage): void {
    this.#log({ dir: "in", message: msg });
    const reason = msg.gate?.reason ?? "membershipRequired";
    this.#finish(null, `membershipRequired:${reason}`);
  }

  #onError(msg: WebSimErrorMessage): void {
    this.#log({ dir: "in", message: msg });
    if (FATAL_ERRORS.has(msg.message)) {
      this.#finish(null, `error:${msg.message}`);
    }
  }

  #schedule(refused = false): void {
    this.#working = this.#working
      .then(() => this.#step(refused))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.#options.log?.(`decision error: ${message}`);
        this.#log({ error: message });
      });
  }

  #isFinished(): boolean {
    return this.#result !== undefined;
  }

  async #step(refused: boolean): Promise<void> {
    const state = this.#state;
    const seat = this.#seat;
    if (!state || seat === undefined || this.#isFinished()) return;
    const decision = openDecision(state.view, seat);
    if (!decision) return;
    const key = decisionKey(state, seat);
    if (!refused && (key === this.#answeredKey || key === this.#pageActedKey)) {
      return;
    }

    // Mechanical prompts bypass the model completely and never trigger
    // fallback concedes if rejected as a stale duplicate.
    if (decision.kind === "prompt") {
      if (decision.prompt.kind === "chooseFirst") {
        this.#answeredKey = key;
        if (this.#options.mode === "auto" && this.#options.actionDelayMs) {
          const waitMs = randomDelayMs(this.#options.actionDelayMs);
          if (waitMs > 0) {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, waitMs);
            });
            if (
              this.#isFinished() ||
              !this.#state ||
              this.#seat === undefined ||
              decisionKey(this.#state, this.#seat) !== key
            ) {
              return;
            }
          }
        }
        const goFirst = this.#options.chooseGoFirst?.() ?? true;
        if (this.#options.mode === "auto") {
          await this.#sendAction(
            { type: "chooseFirst", player: seat, goFirst },
            key,
            false,
            true,
          );
        }
        return;
      }
      if (
        decision.prompt.kind === "drawStep" ||
        decision.prompt.kind === "donStep"
      ) {
        const graceMs = this.#options.autoStepGraceMs ?? 0;
        if (graceMs > 0) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, graceMs);
          });
          if (
            this.#isFinished() ||
            !this.#state ||
            this.#seat === undefined ||
            decisionKey(this.#state, this.#seat) !== key ||
            key === this.#answeredKey ||
            key === this.#pageActedKey
          ) {
            return;
          }
        }
        this.#answeredKey = key;
        if (this.#options.mode === "auto") {
          const action: WebSimAction =
            decision.prompt.kind === "drawStep"
              ? { type: "drawForTurn", player: seat }
              : { type: "donForTurn", player: seat };
          await this.#sendAction(action, key, false, true);
        }
        return;
      }
      if (
        decision.prompt.kind === "swapDeploy" &&
        this.#pendingReplace !== undefined
      ) {
        this.#answeredKey = key;
        const trashUid = this.#pendingReplace;
        this.#pendingReplace = undefined;
        const legal = state.view.players[seat].characters.some(
          (c) => c.uid === trashUid,
        );
        if (legal && this.#options.mode === "auto") {
          await this.#sendAction(
            { type: "swapDeploy", player: seat, trashUid },
            key,
            false,
            false,
            `swapDeploy:${trashUid}`,
          );
          return;
        }
      }
    }

    this.#answeredKey = key;
    const match: WebSimMatch = {
      seat,
      ...(this.#options.decks
        ? {
            deckLists: {
              ...(this.#options.decks[0]
                ? { 0: this.#options.decks[0].cards }
                : {}),
              ...(this.#options.decks[1]
                ? { 1: this.#options.decks[1].cards }
                : {}),
            },
          }
        : {}),
    };

    const startedAt = Date.now();
    const chosen = await this.#choose(state, match, decision, refused);
    if (this.#options.mode === "auto" && this.#options.actionDelayMs) {
      const remaining =
        randomDelayMs(this.#options.actionDelayMs) - (Date.now() - startedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, remaining);
        });
      }
    }
    if (
      this.#isFinished() ||
      !this.#state ||
      this.#seat === undefined ||
      decisionKey(this.#state, this.#seat) !== key
    ) {
      return;
    }
    if (this.#options.mode === "auto") {
      await this.#sendAction(
        chosen.action,
        key,
        chosen.fallback,
        false,
        chosen.summary,
      );
    }
  }

  async #choose(
    state: WebSimStateMessage,
    match: WebSimMatch,
    decision: WebSimDecision,
    refused: boolean,
  ): Promise<{ action: WebSimAction; fallback: boolean; summary?: string }> {
    this.#decisions++;
    if (refused && this.#refusals >= MAX_REFUSALS) {
      this.#fallbacks++;
      this.#refusals = 0;
      const action = fallbackAction(decision, state.view, match.seat);
      this.#log({
        decision: decision.kind,
        fallback: "max-refusals",
        action,
      });
      return { action, fallback: true };
    }
    if (!refused) this.#refusals = 0;

    const snapshot = tableSnapshot(state, match, {
      history: this.#history,
      withheld: [...this.#withheld.moves],
      refused,
    });
    const picked = await this.#options.decider.decide(snapshot);
    if (decision.kind === "prompt" && decision.prompt.kind === "mulligan") {
      this.#mulliganed = picked.move.kind === "mulligan";
    }
    if (picked.move.kind === "play" && picked.move.replace !== undefined) {
      const uid = Number(picked.move.replace);
      this.#pendingReplace = Number.isInteger(uid) ? uid : undefined;
    } else if (decision.kind === "main") {
      this.#pendingReplace = undefined;
    }

    if (picked.summary.startsWith("guessed")) this.#guesses++;
    else if (picked.summary.startsWith("evaluated")) this.#evaluated++;

    const action = webSimAction(picked.move, state, match, decision);
    const line = describe(picked.move, picked.summary);
    this.#options.onSuggestion?.(line);
    this.#log({
      decision: decision.kind,
      ...(decision.kind === "prompt" ? { prompt: decision.prompt.kind } : {}),
      move: picked.move,
      summary: picked.summary,
      ...(picked.value === undefined ? {} : { value: picked.value }),
      ...(action ? {} : { fallback: "defer" }),
    });
    if (action) return { action, fallback: false, summary: picked.summary };
    this.#fallbacks++;
    return {
      action: fallbackAction(decision, state.view, match.seat),
      fallback: true,
    };
  }

  async #sendAction(
    action: WebSimAction,
    key: string,
    fallback: boolean,
    mechanical: boolean,
    summary?: string,
  ): Promise<void> {
    this.#lastAction = {
      key,
      ...(this.#state?.seq === undefined ? {} : { seq: this.#state.seq }),
      fallback,
      mechanical,
      action,
      ...(summary ? { summary } : {}),
    };
    await this.#options.send(encodeSocketIoMsg({ t: "action", action }));
  }

  async concede(why: string): Promise<void> {
    const seat = this.#seat;
    if (seat === undefined || this.#result) return;
    this.#log({ concede: why });
    await this.#sendAction(
      { type: "concede", player: seat },
      this.#answeredKey,
      true,
      false,
    );
  }

  #finish(winner: WebSimSeat | null, reason: string): void {
    if (this.#result) return;
    const seat = this.#seat ?? 0;
    const firstPlayer = this.#firstPlayer ?? this.#state?.view.turn.goesFirst;
    this.#result = {
      roomCode: this.#roomCode,
      seat,
      winner,
      reason,
      turns: this.#state?.view.turn.playerTurn ?? 0,
      decisions: this.#decisions,
      fallbacks: this.#fallbacks,
      rejects: this.#rejects,
      evaluated: this.#evaluated,
      guesses: this.#guesses,
      ...(this.#chooser === undefined ? {} : { chooser: this.#chooser }),
      ...(firstPlayer === undefined
        ? {}
        : { firstPlayer, wentFirst: firstPlayer === seat }),
      ...(this.#mulliganed === undefined
        ? {}
        : { mulliganed: this.#mulliganed }),
      ...(this.#initialHand ? { initialHand: this.#initialHand } : {}),
      ...(this.#openingHand ? { openingHand: this.#openingHand } : {}),
      ...(this.#unknown.length > 0 ? { unknown: this.#unknown } : {}),
    };
    this.#log({ result: this.#result });
    this.#resolveDone?.(this.#result);
  }

  #log(entry: Record<string, unknown>): void {
    this.#options.onLog?.({ at: Date.now(), ...entry });
  }
}
