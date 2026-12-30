import {
  OWN_CARDS_ZONES,
  SOURCE_BINDING,
  type MechanicProgram,
} from "../mechanics.js";
import { type SetMechanics } from "./registry.js";
import { donMinus, drawAndDiscard, lookAndAdd, payFromHand } from "./shared.js";

export const formatMechanics: SetMechanics = {
  onPlay: [
    [
      "OP01-016",
      lookAndAdd(5, "op01-016-look", {
        type: "Straw Hat Crew",
        excludeName: "Nami",
      }),
    ],
    [
      "ST31-001",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "choose",
              selector: {
                player: "self",
                zone: "hand",
                category: "character",
                type: "Straw Hat Crew",
                maxCost: 5,
                excludeName: "Sanji",
              },
              bind: "st31-001-play",
              min: 0,
              max: 1,
              effect: { kind: "play", binding: "st31-001-play" },
            },
          ],
        },
      },
    ],
    [
      "ST31-002",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "choose",
              selector: {
                player: "self",
                zone: "hand",
                type: "Straw Hat Crew",
                minCost: 1,
                maxCost: 1,
                anyOf: [{ category: "character" }, { category: "stage" }],
              },
              bind: "st31-002-play",
              min: 0,
              max: 1,
              effect: { kind: "play", binding: "st31-002-play" },
            },
          ],
        },
      },
    ],
    [
      "ST31-004",
      {
        effect: {
          kind: "select",
          selector: {
            player: "self",
            zone: OWN_CARDS_ZONES,
            includeLeader: true,
            type: "Straw Hat Crew",
          },
          bind: "st31-004-crew",
          count: "all",
          effect: {
            kind: "choose",
            selector: {
              player: "opponent",
              zone: "board",
              category: "character",
            },
            bind: "st31-004-target",
            min: 0,
            max: 1,
            effect: {
              kind: "modify-power",
              binding: "st31-004-target",
              amount: -1_000,
              expiresAfterTurns: 0,
              perCards: { binding: "st31-004-crew", each: 1 },
            },
          },
        },
      },
    ],
    [
      "ST32-001",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "leader-has-attribute",
            player: "self",
            attribute: "Slash",
          },
          then: {
            kind: "choose",
            selector: {
              player: "self",
              zone: [],
              includeLeader: true,
              attribute: "Slash",
              rested: false,
              canRest: true,
              includeActiveDon: true,
            },
            bind: "st32-001-cost",
            min: 0,
            max: 1,
            effect: {
              kind: "if",
              condition: {
                kind: "selector-count",
                player: "self",
                selector: {
                  player: "self",
                  zone: [],
                  includeLeader: true,
                  includeActiveDon: true,
                  binding: "st32-001-cost",
                },
                operator: "gte",
                value: 1,
              },
              then: {
                kind: "sequence",
                effects: [
                  { kind: "rest", binding: "st32-001-cost" },
                  drawAndDiscard(2, 1, "st32-001-trash"),
                ],
              },
            },
          },
        },
      },
    ],
    [
      "ST32-002",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxBaseCost: 6,
              },
              bind: "st32-002-lock",
              min: 0,
              max: 1,
              effect: {
                kind: "restrict",
                binding: "st32-002-lock",
                restriction: "cannot-rest",
                expiresAfterTurns: 1,
              },
            },
          ],
        },
      },
    ],
    [
      "ST32-003",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "leader-has-attribute",
            player: "self",
            attribute: "Slash",
          },
          then: {
            kind: "choose",
            selector: {
              player: "self",
              zone: "hand",
              category: "character",
              maxCost: 5,
              anyOf: [{ name: "Perona" }, { attribute: "Slash" }],
            },
            bind: "st32-003-play",
            min: 0,
            max: 1,
            effect: { kind: "play", binding: "st32-003-play" },
          },
        },
      },
    ],
    [
      "ST32-004",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxCost: 2,
            canRest: true,
          },
          bind: "st32-004-rest",
          min: 0,
          max: 2,
          effect: { kind: "rest", binding: "st32-004-rest" },
        },
      },
    ],
    [
      "ST32-005",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "leader-has-attribute",
            player: "self",
            attribute: "Slash",
          },
          then: {
            kind: "choose",
            selector: {
              player: "opponent",
              zone: "board",
              category: "character",
              maxCost: 2,
              canRest: true,
            },
            bind: "st32-005-rest",
            min: 0,
            max: 1,
            effect: { kind: "rest", binding: "st32-005-rest" },
          },
        },
      },
    ],
    [
      "ST33-001",
      {
        effect: {
          kind: "optional",
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st33-001-cost",
            1,
            { kind: "draw", player: "self", count: 1 },
          ),
        },
      },
    ],
    [
      "ST33-003",
      {
        effect: {
          kind: "optional",
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st33-003-cost",
            1,
            {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxCost: 2,
              },
              bind: "st33-003-bottom",
              min: 0,
              max: 2,
              effect: {
                kind: "move",
                binding: "st33-003-bottom",
                to: { player: "owner", zone: "deck", position: "bottom" },
              },
            },
          ),
        },
      },
    ],
    [
      "ST33-005",
      {
        effect: {
          kind: "if",
          condition: { kind: "leader-has-type", player: "self", type: "Navy" },
          then: {
            kind: "choose",
            selector: {
              player: "self",
              zone: "hand",
              category: "character",
              color: "Blue",
              type: "Navy",
              maxPower: 8_000,
              excludeName: "Monkey.D.Garp",
            },
            bind: "st33-005-play",
            min: 0,
            max: 1,
            effect: { kind: "play", binding: "st33-005-play" },
          },
        },
      },
    ],
    [
      "ST34-002",
      {
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "if",
              condition: {
                kind: "leader-has-type",
                player: "self",
                type: "Big Mom Pirates",
              },
              then: {
                kind: "add-don",
                player: "self",
                count: 1,
                rested: true,
              },
            },
            {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
                maxCost: 2,
              },
              bind: "st34-002-ko",
              min: 0,
              max: 1,
              effect: { kind: "knock-out", binding: "st34-002-ko" },
            },
          ],
        },
      },
    ],
    ["ST34-003", lookAndAdd(3, "st34-003-look", { type: "Big Mom Pirates" })],
    [
      "ST34-004",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "all-of",
            conditions: [
              { kind: "field-don", player: "self", operator: "gte", value: 4 },
              {
                kind: "zone-count",
                player: "self",
                zone: "hand",
                operator: "gte",
                value: 1,
              },
            ],
          },
          then: {
            kind: "optional",
            effect: payFromHand(
              { player: "self", zone: "hand" },
              "st34-004-cost",
              1,
              {
                kind: "sequence",
                effects: [
                  { kind: "return-don", player: "self", count: 4 },
                  {
                    kind: "select",
                    selector: { player: "self", zone: "deck", position: "top" },
                    bind: "st34-004-life",
                    count: 1,
                    effect: {
                      kind: "move",
                      binding: "st34-004-life",
                      to: { player: "self", zone: "life", position: "top" },
                    },
                  },
                  {
                    kind: "choose",
                    selector: {
                      player: "opponent",
                      zone: "board",
                      category: "character",
                    },
                    bind: "st34-004-zero",
                    min: 0,
                    max: 1,
                    effect: {
                      kind: "set-base-power",
                      binding: "st34-004-zero",
                      value: 0,
                      expiresAfterTurns: 0,
                    },
                  },
                ],
              },
            ),
          },
        },
      },
    ],
    [
      "ST35-001",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxPower: 2_000,
          },
          bind: "st35-001-ko",
          min: 0,
          max: 1,
          effect: { kind: "knock-out", binding: "st35-001-ko" },
        },
      },
    ],
    [
      "ST36-002",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "all-of",
            conditions: [
              { kind: "turn-player", player: "self" },
              {
                kind: "leader-has-type",
                player: "self",
                type: "Kid Pirates",
              },
            ],
          },
          then: {
            kind: "optional",
            effect: {
              kind: "select",
              selector: { player: "self", zone: "deck", position: "top" },
              bind: "st36-002-life",
              count: 1,
              effect: {
                kind: "move",
                binding: "st36-002-life",
                to: { player: "self", zone: "life", position: "top" },
              },
            },
          },
        },
      },
    ],
    [
      "ST36-004",
      {
        effect: {
          kind: "optional",
          effect: payFromHand(
            { player: "self", zone: "hand", type: "Supernovas" },
            "st36-004-cost",
            1,
            { kind: "draw", player: "self", count: 2 },
          ),
        },
      },
    ],
    [
      "ST35-002",
      {
        effect: {
          kind: "choose",
          selector: { player: "opponent", zone: "board" },
          bind: "power-target",
          min: 0,
          max: 1,
          effect: {
            kind: "modify-power",
            binding: "power-target",
            amount: -3000,
            expiresAfterTurns: 0,
          },
        },
      },
    ],
    ...(["ST35-004", "ST35-005"] as const).map(
      (cardNumber): [string, MechanicProgram] => [
        cardNumber,
        {
          effect: {
            kind: "sequence",
            effects: [
              {
                kind: "optional",
                effect: {
                  kind: "attach-don",
                  player: "self",
                  from: "rested",
                  count: 1,
                  target: "leader",
                },
              },
              {
                kind: "choose",
                selector: {
                  player: "self",
                  zone: ["hand", "trash"],
                  category: "character",
                  type: "Revolutionary Army",
                  maxCurrentPower: 4000,
                  excludeSource: true,
                },
                bind: "free-play",
                min: 0,
                max: 1,
                effect: { kind: "play", binding: "free-play" },
              },
            ],
          },
        },
      ],
    ),
    [
      "OP13-005",
      {
        effect: {
          kind: "optional",
          effect: {
            kind: "attach-don",
            player: "self",
            from: "rested",
            count: 1,
            target: "leader",
          },
        },
      },
    ],
    [
      "EB04-026",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            category: "character",
            maxCost: 1,
          },
          bind: "bottom-deck-target",
          min: 0,
          max: 1,
          effect: {
            kind: "move",
            binding: "bottom-deck-target",
            to: { player: "opponent", zone: "deck", position: "bottom" },
          },
        },
      },
    ],
  ],
  onKo: [
    [
      "ST33-002",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "self",
            zone: "hand",
            category: "character",
            type: "Navy",
            maxCost: 4,
          },
          bind: "st33-002-ko-play",
          min: 0,
          max: 1,
          effect: { kind: "play", binding: "st33-002-ko-play" },
        },
      },
    ],
    [
      "ST34-001",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "self",
            zone: "hand",
            category: "character",
            maxPower: 8_000,
          },
          bind: "st34-001-ko-play",
          min: 0,
          max: 1,
          effect: { kind: "play", binding: "st34-001-ko-play" },
        },
      },
    ],
    [
      "ST36-001",
      {
        effect: {
          kind: "optional",
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st36-001-ko-cost",
            1,
            {
              kind: "select",
              selector: { player: "self", zone: "deck", position: "top" },
              bind: "st36-001-ko-life",
              count: 1,
              effect: {
                kind: "move",
                binding: "st36-001-ko-life",
                to: { player: "self", zone: "life", position: "top" },
              },
            },
          ),
        },
      },
    ],
  ],
  trigger: [
    [
      "ST36-002",
      {
        effect: {
          kind: "if",
          condition: {
            kind: "zone-count",
            player: "opponent",
            zone: "life",
            operator: "lte",
            value: 3,
          },
          then: { kind: "play", binding: SOURCE_BINDING },
        },
      },
    ],
    [
      // Bandai ST36-003 Q&A 1: Leader gate applies only to base power (not draw); uses base-power setter per CR 4-9-2-1.
      "ST36-003",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "if",
              condition: {
                kind: "leader-has-type",
                player: "self",
                type: "Supernovas",
              },
              then: {
                kind: "set-leader-base-power",
                player: "self",
                value: 7000,
                expiresAfterTurns: 0,
              },
            },
          ],
        },
      },
    ],
    [
      "OP12-098",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 1 },
            {
              kind: "select",
              selector: { player: "self", zone: "deck", position: "top" },
              bind: "top-deck",
              count: 1,
              effect: {
                kind: "move",
                binding: "top-deck",
                to: { player: "self", zone: "trash" },
              },
            },
          ],
        },
      },
    ],
  ],
  whenAttacking: [
    [
      "ST33-002",
      {
        oncePerTurn: false,
        program: {
          effect: {
            kind: "optional",
            effect: payFromHand(
              { player: "self", zone: "hand" },
              "st33-002-atk-cost",
              1,
              {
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
                  bind: "st33-002-opp-trash",
                  min: 1,
                  max: 1,
                  effect: {
                    kind: "move",
                    binding: "st33-002-opp-trash",
                    to: { player: "owner", zone: "trash" },
                  },
                },
              },
            ),
          },
        },
      },
    ],
    [
      "ST34-005",
      {
        oncePerTurn: false,
        program: {
          effect: donMinus(1, {
            kind: "choose",
            selector: {
              player: "opponent",
              zone: "board",
              category: "character",
              maxPower: 2_000,
            },
            bind: "st34-005-ko",
            min: 0,
            max: 1,
            effect: { kind: "knock-out", binding: "st34-005-ko" },
          }),
        },
      },
    ],
    [
      "ST35-003",
      {
        oncePerTurn: false,
        program: {
          effect: {
            kind: "if",
            condition: {
              kind: "zone-count",
              player: "self",
              zone: "deck",
              operator: "gte",
              value: 2,
            },
            then: {
              kind: "optional",
              effect: {
                kind: "sequence",
                effects: [
                  { kind: "trash-top", player: "self", count: 2 },
                  {
                    kind: "if",
                    condition: {
                      kind: "zone-count",
                      player: "opponent",
                      zone: "hand",
                      operator: "gte",
                      value: 7,
                    },
                    then: {
                      kind: "choose",
                      selector: { player: "opponent", zone: "hand" },
                      chooser: "opponent",
                      bind: "st35-003-opp-trash",
                      min: 1,
                      max: 1,
                      effect: {
                        kind: "move",
                        binding: "st35-003-opp-trash",
                        to: { player: "owner", zone: "trash" },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    ],
  ],
  whenRested: [
    [
      "ST32-003",
      {
        yourTurnOnly: true,
        program: { effect: drawAndDiscard(1, 1, "st32-003-rested") },
      },
    ],
  ],
};
