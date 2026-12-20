/**
 * Other builds of a Leader: lists players run that the app does not ship as a
 * deck of their own. The data is in `deck-builds-curated.ts` and
 * `deck-builds-scanned.ts`; this module names them and turns one into a
 * manifest the engine can deal.
 *
 * A build's id is `<base> ~ <label>`, the id training and the model's
 * evaluation (`ml/sys1/best_variants.py`) already know it by. It resolves like
 * a deck id wherever one is dealt (`resolveDeck`), so a saved selection, a
 * trace or a replay that names a build plays it again, but it is not a
 * selectable deck: the standings and every sweep over `SELECTABLE_DECK_IDS`
 * leave it out.
 */
import { validateDeck } from "./legality.js";
import type { DeckFormat } from "@one-piece-sim/cards";
import type { DeckManifest } from "./index.js";
import { CURATED_BUILDS } from "./deck-builds-curated.js";
import { SCANNED_BUILDS } from "./deck-builds-scanned.js";
import { EVENT_BUILDS } from "./deck-builds-events.js";

/** A build as its data file lists it. */
export interface DeckBuildEntry {
  /** The Leader card number. A build's base may be a list only training
      knows, so the Leader is carried rather than looked up. */
  leader: string;
  /** The deck it is another build of: a shipped list or a training list. */
  base: string;
  /** The event and placing, or who built it. */
  label: string;
  cards: Readonly<Record<string, number>>;
  /** Where the list came from: an event and its placing, or who built it,
      often with the page it was read from. */
  source: string;
}

export interface DeckBuild extends DeckBuildEntry {
  id: string;
}

/** A build's id: its base and label, `"<base> ~ <label>"`. */
export const deckBuildId = (entry: { base: string; label: string }): string =>
  `${entry.base} ~ ${entry.label}`;

export { CURATED_BUILDS, SCANNED_BUILDS, EVENT_BUILDS };

/** Every known build, the curated lists first. */
export const DECK_BUILDS: readonly DeckBuild[] = [
  ...CURATED_BUILDS,
  ...SCANNED_BUILDS,
  ...EVENT_BUILDS,
].map((entry) => ({ ...entry, id: deckBuildId(entry) }));

const BY_ID: ReadonlyMap<string, DeckBuild> = new Map(
  DECK_BUILDS.map((build) => [build.id, build]),
);

const BY_LEADER: ReadonlyMap<string, readonly DeckBuild[]> = (() => {
  const out = new Map<string, DeckBuild[]>();
  for (const build of DECK_BUILDS) {
    let list = out.get(build.leader);
    if (!list) {
      list = [];
      out.set(build.leader, list);
    }
    list.push(build);
  }
  return out;
})();

/** The build with this id, if `id` names one. */
export function deckBuild(id: string): DeckBuild | undefined {
  return BY_ID.get(id);
}

export function isDeckBuildId(id: string): boolean {
  return BY_ID.has(id);
}

/** Every known build under `leader`, in data order. */
export function deckBuildsFor(leader: string): readonly DeckBuild[] {
  return BY_LEADER.get(leader) ?? [];
}

const manifests = new Map<string, DeckManifest>();

/**
 * A build as a deck manifest, under its own id. Its format is Standard when
 * the list passes `validateDeck` as Standard -- the same check the deck
 * tooling holds shipped lists to -- and Extra otherwise.
 */
export function deckBuildManifest(id: string): DeckManifest | undefined {
  const cached = manifests.get(id);
  if (cached) return cached;
  const build = BY_ID.get(id);
  if (!build) return undefined;
  const cards = { ...build.cards };
  const format: DeckFormat =
    validateDeck({ leader: build.leader, cards, format: "standard" }).errors
      .length === 0
      ? "standard"
      : "extra";
  const manifest: DeckManifest = { id, leader: build.leader, cards, format };
  manifests.set(id, manifest);
  return manifest;
}
