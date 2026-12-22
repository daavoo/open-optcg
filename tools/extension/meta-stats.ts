/**
 * Pure parser and same-origin fetcher for OPlayTCG meta stats slices
 * (`/api/meta/slice/en/<window>/<scope>`) and optional per-leader decklists
 * (`/api/meta/decks/en`).
 */
import type { MetaScope, MetaStatsStatus, MetaWindow } from "./messages.js";

export interface MetaCardMeta {
  n?: string;
  s?: string;
  c?: string[];
  t?: string;
  [key: string]: unknown;
}

export interface MetaLeaderRaw {
  l: string;
  g: number;
  w?: number;
  gf?: number;
  wf?: number;
  m?: unknown[];
  [key: string]: unknown;
}

export interface MetaSliceRaw {
  n: number;
  firstWins?: number;
  leadersSeen?: number;
  leaders: MetaLeaderRaw[];
  [key: string]: unknown;
}

export interface MetaSliceApiResponse {
  v?: number;
  gen?: string;
  slice?: MetaSliceRaw;
  cards?: Record<string, MetaCardMeta>;
}

export interface MetaDecksApiResponse {
  v?: number;
  gen?: string;
  decks?: Record<string, unknown>;
  ap?: Record<string, unknown>;
  cards?: Record<string, MetaCardMeta>;
}

export interface MetaLeaderSummary {
  code: string;
  name: string;
  colors: string[];
  games: number;
  wins: number;
  firstGames: number;
  firstWins: number;
  winRate: number;
  adjWinRate: number;
  playRate: number;
  rank: number;
}

export interface MetaStatsBundle {
  source: "https://oplaytcg.com/en/meta-stats";
  mode: string;
  window: string;
  scope: MetaScope;
  sliceWindow: MetaWindow;
  generatedAt: string;
  retrievedAt: string;
  gamesAnalyzed: number;
  firstWins: number;
  leadersSeen: number;
  leaders: MetaLeaderSummary[];
  slice: MetaSliceRaw;
  cards: Record<string, MetaCardMeta>;
  decks?: Record<string, unknown>;
  ap?: Record<string, unknown>;
}

export interface BuildMetaStatsBundleParams {
  sliceResponse: MetaSliceApiResponse;
  decksResponse?: MetaDecksApiResponse;
  window: MetaWindow;
  scope: MetaScope;
  now?: Date;
}

export interface HarvestMetaStatsOptions {
  window?: MetaWindow;
  scope?: MetaScope;
  includeDecks?: boolean;
  fetchFn?: typeof fetch;
  onProgress?: (status: MetaStatsStatus) => void;
  now?: Date;
}

export interface HarvestMetaStatsResult {
  bundle: MetaStatsBundle;
  filename: string;
}

export const META_STATS_STATUS_STORAGE_KEY = "metaStatsDownloadStatus";

const SCOPE_LABELS: Record<MetaScope, string> = {
  ranked: "Ranked",
  top20: "Top 20%",
  casual: "Casual",
  all: "All",
};

const WINDOW_LABELS: Record<MetaWindow, string> = {
  d7: "7d",
  d30: "30d",
  fmt: "format",
};

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * Normalizes a `/api/meta/slice/en/<window>/<scope>` response (and optional
 * `/api/meta/decks/en` response) into an `oplay-meta-stats.json`-compatible
 * bundle that also preserves full matchups, card metadata, and decklists.
 */
