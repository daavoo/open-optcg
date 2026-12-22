import { describe, expect, it } from "vitest";
import type { LegalAction } from "@one-piece-sim/protocol";
import {
  ARENA_ANIM_TIER_KEY,
  ARENA_DON_ASSIGN_KEY,
  ARENA_THEME_KEY,
  BOARD_SKIN_KEY,
  DEFAULT_ARENA_ANIM_TIER,
  DEFAULT_ARENA_DON_ASSIGN,
  DEFAULT_ARENA_THEME,
  DEFAULT_BOARD_SKIN,
  rememberArenaAnimTier,
  rememberArenaDonAssign,
  rememberArenaTheme,
  rememberBoardSkin,
  resolveArenaAnimTier,
  resolveArenaDonAssign,
  resolveArenaTheme,
  resolveBoardSkin,
} from "../packages/web/src/board-skin.js";
import {
  computeFlightDurationMs,
  diffArenaMotion,
  type ArenaMotionSnapshot,
} from "../packages/web/src/arena-motion.js";
import {
  battleStepIndex,
  computeAttackArrowPath,
  computeHandArc,
  computeRestedMargins,
  handSortLabel,
  isDockableDecision,
  nextHandSort,
  sortHandCards,
} from "../packages/web/src/arena-ui.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("board skin resolution", () => {
  it("defaults to classic when query is empty", () => {
    expect(DEFAULT_BOARD_SKIN).toBe("classic");
    expect(resolveBoardSkin("")).toBe("classic");
  });

  it("lets the ?skin= query override storage and accepts friendly aliases", () => {
    const storedClassic = memoryStorage({ [BOARD_SKIN_KEY]: "classic" });
    expect(resolveBoardSkin("?skin=ARENA", storedClassic)).toBe("arena");
    expect(resolveBoardSkin("?skin=oplaytcg", storedClassic)).toBe("arena");
    expect(resolveBoardSkin("?skin=Classic")).toBe("classic");
    expect(resolveBoardSkin("?skin=default")).toBe("classic");
    expect(resolveBoardSkin("?skin=open-optcg")).toBe("classic");
  });

  it("persists board skin choice in storage and ignores invalid values", () => {
    const storage = memoryStorage();
    expect(resolveBoardSkin("", storage)).toBe("classic");
    rememberBoardSkin(storage, "arena");
    expect(storage.getItem(BOARD_SKIN_KEY)).toBe("arena");
    expect(resolveBoardSkin("", storage)).toBe("arena");
    rememberBoardSkin(storage, "classic");
    expect(storage.getItem(BOARD_SKIN_KEY)).toBe("classic");
    expect(resolveBoardSkin("", storage)).toBe("classic");
    expect(resolveBoardSkin("?skin=unknown")).toBe("classic");
    expect(
      resolveBoardSkin("", memoryStorage({ [BOARD_SKIN_KEY]: "invalid" })),
    ).toBe("classic");
  });

  it("defaults arena theme to light and persists dark/light choices", () => {
    expect(DEFAULT_ARENA_THEME).toBe("light");
    const storage = memoryStorage();
    expect(resolveArenaTheme(storage)).toBe("light");
    rememberArenaTheme(storage, "dark");
    expect(storage.getItem(ARENA_THEME_KEY)).toBe("dark");
    expect(resolveArenaTheme(storage)).toBe("dark");
    expect(resolveArenaTheme(memoryStorage({ [ARENA_THEME_KEY]: "bogus" }))).toBe("light");
  });

  it("defaults arena donAssign to cards and persists panel/cards choices", () => {
    expect(DEFAULT_ARENA_DON_ASSIGN).toBe("cards");
    const storage = memoryStorage();
    expect(resolveArenaDonAssign(storage)).toBe("cards");
    rememberArenaDonAssign(storage, "panel");
    expect(storage.getItem(ARENA_DON_ASSIGN_KEY)).toBe("panel");
    expect(resolveArenaDonAssign(storage)).toBe("panel");
    rememberArenaDonAssign(storage, "cards");
    expect(resolveArenaDonAssign(storage)).toBe("cards");
    expect(
      resolveArenaDonAssign(memoryStorage({ [ARENA_DON_ASSIGN_KEY]: "bogus" })),
    ).toBe("cards");
  });

  it("defaults arena animation tier to immersive and persists choices", () => {
    expect(DEFAULT_ARENA_ANIM_TIER).toBe("immersive");
    const storage = memoryStorage();
    expect(resolveArenaAnimTier(storage)).toBe("immersive");
    rememberArenaAnimTier(storage, "reduced");
    expect(storage.getItem(ARENA_ANIM_TIER_KEY)).toBe("reduced");
    expect(resolveArenaAnimTier(storage)).toBe("reduced");
    rememberArenaAnimTier(storage, "competitive");
    expect(resolveArenaAnimTier(storage)).toBe("competitive");
    expect(
      resolveArenaAnimTier(memoryStorage({ [ARENA_ANIM_TIER_KEY]: "bogus" })),
    ).toBe("immersive");
  });
});

