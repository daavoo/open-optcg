/**
 * One OPlayTCG match, followed frame by frame: the ticket and welcome that
 * describe it, the newest state, and the decisions the bridge made in it.
 *
 * Transport-free so it can be driven by a browser page (`play.ts`), a test,
 * or anything else that can hand it the socket's frames and send its intents.
 */
import type { Decision } from "../table-bridge/decide.js";
import type { SimMove, TableSnapshot } from "../table-bridge/snapshot.js";
import {
  openDecision,
  type OplayCard,
  type OplayDecision,
  type OplayIntent,
  type OplayState,
  type OplayTicket,
  type OplayWelcome,
} from "./protocol.js";
import {
  fallbackIntent,
  oplayIntent,
  tableSnapshot,
  type OplayMatch,
} from "./table.js";

export interface Decide {
  decide(snapshot: TableSnapshot): Promise<Decision>;
}

export interface SessionOptions {
  decider: Decide;
  /** Sends one raw frame on the match socket. */
  send: (frame: string) => Promise<void> | void;
  /** Act (`auto`) or only say what the model would do (`assist`). */
  mode: "auto" | "assist";
  /** Shown the model's pick in assist mode, and every pick in auto mode. */
  onSuggestion?: (line: string) => void;
  /** Every frame and decision, for the game's log. */
  onLog?: (entry: Record<string, unknown>) => void;
  log?: (line: string) => void;
  /**
   * The printed numbers the engine lacks, out of a list. A match with any is
   * conceded at once: the bridge cannot be asked about a table it cannot load.
   */
  unknownCards?: (codes: readonly string[]) => string[];
}

export interface MatchResult {
  matchId: string;
  seat: 0 | 1;
  winner: 0 | 1 | null;
  reason: string;
  turns: number;
  decisions: number;
  /** Decisions answered by `fallbackIntent` instead of the model. */
  fallbacks: number;
  /** Moves the server refused. */
  rejects: number;
  /** The CPU's deck, from the ticket. */
  cpuDeck?: string;
  /** Cards in either deck the engine lacks, when the match was given up for them. */
  unknown?: string[];
}

/** How long a battle at damage is left for the page to resolve. */
const BATTLE_GRACE_MS = 800;

/** Refusals at one decision before it is answered by the fallback. */
const MAX_REFUSALS = 3;

export class OplaySession {
  readonly #options: SessionOptions;
  #ticket: OplayTicket | undefined;
  #match: OplayMatch | undefined;
  #matchId = "";
  #state: OplayState | undefined;
  #reqId = 1000;
  /** The seq of the state the last intent answered, so one state is answered once. */
  #answered = -1;
  #lastIntent:
    | { reqId: number; seq: number; fallback: boolean; intent: OplayIntent }
    | undefined;
  /**
   * The ability index OPlayTCG took for each card's [Activate: Main], by
   * printed number: it numbers every ability on the card, and the engine's
   * activation does not say which that is.
   */
  readonly #activateIndex = new Map<string, number>();
  #refusals = 0;
  /** The last answer was the bridge's guess, not the engine's pick. */
  #guessed = false;
  #working: Promise<void> = Promise.resolve();
  #decisions = 0;
  #fallbacks = 0;
  #rejects = 0;
  #result: MatchResult | undefined;
  #unknown: string[] = [];
  #resolveDone: ((result: MatchResult) => void) | undefined;
  readonly done: Promise<MatchResult>;

  constructor(options: SessionOptions) {
    this.#options = options;
    this.done = new Promise((resolve) => {
      this.#resolveDone = resolve;
    });
  }

  get result(): MatchResult | undefined {
    return this.#result;
  }

  get matchId(): string {
    return this.#matchId;
  }

  /** A frame the page sent on the match socket. */
  sent(frame: string): void {
    const message = parse(frame);
    if (!message) return;
    if (message.t === "cpu") this.#ticket = message.ticket as OplayTicket;
    if (typeof message.reqId === "number") {
      this.#reqId = Math.max(this.#reqId, message.reqId);
    }
    if (message.t === "intent") this.#log({ dir: "out", message });
  }

  /** A frame the server sent on the match socket. */
  received(frame: string): void {
    const message = parse(frame);
    if (!message) return;
    switch (message.t) {
      case "welcome":
        this.#welcome(message as unknown as OplayWelcome);
        break;
      case "state":
        this.#learnActivation();
        this.#state = message as unknown as OplayState;
        this.#log({ dir: "in", message: compactState(this.#state) });
        this.#schedule();
        break;
      case "reject":
        this.#log({ dir: "in", message });
        this.#reject(message);
        break;
      default:
        break;
    }
  }

