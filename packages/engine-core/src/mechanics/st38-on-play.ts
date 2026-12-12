/**
 * ST-38 `[On Play]` and `[On K.O.]` programs.
 *
 * Split by timing window like every other whole-product import; see
 * `mechanics/README.md`. Comments paraphrase what each program has to do
 * rather than quoting the card -- printed text is a runtime asset, not repo
 * content (`pnpm card:text ST38-0xx` prints it from the local cache).
 */
import type { MechanicEffect, MechanicProgram } from "../mechanics.js";
import { type SetMechanics } from "./registry.js";
import { powerDebuff } from "./op08-shared.js";
import { BAROQUE_LEADER } from "./st38-shared.js";

const drawOneTrashOne = (bind: string): MechanicEffect => ({
  kind: "sequence",
  effects: [
    { kind: "draw", player: "self", count: 1 },
    {
      kind: "choose",
      selector: { player: "self", zone: "hand" },
      bind,
      min: 1,
      max: 1,
      effect: {
        kind: "move",
        binding: bind,
        to: { player: "self", zone: "trash" },
      },
    },
  ],
});

/** ST38-004: bounce any cost-2-or-less Character on either side. */
const st38BounceTwo: MechanicProgram = {
  effect: {
    kind: "choose",
    selector: {
      player: "either",
      zone: "board",
      category: "character",
      maxCost: 2,
    },
    bind: "st38-004-bounce",
    min: 0,
    max: 1,
    effect: {
      kind: "move",
      binding: "st38-004-bounce",
      to: { player: "owner", zone: "hand" },
    },
  },
};

/** ST38-005: scry 3 top/bottom, then draw 1 and trash 1. */
const st38ScryAndCycle: MechanicProgram = {
  effect: {
    kind: "sequence",
    effects: [
      {
        kind: "look-at",
        player: "self",
        count: 3,
        bind: "st38-005-look",
      },
      {
        kind: "select",
        selector: {
          player: "self",
          zone: "deck",
          binding: "st38-005-look",
        },
        bind: "st38-005-place",
        count: "all",
        effect: {
          kind: "order-to-bottom",
          binding: "st38-005-place",
          to: { player: "self", zone: "deck", position: "bottom" },
          alternate: { player: "self", zone: "deck", position: "top" },
        },
      },
      drawOneTrashOne("st38-005-trash"),
    ],
  },
};

/** ST38-008 Mr.0(Crocodile): play cost <= 5 Baroque Works from trash or K.O. opponent cost <= 5. */
const st38CrocodileModal: MechanicProgram = {
  effect: {
    kind: "choice",
    branches: [
      {
        id: "play-from-trash",
        label:
          "Play up to 1 cost 5 or less {Baroque Works} Character from trash",
        effect: {
          kind: "choose",
          selector: {
            player: "self",
            zone: "trash",
            category: "character",
            type: "Baroque Works",
            maxCost: 5,
          },
          bind: "st38-008-play",
          min: 0,
          max: 1,
          effect: { kind: "play", binding: "st38-008-play" },
        },
      },
      {
        id: "ko-opponent",
        label: "K.O. up to 1 opponent Character with cost 5 or less",
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxCost: 5,
          },
          bind: "st38-008-ko",
          min: 0,
          max: 1,
          effect: { kind: "knock-out", binding: "st38-008-ko" },
        },
      },
    ],
  },
};

export const st38OnPlayMechanics: SetMechanics = {
  onPlay: [
    [
      // ST38-003 Ms. All Sunday: opponent discards 1 card from hand.
      "ST38-003",
      {
        effect: {
          kind: "choose",
          selector: { player: "opponent", zone: "hand" },
          chooser: "opponent",
          bind: "st38-003-opp-trash",
          min: 1,
          max: 1,
          effect: {
            kind: "move",
            binding: "st38-003-opp-trash",
            to: { player: "owner", zone: "trash" },
          },
        },
      },
    ],
    ["ST38-004", st38BounceTwo],
    ["ST38-005", st38ScryAndCycle],
    ["ST38-008", st38CrocodileModal],
    ["ST38-011", { effect: drawOneTrashOne("st38-011-trash") }],
    [
      // ST38-013 Mr.5(Gem): under a Baroque Works Leader, when the opponent has
      // at least two base-cost 4+ Characters, K.O. an opposing cost <= 5 body.
      "ST38-013",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "all-of",
            conditions: [
              BAROQUE_LEADER,
              {
                kind: "selector-count",
                player: "opponent",
                selector: {
                  zone: "board",
                  category: "character",
                  minBaseCost: 4,
                },
                operator: "gte",
                value: 2,
              },
            ],
          },
          then: {
            kind: "choose",
            selector: {
              player: "opponent",
              zone: "board",
              category: "character",
              maxCost: 5,
            },
            bind: "st38-013-ko",
            min: 0,
            max: 1,
            effect: { kind: "knock-out", binding: "st38-013-ko" },
          },
        },
      },
    ],
  ],
  onKo: [
    [
      // ST38-003 Ms. All Sunday: play a cost <= 5 Baroque Works Character other
      // than Ms. All Sunday from hand, then give an opposing Character -2000.
      "ST38-003",
      {
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "choose",
              selector: {
                player: "self",
                zone: "hand",
                category: "character",
                type: "Baroque Works",
                maxCost: 5,
                excludeName: "Ms. All Sunday",
              },
              bind: "st38-003-play",
              min: 0,
              max: 1,
              effect: { kind: "play", binding: "st38-003-play" },
            },
            powerDebuff(2_000, "st38-003-debuff"),
          ],
        },
      },
    ],
    ["ST38-004", st38BounceTwo],
    ["ST38-005", st38ScryAndCycle],
    [
      // ST38-006: draw 2 under a Baroque Works Leader.
      "ST38-006",
      {
        effect: {
          kind: "if",
          condition: BAROQUE_LEADER,
          then: { kind: "draw", player: "self", count: 2 },
        },
      },
    ],
    [
      // ST38-007 Miss.MerryChristmas(Drophy): draw 1 at 4 or fewer cards in hand.
      "ST38-007",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "zone-count",
            player: "self",
            zone: "hand",
            operator: "lte",
            value: 4,
          },
          then: { kind: "draw", player: "self", count: 1 },
        },
      },
    ],
    ["ST38-008", st38CrocodileModal],
    [
      // ST38-010 Mr.2.Bon.Kurei(Bentham): play a cost <= 5 Baroque Works body from hand.
      "ST38-010",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "self",
            zone: "hand",
            category: "character",
            type: "Baroque Works",
            maxCost: 5,
          },
          bind: "st38-010-play",
          min: 0,
          max: 1,
          effect: { kind: "play", binding: "st38-010-play" },
        },
      },
    ],
    [
      // ST38-011 Mr.3(Galdino): K.O. an opposing Character with cost 2 or less.
      "ST38-011",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxCost: 2,
          },
          bind: "st38-011-ko",
          min: 0,
          max: 1,
          effect: { kind: "knock-out", binding: "st38-011-ko" },
        },
      },
    ],
    [
      // ST38-013 Mr.5(Gem): opponent with 6+ cards in hand discards 2.
      "ST38-013",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "zone-count",
            player: "opponent",
            zone: "hand",
            operator: "gte",
            value: 6,
          },
          then: {
            kind: "choose",
            selector: { player: "opponent", zone: "hand" },
            chooser: "opponent",
            bind: "st38-013-opp-trash",
            min: 2,
            max: 2,
            effect: {
              kind: "move",
              binding: "st38-013-opp-trash",
              to: { player: "owner", zone: "trash" },
            },
          },
        },
      },
    ],
  ],
};
