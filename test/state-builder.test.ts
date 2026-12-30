import { describe, expect, it } from "vitest";
import { cards } from "@one-piece-sim/cards";
import { assertGameStateInvariants } from "@one-piece-sim/engine-core";
import { compactDecision } from "@one-piece-sim/agents/scorer";
import {
  autoDonForTurn,
  boardInstanceId,
  buildExportedEvalState,
  createBoardCardDraft,
  createDefaultDraft,
  createLifeCardDraft,
  createStageDraft,
  createZoneCardDraft,
  fillRemainingDeck,
  otherPlayer,
  parseImportedEvalState,
  randomFillSection,
  randomizeMidgameBoard,
  remainingDeckPool,
  resolvePlayerDeck,
  serializeEvalStateJson,
  swapPlayers,
  synthesizeEngineState,
  totalPlacedCards,
  validatePlayableState,
  type BuilderPhase,
} from "../packages/web/src/state-builder.js";
import { BrowserGameController } from "../packages/web/src/controller.js";

const P1_DECK = "(Red) Monkey.D.Luffy - Starter Deck 31";
const P2_DECK = "(Yellow) Eustass Kid - Starter Deck 36";

describe("state-builder", () => {
  it("synthesizes a valid GameState from the default draft", () => {
    const draft = createDefaultDraft(P1_DECK, P2_DECK, {});
    const res = synthesizeEngineState(draft, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(() => {
      assertGameStateInvariants(res.state, { exactDonCount: false });
    }).not.toThrow();
    expect(res.observation.activePlayer).toBe("p1");
    expect(res.observation.phase).toBe("main");
    expect(res.offeredActions.length).toBeGreaterThan(0);
    expect(res.state.players.p1.activeDon).toHaveLength(7);
    expect(res.state.players.p2.restedDon).toHaveLength(6);
  });

  it("applies board card modifiers, flags, keywords, stage, life, deck top knowledge, and turn history", () => {
    const draft = createDefaultDraft(P1_DECK, P2_DECK, {});
    const charCard = createBoardCardDraft("ST31-002");
    charCard.rested = true;
    charCard.attachedDon = 2;
    charCard.playedThisTurn = true;
    charCard.powerMod = -2000;
    charCard.costMod = -1;
    charCard.cannotAttack = true;
    charCard.cannotRest = true;
    charCard.cannotRefresh = true;
    charCard.blockerDisabled = true;
    charCard.effectsNegated = true;
    charCard.activatedThisTurn = true;
    charCard.keywords = [
      "Rush",
      "Blocker",
      "Double Attack",
      "Banish",
      "Unblockable",
    ];

    draft.players.p1.board = [charCard];
    draft.players.p1.stage = {
      ...createStageDraft("ST31-005"),
      rested: true,
      activatedThisTurn: true,
    };
    draft.players.p1.hand = [createZoneCardDraft("ST31-003")];
    draft.players.p1.life = [
      createLifeCardDraft("ST31-003", true),
      createLifeCardDraft("ST31-004", false),
    ];
    draft.players.p1.trash = [createZoneCardDraft("ST31-003")];
    draft.players.p1.deck = [createZoneCardDraft("ST31-003")];
    draft.players.p1.knownOwnDeckTop = true;
    draft.players.p1.history = {
      handTrashedThisTurn: true,
      characterKoedThisTurn: true,
      onPlayNegated: true,
      maxEventCostThisTurn: 3,
    };
    draft.players.p1.leader.rested = true;
    draft.players.p1.leader.attachedDon = 1;
    draft.players.p1.leader.powerMod = 1000;
    draft.players.p1.leader.cannotAttack = true;
    draft.players.p1.leader.activatedThisTurn = true;
    draft.players.p1.leader.keywords = ["Blocker", "Banish"];

    const res = synthesizeEngineState(draft, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const p1 = res.state.players.p1;
    expect(p1.board).toHaveLength(1);
    const b = p1.board[0]!;
    expect(b.instanceId).toBe(boardInstanceId("p1", 0));
    expect(b.rested).toBe(true);
    expect(b.attachedDon).toHaveLength(2);
    expect(b.playedTurn).toBe(res.state.turn);
    expect(b.powerModifiers).toEqual([
      { amount: -2000, expiresAtTurn: res.state.turn },
    ]);
    expect(b.costModifiers).toEqual([
      { amount: -1, expiresAtTurn: res.state.turn },
    ]);
    expect(b.cannotAttackUntilTurn).toBe(res.state.turn);
    expect(b.cannotRestUntilTurn).toBe(res.state.turn);
    expect(b.cannotRefreshUntilTurn).toBe(res.state.turn + 2);
    expect(b.blockerDisabledUntilTurn).toBe(res.state.turn);
    expect(b.rushUntilTurn).toBe(res.state.turn);
    expect(b.blockerUntilTurn).toBe(res.state.turn);
    expect(b.doubleAttackUntilTurn).toBe(res.state.turn);
    expect(b.banishUntilTurn).toBe(res.state.turn);
    expect(b.unblockableUntilTurn).toBe(res.state.turn);
    expect(res.state.negatedEffects).toEqual([
      { instanceId: b.instanceId, expiresAtTurn: res.state.turn },
    ]);
    expect(p1.stage?.rested).toBe(true);
    expect(p1.life[0]?.faceUp).toBe(true);
    expect(p1.life[1]?.faceUp).toBeUndefined();
    expect(p1.knownOwnDeckTop?.cardNumber).toBe("ST31-003");
    expect(res.state.handTrashedByEffectOnTurn?.p1).toBe(res.state.turn);
    expect(res.state.characterKoedOnTurn?.p1).toBe(res.state.turn);
    expect(p1.onPlayNegatedUntilTurn).toBe(res.state.turn);
    expect(res.state.eventsActivatedOnTurn?.p1).toBe(3);
    expect(p1.leaderRested).toBe(true);
    expect(p1.leaderAttachedDon).toHaveLength(1);
    expect(p1.leaderBlockerUntilTurn).toBe(res.state.turn);
    expect(p1.leaderBanishUntilTurn).toBe(res.state.turn);
  });

  it("synthesizes all five game phases cleanly with legal actions", () => {
    const phases: BuilderPhase[] = [
      "main",
      "block",
      "counter",
      "trigger",
      "mulligan",
    ];
    for (const phase of phases) {
      let draft = createDefaultDraft(P1_DECK, P2_DECK, {});
      draft = randomizeMidgameBoard(draft, {}, 1);
      draft.phase = phase;
      if (phase === "counter") {
        draft.players.p2.hand.push(createZoneCardDraft("ST21-002"));
      }
      const res = synthesizeEngineState(draft, {});
      expect(res.ok, `phase ${phase}`).toBe(true);
      if (!res.ok) continue;
      expect(res.state.phase).toBe(phase);
      const expectedActive =
        phase === "main" || phase === "mulligan" ? "p1" : "p2";
      expect(res.observation.activePlayer).toBe(expectedActive);
      expect(res.observation.legalActions.length).toBeGreaterThan(0);
    }
  });

  it("supports deterministic per-section random fill, character-only board cap, and fillRemainingDeck", () => {
    const base = createDefaultDraft(P1_DECK, P2_DECK, {});
    const manifest = resolvePlayerDeck(base.players.p1, {});
    const initialPool = remainingDeckPool(base.players.p1, manifest).length;
    expect(initialPool).toBe(50);

    const h1 = randomFillSection(base, "p1", "hand", 5, {}, 42);
    const h2 = randomFillSection(base, "p1", "hand", 5, {}, 42);
    expect(h1.added).toBe(5);
    expect(h1.draft.players.p1.hand.map((c) => c.cardNumber)).toEqual(
      h2.draft.players.p1.hand.map((c) => c.cardNumber),
    );
    expect(remainingDeckPool(h1.draft.players.p1, manifest)).toHaveLength(45);

    const b1 = randomFillSection(h1.draft, "p1", "board", 8, {}, 43);
    expect(b1.draft.players.p1.board).toHaveLength(5);
    for (const bc of b1.draft.players.p1.board) {
      expect(cards.require(bc.cardNumber).category).toBe("character");
    }

    const l1 = randomFillSection(b1.draft, "p1", "life", 4, {}, 44);
    expect(l1.draft.players.p1.life).toHaveLength(4);
    const t1 = randomFillSection(l1.draft, "p1", "trash", 6, {}, 45);
    expect(t1.draft.players.p1.trash).toHaveLength(6);

    const filled = fillRemainingDeck(t1.draft, "p1", {}, 46);
    expect(totalPlacedCards(filled.draft.players.p1)).toBe(50);
    expect(remainingDeckPool(filled.draft.players.p1, manifest)).toHaveLength(
      0,
    );

    const s1 = randomFillSection(base, "p1", "stage", 1, {}, 47);
    if (s1.added > 0) {
      expect(
        cards.require(s1.draft.players.p1.stage!.cardNumber).category,
      ).toBe("stage");
    }
  });

  it("swaps players cleanly including battle references and turnPlayer", () => {
    let draft = createDefaultDraft(P1_DECK, P2_DECK, {});
    draft = autoDonForTurn(draft, "p1");
    draft.players.p1.board = [createBoardCardDraft("ST31-002")];
    draft.battle.attackerInstanceId = boardInstanceId("p1", 0);
    draft.battle.targetInstanceId = "p2-leader";

    const swapped = swapPlayers(draft);
    expect(swapped.turnPlayer).toBe("p2");
    expect(swapped.players.p2.deckId).toBe(P1_DECK);
    expect(swapped.players.p1.deckId).toBe(P2_DECK);
    expect(swapped.players.p2.board).toHaveLength(1);
    expect(swapped.battle.attackerInstanceId).toBe(boardInstanceId("p2", 0));
    expect(swapped.battle.targetInstanceId).toBe("p1-leader");
  });

  it("exports labeled evaluation states compatible with compactDecision and round-trips JSON/JSONL", () => {
    const draft = randomizeMidgameBoard(
      createDefaultDraft(P1_DECK, P2_DECK, {}),
      {},
      7,
    );
    draft.id = "test-case-1";
    draft.category = "defense";
    draft.notes = "Pick pass or block";
    draft.phase = "counter";
    draft.players.p2.hand.push(createZoneCardDraft("ST21-002"));

    const res = synthesizeEngineState(draft, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const goodId = res.offeredActions[0]!.actionId;
    const badId = res.offeredActions.at(-1)!.actionId;
    const exported = buildExportedEvalState(
      draft,
      res,
      [goodId],
      goodId === badId ? [] : [badId],
    );
    expect(exported.labels?.targetActionIds).toEqual([goodId]);
    expect(exported.labels?.targetIndices).toEqual([0]);

    const rows = new Map<string, number>();
    let rowIdx = 0;
    for (const def of cards.cards()) {
      rows.set(def.cardNumber, rowIdx++);
    }
    const compact = compactDecision(
      exported.observation,
      res.offeredLegalActions,
      rows,
      { ownDeck: exported.decks[exported.seat].cards },
    );
    expect(compact.options.length).toBe(res.offeredLegalActions.length);

    const parsed = parseImportedEvalState(serializeEvalStateJson(exported));
    expect(parsed.id).toBe("test-case-1");
  });

  it("validates playability and resumes constructed states with undo and save/load", () => {
    const draft = randomizeMidgameBoard(
      createDefaultDraft(P1_DECK, P2_DECK, {}),
      {},
      11,
    );
    const synth = synthesizeEngineState(draft, {});
    expect(synth.ok).toBe(true);
    if (!synth.ok) return;

    expect(validatePlayableState(synth.state)).toBeNull();

    const overDonDraft = structuredClone(draft);
    overDonDraft.players.p1.activeDon = 10;
    overDonDraft.players.p1.restedDon = 1;
    const overDonSynth = synthesizeEngineState(overDonDraft, {});
    expect(overDonSynth.ok).toBe(true);
    if (!overDonSynth.ok) return;
    expect(validatePlayableState(overDonSynth.state)).toBeTruthy();

    const config = {
      p1Deck: P1_DECK,
      p2Deck: P2_DECK,
      p1Controller: "human" as const,
      p2Controller: "scorer" as const,
      seed: draft.seed,
      startingPlayer:
        draft.turn % 2 === 1 ? draft.turnPlayer : otherPlayer(draft.turnPlayer),
    };
    const controller = BrowserGameController.fromState(config, {
      state: synth.state,
    });
    const startObs = controller.activeObservation;
    expect(startObs.turn).toBe(synth.state.turn);
    expect(startObs.phase).toBe(synth.state.phase);
    expect(startObs.activePlayer).toBe(synth.state.activePlayer);
    expect(startObs.stateHash).toBe(synth.observation.stateHash);
    expect(controller.canUndo).toBe(false);

    const actionId = startObs.legalActions[0]!.actionId;
    const afterObs = controller.act(actionId);
    expect(afterObs.revision).toBeGreaterThan(startObs.revision);
    expect(controller.canUndo).toBe(true);

    const saved = controller.save();
    expect(saved.initialState).toBeDefined();
    const reloaded = BrowserGameController.load(saved);
    expect(reloaded.activeObservation.stateHash).toBe(afterObs.stateHash);

    const rewoundObs = controller.undo();
    expect(rewoundObs.stateHash).toBe(startObs.stateHash);
    expect(controller.canUndo).toBe(false);
  });
});
