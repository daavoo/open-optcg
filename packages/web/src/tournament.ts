import type { DeckManifest } from "@one-piece-sim/decks";
import { seedRng, shuffle } from "@one-piece-sim/protocol";
import { deckManifestFor, type SavedDeck } from "./deck-labels.js";
import type { StorageLike } from "./match-resume.js";
import {
  metaSharePercent,
  type OpponentSource,
  type TournamentOpponentDraft,
} from "./meta-distribution.js";

export const TOURNAMENT_OPPONENT_COUNTS = [1, 7, 31] as const;
export type TournamentOpponentCount =
  (typeof TOURNAMENT_OPPONENT_COUNTS)[number];

export const YOU = 0;
export const BYE = -2;
export const DOUBLE_LOSS = -1;
export const WIN_POINTS = 3;
export const OMW_FLOOR = 1 / 3;
export const TOURNAMENT_STORAGE_KEY = "open-optcg.tournament";

const TIEBREAK_EPSILON = 1e-9;

export interface TournamentPlayer {
  readonly seat: number;
  readonly name: string;
  readonly deckId: string;
  readonly deck: DeckManifest;
  readonly leader: string;
  readonly source: OpponentSource | "you";
  readonly metaShare: number;
  dropped: boolean;
}

export interface TournamentTable {
  readonly a: number;
  readonly b: number;
  winner: number | null;
}

export interface LossPrompt {
  readonly round: number;
  readonly opponentSeat: number;
  readonly wins: number;
  readonly losses: number;
}

export interface SwissTournament {
  readonly seed: string;
  readonly roundCount: number;
  readonly players: readonly TournamentPlayer[];
  readonly rounds: TournamentTable[][];
  readonly tiebreakOrder: readonly number[];
  abandoned: boolean;
  pendingLossDecision: LossPrompt | null;
}

export function tournamentRoundCount(totalPlayers: number): number {
  return Math.max(1, Math.ceil(Math.log2(totalPlayers)));
}

export function createSwissTournament(
  seed: string,
  yourDeck: { deckId: string; manifest: DeckManifest },
  opponents: readonly TournamentOpponentDraft[],
  savedDecks: Record<string, SavedDeck>,
): SwissTournament {
  if (opponents.length < 1 || opponents.length > 31) {
    throw new Error(
      `A Swiss tournament seats 1 to 31 AI opponents, not ${opponents.length}.`,
    );
  }
  const you: TournamentPlayer = {
    seat: YOU,
    name: "You",
    deckId: yourDeck.deckId,
    deck: yourDeck.manifest,
    leader: yourDeck.manifest.leader,
    source: "you",
    metaShare: metaSharePercent(yourDeck.manifest.leader) / 100,
    dropped: false,
  };
  const others: TournamentPlayer[] = opponents.map((opponent, index) => {
    const manifest = deckManifestFor(opponent.deckId, savedDecks);
    if (!manifest) {
      throw new Error(`Deck "${opponent.deckId}" for ${opponent.name} was not found.`);
    }
    return {
      seat: index + 1,
      name: opponent.name,
      deckId: opponent.deckId,
      deck: manifest,
      leader: manifest.leader,
      source: opponent.source,
      metaShare: opponent.metaShare,
      dropped: false,
    };
  });
  const players = [you, ...others];
  const seats = players.map((player) => player.seat);
  const tiebreakOrder = shuffle(seats, seedRng(`${seed}:tiebreak`)).items;

  const tournament: SwissTournament = {
    seed,
    roundCount: tournamentRoundCount(players.length),
    players,
    rounds: [],
    tiebreakOrder,
    abandoned: false,
    pendingLossDecision: null,
  };
  tournament.rounds.push(pairNextRound(tournament));
  return tournament;
}

export function wins(tournament: SwissTournament, seat: number): number {
  return tournament.rounds
    .flat()
    .filter((table) => table.winner === seat).length;
}

export function losses(tournament: SwissTournament, seat: number): number {
  return tournament.rounds
    .flat()
    .filter(
      (table) =>
        (table.a === seat || table.b === seat) &&
        table.winner !== null &&
        table.winner !== seat,
    ).length;
}