describe("arena motion helpers", () => {
  const baseSnap: ArenaMotionSnapshot = {
    turn: 1,
    phase: "main",
    activePlayer: "p1",
    viewer: "p1",
    selfActiveDon: 1,
    oppActiveDon: 0,
    selfLife: 5,
    oppLife: 5,
    selfTrash: 0,
    oppTrash: 0,
    battleKey: null,
    battleAttackerId: null,
    battleTargetId: null,
    cards: {
      "p1-leader": {
        instanceId: "p1-leader",
        cardNumber: "ST01-001",
        zone: "leader",
        owner: "self",
        rested: false,
        attachedDon: 0,
        power: 5000,
        cost: null,
        rect: { left: 500, top: 500, width: 80, height: 112 },
        artBg: null,
      },
      "hand-1": {
        instanceId: "hand-1",
        cardNumber: "ST01-002",
        zone: "hand",
        owner: "self",
        rested: false,
        attachedDon: 0,
        power: 3000,
        cost: 1,
        rect: { left: 40, top: 700, width: 80, height: 112 },
        artBg: null,
      },
      "hand-2": {
        instanceId: "hand-2",
        cardNumber: "ST01-003",
        zone: "hand",
        owner: "self",
        rested: false,
        attachedDon: 0,
        power: 2000,
        cost: 1,
        rect: { left: 100, top: 700, width: 80, height: 112 },
        artBg: null,
      },
    },
    anchors: {
      selfDeck: null,
      selfDonDeck: null,
      oppDonDeck: null,
      selfTrash: null,
      oppTrash: null,
      selfCostArea: null,
    },
  };

  it("scales flight duration by distance and animation tier", () => {
    expect(computeFlightDurationMs(400, "competitive")).toBe(0);
    const shortMs = computeFlightDurationMs(50, "immersive");
    const longMs = computeFlightDurationMs(800, "immersive");
    expect(longMs).toBeGreaterThan(shortMs);
    expect(computeFlightDurationMs(400, "reduced")).toBeLessThan(
      computeFlightDurationMs(400, "immersive"),
    );
  });

  it("diffs turn change, draws, plays, DON!! attach, flips, power pop, battle, and life damage", () => {
    const nextSnap: ArenaMotionSnapshot = {
      ...baseSnap,
      turn: 3,
      selfActiveDon: 3,
      oppLife: 4,
      selfTrash: 1,
      battleKey: "3:p1-leader:p2-leader",
      battleAttackerId: "p1-leader",
      battleTargetId: "p2-leader",
      cards: {
        "p1-leader": {
          ...baseSnap.cards["p1-leader"]!,
          rested: true,
          attachedDon: 2,
          power: 7000,
        },
        "hand-1": {
          ...baseSnap.cards["hand-1"]!,
          zone: "field",
          rect: { left: 420, top: 440, width: 80, height: 112 },
        },
        "hand-3": {
          instanceId: "hand-3",
          cardNumber: "ST01-004",
          zone: "hand",
          owner: "self",
          rested: false,
          attachedDon: 0,
          power: 4000,
          cost: 2,
          rect: { left: 160, top: 700, width: 80, height: 112 },
          artBg: null,
        },
      },
    };
    const diff = diffArenaMotion(baseSnap, nextSnap);
    expect(diff.turnChanged).toEqual({
      turn: 3,
      mine: true,
      kicker: "TURN 3",
      text: "Your turn",
    });
    expect(diff.drawnCardIds).toEqual(["hand-3"]);
    expect(diff.playedCardIds).toEqual(["hand-1"]);
    expect(diff.trashedCards).toEqual([
      { instanceId: "hand-2", cardNumber: "ST01-003", owner: "self" },
    ]);
    expect(diff.donEnteredSelf).toBe(2);
    expect(diff.donAttachedTargets).toEqual([
      { instanceId: "p1-leader", added: 2 },
    ]);
    expect(diff.orientationFlipped).toEqual([
      { instanceId: "p1-leader", toRested: true },
    ]);
    expect(diff.powerPopIds).toEqual(["p1-leader"]);
    expect(diff.battleStarted).toEqual({
      attackerId: "p1-leader",
      targetId: "p2-leader",
    });
    expect(diff.lifeDamagedSides).toEqual(["opponent"]);
  });

  it("does not emit turnChanged when priority passes to defender for Block/Counter", () => {
    const startSnap: ArenaMotionSnapshot = {
      ...baseSnap,
      turn: 3,
      phase: "main",
      activePlayer: "p1",
      turnPlayer: "p1",
    };
    const blockSnap: ArenaMotionSnapshot = {
      ...startSnap,
      phase: "block",
      activePlayer: "p2",
      turnPlayer: "p1",
    };
    const counterSnap: ArenaMotionSnapshot = {
      ...startSnap,
      phase: "counter",
      activePlayer: "p2",
      turnPlayer: "p1",
    };
    expect(diffArenaMotion(startSnap, blockSnap).turnChanged).toBeNull();
    expect(diffArenaMotion(blockSnap, counterSnap).turnChanged).toBeNull();

    const nextTurnSnap: ArenaMotionSnapshot = {
      ...startSnap,
      turn: 4,
      phase: "main",
      activePlayer: "p2",
      turnPlayer: "p2",
    };
    expect(diffArenaMotion(counterSnap, nextTurnSnap).turnChanged).toEqual({
      turn: 4,
      mine: false,
      kicker: "TURN 4",
      text: "Opponent's turn",
    });
  });
});

