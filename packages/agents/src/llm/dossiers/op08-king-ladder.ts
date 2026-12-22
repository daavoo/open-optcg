import type { DeckStrategyDossier } from "./types.js";

export const op08KingLadderDossier: DeckStrategyDossier = {
  version: 1,
  deckId: "(Purple/Black) King - OP18 Ladder List",
  archetype:
    "Purple/Black Animal Kingdom Pirates big-body ramp/control: uses OP08-057 King's optional DON!! -2 to draw when low on hand or reduce an opposing Character's cost, bridging into 9- and 10-cost bosses.",
  gamePlan: [
    "Set up early with EB04-032 Queen, EB05-037 Black Maria, OP17-073 Basil Hawkins, OP17-074 Yamato, and OP07-077 We're Going to Claim the One Piece!!!.",
    "Use OP08-057 King's [Activate: Main] (DON!! -2) selectively: draw 1 when you have 5 or fewer cards in hand, or give an opposing Character -2 cost to line up removal.",
    "Take over the late game with a dense suite of 9- and 10-cost threats: OP17-061 Lead Performers, OP17-062 Kaido, OP17-065 Queen, OP08-079 Kaido, OP07-085 Stussy, and P-100 Marshall.D.Teach.",
  ],
  mulligan: [
    "Prioritize early setup and ramp/search pieces (OP07-077, EB04-032 Queen, OP17-074 Yamato, EB05-037 Black Maria).",
    "Avoid keeping multiple 9- and 10-cost Characters in your opening hand without a way to reach them.",
  ],
  priorities: [
    "Only pay DON!! -2 on OP08-057 King when the draw (at 5 or fewer cards in hand) or the -2 cost debuff creates a concrete advantage without delaying your 9- and 10-cost curve.",
    "Use EB04-031 King and EB05-046 Yamato to bridge the mid-game into your top-end threats.",
    "Sequence OP08-079 Kaido, OP07-085 Stussy, OP17-061 Lead Performers, OP17-062 Kaido, OP17-065 Queen, and P-100 Marshall.D.Teach to dominate the board.",
  ],
  commonVariants: [],
  commonCombos: [
    "Pair OP08-057 King's -2 cost debuff with Black removal (such as OP08-079 Kaido or OP07-085 Stussy) to clear problematic threats cleanly.",
    "Drop back-to-back 9- and 10-cost Animal Kingdom Pirates and Emperor bodies once stabilized at high DON!!.",
  ],
  keyCardNumbers: [
    "EB04-031",
    "EB04-032",
    "EB05-037",
    "EB05-046",
    "OP07-077",
    "OP07-085",
    "OP08-079",
    "OP17-061",
    "OP17-062",
    "OP17-065",
    "OP17-074",
    "P-100",
  ],
  counterplay: [
    "Pressure OP08-057 King aggressively in the early and mid-game before it can comfortably deploy consecutive 9- and 10-cost bosses.",
    "Force King to decide between spending DON!! -2 for the draw/-2 cost mode and keeping pace on the DON!! curve.",
  ],
  sources: [],
};
