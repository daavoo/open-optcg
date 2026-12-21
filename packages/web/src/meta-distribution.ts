import {
  SELECTABLE_DECK_IDS,
  findDeckManifest,
  recommendedDeckFor,
} from "@one-piece-sim/decks";
import { nextInt, seedRng, type RngState } from "@one-piece-sim/protocol";
import { defaultDeckFor } from "./deck-builds-view.js";
import {
  builtInDeckStandings,
  type DeckStandings,
} from "./deck-standings.js";

export const META_SNAPSHOT = {
  source: "OPlayTCG Ranked",
  window: "7d",
  format: "OP18",
  retrievedAt: "2026-12-19",
  gamesAnalyzed: 532970,
} as const;

export const META_LEADER_SHARES: Readonly<Record<string, number>> = {
  "OP18-060": 0.0884,
  "ST38-001": 0.0827,
  "OP18-079": 0.0788,
  "OP17-039": 0.0745,
  "OP09-042": 0.0702,
  "OP18-021": 0.0536,
  "EB05-010": 0.053,
  "OP14-001": 0.0469,
  "ST10-002": 0.0384,
  "OP13-004": 0.0317,
  "OP13-001": 0.0275,
  "OP18-022": 0.0262,
  "OP15-058": 0.021,
  "OP18-041": 0.0185,
  "ST37-001": 0.0183,
  "OP18-001": 0.0181,
  "OP09-081": 0.0166,
  "ST30-001": 0.0162,
  "OP10-003": 0.0147,
  "OP05-098": 0.0128,
  "OP17-020": 0.0128,
  "OP14-041": 0.0112,
  "OP17-058": 0.0102,
  "OP16-001": 0.0101,
  "P-163": 0.0091,
  "OP13-079": 0.008,
  "OP17-001": 0.0079,
  "OP17-079": 0.0072,
  "OP11-041": 0.0059,
  "OP11-040": 0.0055,
  "OP17-099": 0.0055,
  "OP12-081": 0.0049,
  "OP12-061": 0.0045,
  "EB03-001": 0.0043,
  "OP16-022": 0.0041,
  "OP16-079": 0.0041,
  "OP13-002": 0.0041,
  "OP09-062": 0.0039,
  "OP13-003": 0.0038,
  "EB04-001": 0.0036,
  "ST29-001": 0.0034,
  "OP15-022": 0.0031,
  "OP12-020": 0.0028,
  "OP05-002": 0.0027,
  "OP14-080": 0.0024,
  "OP10-099": 0.0021,
  "ST13-001": 0.0021,
  "OP11-022": 0.002,
  "ST21-001": 0.0019,
  "OP11-001": 0.0019,
  "OP15-001": 0.0019,
  "OP09-061": 0.0019,
  "OP16-041": 0.0018,
  "OP16-080": 0.0018,
  "OP13-100": 0.0017,
  "OP12-040": 0.0017,
  "OP14-079": 0.0017,
  "OP06-022": 0.0015,
  "OP15-098": 0.0015,
  "ST12-001": 0.0013,
  "OP09-001": 0.0013,
  "OP14-060": 0.0011,
  "EB02-010": 0.0011,
  "OP08-058": 0.0011,
  "OP07-019": 0.001,
  "OP12-041": 0.001,
  "OP08-002": 0.001,
  "OP11-062": 0.001,
};

export const DEFAULT_SURPRISE_RATE = 0.15;

export type OpponentSource = "meta" | "surprise" | "edited";

export interface TournamentOpponentDraft {
  id: string;
  name: string;
  leader: string;
  deckId: string;
  metaShare: number;
  source: OpponentSource;
}

export function metaSharePercent(leader: string): number {
  return (META_LEADER_SHARES[leader] ?? 0) * 100;
}

export function supportedLeadersList(): string[] {
  const seen = new Set<string>();
  const leaders: string[] = [];
  for (const deckId of SELECTABLE_DECK_IDS) {
    const manifest = findDeckManifest(deckId);
    if (!manifest || seen.has(manifest.leader)) continue;
    seen.add(manifest.leader);
    leaders.push(manifest.leader);
  }
  return leaders;
}

export function bestDeckForLeader(
  leader: string,
  standings: DeckStandings | null = builtInDeckStandings(),
): string {
  const deckId =
    defaultDeckFor(leader, standings) ??
    recommendedDeckFor(leader) ??
    SELECTABLE_DECK_IDS.find(
      (id) => findDeckManifest(id)?.leader === leader,
    );
  if (!deckId) {
    throw new Error(`No selectable deck found for leader ${leader}.`);
  }
  return deckId;
}

const SURPRISE_SCALE = 10_000;

function pickWeightedLeader(
  pool: readonly { leader: string; weight: number }[],
  totalWeight: number,
  rngState: RngState,
): { leader: string; state: RngState } {
  const draw = nextInt(rngState, totalWeight);
  let cursor = draw.value;
  for (const entry of pool) {
    if (cursor < entry.weight) {
      return { leader: entry.leader, state: draw.state };
    }
    cursor -= entry.weight;
  }
  return { leader: pool.at(-1)!.leader, state: draw.state };
}

export function sampleTournamentOpponents(
  count: number,
  seed: string,
  standings: DeckStandings | null = builtInDeckStandings(),
  surpriseRate: number = DEFAULT_SURPRISE_RATE,
): TournamentOpponentDraft[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Expected a positive integer opponent count, got ${count}.`);
  }
  const allLeaders = supportedLeadersList();
  if (allLeaders.length === 0) {
    throw new Error("No supported leaders are available.");
  }
  const metaPool = allLeaders
    .map((leader) => ({
      leader,
      weight: Math.round((META_LEADER_SHARES[leader] ?? 0) * SURPRISE_SCALE),
    }))
    .filter((entry) => entry.weight > 0);
  const totalWeight = metaPool.reduce((sum, entry) => sum + entry.weight, 0);
  const clampedRate = Math.max(0, Math.min(1, surpriseRate));
  const surpriseThreshold = Math.round(clampedRate * SURPRISE_SCALE);

  let rng = seedRng(seed);
  const opponents: TournamentOpponentDraft[] = [];

  for (let index = 0; index < count; index += 1) {
    const roll = nextInt(rng, SURPRISE_SCALE);
    rng = roll.state;
    const isSurprise = totalWeight <= 0 || roll.value < surpriseThreshold;

    let leader: string;
    if (isSurprise) {
      const pick = nextInt(rng, allLeaders.length);
      rng = pick.state;
      leader = allLeaders[pick.value]!;
    } else {
      const pick = pickWeightedLeader(metaPool, totalWeight, rng);
      rng = pick.state;
      leader = pick.leader;
    }

    opponents.push({
      id: `ai-${index + 1}`,
      name: `AI ${index + 1}`,
      leader,
      deckId: bestDeckForLeader(leader, standings),
      metaShare: META_LEADER_SHARES[leader] ?? 0,
      source: isSurprise ? "surprise" : "meta",
    });
  }

  return opponents;
}
