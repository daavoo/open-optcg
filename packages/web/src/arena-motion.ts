/**
 * OPlayTCG-faithful Arena FLIP motion, card/DON!! flight, battle lunge, impact
 * shake, and Turn Ribbon Banner engine.
 *
 * Uses the native Web Animations API (`element.animate`) with non-blocking
 * `pointer-events: none` transient overlays so engine transitions and input
 * remain immediate. Pure snapshot diffing and timing helpers are exported for
 * unit tests in Node without a DOM.
 */
import type { GameObservation, PlayerId } from "@one-piece-sim/protocol";
import type { ArenaAnimTier } from "./board-skin.js";

export const FLIGHT_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
export const RIBBON_EASE = "cubic-bezier(0.16, 1, 0.3, 1)";
export const RIBBON_EXIT_EASE = "cubic-bezier(0.55, 0, 0.45, 1)";
export const HAND_EASE = "cubic-bezier(0.25, 1, 0.5, 1)";

export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ArenaCardSnap {
  instanceId: string;
  cardNumber: string;
  zone: "hand" | "field" | "leader";
  owner: "self" | "opponent";
  rested: boolean;
  attachedDon: number;
  power: number | null;
  cost: number | null;
  rect: RectLike | null;
  artBg: string | null;
}

export interface ArenaMotionSnapshot {
  turn: number;
  phase: GameObservation["phase"];
  activePlayer: PlayerId;
  turnPlayer?: PlayerId;
  viewer: PlayerId;
  selfActiveDon: number;
  oppActiveDon: number;
  selfLife: number;
  oppLife: number;
  selfTrash: number;
  oppTrash: number;
  battleKey: string | null;
  battleAttackerId: string | null;
  battleTargetId: string | null;
  cards: Record<string, ArenaCardSnap>;
  anchors: {
    selfDeck: RectLike | null;
    selfDonDeck: RectLike | null;
    oppDonDeck: RectLike | null;
    selfTrash: RectLike | null;
    oppTrash: RectLike | null;
    selfCostArea: RectLike | null;
  };
}

export interface ArenaMotionDiff {
  turnChanged: {
    turn: number;
    mine: boolean;
    kicker: string;
    text: string;
  } | null;
  drawnCardIds: string[];
  playedCardIds: string[];
  trashedCards: Array<{
    instanceId: string;
    cardNumber: string;
    owner: "self" | "opponent";
  }>;
  donEnteredSelf: number;
  donEnteredOpp: number;
  donAttachedTargets: Array<{ instanceId: string; added: number }>;
  orientationFlipped: Array<{ instanceId: string; toRested: boolean }>;
  powerPopIds: string[];
  costPopIds: string[];
  battleStarted: { attackerId: string; targetId: string } | null;
  lifeDamagedSides: Array<"self" | "opponent">;
  handReflowIds: string[];
}

/**
 * Distance-scaled flight duration matching OPlayTCG's `flightS`: snappy on
 * short hops, capped for cross-board flights, shortened under `"reduced"`, and
 * disabled (`0`) under `"competitive"`.
 */
export function computeFlightDurationMs(
  distancePx: number,
  tier: ArenaAnimTier,
): number {
  if (tier === "competitive") return 0;
  const clamped = Math.max(0, Math.min(900, distancePx));
  const immersiveMs = Math.round(240 + (clamped / 900) * 190);
  if (tier === "reduced") return Math.round(immersiveMs * 0.55);
  return immersiveMs;
}

/**
 * Pure diff between two sequential Arena snapshots. Computes every transition
 * animation OPlayTCG plays without touching the DOM.
 */
