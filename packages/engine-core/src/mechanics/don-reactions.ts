import type { DonReturnedReaction } from "../don-reactions.js";

export const donReturnedReactions: readonly DonReturnedReaction[] = [
  {
    cardNumber: "ST34-001",
    turn: "own",
    leaderHasType: "Big Mom Pirates",
    mandatoryOncePerTurn: true,
    addDon: { count: 2, posture: "rested" },
  },
  {
    cardNumber: "OP17-062",
    turn: "own",
    addDon: { count: 1, posture: "active" },
    activateDon: 1,
  },
  {
    cardNumber: "OP14-068",
    turn: "opponent",
    leaderHasType: "Donquixote Pirates",
    addDon: { count: 1, posture: "rested" },
  },
];