describe("arena hand sorting", () => {
  const catalog: Record<string, { type: string; cost: number; counter: number }> = {
    C1: { type: "Character", cost: 4, counter: 1000 },
    C2: { type: "Event", cost: 1, counter: 0 },
    C3: { type: "Character", cost: 2, counter: 2000 },
    C4: { type: "Stage", cost: 3, counter: 0 },
  };
  const hand = [
    { cardNumber: "C1" },
    { cardNumber: "C2" },
    { cardNumber: "C3" },
    { cardNumber: "C4" },
  ];

  it("cycles sort modes in order", () => {
    expect(nextHandSort("original")).toBe("type");
    expect(nextHandSort("type")).toBe("cost");
    expect(nextHandSort("cost")).toBe("counter");
    expect(nextHandSort("counter")).toBe("original");
    expect(handSortLabel("counter")).toBe("Counter");
  });

  it("sorts non-mutatingly by type, cost, and counter", () => {
    const lookup = (id: string) => catalog[id];
    expect(sortHandCards(hand, "original", lookup).map((c) => c.cardNumber)).toEqual([
      "C1",
      "C2",
      "C3",
      "C4",
    ]);
    expect(sortHandCards(hand, "type", lookup).map((c) => c.cardNumber)).toEqual([
      "C3",
      "C1",
      "C2",
      "C4",
    ]);
    expect(sortHandCards(hand, "cost", lookup).map((c) => c.cardNumber)).toEqual([
      "C2",
      "C3",
      "C4",
      "C1",
    ]);
    expect(sortHandCards(hand, "counter", lookup).map((c) => c.cardNumber)).toEqual([
      "C3",
      "C1",
      "C2",
      "C4",
    ]);
    expect(hand.map((c) => c.cardNumber)).toEqual(["C1", "C2", "C3", "C4"]);
  });

  it("prefers currentCost over printed cost", () => {
    const discounted = [{ cardNumber: "C1", currentCost: 0 }, { cardNumber: "C2" }];
    expect(
      sortHandCards(discounted, "cost", (id) => catalog[id]).map((c) => c.cardNumber),
    ).toEqual(["C1", "C2"]);
  });
});

