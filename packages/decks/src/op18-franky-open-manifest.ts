import type { DeckManifest } from "./index.js";

/**
 * Green/Purple Franky (OP18-021): the list that took 1st (5-0) at a Japanese
 * Flagship Battle EX on 6 Dec 2026.
 *
 * Source: GumGum's OP-18 decklist page for the event,
 * https://gumgum.gg/one-piece/decklists/deck/east/op18/84b16eeb-b307-404c-a69f-6cc9cc8a746b,
 * retrieved 2026-12-06. Every identity is stamped from Bandai's cardlist
 * pages already, so the audit needs no entry for it.
 *
 * This is the Leader's `recommended` list: of the Franky builds the v51
 * checkpoint was measured with against the meta field, it is the one that
 * model wins most with, ahead of the maintainer's 22 Nov 2026 build it
 * replaces. The measurement is in `ml/checkpoints/v51-eval/best-variants-confirm.md`.
 *
 * The deck id is retained for saved-game compatibility. The maintainer's
 * build stays a training variant in `ml/bridge/deck-variants.ts` under this
 * id plus " ~ maintainer's build".
 *
 * Lives in its own module for the reason `op16-enel-manifest.ts` gives: so
 * `deck-provenance.ts` can read the list without importing `index.ts`.
 */
export const op18FrankyOpenManifest: DeckManifest = {
  id: "(Green/Purple) Franky - Open OPTCG",
  format: "standard",
  leader: "OP18-021",
  recommended: true,
  cards: {
    "EB02-017": 4,
    "EB02-035": 4,
    "EB02-061": 1,
    "OP09-078": 4,
    "OP15-078": 4,
    "OP18-027": 4,
    "OP18-034": 4,
    "OP18-038": 2,
    "OP18-061": 4,
    "OP18-072": 4,
    "OP18-075": 4,
    "OP18-076": 4,
    "OP18-077": 3,
    "OP18-078": 3,
    "PRB02-005": 1,
  },
};
