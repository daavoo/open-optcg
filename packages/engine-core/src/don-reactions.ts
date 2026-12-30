export interface DonReturnedReaction {
  cardNumber: string;
  turn: "own" | "opponent";
  leaderHasType?: string;
  mandatoryOncePerTurn?: true;
  addDon?: { count: number; posture: "active" | "rested" };
  activateDon?: number;
}

export let DON_RETURNED_REACTIONS: readonly DonReturnedReaction[] = [];

export function registerDonReturnedReactions(
  reactions: readonly DonReturnedReaction[],
): void {
  DON_RETURNED_REACTIONS = reactions;
}

export function donReturnedReactionCards(): readonly string[] {
  return DON_RETURNED_REACTIONS.map((reaction) => reaction.cardNumber);
}