export function matchPoints(tournament: SwissTournament, seat: number): number {
  return wins(tournament, seat) * WIN_POINTS;
}

function playedOpponents(tournament: SwissTournament, seat: number): number[] {
  return tournament.rounds
    .flat()
    .filter((table) => table.winner !== null && table.b !== BYE)
    .flatMap((table) =>
      table.a === seat ? [table.b] : table.b === seat ? [table.a] : [],
    );
}

export function matchWinRate(
  tournament: SwissTournament,
  seat: number,
): number {
  const won = wins(tournament, seat);
  const played = won + losses(tournament, seat);
  return played ? Math.max(OMW_FLOOR, won / played) : OMW_FLOOR;
}

export function opponentMatchWinRate(
  tournament: SwissTournament,
  seat: number,
): number {
  const faced = playedOpponents(tournament, seat);
  if (!faced.length) return 0;
  return (
    faced.reduce((sum, opp) => sum + matchWinRate(tournament, opp), 0) /
    faced.length
  );
}

export function opponentOpponentMatchWinRate(
  tournament: SwissTournament,
  seat: number,
): number {
  const faced = playedOpponents(tournament, seat);
  if (!faced.length) return 0;
  return (
    faced.reduce((sum, opp) => sum + opponentMatchWinRate(tournament, opp), 0) /
    faced.length
  );
}

function compareFloatDesc(a: number, b: number): number {
  if (Math.abs(a - b) <= TIEBREAK_EPSILON) return 0;
  return b - a;
}

export function standings(tournament: SwissTournament): number[] {
  return tournament.players
    .map((player) => player.seat)
    .sort((x, y) => {
      const pointDiff = matchPoints(tournament, y) - matchPoints(tournament, x);
      if (pointDiff !== 0) return pointDiff;

      const omwDiff = compareFloatDesc(
        opponentMatchWinRate(tournament, x),
        opponentMatchWinRate(tournament, y),
      );
      if (omwDiff !== 0) return omwDiff;

      const oomwDiff = compareFloatDesc(
        opponentOpponentMatchWinRate(tournament, x),
        opponentOpponentMatchWinRate(tournament, y),
      );
      if (oomwDiff !== 0) return oomwDiff;

      return (
        tournament.tiebreakOrder.indexOf(x) -
        tournament.tiebreakOrder.indexOf(y)
      );
    });
}

export function roundComplete(round: readonly TournamentTable[]): boolean {
  return round.every((table) => table.winner !== null);
}

export function tournamentComplete(tournament: SwissTournament): boolean {
  return (
    tournament.abandoned ||
    (tournament.rounds.length >= tournament.roundCount &&
      roundComplete(tournament.rounds.at(-1)!))
  );
}

export function champion(tournament: SwissTournament): number | null {
  if (!tournamentComplete(tournament) || tournament.abandoned) return null;
  return standings(tournament)[0] ?? null;
}

export function yourTable(tournament: SwissTournament): TournamentTable | null {
  const current = tournament.rounds.at(-1);
  if (!current) return null;
  return current.find((table) => table.a === YOU || table.b === YOU) ?? null;
}

export function yourOpponent(tournament: SwissTournament): number | null {
  const table = yourTable(tournament);
  if (!table || table.b === BYE) return null;
  return table.a === YOU ? table.b : table.a;
}

export function pendingAiTables(
  tournament: SwissTournament,
): TournamentTable[] {
  const current = tournament.rounds.at(-1);
  if (!current) return [];
  return current.filter(
    (table) => table.winner === null && table.a !== YOU && table.b !== YOU,
  );
}

