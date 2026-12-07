import type { DeckManifest } from "./index.js";

/**
 * Black Imu (OP13-079): the list of the team that took 1st of 14 at a
 * Japanese 3on3 team event on 23 Nov 2026.
 *
 * Source: GumGum's OP-18 decklist page for the event,
 * https://gumgum.gg/one-piece/decklists/deck/east/op18/b926147b-c4a1-42b3-8c47-5b73e1619075,
 * retrieved 2026-12-06. Every identity is stamped from Bandai's cardlist
 * pages already, so the audit needs no entry for it.
 *
 * It is the Leader's `recommended` list: of the Imu builds the v51 checkpoint
 * was measured with against the meta field, it is the one that model wins
 * most with, ahead of "(Black) Imu - Official Feature Deck", which stays on
 * its own shelf unmarked, so the same rules policy pilots both. The
 * measurement is in `ml/checkpoints/v51-eval/best-variants-confirm.md`.
 *
 * Against that list it adds OP-18's {Holy Knights of God}: 4 OP18-084 Saint
 * Gunko, 4 OP18-085 Cerberus, 4 OP18-088 Saint Sommers and 4 OP18-096 I'll
 * Make the Call, with 2 OP14-096 Ground Death. It drops 3 OP13-087 Saint
 * Charlos, 2 OP13-095 Saint Rosward, 4 OP13-097 and 4 PRB02-014 Sabo. It
 * changes the count of OP13-086 Saint Shalria 4 to 2 and OP13-098 4 to 1.
 *
 * Lives in its own module for the reason `op16-enel-manifest.ts` gives: so
 * `deck-provenance.ts` can read the list without importing `index.ts`.
 */
export const op13ImuTournamentManifest: DeckManifest = {
  id: "(Black) Imu - 1st Place 3on3 2026-11-23",
  format: "standard",
  leader: "OP13-079",
  recommended: true,
  cards: {
    "OP13-080": 4,
    "OP13-082": 4,
    "OP13-083": 4,
    "OP13-084": 4,
    "OP13-086": 2,
    "OP13-089": 4,
    "OP13-091": 4,
    "OP13-096": 4,
    "OP13-098": 1,
    "OP13-099": 1,
    "OP14-096": 2,
    "OP18-084": 4,
    "OP18-085": 4,
    "OP18-088": 4,
    "OP18-096": 4,
  },
};
