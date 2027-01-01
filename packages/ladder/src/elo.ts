/**
 * Ratings: plain Elo, one update per game, applied when the game is reported.
 *
 * Per-game rather than a nightly refit so a player sees their new rating the
 * moment the game ends. The cost is that the order of games matters, which is
 * why every match carries a `seq`: the nightly job replays the updates in that
 * order, without the games it rejected, and gets the same table anyone can
 * rebuild from the public dataset.
 *
 * A bot moves slower than a person (`BOT_K`) because it plays every human on
 * the ladder; at the human K one strong player's streak would drag the anchor
 * everybody else is measured against.
 */

export const INITIAL_RATING = 1500;
export const HUMAN_K = 32;
export const BOT_K = 8;

/** The probability that a side rated `rating` beats one rated `opponent`. */
export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + 10 ** ((opponent - rating) / 400));
}

export interface RatingUpdate {
  human: number;
  bot: number;
}

/** The human's score for one game: a win, a draw at the turn limit, a loss. */
export type Score = 1 | 0.5 | 0;

/** Both sides' new ratings after one game; `score` is the human's. */
export function rateGame(
  human: number,
  bot: number,
  score: Score,
): RatingUpdate {
  const expected = expectedScore(human, bot);
  return {
    human: human + HUMAN_K * (score - expected),
    bot: bot + BOT_K * (expected - score),
  };
}

export interface RatedGame {
  playerId: string | null;
  botId: string;
  score: Score;
}

export interface RatingTable {
  players: Map<string, { rating: number; games: number; wins: number }>;
  bots: Map<string, { rating: number; games: number; wins: number }>;
}

/**
 * Every rating from nothing, by applying `games` in the order given.
 *
 * A game whose player has since deleted themselves (`playerId` null) still
 * moves its bot: the bot did play it, and dropping it would make the bot's
 * rating depend on who later left.
 */
export function replayRatings(games: readonly RatedGame[]): RatingTable {
  const table: RatingTable = { players: new Map(), bots: new Map() };
  const entry = (
    map: RatingTable["players"],
    id: string,
  ): { rating: number; games: number; wins: number } => {
    let row = map.get(id);
    if (!row) {
      row = { rating: INITIAL_RATING, games: 0, wins: 0 };
      map.set(id, row);
    }
    return row;
  };
  for (const game of games) {
    const bot = entry(table.bots, game.botId);
    const human = game.playerId ? entry(table.players, game.playerId) : null;
    const next = rateGame(
      human?.rating ?? INITIAL_RATING,
      bot.rating,
      game.score,
    );
    bot.rating = next.bot;
    bot.games += 1;
    if (game.score === 0) bot.wins += 1;
    if (human) {
      human.rating = next.human;
      human.games += 1;
      if (game.score === 1) human.wins += 1;
    }
  }
  return table;
}
