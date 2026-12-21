/**
 * Pure, DOM-free layout and interaction helpers for the Arena 1v1 tabletop UI.
 */
import type { GameObservation, LegalAction } from "@one-piece-sim/protocol";

export type HandSortMode = "original" | "type" | "cost" | "counter";

const HAND_SORT_ORDER: readonly HandSortMode[] = [
  "original",
  "type",
  "cost",
  "counter",
];

const HAND_SORT_LABELS: Readonly<Record<HandSortMode, string>> = {
  original: "Hand",
  type: "Type",
  cost: "Cost",
  counter: "Counter",
};

const CARD_TYPE_RANK: Readonly<Record<string, number>> = {
  Character: 0,
  Event: 1,
  Stage: 2,
  Leader: 3,
};

export interface ArenaCardSortInfo {
  type?: string | null;
  cost?: number | null;
  counter?: number | null;
}

export interface ArenaHandCardLike {
  cardNumber: string;
  cost?: number;
  currentCost?: number;
  counter?: number;
}

export function nextHandSort(mode: HandSortMode): HandSortMode {
  const idx = HAND_SORT_ORDER.indexOf(mode);
  return HAND_SORT_ORDER[(idx + 1) % HAND_SORT_ORDER.length] ?? "original";
}

export function handSortLabel(mode: HandSortMode): string {
  return HAND_SORT_LABELS[mode];
}

/**
 * Visually sort a hand without mutating the input array or the engine state.
 * Ties always break by original index for deterministic order.
 */
export function sortHandCards<T extends ArenaCardSortInfo & ArenaHandCardLike>(
  cards: readonly T[],
  mode: HandSortMode,
  lookup: (cardNumber: string) => ArenaCardSortInfo | null | undefined,
): T[] {
  if (mode === "original" || cards.length <= 1) return [...cards];
  const indexed = cards.map((card, index) => {
    const def = lookup(card.cardNumber);
    const type = card.type ?? def?.type ?? "";
    const cost = card.currentCost ?? card.cost ?? def?.cost ?? 99;
    const counter = card.counter ?? def?.counter ?? 0;
    return { card, index, type, cost, counter };
  });
  indexed.sort((a, b) => {
    if (mode === "type") {
      const rankA = CARD_TYPE_RANK[a.type] ?? 9;
      const rankB = CARD_TYPE_RANK[b.type] ?? 9;
      if (rankA !== rankB) return rankA - rankB;
      if (a.cost !== b.cost) return a.cost - b.cost;
    } else if (mode === "cost") {
      if (a.cost !== b.cost) return a.cost - b.cost;
    } else {
      if (a.counter !== b.counter) return b.counter - a.counter;
      if (a.cost !== b.cost) return a.cost - b.cost;
    }
    return a.index - b.index;
  });
  return indexed.map((entry) => entry.card);
}

export interface HandArcTransform {
  rotateDeg: number;
  dropPx: number;
  zIndex: number;
}

/**
 * Curved hand fan geometry for n >= 4 cards (flat below 4).
 * Opponent hands pass `flipped = true` to arc downward toward the board seam.
 */
export function computeHandArc(
  count: number,
  index: number,
  flipped = false,
): HandArcTransform {
  if (count < 4) {
    return { rotateDeg: 0, dropPx: 0, zIndex: index + 1 };
  }
  const d = (index / (count - 1)) * 2 - 1;
  const totalDeg = Math.min(30, 5 + 2.2 * count);
  const maxDrop = Math.min(16, 3 + 1.3 * count);
  const sign = flipped ? -1 : 1;
  return {
    rotateDeg: sign * d * (totalDeg / 2),
    dropPx: sign * d * d * maxDrop,
    zIndex: index + 1,
  };
}

/**
 * Extra horizontal margin on each side of a Character slot so a 90deg-rotated
 * rested card never clips its neighbor. Scales down gracefully when all 5
 * slots would otherwise overflow `containerW`.
 */
export function computeRestedMargins(
  slots: readonly { rested: boolean }[],
  cardW: number,
  cardH: number,
  containerW: number,
): number[] {
  const baseExtra = Math.max(0, (cardH - cardW) / 2);
  const raw = slots.map((slot) => (slot.rested ? baseExtra : 0));
  const totalMargin = raw.reduce((sum, m) => sum + m * 2, 0);
  const available = Math.max(0, containerW - slots.length * cardW);
  if (totalMargin <= 0 || totalMargin <= available) return raw;
  const scale = available / totalMargin;
  return raw.map((m) => m * scale);
}

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface ArrowGeometry {
  d: string;
  start: Point;
  end: Point;
  angleDeg: number;
}

/**
 * Compute a smooth cubic Bezier attack/DON!! arrow between two viewport boxes,
 * with a gentle perpendicular curve so vertical duels still read as arcs.
 */
export function computeAttackArrowPath(
  from: RectLike,
  to: RectLike,
): ArrowGeometry {
  const start: Point = {
    x: from.left + from.width / 2,
    y: from.top + from.height / 2,
  };
  const end: Point = {
    x: to.left + to.width / 2,
    y: to.top + to.height / 2,
  };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) {
    return {
      d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
      start,
      end,
      angleDeg: 0,
    };
  }
  const nx = -dy / dist;
  const ny = dx / dist;
  const bulge = Math.min(84, Math.max(24, dist * 0.22));
  const c1x = start.x + dx * 0.32 + nx * bulge;
  const c1y = start.y + dy * 0.32 + ny * bulge;
  const c2x = start.x + dx * 0.68 + nx * bulge;
  const c2y = start.y + dy * 0.68 + ny * bulge;
  const tx = end.x - c2x;
  const ty = end.y - c2y;
  const angleDeg = (Math.atan2(ty, tx) * 180) / Math.PI;
  const d = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
  return { d, start, end, angleDeg };
}

/** Map combat phases to the Block (0) -> Counter (1) -> Damage (2) seam pill. */
export function battleStepIndex(
  phase: GameObservation["phase"],
): 0 | 1 | 2 | null {
  if (phase === "block") return 0;
  if (phase === "counter") return 1;
  if (phase === "damage" || phase === "trigger") return 2;
  return null;
}

/**
 * Routine in-board prompts float in the compact bottom-center Decision Dock so
 * the board stays visible and clickable; large/modal flows (mulligan, DON!!
 * return composer, deck ordering, trigger reveals, all card/face-down pickers,
 * finished) keep a centered OPlayTCG picker dialog.
 */
export function isDockableDecision(
  phase: GameObservation["phase"],
  actions: readonly LegalAction[],
  isDonReturn: boolean,
  isOrdering: boolean,
): boolean {
  if (isDonReturn || isOrdering) return false;
  if (phase === "mulligan" || phase === "finished" || phase === "trigger") {
    return false;
  }
  if (phase === "block" || phase === "counter") {
    return true;
  }
  const resolveActions = actions.filter(
    (action): action is Extract<LegalAction, { type: "resolve-effect" }> =>
      action.type === "resolve-effect",
  );
  if (resolveActions.length === 0) return false;
  const hasCardPicker = resolveActions.some(
    (action) =>
      action.option.kind === "card" || action.option.kind === "face-down",
  );
  if (hasCardPicker) return false;
  return resolveActions.length <= 4;
}