export function diffArenaMotion(
  prev: ArenaMotionSnapshot,
  next: ArenaMotionSnapshot,
): ArenaMotionDiff {
  const prevTp = prev.turnPlayer ?? prev.activePlayer;
  const nextTp = next.turnPlayer ?? next.activePlayer;
  const turnChanged =
    next.phase !== "mulligan" &&
    next.phase !== "finished" &&
    (prev.turn !== next.turn ||
      prevTp !== nextTp ||
      (prev.phase === "mulligan" && next.phase === "main"))
      ? {
          turn: next.turn,
          mine: nextTp === next.viewer,
          kicker: `TURN ${next.turn}`,
          text:
            nextTp === next.viewer
              ? "Your turn"
              : "Opponent's turn",
        }
      : null;

  const drawnCardIds: string[] = [];
  const playedCardIds: string[] = [];
  const donAttachedTargets: Array<{ instanceId: string; added: number }> = [];
  const orientationFlipped: Array<{ instanceId: string; toRested: boolean }> =
    [];
  const powerPopIds: string[] = [];
  const costPopIds: string[] = [];
  const handReflowIds: string[] = [];

  for (const [id, curr] of Object.entries(next.cards)) {
    const old = prev.cards[id];
    if (!old) {
      if (curr.zone === "hand" && curr.owner === "self") {
        drawnCardIds.push(id);
      } else if (curr.zone === "field") {
        playedCardIds.push(id);
      }
      continue;
    }
    if (old.zone === "hand" && curr.zone === "field") {
      playedCardIds.push(id);
    }
    if (curr.attachedDon > old.attachedDon) {
      donAttachedTargets.push({
        instanceId: id,
        added: curr.attachedDon - old.attachedDon,
      });
    }
    if (
      old.zone !== "hand" &&
      curr.zone !== "hand" &&
      old.rested !== curr.rested
    ) {
      orientationFlipped.push({ instanceId: id, toRested: curr.rested });
    }
    if (
      old.power !== null &&
      curr.power !== null &&
      old.power !== curr.power
    ) {
      powerPopIds.push(id);
    }
    if (old.cost !== null && curr.cost !== null && old.cost !== curr.cost) {
      costPopIds.push(id);
    }
    if (
      old.zone === "hand" &&
      curr.zone === "hand" &&
      old.owner === "self" &&
      old.rect &&
      curr.rect
    ) {
      const moved =
        Math.abs(old.rect.left - curr.rect.left) > 3 ||
        Math.abs(old.rect.top - curr.rect.top) > 3;
      if (moved) handReflowIds.push(id);
    }
  }

  const trashedCards: ArenaMotionDiff["trashedCards"] = [];
  const selfTrashGrew = next.selfTrash > prev.selfTrash;
  const oppTrashGrew = next.oppTrash > prev.oppTrash;
  for (const [id, old] of Object.entries(prev.cards)) {
    if (next.cards[id]) continue;
    if (old.owner === "self" && selfTrashGrew) {
      trashedCards.push({
        instanceId: id,
        cardNumber: old.cardNumber,
        owner: "self",
      });
    } else if (old.owner === "opponent" && oppTrashGrew) {
      trashedCards.push({
        instanceId: id,
        cardNumber: old.cardNumber,
        owner: "opponent",
      });
    }
  }

  const battleStarted =
    next.battleKey &&
    next.battleKey !== prev.battleKey &&
    next.battleAttackerId &&
    next.battleTargetId
      ? {
          attackerId: next.battleAttackerId,
          targetId: next.battleTargetId,
        }
      : null;

  const lifeDamagedSides: Array<"self" | "opponent"> = [];
  if (next.selfLife < prev.selfLife) lifeDamagedSides.push("self");
  if (next.oppLife < prev.oppLife) lifeDamagedSides.push("opponent");

  return {
    turnChanged,
    drawnCardIds,
    playedCardIds,
    trashedCards,
    donEnteredSelf: Math.max(0, next.selfActiveDon - prev.selfActiveDon),
    donEnteredOpp: Math.max(0, next.oppActiveDon - prev.oppActiveDon),
    donAttachedTargets,
    orientationFlipped,
    powerPopIds,
    costPopIds,
    battleStarted,
    lifeDamagedSides,
    handReflowIds,
  };
}

