import { type SetMechanics } from "./registry.js";
import { trashForBattlePower } from "./shared.js";

export const op04Mechanics: SetMechanics = {
  counterEvent: [
    [
      "OP04-016",
      {
        cost: 0,
        trashFromHand: 1,
        power: 0,
        program: trashForBattlePower(3_000, "op04-016-counter-cost"),
      },
    ],
  ],
  trigger: [
    [
      "OP04-016",
      {
        effect: {
          kind: "choose",
          selector: {
            player: "opponent",
            zone: "board",
            includeLeader: true,
          },
          bind: "op04-016-trigger",
          min: 0,
          max: 1,
          effect: {
            kind: "modify-power",
            binding: "op04-016-trigger",
            amount: -3_000,
            expiresAfterTurns: 0,
          },
        },
      },
    ],
  ],
  onPlay: [
    [
      "OP04-083",
      {
        effect: {
          kind: "sequence",
          effects: [
            {
              kind: "select",
              selector: {
                player: "self",
                zone: "board",
                category: "character",
              },
              bind: "op04-sabo-protected",
              count: "all",
              effect: {
                kind: "restrict",
                binding: "op04-sabo-protected",
                restriction: "effect-ko-immune",
                expiresAfterTurns: 1,
              },
            },
            { kind: "draw", player: "self", count: 2 },
            {
              kind: "choose",
              selector: { player: "self", zone: "hand" },
              bind: "op04-sabo-discard",
              min: 2,
              max: 2,
              effect: {
                kind: "move",
                binding: "op04-sabo-discard",
                to: { player: "self", zone: "trash" },
              },
            },
          ],
        },
      },
    ],
  ],
};