function pairNextRound(tournament: SwissTournament): TournamentTable[] {
  const roundNumber = tournament.rounds.length + 1;
  const activeSeats = tournament.players
    .filter((player) => !player.dropped)
    .map((player) => player.seat);

  let order: number[];
  if (roundNumber === 1) {
    order = shuffle(
      activeSeats,
      seedRng(`${tournament.seed}:round-1`),
    ).items;
  } else {
    const buckets = new Map<number, number[]>();
    for (const seat of activeSeats) {
      const pts = matchPoints(tournament, seat);
      const bucket = buckets.get(pts);
      if (bucket) bucket.push(seat);
      else buckets.set(pts, [seat]);
    }
    const sortedPoints = [...buckets.keys()].sort((a, b) => b - a);
    let rng = seedRng(`${tournament.seed}:round-${roundNumber}`);
    order = [];
    for (const pts of sortedPoints) {
      const shuffled = shuffle(buckets.get(pts)!, rng);
      rng = shuffled.state;
      order.push(...shuffled.items);
    }
  }

  const met = new Set(
    tournament.rounds
      .flat()
      .filter((table) => table.b !== BYE)
      .flatMap((table) => [`${table.a}:${table.b}`, `${table.b}:${table.a}`]),
  );

  const pair = (
    left: number[],
    allowRematch: boolean,
  ): TournamentTable[] | null => {
    if (!left.length) return [];
    const [first, ...rest] = left;
    for (const other of rest) {
      if (!allowRematch && met.has(`${first}:${other}`)) continue;
      const tail = pair(
        rest.filter((seat) => seat !== other),
        allowRematch,
      );
      if (tail) return [{ a: first!, b: other, winner: null }, ...tail];
    }
    return null;
  };

  const hadBye = new Set(
    tournament.rounds
      .flat()
      .filter((table) => table.b === BYE)
      .map((table) => table.a),
  );
  const byeCandidates: Array<number | null> =
    order.length % 2 === 0
      ? [null]
      : [...order]
          .reverse()
          .filter((seat) => seat !== YOU || activeSeats.length === 1)
          .sort((x, y) => Number(hadBye.has(x)) - Number(hadBye.has(y)));

  for (const allowRematch of [false, true]) {
    for (const byeSeat of byeCandidates) {
      const toPair =
        byeSeat === null ? order : order.filter((seat) => seat !== byeSeat);
      const tables = pair(toPair, allowRematch);
      if (!tables) continue;
      return byeSeat === null
        ? tables
        : [...tables, { a: byeSeat, b: BYE, winner: byeSeat }];
    }
  }

  throw new Error(`Round ${roundNumber} cannot be paired.`);
}

export function recordTournamentResult(
  tournament: SwissTournament,
  table: TournamentTable,
  winner: number,
): boolean {
  if (table.winner !== null) return false;
  table.winner = winner;

  const involvesYou = table.a === YOU || table.b === YOU;
  if (
    involvesYou &&
    table.b !== BYE &&
    winner !== YOU &&
    tournament.rounds.length < tournament.roundCount &&
    !tournament.abandoned
  ) {
    tournament.pendingLossDecision = {
      round: tournament.rounds.length,
      opponentSeat: table.a === YOU ? table.b : table.a,
      wins: wins(tournament, YOU),
      losses: losses(tournament, YOU),
    };
  }

  const current = tournament.rounds.at(-1)!;
  if (
    !roundComplete(current) ||
    tournament.rounds.length >= tournament.roundCount ||
    tournament.abandoned ||
    tournament.pendingLossDecision !== null
  ) {
    return false;
  }

  tournament.rounds.push(pairNextRound(tournament));
  return true;
}

export function continueAfterLoss(tournament: SwissTournament): boolean {
  tournament.pendingLossDecision = null;
  const current = tournament.rounds.at(-1);
  if (
    !current ||
    !roundComplete(current) ||
    tournament.rounds.length >= tournament.roundCount ||
    tournament.abandoned
  ) {
    return false;
  }
  tournament.rounds.push(pairNextRound(tournament));
  return true;
}

export function abandonTournament(tournament: SwissTournament): void {
  tournament.pendingLossDecision = null;
  const you = tournament.players[YOU];
  if (you) you.dropped = true;
  tournament.abandoned = true;
}

interface StoredTournamentPlayer {
  seat: number;
  name: string;
  deckId: string;
  leader: string;
  source: OpponentSource | "you";
  metaShare: number;
  dropped: boolean;
}

interface StoredTournament {
  version: 1;
  seed: string;
  roundCount: number;
  players: StoredTournamentPlayer[];
  rounds: TournamentTable[][];
  tiebreakOrder: number[];
  abandoned: boolean;
  pendingLossDecision: LossPrompt | null;
}