  #welcome(welcome: OplayWelcome): void {
    if (!this.#ticket) {
      this.#options.log?.("welcome without a ticket: the page reconnected");
    }
    this.#matchId = welcome.matchId;
    const cards = new Map<string, OplayCard>();
    for (const card of [
      ...welcome.cards,
      ...(this.#ticket?.human.cards ?? []),
      ...(this.#ticket?.cpu.cards ?? []),
    ]) {
      cards.set(card.code, card);
    }
    if (this.#ticket) {
      this.#match = { seat: welcome.seat, ticket: this.#ticket, cards };
      const { human, cpu } = this.#ticket;
      this.#unknown =
        this.#options.unknownCards?.([
          human.leader,
          ...human.deck,
          cpu.leader,
          ...cpu.deck,
        ]) ?? [];
    }
    this.#log({
      dir: "in",
      message: { t: "welcome", matchId: welcome.matchId, seat: welcome.seat },
    });
  }

  #reject(message: Record<string, unknown>): void {
    if (message.code === "alreadyInMatch") {
      const reason =
        typeof message.reason === "string" ? message.reason : "alreadyInMatch";
      this.#finish(null, `rejected: ${reason}`);
      return;
    }
    const last = this.#lastIntent;
    if (!last || message.reqId !== last.reqId) return;
    // A refusal that arrives after the state moved on answered a race (a
    // battle the page resolved first), not the decision now open.
    if (this.#state && this.#state.seq !== last.seq) return;
    if (this.#retryActivation(last.intent, message.reason)) return;
    this.#rejects++;
    if (last.fallback) {
      // The fallback is the last answer there is: the game cannot go on
      // from here, and even a concession is refused while a pending is open.
      const reason = typeof message.reason === "string" ? message.reason : "";
      this.#finish(null, `stuck: ${reason}`);
      return;
    }
    // A guess refused once is no better the second time.
    this.#refusals = this.#guessed ? MAX_REFUSALS : this.#refusals + 1;
    // The same state is open again: answer it anew, with the refused move
    // marked so the bridge does not offer it twice.
    this.#answered = -1;
    this.#schedule();
  }

  /**
   * Sends an activation refused for naming the wrong ability again with the
   * next index, up to the most abilities a card prints; true when it did.
   */
  #retryActivation(intent: OplayIntent, reason: unknown): boolean {
    if (intent.type !== "activateAbility") return false;
    if (typeof reason !== "string" || !reason.includes("[Activate: Main]")) {
      return false;
    }
    const index = Number(intent.abilityIndex) + 1;
    if (index > 4) return false;
    const last = this.#lastIntent!;
    void this.#sendIntent(
      { ...intent, abilityIndex: index },
      last.seq,
      last.fallback,
    );
    return true;
  }

  #schedule(): void {
    this.#working = this.#working
      .then(() => this.#act())
      .catch((error: unknown) => {
        this.#options.log?.(
          `decision failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  async #act(): Promise<void> {
    const state = this.#state;
    if (!state) return;
    const view = state.view;
    if (view.result.kind === "win") {
      this.#finish(view.result.winner, view.result.reason ?? "win");
      return;
    }
    const match = this.#match;
    if (!match || state.seq === this.#answered) return;
    if (this.#unknown.length > 0) {
      this.#answered = state.seq;
      if (this.#options.mode === "auto") {
        await this.concede(
          `cards the engine lacks: ${this.#unknown.join(", ")}`,
        );
      }
      return;
    }
    const decision = openDecision(view);
    if (!decision || decision.player !== match.seat) {
      this.#refusals = 0;
      return;
    }
    if (decision.kind === "resolve-battle" || decision.kind === "turn-order") {
      // Steps with nothing for the model to weigh. The page resolves a
      // battle itself when it is the one being driven, so it is given a
      // moment to before the battle is resolved from here.
      if (this.#options.mode === "assist") return;
      if (decision.kind === "resolve-battle") {
        await new Promise((resolve) => setTimeout(resolve, BATTLE_GRACE_MS));
        if (this.#state?.seq !== state.seq) return;
      }
      this.#answered = state.seq;
      await this.#sendIntent(fallbackIntent(decision, view), state.seq, true);
      return;
    }
    // Refusals count at one state; a new state is a new decision.
    if (this.#lastIntent && this.#lastIntent.seq !== state.seq) {
      this.#refusals = 0;
    }
    this.#answered = state.seq;
    this.#decisions++;
    const { intent, fallback } = await this.#answer(state, match, decision);
    if (this.#options.mode === "assist") return;
    await this.#sendIntent(intent, state.seq, fallback);
  }

  async #answer(
    state: OplayState,
    match: OplayMatch,
    decision: OplayDecision,
  ): Promise<{ intent: OplayIntent; fallback: boolean }> {
    const refused = this.#refusals;
    if (refused >= MAX_REFUSALS) {
      this.#fallbacks++;
      this.#refusals = 0;
      const intent = fallbackIntent(decision, state.view, state.offers?.facts);
      this.#log({ decision: decision.kind, fallback: "refused", intent });
      return { intent, fallback: true };
    }
    this.#guessed = false;
    const table = tableSnapshot(state, match);
    if (!table) {
      this.#fallbacks++;
      const intent = fallbackIntent(decision, state.view, state.offers?.facts);
      this.#log({ decision: decision.kind, fallback: "no snapshot", intent });
      return { intent, fallback: true };
    }
    const snapshot: TableSnapshot = {
      ...table.snapshot,
      ...(refused > 0 ? { refused: true, repeat: refused } : {}),
    };
    let picked: Decision;
    try {
      picked = await this.#options.decider.decide(snapshot);
    } catch (error) {
      picked = {
        move: {
          kind: "defer",
          reason: error instanceof Error ? error.message : String(error),
        },
        summary: "",
        offered: [],
      };
    }
    this.#guessed = picked.summary.startsWith("guessed");
    const intent = oplayIntent(picked.move, state, match, decision);
    const line = describe(picked.move, picked.summary);
    this.#options.onSuggestion?.(line);
    this.#log({
      decision: decision.kind,
      ...(decision.kind === "pending" ? { pending: decision.pending } : {}),
      move: picked.move,
      summary: picked.summary,
      ...(picked.value === undefined ? {} : { value: picked.value }),
      ...(intent ? {} : { fallback: "defer" }),
    });
    if (intent) return { intent, fallback: false };
    this.#fallbacks++;
    return {
      intent: fallbackIntent(decision, state.view, state.offers?.facts),
      fallback: true,
    };
  }

  /** The state moved on after an activation: its index was the right one. */
  #learnActivation(): void {
    const last = this.#lastIntent;
    if (last?.intent.type !== "activateAbility") return;
    if (this.#state?.seq !== last.seq) return;
    const code =
      this.#state.view.instances[String(last.intent.instanceId)]?.code;
    if (code) this.#activateIndex.set(code, Number(last.intent.abilityIndex));
  }

  async #sendIntent(
    intent: OplayIntent,
    seq: number,
    fallback = false,
  ): Promise<void> {
    if (intent.type === "activateAbility" && intent.abilityIndex === 0) {
      const code = this.#state?.view.instances[String(intent.instanceId)]?.code;
      const known = code ? this.#activateIndex.get(code) : undefined;
      if (known !== undefined) intent = { ...intent, abilityIndex: known };
    }
    const reqId = ++this.#reqId;
    this.#lastIntent = { reqId, seq, fallback, intent };
    await this.#options.send(JSON.stringify({ t: "intent", intent, reqId }));
  }

  /** Gives the match up, when it stops moving or cannot be answered. */
  async concede(why: string): Promise<void> {
    const match = this.#match;
    if (!match || this.#result) return;
    this.#log({ concede: why });
    await this.#sendIntent(
      { type: "concede", player: match.seat },
      this.#state?.seq ?? 0,
      true,
    );
  }

  /** The last state's seq, for a caller watching for a game that stopped moving. */
  get seq(): number {
    return this.#state?.seq ?? -1;
  }

  #finish(winner: 0 | 1 | null, reason: string): void {
    if (this.#result) return;
    this.#result = {
      matchId: this.#matchId,
      seat: this.#match?.seat ?? 0,
      winner,
      reason,
      turns: this.#state?.view.turnNumber ?? 0,
      decisions: this.#decisions,
      fallbacks: this.#fallbacks,
      rejects: this.#rejects,
      ...(this.#ticket ? { cpuDeck: this.#ticket.cpu.cpuDeckId } : {}),
      ...(this.#unknown.length > 0 ? { unknown: this.#unknown } : {}),
    };
    this.#log({ result: this.#result });
    this.#resolveDone?.(this.#result);
  }

  #log(entry: Record<string, unknown>): void {
    this.#options.onLog?.({ at: Date.now(), ...entry });
  }
}

function parse(frame: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(frame) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A state for the log without the null pendings and the per-turn bookkeeping
 * lists, which are most of each frame and none of what a reader wants.
 */
function compactState(state: OplayState): Record<string, unknown> {
  const view: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state.view)) {
    if (value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    view[key] = value;
  }
  return {
    t: "state",
    seq: state.seq,
    events: state.events,
    view,
    offers: state.offers,
  };
}

function describe(move: SimMove, summary: string): string {
  return (
    summary || (move.kind === "defer" ? `defer: ${move.reason}` : move.kind)
  );
}