function readRect(selector: string): RectLike | null {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function extractArtBg(el: HTMLElement | null): string | null {
  if (!el) return null;
  const raw = el.style.getPropertyValue("--card-art").trim();
  return raw || null;
}

function rectCenter(r: RectLike): { x: number; y: number } {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function rectDistance(a: RectLike, b: RectLike): number {
  const ca = rectCenter(a);
  const cb = rectCenter(b);
  return Math.hypot(cb.x - ca.x, cb.y - ca.y);
}

/**
 * Capture the current board DOM geometry and state right before or after a
 * render so the next render can play FLIP transitions against it.
 */
export function captureArenaSnapshot(
  observation: GameObservation,
  active: GameObservation,
  viewer: PlayerId,
): ArenaMotionSnapshot {
  const oppId: PlayerId = viewer === "p1" ? "p2" : "p1";
  const cards: Record<string, ArenaCardSnap> = {};

  const recordCard = (
    instanceId: string,
    cardNumber: string,
    zone: ArenaCardSnap["zone"],
    owner: ArenaCardSnap["owner"],
    rested: boolean,
    attachedDon: number,
    power: number | null,
    cost: number | null,
  ) => {
    const el = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(instanceId)}"]`,
    );
    const rect = el ? el.getBoundingClientRect() : null;
    cards[instanceId] = {
      instanceId,
      cardNumber,
      zone,
      owner,
      rested,
      attachedDon,
      power,
      cost,
      rect:
        rect && rect.width >= 1 && rect.height >= 1
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }
          : null,
      artBg: extractArtBg(el),
    };
  };

  recordCard(
    `${viewer}-leader`,
    observation.self.leader.cardNumber,
    "leader",
    "self",
    observation.self.leader.rested,
    observation.self.leader.attachedDon,
    observation.self.leader.currentPower,
    null,
  );
  recordCard(
    `${oppId}-leader`,
    observation.opponent.leader.cardNumber,
    "leader",
    "opponent",
    observation.opponent.leader.rested,
    observation.opponent.leader.attachedDon,
    observation.opponent.leader.currentPower,
    null,
  );
  for (const card of observation.self.hand) {
    recordCard(
      card.instanceId,
      card.cardNumber,
      "hand",
      "self",
      false,
      0,
      null,
      card.currentCost,
    );
  }
  for (const card of observation.self.board) {
    recordCard(
      card.instanceId,
      card.cardNumber,
      "field",
      "self",
      card.rested,
      card.attachedDon,
      card.currentPower,
      card.currentCost,
    );
  }
  for (const card of observation.opponent.board) {
    recordCard(
      card.instanceId,
      card.cardNumber,
      "field",
      "opponent",
      card.rested,
      card.attachedDon,
      card.currentPower,
      card.currentCost,
    );
  }

  const battle = active.activeBattle;
  return {
    turn: active.turn,
    phase: active.phase,
    activePlayer: active.activePlayer,
    turnPlayer: active.turnPlayer,
    viewer,
    selfActiveDon: observation.self.activeDon,
    oppActiveDon: observation.opponent.activeDon,
    selfLife: observation.self.life.length,
    oppLife: observation.opponent.life.length,
    selfTrash: observation.self.trash.length,
    oppTrash: observation.opponent.trash.length,
    battleKey: battle
      ? `${active.turn}:${battle.attackerInstanceId}:${battle.targetInstanceId}`
      : null,
    battleAttackerId: battle?.attackerInstanceId ?? null,
    battleTargetId: battle?.targetInstanceId ?? null,
    cards,
    anchors: {
      selfDeck: readRect(".self-board .deck-pile"),
      selfDonDeck: readRect(".self-board .don-deck-zone"),
      oppDonDeck: readRect(".opponent-board .don-deck-zone"),
      selfTrash: readRect(".self-board .trash-zone-button"),
      oppTrash: readRect(".opponent-board .trash-zone-button"),
      selfCostArea: readRect("#active-don"),
    },
  };
}