export function buildMetaStatsBundle(
  params: BuildMetaStatsBundleParams,
): MetaStatsBundle {
  const { sliceResponse, decksResponse, window, scope } = params;
  const slice = sliceResponse.slice;
  if (!slice || typeof slice.n !== "number" || !Array.isArray(slice.leaders)) {
    throw new Error("Invalid meta stats slice payload.");
  }

  const cards: Record<string, MetaCardMeta> = {
    ...(sliceResponse.cards ?? {}),
    ...(decksResponse?.cards ?? {}),
  };

  const matches = slice.n;
  const leaders: MetaLeaderSummary[] = slice.leaders
    .map((entry) => {
      const code = entry.l;
      const games = entry.g;
      const wins = typeof entry.w === "number" ? entry.w : 0;
      const firstGames = typeof entry.gf === "number" ? entry.gf : 0;
      const firstWins = typeof entry.wf === "number" ? entry.wf : 0;
      const winRate = games > 0 ? roundTo(wins / games, 3) : 0;
      const playRate = matches > 0 ? roundTo(games / (2 * matches), 4) : 0;
      const meta = cards[code];
      return {
        code,
        name: typeof meta?.n === "string" ? meta.n : "",
        colors: Array.isArray(meta?.c)
          ? meta.c.filter((c): c is string => typeof c === "string")
          : [],
        games,
        wins,
        firstGames,
        firstWins,
        winRate,
        adjWinRate: winRate,
        playRate,
        rank: 0,
      };
    })
    .sort((a, b) => b.games - a.games || a.code.localeCompare(b.code));

  for (let i = 0; i < leaders.length; i++) {
    leaders[i]!.rank = i + 1;
  }

  const now = params.now ?? new Date();
  const generatedAt =
    typeof sliceResponse.gen === "string"
      ? sliceResponse.gen
      : now.toISOString();
  const retrievedAt = now.toISOString().slice(0, 10);

  const bundle: MetaStatsBundle = {
    source: "https://oplaytcg.com/en/meta-stats",
    mode: SCOPE_LABELS[scope],
    window: WINDOW_LABELS[window],
    scope,
    sliceWindow: window,
    generatedAt,
    retrievedAt,
    gamesAnalyzed: matches,
    firstWins: typeof slice.firstWins === "number" ? slice.firstWins : 0,
    leadersSeen:
      typeof slice.leadersSeen === "number"
        ? slice.leadersSeen
        : leaders.length,
    leaders,
    slice,
    cards,
  };

  if (decksResponse) {
    const rawDecks = decksResponse.decks ?? {};
    const rawAp = decksResponse.ap ?? {};
    const decks: Record<string, unknown> = {};
    const ap: Record<string, unknown> = {};
    for (const leader of leaders) {
      const exactKey = `${window}|${scope}|${leader.code}`;
      const fallbackKey = `all|${scope}|${leader.code}`;
      if (exactKey in rawDecks) {
        decks[leader.code] = rawDecks[exactKey];
      } else if (fallbackKey in rawDecks) {
        decks[leader.code] = rawDecks[fallbackKey];
      }
      if (exactKey in rawAp) {
        ap[leader.code] = rawAp[exactKey];
      } else if (fallbackKey in rawAp) {
        ap[leader.code] = rawAp[fallbackKey];
      }
    }
    bundle.decks = decks;
    if (Object.keys(ap).length > 0) {
      bundle.ap = ap;
    }
  }

  return bundle;
}

/**
 * Fetches an OPlayTCG meta stats slice (and optionally per-leader decklists
 * and card usage rates) from the same-origin JSON endpoints.
 */
export async function harvestMetaStats(
  options: HarvestMetaStatsOptions = {},
): Promise<HarvestMetaStatsResult> {
  const window: MetaWindow = options.window ?? "d7";
  const scope: MetaScope = options.scope ?? "ranked";
  const includeDecks = options.includeDecks ?? false;
  const fetchFn = options.fetchFn ?? fetch;
  const emit = options.onProgress ?? (() => undefined);

  emit({ state: "slice", at: Date.now() });

  const sliceUrl = `https://oplaytcg.com/api/meta/slice/en/${window}/${scope}`;
  const sliceRes = await fetchFn(sliceUrl, {
    cache: "no-store",
    credentials: "include",
  });
  if (!sliceRes.ok) {
    throw new Error(`Meta slice request failed with HTTP ${sliceRes.status}.`);
  }
  const sliceResponse = (await sliceRes.json()) as MetaSliceApiResponse;

  // Validate early so we don't fetch the larger decks bundle on bad input.
  const baseBundle = buildMetaStatsBundle({
    sliceResponse,
    window,
    scope,
    ...(options.now ? { now: options.now } : {}),
  });

  let bundle = baseBundle;
  if (includeDecks) {
    emit({
      state: "decks",
      leaders: baseBundle.leaders.length,
      gamesAnalyzed: baseBundle.gamesAnalyzed,
      decksIncluded: true,
      at: Date.now(),
    });
    const decksRes = await fetchFn("https://oplaytcg.com/api/meta/decks/en", {
      cache: "no-store",
      credentials: "include",
    });
    if (!decksRes.ok) {
      throw new Error(
        `Meta decks request failed with HTTP ${decksRes.status}.`,
      );
    }
    const decksResponse = (await decksRes.json()) as MetaDecksApiResponse;
    bundle = buildMetaStatsBundle({
      sliceResponse,
      decksResponse,
      window,
      scope,
      ...(options.now ? { now: options.now } : {}),
    });
  }

  const filename = `oplaytcg-meta-stats-${window}-${scope}-${bundle.retrievedAt}.json`;
  return { bundle, filename };
}
