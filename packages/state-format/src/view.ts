import {
  SEATS,
  type Action,
  type Choice,
  type Position,
  type Seat,
  type SettledPosition,
} from "./schema.js";

// Canonical JSON (sorted keys, no whitespace), the basis of every comparison
// this package makes.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function sortedSet<T>(items: readonly T[]): T[] {
  return items
    .map((item) => ({ item, key: canonicalJson(item) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ item }) => item);
}

// Sorts the arrays the format defines as sets, so two normalized positions
// describe the same state exactly when their canonical JSON is equal.
export function normalizePosition<T extends Position | SettledPosition>(
  position: T,
): T {
  const battle = position.battle;
  const normalized: T = {
    ...position,
    effects: sortedSet(position.effects),
    usedAbilities: sortedSet(position.usedAbilities),
    battle:
      battle?.offeredAbilities === undefined
        ? battle
        : { ...battle, offeredAbilities: sortedSet(battle.offeredAbilities) },
  };
  if ("pending" in normalized && normalized.pending?.from) {
    normalized.pending = {
      ...normalized.pending,
      from: normalizePosition(normalized.pending.from),
    };
  }
  return normalized;
}

export function samePosition(a: Position, b: Position): boolean {
  return (
    canonicalJson(normalizePosition(a)) === canonicalJson(normalizePosition(b))
  );
}

// An `order` choice in a legal-action list stands for every ordering of its
// cards, so it compares by the set of cards.
function actionKey(action: Action): string {
  if (action.type === "choose" && action.option.kind === "order") {
    const option: Choice = {
      ...action.option,
      cards: [...action.option.cards].sort(),
    };
    return canonicalJson({ ...action, option });
  }
  return canonicalJson(action);
}

export interface ActionSetDiff {
  missing: Action[];
  unexpected: Action[];
}

export function diffActionSets(
  expected: readonly Action[],
  actual: readonly Action[],
): ActionSetDiff {
  const expectedKeys = new Set(expected.map(actionKey));
  const actualKeys = new Set(actual.map(actionKey));
  return {
    missing: expected.filter((action) => !actualKeys.has(actionKey(action))),
    unexpected: actual.filter((action) => !expectedKeys.has(actionKey(action))),
  };
}

function knows(
  card: { revealedTo?: readonly Seat[] | undefined },
  viewer: Seat,
): boolean {
  return card.revealedTo?.includes(viewer) ?? false;
}

// What `viewer` can see of the position: hidden cards lose their card number
// and, because an id can give a card away, their id too. Extensions are
// dropped, since nothing says what they reveal, and so is a pending effect's
// replay, whose earlier position and choices would.
export function redactPosition(position: Position, viewer: Seat): Position {
  if (position.view !== undefined && position.view !== "full") {
    throw new Error(
      `ALREADY_REDACTED: this position is ${position.view}'s view`,
    );
  }
  const hiddenIds = new Set<string>();
  const hide = <T extends { id: string; card: string | null }>(
    card: T,
    placeholder: string,
  ): T => {
    hiddenIds.add(card.id);
    const hidden: T & { revealedTo?: Seat[] } = {
      ...card,
      id: placeholder,
      card: null,
    };
    delete hidden.revealedTo;
    return hidden;
  };

  const players = { ...position.players };
  for (const seat of SEATS) {
    const player = position.players[seat];
    const ownHand = seat === viewer;
    players[seat] = {
      ...player,
      hand: player.hand.map((card, index) =>
        ownHand || knows(card, viewer)
          ? card
          : hide(card, `hidden-${seat}-hand-${index + 1}`),
      ),
      deck: player.deck.map((card, index) =>
        knows(card, viewer)
          ? card
          : hide(card, `hidden-${seat}-deck-${index + 1}`),
      ),
      life: player.life.map((card, index) =>
        card.faceUp || knows(card, viewer)
          ? card
          : hide(card, `hidden-${seat}-life-${index + 1}`),
      ),
    };
  }
  let trigger = position.trigger;
  if (trigger && !trigger.faceUp && position.decider !== viewer) {
    trigger = hide(trigger, "hidden-trigger");
  }
  const view: Position = {
    ...position,
    view: viewer,
    players,
    trigger,
    usedAbilities: position.usedAbilities.filter(
      (use) => use.card === undefined || !hiddenIds.has(use.card),
    ),
  };
  if (view.pending) view.pending = {};
  delete view.extensions;
  return view;
}
