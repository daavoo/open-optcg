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
  pendingCandidates,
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
  /**
   * The ability index OPlayTCG took for each card's [Activate: Main], by
   * printed number, shared by a run's sessions so a card's index is found
   * once rather than once per game.
   */
  activateIndex?: Map<string, number>;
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
    | {
        reqId: number;
        seq: number;
        fallback: boolean;
        intent: OplayIntent;
        /** The engine's summary of the move it performs, when the model chose it. */
        summary?: string;
      }
    | undefined;
  /**
   * OPlayTCG numbers every ability on a card, and the engine's activation
   * does not say which is its [Activate: Main]: found by trying, and kept.
   */
  readonly #activateIndex: Map<string, number>;
  /** Moves refused this turn (`TableSnapshot.withheld`). */
  #withheld = { turn: -1, moves: new Set<string>() };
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
    this.#activateIndex = options.activateIndex ?? new Map<string, number>();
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
    if (
      this.#retryActivation(last.intent, message) ||
      this.#retryCount(last.intent, message)
    ) {
      return;
    }
    this.#rejects++;
    if (last.fallback) {
      // The fallback is the last answer there is: the game cannot go on
      // from here, and even a concession is refused while a pending is open.
      const reason = typeof message.reason === "string" ? message.reason : "";
      this.#finish(null, `stuck: ${reason}`);
      return;
    }
    if (last.summary && !this.#guessed) {
      const turn = this.#state?.view.turnNumber ?? -1;
      if (this.#withheld.turn !== turn) {
        this.#withheld = { turn, moves: new Set() };
      }
      this.#withheld.moves.add(last.summary);
    }
    // A guess refused once is no better the second time.
    this.#refusals = this.#guessed ? MAX_REFUSALS : this.#refusals + 1;
    // The same state is open again: answer it anew, with the refused move
    // marked so the bridge does not offer it twice.
    this.#answered = -1;
    this.#schedule();
  }

  /**
   * Sends a refused activation again when the refusal says how to put it
   * right; true when it did. OPlayTCG wants the ability by its index among
   * the card's printed ones (tried in turn, up to the most a card prints),
   * and a cost paid with cards named in the activation itself, where the
   * engine asks for them after it (paid with the cheapest of the hand).
   */
  #retryActivation(
    intent: OplayIntent,
    message: Record<string, unknown>,
  ): boolean {
    if (intent.type !== "activateAbility") return false;
    const last = this.#lastIntent!;
    const resend = (next: OplayIntent): true => {
      void this.#sendIntent(next, last.seq, last.fallback, last.summary);
      return true;
    };
    if (message.code === "notActivateMain") {
      const index = Number(intent.abilityIndex) + 1;
      return index <= 4 && resend({ ...intent, abilityIndex: index });
    }
    const count = costCount(message);
    if (count === undefined || intent.costCardInstanceIds) return false;
    const view = this.#state?.view;
    if (!view) return false;
    const facts = this.#state?.offers?.facts ?? {};
    const hand = view.players[String(intent.player) as "0" | "1"].hand
      .filter((id) => id !== intent.instanceId)
      .sort((a, b) => (facts[a]?.c ?? 0) - (facts[b]?.c ?? 0));
    if (hand.length < count) return false;
    return resend({ ...intent, costCardInstanceIds: hand.slice(0, count) });
  }

  /**
   * Sends a pending's answer again topped up to the count its refusal names
   * ("choose exactly 2 cards"), from the pending's own candidates, cheapest
   * first; true when it did. The count is a field the pendings name in more
   * ways than the adapter can know, and the refusal always states it.
   */
  #retryCount(intent: OplayIntent, message: Record<string, unknown>): boolean {
    const count = requiredByRefusal(message);
    const state = this.#state;
    if (count === undefined || !state) return false;
    const decision = openDecision(state.view);
    if (decision?.kind !== "pending") return false;
    const field =
      ID_FIELDS.find((name) => Array.isArray(intent[name])) ??
      (intent.type === "resolveActivationCost" && intent.pay === true
        ? "costCardInstanceIds"
        : undefined);
    if (!field) return false;
    const chosen = Array.isArray(intent[field])
      ? (intent[field] as string[])
      : [];
    if (chosen.length >= count) return false;
    const facts = state.offers?.facts ?? {};
    const extra = pendingCandidates(
      state.view,
      decision.value,
      decision.pending,
    )
      .filter((id) => !chosen.includes(id))
      .sort((a, b) => (facts[a]?.c ?? 0) - (facts[b]?.c ?? 0))
      .slice(0, count - chosen.length);
    if (chosen.length + extra.length < count) return false;
    const last = this.#lastIntent!;
    void this.#sendIntent(
      { ...intent, [field]: [...chosen, ...extra] },
      last.seq,
      last.fallback,
      last.summary,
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
    const { intent, fallback, summary } = await this.#answer(
      state,
      match,
      decision,
    );
    if (this.#options.mode === "assist") return;
    await this.#sendIntent(intent, state.seq, fallback, summary);
  }

  async #answer(
    state: OplayState,
    match: OplayMatch,
    decision: OplayDecision,
  ): Promise<{ intent: OplayIntent; fallback: boolean; summary?: string }> {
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
    const withheld =
      this.#withheld.turn === state.view.turnNumber
        ? [...this.#withheld.moves]
        : [];
    const snapshot: TableSnapshot = {
      ...table.snapshot,
      ...(refused > 0 ? { refused: true, repeat: refused } : {}),
      ...(withheld.length > 0 ? { withheld } : {}),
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
    if (intent) return { intent, fallback: false, summary: picked.summary };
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
    summary?: string,
  ): Promise<void> {
    if (intent.type === "activateAbility" && intent.abilityIndex === 0) {
      const code = this.#state?.view.instances[String(intent.instanceId)]?.code;
      const known = code ? this.#activateIndex.get(code) : undefined;
      if (known !== undefined) intent = { ...intent, abilityIndex: known };
    }
    const reqId = ++this.#reqId;
    this.#lastIntent = {
      reqId,
      seq,
      fallback,
      intent,
      ...(summary ? { summary } : {}),
    };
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

/** The fields an answer names its chosen cards in, by pending. */
const ID_FIELDS = [
  "chosenInstanceIds",
  "cardInstanceIds",
  "costCardInstanceIds",
  "lifeCardInstanceIds",
  "targetInstanceIds",
] as const;

/**
 * The number of cards a refusal says the answer must have: its `n` param
 * when it carries one, else the number in a refusal with no code or a
 * `mustPick...` one ("exactly 2 card(s)"); undefined for any other refusal.
 */
function requiredByRefusal(
  message: Record<string, unknown>,
): number | undefined {
  const params = message.params as { n?: unknown } | null | undefined;
  if (typeof params?.n === "number") return params.n;
  const code = typeof message.code === "string" ? message.code : "";
  if (code && !code.startsWith("mustPick")) return undefined;
  const reason = typeof message.reason === "string" ? message.reason : "";
  const match = /(\d+)/.exec(reason);
  return match ? Number(match[1]) : undefined;
}

/**
 * How many cards a refused activation's cost asks for. The refusal for it has
 * no code, so its count is read from its params or its text ("... exactly 2
 * card(s) for the cost").
 */
function costCount(message: Record<string, unknown>): number | undefined {
  const params = message.params as { n?: unknown } | null | undefined;
  if (typeof params?.n === "number") return params.n;
  const reason = typeof message.reason === "string" ? message.reason : "";
  if (!/cost/i.test(reason)) return undefined;
  const match = /(\d+)/.exec(reason);
  return match ? Number(match[1]) : undefined;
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
