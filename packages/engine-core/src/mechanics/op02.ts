import { SOURCE_BINDING } from "../mechanics.js";
import { bounceEitherCostAtMost } from "./op05-shared.js";
import { type SetMechanics } from "./registry.js";
import { trashForBattlePower } from "./shared.js";

export const op02Mechanics: SetMechanics = {
  counterEvent: [
    [
      "OP02-068",
      {
        cost: 0,
        trashFromHand: 1,
        power: 0,
        program: trashForBattlePower(3_000, "op02-068-counter-cost"),
      },
    ],
  ],
  trigger: [
    ["OP02-068", { effect: bounceEitherCostAtMost(2, "op02-068-trigger") }],
  ],
  onPlay: [
    [
      "OP02-013",
      {
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "choose",
              selector: {
                player: "opponent",
                zone: "board",
                category: "character",
              },
              bind: "op02-ace-debuff",
              min: 0,
              max: 2,
              effect: {
                kind: "modify-power",
                binding: "op02-ace-debuff",
                amount: -3_000,
                expiresAfterTurns: 0,
              },
            },
            {
              kind: "if",
              condition: {
                kind: "leader-has-type",
                player: "self",
                type: "Whitebeard Pirates",
              },
              then: {
                kind: "grant-keyword",
                binding: SOURCE_BINDING,
                keyword: "Rush",
                expiresAfterTurns: 0,
              },
            },
          ],
        },
      },
    ],
  ],
};
