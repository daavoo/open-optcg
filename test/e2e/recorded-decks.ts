import recorded from "./recorded-decks.json" with { type: "json" };

// The saved matches these tests load were recorded on lists the per-Leader
// catalog no longer ships. Each match carries its list as a custom deck under
// the id it was recorded with, so the same seed deals the same cards and the
// recorded action ids still line up.
const DECKS: Record<string, { leader: string; cards: Record<string, number> }> =
  recorded;

export function recordedDeck(id: string) {
  const deck = DECKS[id];
  if (!deck) throw new Error(`No recorded list for ${id}`);
  return { id, leader: deck.leader, cards: deck.cards, format: "standard" };
}

export function recordedDecks(p1: string, p2: string) {
  return {
    p1Deck: p1,
    p2Deck: p2,
    p1CustomDeck: recordedDeck(p1),
    p2CustomDeck: recordedDeck(p2),
  };
}
