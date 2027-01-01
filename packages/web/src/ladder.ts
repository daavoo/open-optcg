/**
 * Casual and ranked play against the learned model, on a hosted build.
 *
 * Both deal a random bot from the build's opponent list. Casual is dealt here,
 * in the page, and nothing about the game leaves the browser. Ranked is dealt
 * by the ladder's Worker (packages/ladder), which picks the seed and the bot so
 * neither can be shopped for, and the finished game goes back to it to be
 * rated and, after the nightly check, published without any player id.
 *
 * Only a build made with `--ladder` has a config; every other build's
 * `ladderConfig()` is null and none of this is reachable.
 */
import { STANDARD_TIME_LIMIT, type PlayerId } from "@one-piece-sim/protocol";
import type {
  DeckList,
  FinishRequest,
  FinishResponse,
  LadderConfig,
  LadderView,
  LadderRow,
  StartResponse,
} from "@one-piece-sim/ladder";
import type { DeckManifest } from "@one-piece-sim/decks";
import type { MatchConfig } from "./controller.js";
import type { StorageLike } from "./match-resume.js";

declare const __LADDER__: LadderConfig | null | undefined;

export function ladderConfig(): LadderConfig | null {
  return typeof __LADDER__ !== "undefined" ? __LADDER__ : null;
}

/** What the player is sitting down with, and against. */
export interface LadderDeal {
  seed: string;
  humanDeck: string;
  /** The list, when the player's deck is one they built. */
  humanList?: DeckManifest;
  botDeck: string;
  startingPlayer: PlayerId | "random";
}

/**
 * The match config for a casual or ranked game.
 *
 * Shared with the nightly job (tools/ladder-verify.ts), which rebuilds the game
 * from this and the reported actions: the two must agree on every field, or a
 * fair game fails its replay. The human is always `p1`.
 */
export function ladderMatchConfig(deal: LadderDeal): MatchConfig {
  return {
    p1Deck: deal.humanDeck,
    p2Deck: deal.botDeck,
    ...(deal.humanList ? { p1CustomDeck: deal.humanList } : {}),
    p1Controller: "human",
    p2Controller: "scorer",
    seed: deal.seed,
    startingPlayer: deal.startingPlayer,
    timeLimit: { ...STANDARD_TIME_LIMIT },
  };
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

/** A casual deal: a bot from the same list ranked uses, a seed from this page. */
export function casualDeal(
  config: LadderConfig,
  humanDeck: string,
  humanList?: DeckManifest,
): LadderDeal {
  const pick =
    crypto.getRandomValues(new Uint32Array(1))[0]! % config.opponents.length;
  return {
    seed: `casual-${randomHex(16)}`,
    humanDeck,
    ...(humanList ? { humanList } : {}),
    botDeck: config.opponents[pick]!.deck,
    startingPlayer: "random",
  };
}

export const PLAYER_KEY = "open-optcg.ladder-key";

/**
 * This browser's ladder key, made on first use.
 *
 * 32 random bytes that stand in for an account: the Worker stores only their
 * sha256, so whoever holds the key is the player, and a player who clears
 * site data starts over under a new one. Null where storage is blocked, which
 * leaves casual play untouched.
 */
export function playerKey(storage: StorageLike): string | null {
  try {
    const kept = storage.getItem(PLAYER_KEY);
    if (kept && /^[0-9a-f]{64}$/.test(kept)) return kept;
    const made = randomHex(32);
    storage.setItem(PLAYER_KEY, made);
    return storage.getItem(PLAYER_KEY) === made ? made : null;
  } catch {
    return null;
  }
}

export function forgetPlayerKey(storage: StorageLike): void {
  try {
    storage.removeItem(PLAYER_KEY);
  } catch {
    // Storage blocked: there is no key to forget.
  }
}

async function call<T>(
  key: string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok)
    throw new Error(parsed.error ?? `The ladder answered ${response.status}.`);
  return parsed;
}

export const ladderApi = {
  view: (key: string | null) => call<LadderView>(key, "GET", "/api/ladder"),
  claimName: (key: string, name: string) =>
    call<LadderRow>(key, "POST", "/api/player", { name }),
  forget: (key: string) => call<unknown>(key, "DELETE", "/api/player"),
  start: (key: string, build: string, deck: string, list?: DeckList) =>
    call<StartResponse>(key, "POST", "/api/match", {
      build,
      deck,
      ...(list ? { list } : {}),
    }),
  finish: (key: string, matchId: string, report: FinishRequest) =>
    call<FinishResponse>(key, "POST", `/api/match/${matchId}/finish`, report),
};

/**
 * The human's chess clock: one bank for the whole game, running only while a
 * decision is theirs.
 *
 * Wall time lives here rather than in the engine, which must not read it, and
 * every method takes `now` so a test can spend fifteen minutes in one line.
 * The bot has no clock: it answers in well under a second, and a clock it
 * cannot run out is a clock nobody needs to draw.
 */
export class HumanClock {
  #spent = 0;
  #since: number | null = null;

  constructor(readonly bankMs: number) {}

  /** Run the clock when the decision is the human's, stop it when it is not. */
  update(humanToAct: boolean, now: number): void {
    if (humanToAct && this.#since === null) this.#since = now;
    if (!humanToAct && this.#since !== null) {
      this.#spent += now - this.#since;
      this.#since = null;
    }
  }

  get running(): boolean {
    return this.#since !== null;
  }

  remaining(now: number): number {
    const live = this.#since === null ? 0 : now - this.#since;
    return Math.max(0, this.bankMs - this.#spent - live);
  }

  expired(now: number): boolean {
    return this.remaining(now) === 0;
  }
}

/** `m:ss` for a clock face. */
export function clockFace(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
