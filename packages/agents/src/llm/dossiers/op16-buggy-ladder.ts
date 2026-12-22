import type { DeckStrategyDossier } from "./types.js";

export const op16BuggyLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Blue) Buggy - OP18 Ladder List",
  archetype:
    "Blue Impel Down midrange: floods the board with [Prisoner of Impel Down] and Baroque Works support, using OP16-041 Buggy's Leader ability to deploy another [Prisoner of Impel Down] from hand whenever an Impel Down Character is removed.",
  gamePlan: [
    "Develop Impel Down Characters early alongside OP16-042 Prisoner of Impel Down copies to present constant board presence.",
    "Keep a [Prisoner of Impel Down] in hand and 1 DON!! attached to OP16-041 Buggy when expecting removal so Buggy replaces the lost body immediately.",
    "Transition into mid- and late-game Baroque Works threats including OP18-046, OP18-048, OP16-045, and OP16-048.",
  ],
  mulligan: [
    "Look for a Character at cost 4 or less to establish early Impel Down presence.",
    "Avoid opening hands consisting only of expensive top-end cards.",
  ],
  priorities: [
    "Track whether you have a [Prisoner of Impel Down] in hand before committing your DON!! to make OP16-041 Buggy's replacement trigger live.",
    "Use EB05-025, EB05-028, OP16-054, OP16-055, and OP16-056 to keep board tempo and resources flowing.",
    "Chain OP18-046 and OP18-048 in the midgame once the board is established.",
  ],
  commonVariants: [],
  commonCombos: [
    "Hold a [Prisoner of Impel Down] in hand with DON!! x1 on OP16-041 Buggy so opponent removal immediately refills the board.",
  ],
  keyCardNumbers: [
    "EB05-025",
    "EB05-028",
    "OP16-042",
    "OP16-045",
    "OP16-048",
    "OP16-054",
    "OP16-055",
    "OP16-056",
    "OP18-046",
    "OP18-048",
    "OP18-051",
  ],
  counterplay: [
    "Check whether OP16-041 Buggy has DON!! attached before removing an Impel Down Character if a free [Prisoner of Impel Down] replacement hurts your line.",
    "Pressure Buggy's hand so keeping replacement copies becomes costly.",
  ],
  sources: [],
};