describe("arena layout geometry helpers", () => {
  it("keeps hands flat below 4 cards and arcs symmetrically from 4+", () => {
    for (let i = 0; i < 3; i += 1) {
      expect(computeHandArc(3, i)).toEqual({ rotateDeg: 0, dropPx: 0, zIndex: i + 1 });
    }
    const left = computeHandArc(5, 0, false);
    const mid = computeHandArc(5, 2, false);
    const right = computeHandArc(5, 4, false);
    expect(left.rotateDeg).toBeCloseTo(-right.rotateDeg, 5);
    expect(left.dropPx).toBeCloseTo(right.dropPx, 5);
    expect(mid.rotateDeg).toBeCloseTo(0, 5);
    expect(mid.dropPx).toBeCloseTo(0, 5);
    expect(left.dropPx).toBeGreaterThan(0);

    const oppLeft = computeHandArc(5, 0, true);
    expect(oppLeft.rotateDeg).toBeCloseTo(-left.rotateDeg, 5);
    expect(oppLeft.dropPx).toBeCloseTo(-left.dropPx, 5);
  });

  it("adds rested horizontal margin and compresses gracefully on tight rows", () => {
    const roomy = computeRestedMargins(
      [{ rested: false }, { rested: true }, { rested: false }],
      70,
      100,
      400,
    );
    expect(roomy).toEqual([0, 15, 0]);

    const tight = computeRestedMargins(
      [
        { rested: true },
        { rested: true },
        { rested: true },
        { rested: true },
        { rested: true },
      ],
      70,
      100,
      425,
    );
    expect(tight.every((m) => m > 0 && m < 15)).toBe(true);
    const used = 5 * 70 + tight.reduce((sum, m) => sum + m * 2, 0);
    expect(used).toBeLessThanOrEqual(425.01);
  });

  it("computes a curved cubic Bezier attack arrow path", () => {
    const arrow = computeAttackArrowPath(
      { left: 100, top: 500, width: 80, height: 112 },
      { left: 400, top: 100, width: 80, height: 112 },
    );
    expect(arrow.d).toMatch(/^M .+ C .+, .+, .+$/);
    expect(arrow.start).toEqual({ x: 140, y: 556 });
    expect(arrow.end).toEqual({ x: 440, y: 156 });
    expect(Number.isFinite(arrow.angleDeg)).toBe(true);
  });

  it("maps battle phases and dockable decisions accurately", () => {
    expect(battleStepIndex("block")).toBe(0);
    expect(battleStepIndex("counter")).toBe(1);
    expect(battleStepIndex("trigger")).toBe(2);
    expect(battleStepIndex("main")).toBeNull();

    expect(isDockableDecision("block", [], false, false)).toBe(true);
    expect(isDockableDecision("counter", [], false, false)).toBe(true);
    expect(isDockableDecision("trigger", [], false, false)).toBe(false);
    expect(isDockableDecision("mulligan", [], false, false)).toBe(false);
    expect(isDockableDecision("finished", [], false, false)).toBe(false);
    expect(isDockableDecision("block", [], true, false)).toBe(false);
    expect(isDockableDecision("counter", [], false, true)).toBe(false);

    const cardPickActions: LegalAction[] = [
      {
        actionId: "c-0",
        type: "resolve-effect",
        optionId: "o-0",
        effectKind: "search",
        sourceCardNumber: "OP01-016",
        option: {
          kind: "card",
          owner: "self",
          zone: "deck",
          card: {
            instanceId: "p1-c1",
            cardNumber: "ST01-002",
            name: "Usopp",
            category: "character",
            cost: 2,
            power: 2000,
            counter: 1000,
          },
        },
        summary: "Choose Usopp",
      },
      {
        actionId: "c-skip",
        type: "resolve-effect",
        optionId: "skip",
        effectKind: "search",
        sourceCardNumber: "OP01-016",
        option: { kind: "skip" },
        summary: "Choose no card",
      },
    ];
    expect(isDockableDecision("main", cardPickActions, false, false)).toBe(false);

    const confirmActions: LegalAction[] = [
      {
        actionId: "ok",
        type: "resolve-effect",
        optionId: "apply",
        effectKind: "optional",
        sourceCardNumber: "OP01-001",
        option: { kind: "confirm", choice: "apply" },
        summary: "Apply",
      },
      {
        actionId: "skip",
        type: "resolve-effect",
        optionId: "skip",
        effectKind: "optional",
        sourceCardNumber: "OP01-001",
        option: { kind: "skip" },
        summary: "Skip",
      },
    ];
    expect(isDockableDecision("main", confirmActions, false, false)).toBe(true);
    expect(
      isDockableDecision(
        "main",
        [
          ...confirmActions,
          ...confirmActions.map((a, i) => ({ ...a, actionId: `m-${i}` })),
          { ...confirmActions[0]!, actionId: "m-extra" },
        ],
        false,
        false,
      ),
    ).toBe(false);

    const faceDownActions: LegalAction[] = [
      {
        actionId: "fd-0",
        type: "resolve-effect",
        optionId: "o-0",
        effectKind: "discard",
        sourceCardNumber: "OP01-001",
        option: {
          kind: "face-down",
          owner: "opponent",
          zone: "hand",
          position: 0,
          of: 3,
        },
        summary: "Card 1",
      },
    ];
    expect(isDockableDecision("main", faceDownActions, false, false)).toBe(false);
  });
});
