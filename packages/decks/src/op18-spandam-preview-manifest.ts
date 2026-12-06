import type { DeckManifest } from "./index.js";

/**
 * Black/Yellow Spandam (OP18-079), from TCG Match Making's OP18 Weekly Power
 * Rankings of 3 Dec 2026, which ranked this list sixth.
 *
 * Source: https://www.patreon.com/TCGMM/posts/op18-weekly-3rd-177154705,
 * retrieved 2026-12-05. Every identity is stamped from Bandai's cardlist pages
 * already, so the audit needs no entry for it.
 *
 * best-variant evaluations with v49 against the Dec-03 meta field. The
 * earlier tinkerer list stays in the training pool. The measurement is in
 * `checkpoints/v49-eval/best-variants-final.md`.
 * `deck-provenance.ts` can read the list without importing `index.ts`.
 */
export const op18SpandamPreviewManifest: DeckManifest = {
  id: "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release",
  format: "standard",
  leader: "OP18-079",
  recommended: true,
  cards: {
    "EB04-058": 4,
    "OP16-119": 4,
    "OP18-098": 1,
    "OP18-099": 4,
    "OP18-100": 4,
    "OP18-103": 4,
    "OP18-104": 1,
    "OP18-105": 4,
    "OP18-106": 1,
    "OP18-108": 4,
    "OP18-109": 4,
    "OP18-110": 4,
    "OP18-111": 1,
    "OP18-112": 1,
    "OP18-113": 4,
    "OP18-116": 3,
    "OP18-117": 2,
  },
};
