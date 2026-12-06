import type { DeckManifest } from "./index.js";

/**
 * Green/Purple Franky (OP18-021): the maintainer's 22 Nov 2026 build,
 * supplied through OnePieceDB.io.
 *
 * This is the Leader's `recommended` list: it cleared two independent
 * best-variant evaluations with the v49 checkpoint against the Dec-03 meta
 * field, ahead of both the previous Open OPTCG build and the Dec-03 build.
 * The measurements are in `checkpoints/v49-eval/best-variants-top15.md` and
 * `checkpoints/v49-eval/best-variants-confirm.md`.
 *
 * The deck id is retained for saved-game compatibility. The full build is in
 * `ml/bridge/deck-variants.ts` under this id plus " ~ maintainer's build".
 * Every identity is stamped from Bandai's cardlist pages already, so the
 * audit needs no entry for it.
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
    "EB02-041": 2,
    "OP05-040": 1,
    "OP05-074": 4,
    "OP05-077": 2,
    "OP08-067": 4,
    "OP09-078": 2,
    "OP15-078": 3,
    "OP17-022": 4,
    "OP17-074": 2,
    "OP18-061": 4,
    "OP18-075": 3,
    "OP18-076": 4,
    "OP18-077": 4,
    "OP18-078": 4,
    "OP18-118": 3,
    "ST18-004": 4,
  },
};