export function saveTournament(
  storage: StorageLike,
  tournament: SwissTournament,
): void {
  const payload: StoredTournament = {
    version: 1,
    seed: tournament.seed,
    roundCount: tournament.roundCount,
    players: tournament.players.map((player) => ({
      seat: player.seat,
      name: player.name,
      deckId: player.deckId,
      leader: player.leader,
      source: player.source,
      metaShare: player.metaShare,
      dropped: player.dropped,
    })),
    rounds: tournament.rounds.map((round) =>
      round.map((table) => ({ a: table.a, b: table.b, winner: table.winner })),
    ),
    tiebreakOrder: [...tournament.tiebreakOrder],
    abandoned: tournament.abandoned,
    pendingLossDecision: tournament.pendingLossDecision
      ? { ...tournament.pendingLossDecision }
      : null,
  };
  try {
    storage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Storage full or unavailable.
  }
}

export function clearTournament(storage: StorageLike): void {
  try {
    storage.removeItem(TOURNAMENT_STORAGE_KEY);
  } catch {
    // Storage unavailable.
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isValidTable(value: unknown): value is TournamentTable {
  if (!isObject(value)) return false;
  return (
    typeof value.a === "number" &&
    typeof value.b === "number" &&
    (value.winner === null || typeof value.winner === "number")
  );
}

function isValidLossPrompt(value: unknown): value is LossPrompt {
  if (!isObject(value)) return false;
  return (
    typeof value.round === "number" &&
    typeof value.opponentSeat === "number" &&
    typeof value.wins === "number" &&
    typeof value.losses === "number"
  );
}

export function loadTournament(
  storage: StorageLike,
  savedDecks: Record<string, SavedDeck>,
): SwissTournament | null {
  let raw: string | null;
  try {
    raw = storage.getItem(TOURNAMENT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isObject(parsed) || parsed.version !== 1) return null;
  if (
    typeof parsed.seed !== "string" ||
    typeof parsed.roundCount !== "number" ||
    !Array.isArray(parsed.players) ||
    !Array.isArray(parsed.rounds) ||
    !Array.isArray(parsed.tiebreakOrder) ||
    typeof parsed.abandoned !== "boolean"
  ) {
    return null;
  }

  const players: TournamentPlayer[] = [];
  for (const entry of parsed.players) {
    if (!isObject(entry)) return null;
    if (
      typeof entry.seat !== "number" ||
      typeof entry.name !== "string" ||
      typeof entry.deckId !== "string" ||
      typeof entry.leader !== "string" ||
      typeof entry.metaShare !== "number" ||
      typeof entry.dropped !== "boolean" ||
      (entry.source !== "you" &&
        entry.source !== "meta" &&
        entry.source !== "surprise" &&
        entry.source !== "edited")
    ) {
      return null;
    }
    const manifest = deckManifestFor(entry.deckId, savedDecks);
    if (!manifest) return null;
    players.push({
      seat: entry.seat,
      name: entry.name,
      deckId: entry.deckId,
      deck: manifest,
      leader: entry.leader,
      source: entry.source,
      metaShare: entry.metaShare,
      dropped: entry.dropped,
    });
  }

  const rounds: TournamentTable[][] = [];
  for (const round of parsed.rounds) {
    if (!Array.isArray(round) || !round.every(isValidTable)) return null;
    rounds.push(round.map((table) => ({ ...table })));
  }

  const pendingLossDecision =
    parsed.pendingLossDecision === null ||
    parsed.pendingLossDecision === undefined
      ? null
      : isValidLossPrompt(parsed.pendingLossDecision)
        ? { ...parsed.pendingLossDecision }
        : null;

  if (parsed.pendingLossDecision && !pendingLossDecision) return null;

  return {
    seed: parsed.seed,
    roundCount: parsed.roundCount,
    players,
    rounds,
    tiebreakOrder: parsed.tiebreakOrder.filter(
      (value): value is number => typeof value === "number",
    ),
    abandoned: parsed.abandoned,
    pendingLossDecision,
  };
}
