import { describe, expect, it } from "vitest";
import {
  applyAction,
  createGame,
  getLegalActions,
  type GameState,
} from "@one-piece-sim/engine-core";
import { resolveDeck } from "@one-piece-sim/decks";
import { fabricatedAttack, setTurnPlayer } from "./support/index.js";

function game(p1Deck: string, p2Deck: string): GameState {
  return createGame({
    gameId: "removal-1",
    p1: resolveDeck(p1Deck),
    p2: resolveDeck(p2Deck),
    seed: "removal-seed",
    startingPlayer: "p1",
  });
}

function putOnBoard(
  state: GameState,
  playerId: "p1" | "p2",
  cardNumber: string,
  instanceId: string,
  rested = false,
): void {
  state.players[playerId].board.push({
    instanceId,
    cardNumber,
    rested,
    playedTurn: 0,
    attachedDon: [],
    powerModifiers: [],
  });
}

function submit(
  state: GameState,
  predicate: (action: ReturnType<typeof getLegalActions>[number]) => boolean,
): GameState {
  const action = getLegalActions(state, state.activePlayer).find(predicate);
  expect(action, "no matching legal action").toBeDefined();
  return applyAction(state, { ...action!, revision: state.revision }).state;
}

function triggerOp12_113(): GameState {
  let state = game(
    "(Green) Roronoa Zoro - Starter Deck 32",
    "(Yellow) Eustass Kid - Starter Deck 36",
  );
  putOnBoard(state, "p1", "ST32-005", "cheap-zoro");
  putOnBoard(state, "p1", "OP12-027", "koushirou");
  state.phase = "trigger";
  setTurnPlayer(state, "p1");
  state.activePlayer = "p2";
  state.pendingTrigger = {
    playerId: "p2",
    card: { instanceId: "trigger-1", cardNumber: "OP12-113" },
  };
  state.activeAttack = fabricatedAttack(state, {
    attackerPlayerId: "p1",
    defenderPlayerId: "p2",
    attackerInstanceId: "p1-leader",
    targetInstanceId: "p2-leader",
    attackPower: 5000,
    counterPower: 0,
  });
  state = submit(
    state,
    (action) =>
      action.type === "resolve-trigger" && action.optionId === "activate",
  );
  const apply = getLegalActions(state, "p2").find(
    (action) =>
      action.type === "resolve-effect" && action.optionId === "apply",
  );
  if (apply) {
    state = applyAction(state, { ...apply, revision: state.revision }).state;
  }
  return state;
}

describe("centralised knock-out", () => {
  it("returns attached DON!! rested and trashes the card once", () => {
    let state = game(
      "(Green) Roronoa Zoro - Starter Deck 32",
      "(Red) Monkey.D.Luffy - Starter Deck 31",
    );
    putOnBoard(state, "p1", "ST32-004", "victim", true);
    state.players.p1.board.at(-1)!.attachedDon = ["don-a", "don-b"];
    putOnBoard(state, "p2", "ST31-004", "attacker");
    setTurnPlayer(state, "p2");
    state.phase = "counter";
    state.activePlayer = "p1";
    state.activeAttack = fabricatedAttack(state, {
      attackerPlayerId: "p2",
      defenderPlayerId: "p1",
      attackerInstanceId: "attacker",
      targetInstanceId: "victim",
      attackPower: 10000,
      counterPower: 0,
    });
    const result = applyAction(state, {
      ...getLegalActions(state, "p1").find((a) => a.type === "pass")!,
      revision: state.revision,
    });
    state = result.state;

    expect(state.players.p1.board).toHaveLength(0);
    expect(state.players.p1.trash.map((c) => c.instanceId)).toContain("victim");
    expect(state.players.p1.restedDon).toEqual(
      expect.arrayContaining(["don-a", "don-b"]),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        type: "character-ko",
        cardNumber: "ST32-004",
      }),
    );
  });

  it("offers Koushirou against an opponent effect on a Slash Character", () => {
    let state = triggerOp12_113();
    state = submit(
      state,
      (action) =>
        action.type === "resolve-effect" && action.optionId === "cheap-zoro",
    );
    const options = getLegalActions(state, "p1").flatMap((action) =>
      action.type === "resolve-effect" ? [action.optionId] : [],
    );
    expect(options).toContain("replace:koushirou");
    expect(options).toContain("ko:cheap-zoro");
  });
});

describe("OP12-113 Trigger no longer bypasses replacement effects", () => {
  it("asks the target's controller, not the removal's source", () => {
    const state = triggerOp12_113();
    const sourceOptions = getLegalActions(state, "p2").flatMap((action) =>
      action.type === "resolve-effect" ? [action.optionId] : [],
    );
    expect(sourceOptions).toContain("cheap-zoro");
    expect(sourceOptions).not.toContain("replace:koushirou");

    const picked = submit(
      state,
      (action) =>
        action.type === "resolve-effect" && action.optionId === "cheap-zoro",
    );
    expect(picked.activePlayer).toBe("p1");
    expect(picked.pendingEffect?.kind).toBe("mechanic-choice");
    const defenderOptions = getLegalActions(picked, "p1").flatMap((action) =>
      action.type === "resolve-effect" ? [action.optionId] : [],
    );
    expect(defenderOptions).toContain("replace:koushirou");
    expect(defenderOptions).toContain("ko:cheap-zoro");
  });

  it("resolves the replacement the target's controller picks", () => {
    let state = triggerOp12_113();
    state = submit(
      state,
      (action) =>
        action.type === "resolve-effect" && action.optionId === "cheap-zoro",
    );
    const resolved = submit(
      state,
      (action) =>
        action.type === "resolve-effect" &&
        action.optionId === "replace:koushirou",
    );

    expect(
      resolved.players.p1.board.find((card) => card.instanceId === "koushirou")
        ?.rested,
    ).toBe(true);
    expect(
      resolved.players.p1.board.some(
        (card) => card.instanceId === "cheap-zoro",
      ),
    ).toBe(true);
    expect(resolved.pendingEffect).toBeNull();
  });

  it("lets the target's controller decline and take the K.O.", () => {
    let state = triggerOp12_113();
    state = submit(
      state,
      (action) =>
        action.type === "resolve-effect" && action.optionId === "cheap-zoro",
    );
    const resolved = submit(
      state,
      (action) =>
        action.type === "resolve-effect" &&
        action.optionId === "ko:cheap-zoro",
    );

    expect(
      resolved.players.p1.board.some(
        (card) => card.instanceId === "cheap-zoro",
      ),
    ).toBe(false);
    expect(
      resolved.players.p1.board.find((card) => card.instanceId === "koushirou")
        ?.rested,
    ).toBe(false);
  });
});
