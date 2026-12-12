/**
 * ST-37 `[Activate: Main]` and `[Main]` Event programs.
 *
 * Comments paraphrase what each program has to do rather than quoting the card
 * -- printed text is a runtime asset, not repo content.
 */
import { SOURCE_BINDING } from "../mechanics.js";
import { type SetMechanics } from "./registry.js";
import { payFromHand } from "./shared.js";
import { powerDebuff } from "./op08-shared.js";
import { ALABASTA_LEADER, ONLY_ALABASTA_CHARACTERS } from "./st37-shared.js";

export const st37MainMechanics: SetMechanics = {
  activateMain: [
    [
      // ST37-005 Nami: trash self to give an opposing Character -2000 under an
      // Alabasta Leader.
      "ST37-005",
      {
        oncePerTurn: false,
        program: {
          effect: {
            kind: "sequence",
            effects: [
              {
                kind: "move",
                binding: SOURCE_BINDING,
                to: { player: "self", zone: "trash" },
              },
              {
                kind: "if",
                condition: ALABASTA_LEADER,
                then: powerDebuff(2_000, "st37-005-debuff"),
              },
            ],
          },
        },
      },
    ],
    [
      // ST37-007 Monkey.D.Luffy: trash 1 from hand to negate an opposing
      // Character with 10000 power or less for this turn.
      "ST37-007",
      {
        oncePerTurn: true,
        requires: { handCards: 1 },
        program: {
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st37-007-cost",
            1,
            {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxCurrentPower: 10_000,
              },
              bind: "st37-007-negate",
              min: 0,
              max: 1,
              already: "negated",
              effect: {
                kind: "negate",
                binding: "st37-007-negate",
                expiresAfterTurns: 0,
              },
            },
          ),
        },
      },
    ],
    [
      // ST37-013 Nefeltari Vivi & Karoo: trash 1 from hand to give 1 rested
      // DON!!, then force opponent with 5+ hand to trash 1.
      "ST37-013",
      {
        oncePerTurn: true,
        requires: { handCards: 1 },
        program: {
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st37-013-cost",
            1,
            {
              kind: "sequence",
              effects: [
                { kind: "give-rested-don", player: "self", count: 1 },
                {
                  kind: "if",
                  condition: {
                    kind: "zone-count",
                    player: "opponent",
                    zone: "hand",
                    operator: "gte",
                    value: 5,
                  },
                  then: {
                    kind: "choose",
                    selector: { player: "opponent", zone: "hand" },
                    chooser: "opponent",
                    bind: "st37-013-opp-trash",
                    min: 1,
                    max: 1,
                    effect: {
                      kind: "move",
                      binding: "st37-013-opp-trash",
                      to: { player: "owner", zone: "trash" },
                    },
                  },
                },
              ],
            },
          ),
        },
      },
    ],
  ],
  eventMain: [
    [
      // ST37-016: under an Alabasta Leader, K.O. an opposing Character with
      // 3000 base power or less.
      "ST37-016",
      {
        cost: 1,
        program: {
          effect: {
            kind: "if",
            condition: ALABASTA_LEADER,
            then: {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxPower: 3_000,
              },
              bind: "st37-016-ko",
              min: 0,
              max: 1,
              effect: { kind: "knock-out", binding: "st37-016-ko" },
            },
          },
        },
      },
    ],
    [
      // ST37-017: while all own Characters are Alabasta, trash an opposing
      // Character with 10000 base power or less.
      "ST37-017",
      {
        cost: 6,
        program: {
          effect: {
            kind: "if",
            condition: ONLY_ALABASTA_CHARACTERS,
            then: {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxPower: 10_000,
              },
              bind: "st37-017-trash",
              min: 0,
              max: 1,
              effect: {
                kind: "move",
                binding: "st37-017-trash",
                to: { player: "owner", zone: "trash" },
              },
            },
          },
        },
      },
    ],
  ],
};
