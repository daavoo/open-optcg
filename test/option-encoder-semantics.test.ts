import { describe, expect, it } from "vitest";
import { cardRegistry } from "@one-piece-sim/cards";
import { observe } from "@one-piece-sim/engine-core";
import {
  GRANTABLE_KEYWORDS,
  PAYOFF_KINDS,
  type LegalAction,
} from "@one-piece-sim/protocol";
import { compactDecision } from "@one-piece-sim/agents/scorer";
import {
  OPTION_NUMBERS,
  OPTION_ROW_COLUMN,
  OPTION_V10_COST_COLUMN,
  OPTION_V10_DEST_META_COLUMN,
  OPTION_V10_DEST_ZONE_COLUMN,
  OPTION_V10_DON_COLUMN,
  OPTION_V10_KEYWORD_COLUMN,
  OPTION_V10_PAYOFF_COLUMN,
  OPTION_V10_POWER_COLUMN,
  OPTION_V10_SIGNALS_COLUMN,
  SEMANTIC_ZONES,
  V9_OPTION_NUMBERS,
} from "../packages/agents/src/scorer/compact.js";
import {
  activateMainPrograms,
  counterEventPrograms,
  eventMainPrograms,
  leaderWatcherPrograms,
  onBlockPrograms,
  onEndOfYourTurnPrograms,
  onKoPrograms,
  onOpponentAttackPrograms,
  onPlayPrograms,
  onStartOfYourTurnPrograms,
  triggerPrograms,
  whenAttackingPrograms,
  whenRestedPrograms,
} from "../packages/engine-core/src/mechanics/index.js";
import type {
  MechanicEffect,
  MechanicProgram,
} from "../packages/engine-core/src/mechanic-dsl.js";
import { pendingOptionSemantics } from "../packages/engine-core/src/legal-actions/effect-semantics.js";
import { character, instance, scenario } from "./support/index.js";

const ROWS = new Map(
  [...cardRegistry.keys()].sort().map((number, row) => [number, row]),
);

const GUNKO_DECK =
  "(Purple/Black) Saint Gunko - heartpiratestcg OP-18 Pre-release";
const SPANDAM_DECK = "(Black/Yellow) Spandam - tinkerer OP-18 Pre-release";
const RED_DECK = "(Red) Monkey.D.Luffy - Starter Deck 31";
const GREEN_DECK = "(Green) Roronoa Zoro - Starter Deck 32";

function collectChoiceNodes(
  effect: MechanicEffect,
  into: Extract<MechanicEffect, { kind: "choice" }>[],
): void {
  switch (effect.kind) {
    case "choice":
      into.push(effect);
      for (const branch of effect.branches) {
        if (branch.effect) collectChoiceNodes(branch.effect, into);
      }
      return;
    case "sequence":
      for (const step of effect.effects) collectChoiceNodes(step, into);
      return;
    case "if":
      collectChoiceNodes(effect.then, into);
      if (effect.else) collectChoiceNodes(effect.else, into);
      return;
    case "optional":
    case "select":
    case "choose":
    case "bind-battle-target":
    case "pick-from-hand":
    case "return-don-choice":
    case "at-end-of-turn-effect":
      collectChoiceNodes(effect.effect, into);
      return;
    default:
      return;
  }
}

