import type { GameObservation } from "@one-piece-sim/protocol";

export function turnStart(
  events: GameObservation["publicEvents"],
  player: string,
): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type === "turn-ended" && event.nextPlayerId === player)
      return index + 1;
  }
  return 0;
}

export function historyFacts(observation: GameObservation): {
  played: string[];
  used: string[];
  known: string[];
} {
  const events = observation.publicEvents;
  const opponent = observation.viewer === "p1" ? "p2" : "p1";
  const played = events
    .slice(turnStart(events, opponent))
    .filter(
      (event) => event.type === "card-played" && event.playerId === opponent,
    )
    .map((event) => (event as { cardNumber: string }).cardNumber);
  const used = events
    .slice(turnStart(events, observation.viewer))
    .filter(
      (event) =>
        (event.type === "counter-used" || event.type === "event-activated") &&
        event.playerId === opponent,
    )
    .map((event) => (event as { cardNumber: string }).cardNumber);
  const known = new Map<string, string>();
  const removeNumber = (number: string) => {
    for (const [id, held] of known)
      if (held === number) {
        known.delete(id);
        return;
      }
  };
  for (const event of events) {
    if (event.type === "card-moved" && event.playerId === opponent) {
      if (
        event.to === "hand" &&
        event.cardNumber &&
        event.cardInstanceId &&
        !event.identityVisibleTo
      )
        known.set(event.cardInstanceId, event.cardNumber);
      else if (event.from === "hand" && event.cardInstanceId)
        known.delete(event.cardInstanceId);
    } else if (event.type === "card-played" && event.playerId === opponent) {
      known.delete(event.cardInstanceId);
    } else if (
      (event.type === "counter-used" || event.type === "event-activated") &&
      event.playerId === opponent
    ) {
      removeNumber(event.cardNumber);
    }
  }
  return { played, used, known: [...known.values()] };
}