let activeBannerEl: HTMLElement | null = null;
let activeBannerTimer: number | null = null;

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function showTurnRibbon(
  info: NonNullable<ArenaMotionDiff["turnChanged"]>,
  tier: ArenaAnimTier,
): void {
  if (activeBannerTimer !== null) {
    window.clearTimeout(activeBannerTimer);
    activeBannerTimer = null;
  }
  activeBannerEl?.remove();
  activeBannerEl = null;

  const rich = tier === "immersive" && !prefersReducedMotion();
  const root = document.createElement("div");
  root.className = "arena-turn-banner";
  root.setAttribute("aria-hidden", "true");
  root.dataset.mine = String(info.mine);

  const slash = document.createElement("span");
  slash.className = "cinta-canto arena-banner-slash";

  const band = document.createElement("div");
  band.className = "cinta-turno arena-banner-band";

  const topLine = document.createElement("span");
  topLine.className = "cinta-canto arena-banner-top";
  const botLine = document.createElement("span");
  botLine.className = "cinta-canto arena-banner-bot";

  const kicker = document.createElement("span");
  kicker.className = "cinta-rotulo";
  kicker.textContent = info.kicker;

  const title = document.createElement("span");
  title.className = "arena-banner-text";
  title.textContent = info.text;

  band.append(topLine, botLine, kicker, title);
  if (rich) root.append(slash);
  root.append(band);
  document.body.append(root);
  activeBannerEl = root;

  if (typeof band.animate === "function") {
    if (rich) {
      slash.animate(
        [
          { transform: "scaleX(0)", opacity: 1 },
          { transform: "scaleX(1)", opacity: 1, offset: 0.65 },
          { transform: "scaleX(1)", opacity: 0 },
        ],
        { duration: 360, easing: RIBBON_EASE, fill: "forwards" },
      );
      band.animate(
        [
          { clipPath: "inset(50% 0% 50% 0%)", opacity: 0.9 },
          { clipPath: "inset(0% 0% 0% 0%)", opacity: 1 },
        ],
        { duration: 320, delay: 90, easing: RIBBON_EASE, fill: "both" },
      );
      kicker.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 240, delay: 180, easing: RIBBON_EASE, fill: "both" },
      );
      title.animate(
        [
          { opacity: 0, transform: "translateY(10px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 280, delay: 220, easing: RIBBON_EASE, fill: "both" },
      );
    } else {
      root.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 160,
        easing: "ease-out",
        fill: "both",
      });
    }
  }

  activeBannerTimer = window.setTimeout(() => {
    activeBannerTimer = null;
    if (typeof band.animate === "function" && rich) {
      band.animate(
        [
          { clipPath: "inset(0% 0% 0% 0%)", opacity: 1 },
          { clipPath: "inset(50% 0% 50% 0%)", opacity: 0 },
        ],
        { duration: 180, easing: RIBBON_EXIT_EASE, fill: "forwards" },
      );
      window.setTimeout(() => {
        if (activeBannerEl === root) activeBannerEl = null;
        root.remove();
      }, 200);
    } else {
      if (activeBannerEl === root) activeBannerEl = null;
      root.remove();
    }
  }, rich ? 950 : 650);
}

function spawnTrashFlight(
  snap: ArenaCardSnap,
  toRect: RectLike,
  durationMs: number,
  delayMs: number,
): void {
  if (!snap.rect || durationMs <= 0) return;
  const ghost = document.createElement("div");
  ghost.className = "arena-flight-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.left = `${snap.rect.left}px`;
  ghost.style.top = `${snap.rect.top}px`;
  ghost.style.width = `${snap.rect.width}px`;
  ghost.style.height = `${snap.rect.height}px`;
  if (snap.artBg) {
    ghost.style.backgroundImage = snap.artBg;
    ghost.style.backgroundSize = "cover";
    ghost.style.backgroundPosition = "center";
  }
  document.body.append(ghost);

  const fromC = rectCenter(snap.rect);
  const toC = rectCenter(toRect);
  const dx = toC.x - fromC.x;
  const dy = toC.y - fromC.y;
  const endScale = Math.max(0.35, Math.min(1, toRect.width / snap.rect.width));

  if (typeof ghost.animate === "function") {
    const anim = ghost.animate(
      [
        { transform: "translate(0px, 0px) scale(1) rotate(0deg)", opacity: 1 },
        {
          transform: `translate(${dx * 0.55}px, ${dy * 0.55 - 18}px) scale(1.12) rotate(-6deg)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(${dx}px, ${dy}px) scale(${endScale}) rotate(0deg)`,
          opacity: 0.2,
        },
      ],
      {
        duration: durationMs,
        delay: delayMs,
        easing: FLIGHT_EASE,
        fill: "forwards",
      },
    );
    anim.onfinish = () => {
      ghost.remove();
    };
    window.setTimeout(() => {
      ghost.remove();
    }, durationMs + delayMs + 250);
  } else {
    ghost.remove();
  }
}

