/**
 * How the published learned model does with each shipped deck, as the deck
 * picker orders its Community shelf by.
 *
 * The figures are a release asset beside the model pack, `deck-standings.json`
 * (`ml/sys1/deck_standings.py`: the checkpoint piloting both seats of every
 * pairing of the selectable decks). `pnpm model:fetch` downloads it with the
 * pack and `pnpm web:build` inlines it as `__DECK_STANDINGS__`, so the shelf
 * order moves with each model release and not with a commit. It is inlined
 * even under `--external-model`: it is a few KB, and the picker needs it the
 * moment it draws, before the lazily fetched pack could arrive.
 */

export interface DeckStanding {
  /** Share of its decided games the deck won, 0 to 1. */
  winRate: number;
  /** How many decided games that rate is over. */
  games: number;
}

export interface DeckStandings {
  /** The release or run the figures were measured with. */
  model: string;
  decks: Readonly<Record<string, DeckStanding>>;
  /**
   * How the model does with each build of a Leader (`@one-piece-sim/decks`'s
   * `DECK_BUILDS`), and with the shipped list a build would replace, keyed by
   * build or deck id. A different measurement from {@link decks}: every build
   * plays against one fixed field of meta decks ({@link buildField}), not
   * against every other shipped deck, so the two rates do not compare. Added
   * to the release's file by `tools/merge-build-rates.ts`; without it the
   * deck picker lists a Leader's builds in their data order.
   */
  builds?: Readonly<Record<string, DeckStanding>>;
  /** The opponents the build rates were measured against, by deck id. */
  buildField?: readonly string[];
}

declare const __DECK_STANDINGS__: DeckStandings | null;

/** The standings this build carries, or null for a build without them (and
    under Vitest, where nothing defines the constant). */
export function builtInDeckStandings(): DeckStandings | null {
  return typeof __DECK_STANDINGS__ !== "undefined" ? __DECK_STANDINGS__ : null;
}

/**
 * Read a `deck-standings.json`, keeping only well-formed entries: a deck or
 * build whose rate is not a number in [0, 1], or that has no games behind it,
 * is dropped
 * rather than sorted on, so a bad row can only leave a deck unranked. Throws
 * when the file is not the shape at all, which the build reports.
 */
export function parseDeckStandings(text: string): DeckStandings {
  const raw = JSON.parse(text) as unknown;
  if (
    !raw ||
    typeof raw !== "object" ||
    !("decks" in raw) ||
    !raw.decks ||
    typeof raw.decks !== "object"
  ) {
    throw new Error("deck-standings.json has no `decks` object");
  }
  const decks = wellFormedRates(raw.decks);
  const model =
    "model" in raw && typeof raw.model === "string" ? raw.model : "?";
  const builds =
    "builds" in raw && raw.builds && typeof raw.builds === "object"
      ? wellFormedRates(raw.builds)
      : undefined;
  const buildField =
    "buildField" in raw && Array.isArray(raw.buildField)
      ? (raw.buildField as unknown[]).filter(
          (id): id is string => typeof id === "string",
        )
      : undefined;
  return {
    model,
    decks,
    ...(builds ? { builds } : {}),
    ...(builds && buildField ? { buildField } : {}),
  };
}

function wellFormedRates(raw: object): Record<string, DeckStanding> {
  const rates: Record<string, DeckStanding> = {};
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const { winRate, games } = entry as Partial<DeckStanding>;
    if (
      typeof winRate !== "number" ||
      !Number.isFinite(winRate) ||
      winRate < 0 ||
      winRate > 1 ||
      typeof games !== "number" ||
      !(games > 0)
    ) {
      continue;
    }
    rates[id] = { winRate, games };
  }
  return rates;
}

/**
 * `deckIds` with the decks the standings rank first, best win rate first, and
 * the rest after them in the order they came in. Ties keep their incoming
 * order too, so no file, or a file that ranks none of them, changes nothing.
 */
export function orderByWinRate(
  deckIds: readonly string[],
  standings: DeckStandings | null,
): string[] {
  if (!standings) return [...deckIds];
  const rate = (deckId: string): number | undefined =>
    Object.hasOwn(standings.decks, deckId)
      ? standings.decks[deckId]!.winRate
      : undefined;
  const ranked = deckIds.filter((deckId) => rate(deckId) !== undefined);
  const unranked = deckIds.filter((deckId) => rate(deckId) === undefined);
  // `sort` is stable, so equal rates stay in their incoming order.
  ranked.sort((left, right) => rate(right)! - rate(left)!);
  return [...ranked, ...unranked];
}
