import type { DeckManifest } from "./index.js";

/**
 * Blue Buggy (OP09-042), from TCG Match Making's OP18 Weekly Power Rankings
 * of 3 Dec 2026, which ranked this list second (stats at
 * https://stats.tcgmatchmaking.com/).
 *
 * Source: https://www.patreon.com/TCGMM/posts/op18-weekly-3rd-177154705,
 * retrieved 2026-12-05. Every identity is stamped from Bandai's cardlist pages
 * already, so the audit needs no entry for it.
 *
 * best-variant evaluations with v49 against the Dec-03 meta field. Bandai's
 * feature deck stays on its own shelf unmarked; older builds remain under
 * their training ids. The measurement is in
 * `checkpoints/v49-eval/best-variants-final.md`.
 * Lives in its own module for the reason `op16-enel-manifest.ts` gives: so
 * `deck-provenance.ts` can read the list without importing `index.ts`.
 */
export const op09BuggyTcgmmManifest: DeckManifest = {
  id: "(Blue) Buggy - TCG Match Making EB05 2026-11-12 #3",
  format: "standard",
  leader: "OP09-042",
  recommended: true,
  cards: {
    "EB05-021": 4,
    "OP09-048": 4,
    "OP09-051": 3,
    "OP09-056": 4,
    "OP09-057": 4,
    "OP12-049": 4,
    "OP16-056": 4,
    "OP16-058": 3,
    "OP18-047": 4,
    "OP18-051": 1,
    "OP18-053": 1,
    "OP18-059": 1,
    "P-084": 1,
    "ST25-002": 4,
    "ST25-003": 4,
    "ST25-005": 4,
  },
};