function animateFlipFrom(
  el: HTMLElement | null,
  fromRect: RectLike,
  toRect: RectLike,
  durationMs: number,
  options?: {
    delayMs?: number;
    easing?: string;
    overshoot?: boolean;
    startScale?: number;
  },
): void {
  if (!el || durationMs <= 0 || typeof el.animate !== "function") return;
  const fromC = rectCenter(fromRect);
  const toC = rectCenter(toRect);
  const dx = fromC.x - toC.x;
  const dy = fromC.y - toC.y;
  const s0 = options?.startScale ?? Math.max(0.55, Math.min(1.25, fromRect.width / Math.max(1, toRect.width)));
  const frames: Keyframe[] = options?.overshoot
    ? [
        { transform: `translate(${dx}px, ${dy}px) scale(${s0})`, opacity: 0.92 },
        {
          transform: "translate(0px, 0px) scale(1.14)",
          opacity: 1,
          offset: 0.62,
        },
        { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      ]
    : [
        { transform: `translate(${dx}px, ${dy}px) scale(${s0})`, opacity: 0.78 },
        { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
      ];
  el.animate(frames, {
    duration: durationMs,
    delay: options?.delayMs ?? 0,
    easing: options?.easing ?? FLIGHT_EASE,
    fill: "backwards",
  });
}

function triggerShake(selector: string): void {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return;
  el.classList.remove("ms-shake");
  el.getBoundingClientRect();
  el.classList.add("ms-shake");
  window.setTimeout(() => {
    el.classList.remove("ms-shake");
  }, 400);
}

/**
 * Play all OPlayTCG Arena transitions between `prev` and `next` snapshots.
 * Never blocks input or delays engine state.
 */
export function playArenaTransitions(
  prev: ArenaMotionSnapshot | null,
  next: ArenaMotionSnapshot,
  tier: ArenaAnimTier,
): void {
  if (!prev || tier === "competitive" || prefersReducedMotion()) return;
  const diff = diffArenaMotion(prev, next);

  // 1) Turn Ribbon Banner.
  if (diff.turnChanged) {
    showTurnRibbon(diff.turnChanged, tier);
  }

  // 2) Card Play Slam (hand -> field).
  for (const id of diff.playedCardIds) {
    const oldRect = prev.cards[id]?.rect ?? prev.anchors.selfDeck;
    const newRect = next.cards[id]?.rect;
    if (!oldRect || !newRect) continue;
    const el = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(id)}"]`,
    );
    const dur = computeFlightDurationMs(rectDistance(oldRect, newRect), tier);
    animateFlipFrom(el, oldRect, newRect, dur, { overshoot: true });
  }

  // 3) Card Draw Flight + .sim-drawn golden border glow.
  diff.drawnCardIds.forEach((id, index) => {
    const newRect = next.cards[id]?.rect;
    const fromRect = prev.anchors.selfDeck ?? next.anchors.selfDeck;
    const el = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(id)}"]`,
    );
    if (!el) return;
    el.classList.add("sim-drawn");
    window.setTimeout(() => {
      el.classList.remove("sim-drawn");
    }, 2400);
    if (fromRect && newRect) {
      const dur = computeFlightDurationMs(
        rectDistance(fromRect, newRect),
        tier,
      );
      animateFlipFrom(el, fromRect, newRect, dur, {
        delayMs: index * 55,
        startScale: 0.62,
      });
    }
  });

  // 4) Hand Reflow / Sort FLIP.
  for (const id of diff.handReflowIds) {
    const oldRect = prev.cards[id]?.rect;
    const newRect = next.cards[id]?.rect;
    if (!oldRect || !newRect) continue;
    const el = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(id)}"]`,
    );
    animateFlipFrom(el, oldRect, newRect, tier === "reduced" ? 160 : 280, {
      easing: HAND_EASE,
      startScale: 1,
    });
  }

  // 5) Active DON!! Entry Flight from DON!! deck.
  const animateDonEntries = (
    selector: string,
    count: number,
    deckRect: RectLike | null,
  ) => {
    if (count <= 0 || !deckRect) return;
    const slots = [...document.querySelectorAll<HTMLElement>(selector)];
    const entering = slots.slice(Math.max(0, slots.length - count));
    entering.forEach((slot, idx) => {
      const r = slot.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const dur = computeFlightDurationMs(rectDistance(deckRect, r), tier);
      animateFlipFrom(slot, deckRect, r, dur, {
        delayMs: idx * 45,
        startScale: 0.72,
      });
    });
  };
  animateDonEntries(
    ".self-board #active-don .don-slot.active",
    diff.donEnteredSelf,
    prev.anchors.selfDonDeck ?? next.anchors.selfDonDeck,
  );
  animateDonEntries(
    ".opponent-board .cost-area .don-slot.active",
    diff.donEnteredOpp,
    prev.anchors.oppDonDeck ?? next.anchors.oppDonDeck,
  );

  // 6) DON!! Attach Slide + Pop (matches OPlayTCG `nX` scale [1, 1.34, 1]).
  for (const { instanceId, added } of diff.donAttachedTargets) {
    const cardEl = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(instanceId)}"]`,
    );
    if (!cardEl) continue;
    const peeks = [...cardEl.querySelectorAll<HTMLElement>(".don-peek-card")];
    const fresh = peeks.slice(Math.max(0, peeks.length - added));
    const costRect = prev.anchors.selfCostArea ?? next.anchors.selfCostArea;
    for (const peek of fresh) {
      if (typeof peek.animate !== "function") continue;
      if (costRect && tier === "immersive") {
        const pr = peek.getBoundingClientRect();
        if (pr.width >= 1) {
          const dx = rectCenter(costRect).x - rectCenter(pr).x;
          const dy = rectCenter(costRect).y - rectCenter(pr).y;
          peek.animate(
            [
              {
                transform: `translate(${dx * 0.35}px, ${dy * 0.35}px) scale(1.34)`,
                opacity: 0.75,
              },
              { transform: "translate(0px, 0px) scale(1.22)", offset: 0.55 },
              { transform: "translate(0px, 0px) scale(1)", opacity: 1 },
            ],
            { duration: 300, easing: FLIGHT_EASE },
          );
          continue;
        }
      }
      peek.animate(
        [
          { transform: "scale(1)" },
          { transform: "scale(1.34)", offset: 0.5 },
          { transform: "scale(1)" },
        ],
        { duration: 260, easing: "ease-in-out" },
      );
    }
  }

  // 7) Card-to-Trash Arc Flight.
  diff.trashedCards.forEach((item, index) => {
    const snap = prev.cards[item.instanceId];
    const trashRect =
      item.owner === "self"
        ? next.anchors.selfTrash ?? prev.anchors.selfTrash
        : next.anchors.oppTrash ?? prev.anchors.oppTrash;
    if (!snap || !trashRect) return;
    const dur = computeFlightDurationMs(
      snap.rect ? rectDistance(snap.rect, trashRect) : 320,
      tier,
    );
    spawnTrashFlight(snap, trashRect, dur, index * 45);
  });

  // 8) Smooth 90° Rest / Refresh Rotation.
  for (const { instanceId, toRested } of diff.orientationFlipped) {
    const el = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(instanceId)}"]`,
    );
    if (!el || typeof el.animate !== "function") continue;
    const fromDeg = toRested ? -90 : 90;
    el.animate(
      [
        { transform: `rotate(${fromDeg}deg)` },
        { transform: "rotate(0deg)" },
      ],
      { duration: tier === "reduced" ? 150 : 280, easing: FLIGHT_EASE },
    );
  }

  // 9) Power & Cost Badge Spring Pop (OPlayTCG scale 1.45 -> 1).
  const popBadges = (ids: string[], selector: string) => {
    for (const id of ids) {
      const badge = document.querySelector<HTMLElement>(
        `[data-instance="${CSS.escape(id)}"] ${selector}`,
      );
      if (!badge || typeof badge.animate !== "function") continue;
      badge.animate(
        [{ transform: "scale(1.45)" }, { transform: "scale(1)" }],
        { duration: 260, easing: "cubic-bezier(0.34, 1.4, 0.64, 1)" },
      );
    }
  };
  popBadges(diff.powerPopIds, ".power-overlay");
  popBadges(diff.costPopIds, ".cost-overlay");

  // 10) Battle Start Lunge.
  if (diff.battleStarted && tier === "immersive") {
    const atkEl = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(diff.battleStarted.attackerId)}"]`,
    );
    const defEl = document.querySelector<HTMLElement>(
      `[data-instance="${CSS.escape(diff.battleStarted.targetId)}"]`,
    );
    if (atkEl && defEl && typeof atkEl.animate === "function") {
      const ar = atkEl.getBoundingClientRect();
      const dr = defEl.getBoundingClientRect();
      const dy = (dr.top - ar.top) * 0.14;
      const dx = (dr.left - ar.left) * 0.08;
      const restedSuffix = atkEl.classList.contains("rested")
        ? " rotate(90deg) scale(0.9)"
        : "";
      atkEl.animate(
        [
          { transform: `translate(0px, 0px) scale(1)${restedSuffix}` },
          {
            transform: `translate(${dx}px, ${dy}px) scale(1.06)${restedSuffix}`,
            offset: 0.45,
          },
          { transform: `translate(0px, 0px) scale(1)${restedSuffix}` },
        ],
        { duration: 300, easing: FLIGHT_EASE },
      );
    }
  }

  // 11) Impact Shake on Life Damage.
  for (const side of diff.lifeDamagedSides) {
    triggerShake(
      side === "self" ? ".self-board .life-zone" : ".opponent-board .life-zone",
    );
  }
}