describe("rules-complete v10 option semantics & encoding", () => {
  it("encodes OP18-085 Cerberus + OP18-119 Saint Shamrock across play, activate, target, and modal choice", () => {
    const game = scenario()
      .decks(GUNKO_DECK, SPANDAM_DECK)
      .seed("cerberus-shamrock-v10")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withBoard("p1", [
        character("shamrock-a", "OP18-119", { playedTurn: 7 }),
        character("shamrock-b", "OP18-119", { playedTurn: 9 }),
      ])
      .withHand("p1", [instance("cerb", "OP18-085")])
      .build();

    // 1. Play-card step: multi-keyword union (Rush + Banish + Unblockable) and self-bounce cost.
    const playObs = observe(game.state, "p1");
    const playIdx = playObs.legalActions.findIndex(
      (a) => a.type === "play-card" && a.cardInstanceId === "cerb",
    );
    expect(playIdx).toBeGreaterThanOrEqual(0);
    const playAct = playObs.legalActions[playIdx]!;
    expect(playAct.type === "play-card" && playAct.semantics?.keywords).toEqual(
      ["Rush", "Banish", "Unblockable"],
    );
    const playDec = compactDecision(playObs, playObs.legalActions, ROWS);
    const playRow = playDec.options[playIdx]!;
    for (const kw of ["Rush", "Banish", "Unblockable"] as const) {
      expect(
        playRow[5 + OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS.indexOf(kw)],
      ).toBe(1);
    }

    // 2. Activate-main step: self-bounce cost + multi-keyword union.
    game.play({ type: "play-card", cardInstanceId: "cerb" });
    const actObs = observe(game.state, "p1");
    const actIdx = actObs.legalActions.findIndex(
      (a) => a.type === "activate-main" && a.sourceInstanceId === "cerb",
    );
    expect(actIdx).toBeGreaterThanOrEqual(0);
    const actDec = compactDecision(actObs, actObs.legalActions, ROWS);
    const actRow = actDec.options[actIdx]!;
    expect(actRow[5 + OPTION_V10_COST_COLUMN + 4]).toBe(1); // bouncesOwn = 1
    for (const kw of ["Rush", "Banish", "Unblockable"] as const) {
      expect(
        actRow[5 + OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS.indexOf(kw)],
      ).toBe(1);
    }

    // 3. Target-selection step (two Shamrocks on board, so choose pauses for target pick).
    game.play({ type: "activate-main", optionId: "mechanic-main:cerb" });
    const chooseObs = observe(game.state, "p1");
    const pickA = chooseObs.legalActions.find(
      (a) => a.type === "resolve-effect" && a.optionId === "shamrock-a",
    );
    expect(
      pickA?.type === "resolve-effect" && pickA.semantics?.keywords,
    ).toEqual(["Rush", "Banish", "Unblockable"]);

    // 4. Modal choice step: rush vs banish vs unblockable get exact one-hot keywords AND p2 -> shamrock-a!
    game.play({ type: "resolve-effect", optionId: "shamrock-a" });
    const modeObs = observe(game.state, "p1");
    const modeDec = compactDecision(modeObs, modeObs.legalActions, ROWS);
    const shamrockTokenIdx = modeDec.cards.findIndex(
      (c, idx) =>
        c[0] === ROWS.get("OP18-119") &&
        idx ===
          2 +
            modeObs.self.hand.length +
            modeObs.self.board.findIndex((b) => b.instanceId === "shamrock-a") -
            1,
    );
    expect(shamrockTokenIdx).toBeGreaterThanOrEqual(0);

    const checkMode = (
      modeId: string,
      expectedKw: (typeof GRANTABLE_KEYWORDS)[number],
    ) => {
      const idx = modeObs.legalActions.findIndex(
        (a) => a.type === "resolve-effect" && a.optionId === modeId,
      );
      expect(idx).toBeGreaterThanOrEqual(0);
      const row = modeDec.options[idx]!;
      expect(row).toHaveLength(5 + OPTION_NUMBERS);
      expect(row[3]).toBe(shamrockTokenIdx); // p2 points directly to bound Saint Shamrock!
      expect(
        row[5 + OPTION_V10_PAYOFF_COLUMN + PAYOFF_KINDS.indexOf("keyword")],
      ).toBe(1);
      for (const kw of GRANTABLE_KEYWORDS) {
        expect(
          row[5 + OPTION_V10_KEYWORD_COLUMN + GRANTABLE_KEYWORDS.indexOf(kw)],
        ).toBe(kw === expectedKw ? 1 : 0);
      }
      return row.slice(5 + V9_OPTION_NUMBERS);
    };

    const rushVec = checkMode("rush", "Rush");
    const banishVec = checkMode("banish", "Banish");
    const unblockableVec = checkMode("unblockable", "Unblockable");
    // shamrock-a was played on Turn 7 (not summoning-sick on Turn 9), so granting [Rush] is redundant (inert = 1),
    // whereas [Banish] and [Unblockable] add live capabilities (inert = 0).
    expect(rushVec[OPTION_NUMBERS - V9_OPTION_NUMBERS - 1]).toBe(1);
    expect(banishVec[OPTION_NUMBERS - V9_OPTION_NUMBERS - 1]).toBe(0);
    expect(unblockableVec[OPTION_NUMBERS - V9_OPTION_NUMBERS - 1]).toBe(0);
    expect(rushVec).not.toEqual(banishVec);
    expect(banishVec).not.toEqual(unblockableVec);
    expect(rushVec).not.toEqual(unblockableVec);
  });

  it("separates real battle counters from Bandai Q&A aside counters on non-attacked cards", () => {
    const game = scenario()
      .decks(RED_DECK, GREEN_DECK)
      .seed("aside-counter-v10")
      .atTurn(5, { active: "p1" })
      .bareTable()
      .withBoard("p2", [character("ally", "ST32-003", { playedTurn: 3 })])
      .withHand("p2", [instance("c2k", "ST32-004")])
      .build();

    game.play({
      type: "attack",
      attackerInstanceId: "p1-leader",
      targetInstanceId: "p2-leader",
    });
    if (game.state.phase === "block") game.play({ type: "pass" });

    const obs = observe(game.state, "p2");
    const realIdx = obs.legalActions.findIndex(
      (a) => a.type === "counter" && a.targetInstanceId === undefined,
    );
    const asideIdx = obs.legalActions.findIndex(
      (a) => a.type === "counter" && a.targetInstanceId === "ally",
    );
    expect(realIdx).toBeGreaterThanOrEqual(0);
    expect(asideIdx).toBeGreaterThanOrEqual(0);

    const dec = compactDecision(obs, obs.legalActions, ROWS);
    const realRow = dec.options[realIdx]!;
    const asideRow = dec.options[asideIdx]!;
    expect(realRow).not.toEqual(asideRow);
    // p2 points to p2-leader on real counter and to ally on aside counter.
    expect(realRow[3]).not.toBe(asideRow[3]);
    expect(realRow[3]).toBeGreaterThanOrEqual(0);
    expect(asideRow[3]).toBeGreaterThanOrEqual(0);
    // counterProtectsTarget is +1 on real counter and -1 on aside counter.
    expect(realRow[5 + OPTION_V10_SIGNALS_COLUMN + 3]).toBe(1);
    expect(asideRow[5 + OPTION_V10_SIGNALS_COLUMN + 3]).toBe(-1);
    expect(asideRow[5 + OPTION_V10_SIGNALS_COLUMN + 7]).toBe(1); // inert
  });

  it("encodes incoming 6th Character identity alongside trashed board Character on full-board replacement", () => {
    const game = scenario()
      .decks(RED_DECK, GREEN_DECK)
      .seed("full-board-v10")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withBoard("p1", [
        character("b1", "ST31-002", { playedTurn: 1 }),
        character("b2", "ST31-003", { playedTurn: 1 }),
        character("b3", "ST31-004", { playedTurn: 1 }),
        character("b4", "ST31-005", { playedTurn: 1 }),
        character("b5", "OP01-016", { playedTurn: 1 }),
      ])
      .withHand("p1", [instance("incoming", "OP12-015")])
      .build();

    game.play({ type: "play-card", cardInstanceId: "incoming" });
    const obs = observe(game.state, "p1");
    const dec = compactDecision(obs, obs.legalActions, ROWS);
    expect(obs.legalActions).toHaveLength(5);
    for (const row of dec.options) {
      expect(row[2]).toBeGreaterThanOrEqual(0); // p1 = board character trashed
      expect(row[5 + OPTION_ROW_COLUMN]).toBe(ROWS.get("OP12-015")); // searched_card = incoming 6th character
      expect(
        row[5 + OPTION_V10_DEST_ZONE_COLUMN + SEMANTIC_ZONES.indexOf("trash")],
      ).toBe(1);
    }
  });

  it("distinguishes top vs bottom stack placement on order-to-bottom with alternate destination (ST38-005)", () => {
    const game = scenario()
      .decks("(Blue/Black) Mr.0(Crocodile) - Starter Deck 38", GREEN_DECK)
      .seed("order-alternate-v10")
      .atTurn(7, { active: "p1" })
      .bareTable()
      .withHand("p1", [instance("scry", "ST38-005")])
      .withDeckTop("p1", [
        instance("d1", "ST31-002"),
        instance("d2", "ST31-003"),
        instance("d3", "ST31-004"),
      ])
      .build();

    game.play({ type: "play-card", cardInstanceId: "scry" });
    const obs = observe(game.state, "p1");
    expect(obs.legalActions).toHaveLength(2);
    const dec = compactDecision(obs, obs.legalActions, ROWS);
    const posCol = 5 + OPTION_V10_DEST_META_COLUMN + 1;
    const positions = dec.options.map((r) => r[posCol]);
    expect(new Set(positions)).toEqual(new Set([-1, 1]));
    expect(dec.options[0]).not.toEqual(dec.options[1]);
  });

  it("distinguishes top vs bottom face-up Life placement on move-character-to-life (P-085)", () => {
    const game = scenario()
      .decks(RED_DECK, GREEN_DECK)
      .seed("move-to-life-v10")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withLeader("p1", "ST36-001")
      .withLife("p1", [instance("l1", "ST31-002")])
      .withLife("p2", [
        instance("l2a", "ST32-002"),
        instance("l2b", "ST32-003"),
      ])
      .withHand("p1", [instance("p085", "P-085")])
      .withBoard("p2", [character("target", "FIX-002", { playedTurn: 3 })])
      .build();

    game.play({ type: "play-card", cardInstanceId: "p085" });
    game.play({ type: "resolve-effect", optionId: "target" });
    const obs = observe(game.state, "p1");
    const topIdx = obs.legalActions.findIndex(
      (a) => a.type === "resolve-effect" && a.optionId === "top",
    );
    const botIdx = obs.legalActions.findIndex(
      (a) => a.type === "resolve-effect" && a.optionId === "bottom",
    );
    expect(topIdx).toBeGreaterThanOrEqual(0);
    expect(botIdx).toBeGreaterThanOrEqual(0);

    const dec = compactDecision(obs, obs.legalActions, ROWS);
    const topRow = dec.options[topIdx]!;
    const botRow = dec.options[botIdx]!;
    expect(topRow).not.toEqual(botRow);
    expect(topRow[5 + OPTION_V10_DEST_META_COLUMN + 1]).toBe(1);
    expect(botRow[5 + OPTION_V10_DEST_META_COLUMN + 1]).toBe(-1);
    expect(topRow[5 + OPTION_V10_DEST_META_COLUMN + 2]).toBe(1); // faceUp = true
  });

  it("computes candidate-specific powerDelta on set-base-power (EB04-010) and splits active vs rested DON!! ramp", () => {
    const game = scenario()
      .decks(
        "(Purple) Kaido - Official Feature Deck",
        "(Purple) Charlotte Katakuri - Starter Deck 34",
      )
      .seed("base-power-and-ramp-v10")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withDon("p1", { active: 8 })
      .withDonDeck("p1", 4)
      .withBoard("p1", [
        character("king", "EB04-031", { playedTurn: 5 }),
        character("queen", "EB04-032", { playedTurn: 5 }),
      ])
      .withHand("p1", [instance("zeroer", "EB04-010")])
      .withBoard("p2", [
        character("small", "ST34-002", { playedTurn: 3 }),
        character("big", "OP17-062", { playedTurn: 3 }),
      ])
      .build();

    // Check King (+1 active, +1 rested) vs Queen (+0 active, +1 rested) split DON!! columns.
    const mainObs = observe(game.state, "p1");
    const mainDec = compactDecision(mainObs, mainObs.legalActions, ROWS);
    const kingIdx = mainObs.legalActions.findIndex(
      (a) => a.type === "activate-main" && a.sourceInstanceId === "king",
    );
    const queenIdx = mainObs.legalActions.findIndex(
      (a) => a.type === "activate-main" && a.sourceInstanceId === "queen",
    );
    expect(mainDec.options[kingIdx]![5 + OPTION_V10_DON_COLUMN]).toBe(1);
    expect(mainDec.options[kingIdx]![5 + OPTION_V10_DON_COLUMN + 1]).toBe(1);
    expect(mainDec.options[queenIdx]![5 + OPTION_V10_DON_COLUMN]).toBe(0);
    expect(mainDec.options[queenIdx]![5 + OPTION_V10_DON_COLUMN + 1]).toBe(1);

    // Play EB04-010 to trigger set-base-power = 0 target choice via real engine transition.
    const zeroGame = scenario()
      .decks(RED_DECK, GREEN_DECK)
      .seed("eb04-010-zero-delta-v10")
      .atTurn(11, { active: "p1" })
      .bareTable()
      .withHand("p1", [instance("zeroer", "EB04-010")])
      .withBoard("p2", [
        character("small", "ST34-002", { playedTurn: 3 }),
        character("big", "OP17-062", { playedTurn: 3 }),
      ])
      .build();
    zeroGame.play({ type: "play-card", cardInstanceId: "zeroer" });
    const zeroObs = observe(zeroGame.state, "p1");
    const zeroDec = compactDecision(zeroObs, zeroObs.legalActions, ROWS);
    const smallIdx = zeroObs.legalActions.findIndex(
      (a) => a.type === "resolve-effect" && a.optionId === "small",
    );
    const bigIdx = zeroObs.legalActions.findIndex(
      (a) => a.type === "resolve-effect" && a.optionId === "big",
    );
    expect(smallIdx).toBeGreaterThanOrEqual(0);
    expect(bigIdx).toBeGreaterThanOrEqual(0);
    const smallDelta = zeroDec.options[smallIdx]![5 + OPTION_V10_POWER_COLUMN]!;
    const bigDelta = zeroDec.options[bigIdx]![5 + OPTION_V10_POWER_COLUMN]!;
    expect(smallDelta).toBeLessThan(0);
    expect(bigDelta).toBeLessThan(smallDelta);
    expect(zeroDec.options[bigIdx]![5 + OPTION_V10_POWER_COLUMN + 1]).toBe(1); // setsBasePower
  });

  it("never leaks hidden opponent deck-top cost across OP11-081 cost-guess branches", () => {
    const buildWithOpponentTop = (topCard: string) => {
      const g = scenario()
        .decks("(Purple) Charlotte Katakuri - Starter Deck 34", GREEN_DECK)
        .seed("hidden-deck-top-guard-op11-081")
        .atTurn(9, { active: "p1" })
        .bareTable()
        .withDon("p1", { active: 8 })
        .withHand("p1", [instance("cognac", "OP11-081")])
        .withBoard("p2", [character("foe", "ST32-003", { playedTurn: 3 })])
        .withDeckTop("p2", [instance("top", topCard)])
        .build();
      g.play({ type: "activate-main", optionId: "mechanic-event:cognac" });
      return observe(g.state, "p1");
    };

    const lowTopObs = buildWithOpponentTop("ST32-002");
    const highTopObs = buildWithOpponentTop("ST32-004");
    expect(lowTopObs.legalActions).toHaveLength(11);
    expect(
      lowTopObs.legalActions.map(
        (a) =>
          (a as Extract<LegalAction, { type: "resolve-effect" }>).semantics,
      ),
    ).toEqual(
      highTopObs.legalActions.map(
        (a) =>
          (a as Extract<LegalAction, { type: "resolve-effect" }>).semantics,
      ),
    );
    const semSet = new Set(
      lowTopObs.legalActions.map((a) =>
        JSON.stringify(
          (a as Extract<LegalAction, { type: "resolve-effect" }>).semantics,
        ),
      ),
    );
    expect(semSet.size).toBe(1);
  });

  it("extracts non-empty structured semantics for every modal choice branch across all registered card mechanics", () => {
    const base = scenario()
      .decks(GUNKO_DECK, SPANDAM_DECK)
      .seed("all-modal-choices-sweep")
      .atTurn(7, { active: "p1" })
      .bareTable()
      .withBoard("p1", [character("ally", "OP18-119", { playedTurn: 5 })])
      .withBoard("p2", [character("foe", "OP18-088", { playedTurn: 5 })])
      .build();

    const extractProgram = (entry: unknown): MechanicProgram | undefined =>
      typeof entry === "object" && entry !== null && "program" in entry
        ? (entry as { program?: MechanicProgram }).program
        : (entry as MechanicProgram | undefined);

    const registries: readonly [string, ReadonlyMap<string, unknown>][] = [
      ["onPlay", onPlayPrograms],
      ["activateMain", activateMainPrograms],
      ["eventMain", eventMainPrograms],
      ["counterEvent", counterEventPrograms],
      ["trigger", triggerPrograms],
      ["whenAttacking", whenAttackingPrograms],
      ["onKo", onKoPrograms],
      ["onBlock", onBlockPrograms],
      ["onOpponentAttack", onOpponentAttackPrograms],
      ["whenRested", whenRestedPrograms],
      ["leaderWatcher", leaderWatcherPrograms],
      ["onStartOfTurn", onStartOfYourTurnPrograms],
      ["onEndOfTurn", onEndOfYourTurnPrograms],
    ];

    let choiceNodeCount = 0;
    let branchCount = 0;

    for (const [windowName, registry] of registries) {
      for (const [cardNumber, raw] of registry) {
        const program = extractProgram(raw);
        if (!program?.effect) continue;
        const choices: Extract<MechanicEffect, { kind: "choice" }>[] = [];
        collectChoiceNodes(program.effect, choices);
        for (const choiceNode of choices) {
          choiceNodeCount += 1;
          for (const branch of choiceNode.branches) {
            branchCount += 1;
            const sem = pendingOptionSemantics(
              base.state,
              "p1",
              {
                kind: "mechanic-choice",
                playerId: "p1",
                sourceCardNumber: cardNumber,
                sourceInstanceId: "ally",
                choice: {
                  kind: "choice",
                  execution: {
                    context: {
                      sourcePlayerId: "p1",
                      source: { instanceId: "ally", cardNumber },
                    },
                    bindings: { __source: ["ally"] },
                    queue: [],
                  },
                  branches: choiceNode.branches,
                },
              },
              branch.id,
              { kind: "mode", mode: branch.id },
            );
            expect(
              sem,
              `${cardNumber} (${windowName}) branch '${branch.id}' produced empty semantics`,
            ).toBeDefined();
            if (branch.effect) {
              const hasSignal =
                (sem?.payoff?.length ?? 0) > 0 ||
                sem?.cost !== undefined ||
                sem?.dealsLifeDamage !== undefined ||
                sem?.deniesOpponentDon !== undefined ||
                sem?.inert === true;
              expect(
                hasSignal,
                `${cardNumber} (${windowName}) branch '${branch.id}' had effect '${branch.effect.kind}' without semantic signal`,
              ).toBe(true);
            }
          }
        }
      }
    }

    expect(choiceNodeCount).toBeGreaterThanOrEqual(60);
    expect(branchCount).toBeGreaterThanOrEqual(120);
  });

  it("marks [This Turn] combat-keyword grants as inert when target is already rested", () => {
    const game = scenario()
      .decks(GUNKO_DECK, SPANDAM_DECK)
      .seed("cerberus-rested-inert")
      .atTurn(9, { active: "p1" })
      .bareTable()
      .withBoard("p1", [
        character("shamrock-rested", "OP18-119", {
          playedTurn: 7,
          rested: true,
        }),
      ])
      .withHand("p1", [instance("cerb", "OP18-085")])
      .build();

    // Even before modal selection, playing OP18-085 when the sole eligible target on board is rested is flagged inert.
    const playObs = observe(game.state, "p1");
    const playCerb = playObs.legalActions.find(
      (a) => a.type === "play-card" && a.cardInstanceId === "cerb",
    );
    expect(playCerb?.type === "play-card" && playCerb.semantics?.inert).toBe(
      true,
    );

    game.play({ type: "play-card", cardInstanceId: "cerb" });
    game.play({ type: "activate-main", optionId: "mechanic-main:cerb" });
    if (
      observe(game.state, "p1").legalActions.some(
        (a) => a.type === "resolve-effect" && a.optionId === "shamrock-rested",
      )
    ) {
      game.play({ type: "resolve-effect", optionId: "shamrock-rested" });
    }
    const modeObs = observe(game.state, "p1");
    for (const modeId of ["rush", "banish", "unblockable"]) {
      const modeAct = modeObs.legalActions.find(
        (a) => a.type === "resolve-effect" && a.optionId === modeId,
      );
      expect(
        modeAct?.type === "resolve-effect" && modeAct.semantics?.inert,
      ).toBe(true);
    }
  });
});
