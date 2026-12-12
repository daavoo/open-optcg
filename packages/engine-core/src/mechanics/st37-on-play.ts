/**
 * ST-37 `[On Play]` and `[On K.O.]` programs.
 *
 * Comments paraphrase what each program has to do rather than quoting the card
 * -- printed text is a runtime asset, not repo content.
 */
import { type SetMechanics } from "./registry.js";
import { powerDebuff } from "./op08-shared.js";
import { ALABASTA_LEADER } from "./st37-shared.js";

export const st37OnPlayMechanics: SetMechanics = {
  onPlay: [
    [
      // ST37-003 Sanji: under an Alabasta Leader, K.O. an opposing Character
      // with 4000 base power or less.
      "ST37-003",
      {
        effect: {
          kind: "if",
          condition: ALABASTA_LEADER,
          then: {
            kind: "choose",
            selector: {
              player: "opponent",
              zone: "board",
              category: "character",
              maxPower: 4_000,
            },
            bind: "st37-003-ko",
            min: 0,
            max: 1,
            effect: { kind: "knock-out", binding: "st37-003-ko" },
          },
        },
      },
    ],
    [
      // ST37-006 Portgas.D.Ace: give an opposing Character -3000 this turn.
      "ST37-006",
      { effect: powerDebuff(3_000, "st37-006-debuff") },
    ],
    [
      // ST37-010 Koza: draw 1 and trash 1 from hand.
      "ST37-010",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "choose",
              selector: { player: "self", zone: "hand" },
              bind: "st37-010-trash",
              min: 1,
              max: 1,
              effect: {
                kind: "move",
                binding: "st37-010-trash",
                to: { player: "self", zone: "trash" },
              },
            },
          ],
        },
      },
    ],
  ],
  onKo: [
    [
      // ST37-002 Usopp: K.O. an opposing Character with 2000 power or less.
      "ST37-002",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxCurrentPower: 2_000,
          },
          bind: "st37-002-ko",
          min: 0,
          max: 1,
          effect: { kind: "knock-out", binding: "st37-002-ko" },
        },
      },
    ],
    [
      // ST37-010 Koza: opponent trashes 1 card from hand.
      "ST37-010",
      {
        effect: {
          kind: "choose",
          selector: { player: "opponent", zone: "hand" },
          chooser: "opponent",
          bind: "st37-010-opp-trash",
          min: 1,
          max: 1,
          effect: {
            kind: "move",
            binding: "st37-010-opp-trash",
            to: { player: "owner", zone: "trash" },
          },
        },
      },
    ],
    [
      // ST37-013 Nefeltari Vivi & Karoo: play a cost <= 5 Character from hand.
      "ST37-013",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "self",
            zone: "hand",
            category: "character",
            maxCost: 5,
          },
          bind: "st37-013-play",
          min: 0,
          max: 1,
          effect: { kind: "play", binding: "st37-013-play" },
        },
      },
    ],
  ],
};
