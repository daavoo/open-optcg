/**
 * Real builds of the training decks: other lists players run under the same
 * Leader. Training swaps a drawn deck for one of its variants on a share of
 * games (`compact_ppo --variant-share`), so the model meets the cards those
 * builds play instead of only the one list each deck is registered with -- a
 * card no training list carries is barely learned, and the app pilots
 * whatever list a player brings.
 *
 * The lists themselves live in `@one-piece-sim/decks` (`deck-builds-*.ts`),
 * where the app's deck picker offers them too; this module reads them as
 * training's variants.
 *
 * A variant resolves like any training deck (`decks.ts`), by its id, which
 * is `<base> ~ <label>`; it is not in `TRAINING_DECK_IDS`, so it never enters
 * the pool on its own, and a game it plays counts towards its base deck.
 */

import {
  CURATED_BUILDS,
  EVENT_BUILDS,
  deckBuildId,
} from "@one-piece-sim/decks";

export interface DeckVariant {
  /** The training deck it is a build of; the Leader is that deck's. */
  base: string;
  label: string;
  cards: Readonly<Record<string, number>>;
  /** Where the list came from: an event and its placing, or who built it. */
  source: string;
}

/**
 * The builds `decks.ts` pools as whole training decks (`poolBuilds`) rather
 * than drawing as variants, by id.
 */
export const POOLED_BUILD_IDS: ReadonlySet<string> = new Set(
  CURATED_BUILDS.filter(
    (build) =>
      build.label === "TCGMM OP18 Nov 26" ||
      build.label === "TCGMM OP18 Dec 03",
  )
    .map(deckBuildId)
    .concat(["(Green/Purple) Franky - Open OPTCG ~ maintainer's build 2"]),
);

/** The curated and event builds (`@one-piece-sim/decks`), as training's variants. */
export const DECK_VARIANTS: readonly DeckVariant[] = [
  ...CURATED_BUILDS,
  ...EVENT_BUILDS,
]
  .filter((build) => !POOLED_BUILD_IDS.has(deckBuildId(build)))
  .map(({ base, label, cards, source }) => ({ base, label, cards, source }));

export const variantId = (variant: DeckVariant): string =>
  `${variant.base} ~ ${variant.label}`;
