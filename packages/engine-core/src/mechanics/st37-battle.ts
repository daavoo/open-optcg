/**
 * ST-37 battle-window programs: `[When Attacking]`, `[On Your Opponent's
 * Attack]`, and `[Counter]` Events.
 */
import { SOURCE_BINDING } from "../mechanics.js";
import { type SetMechanics } from "./registry.js";
import { payFromHand } from "./shared.js";
import { ONLY_ALABASTA_CHARACTERS } from "./st37-shared.js";

export const st37BattleMechanics: SetMechanics = {
  whenAttacking: [
    [
      // ST37-001 Monkey.D.Luffy: draw 2, then at end of turn trash down to 7
      // cards in hand.
      "ST37-001",
      {
        effect: {
          kind: "sequence",
          effects: [
            { kind: "draw", player: "self", count: 2 },
            {
              kind: "at-end-of-turn-effect",
              effect: {
                kind: "trash-hand-down-to",
                player: "self",
                size: 7,
              },
            },
          ],
        },
      },
    ],
  ],
  onOpponentAttack: [
    [
      // ST37-012 Chaka & Pell: once per turn, trash 1 from hand under an
      // Alabasta Leader to redirect the attack to this Character.
      "ST37-012",
      {
        oncePerTurn: true,
        requires: {
          handCards: 1,
          leaderTypeIncluding: "Alabasta",
        },
        program: {
          effect: {
            kind: "optional",
            effect: payFromHand(
              { player: "self", zone: "hand" },
              "st37-012-cost",
              1,
              { kind: "redirect-attack", binding: SOURCE_BINDING },
            ),
          },
        },
      },
    ],
  ],
  counterEvent: [
    [
      // ST37-015: +4000 Counter while all own Characters are Alabasta.
      "ST37-015",
      {
        cost: 1,
        power: 4_000,
        powerWhen: ONLY_ALABASTA_CHARACTERS,
      },
    ],
    [
      // ST37-016: +3000 Counter for the Leader only.
      "ST37-016",
      {
        cost: 1,
        power: 3_000,
        target: { isLeader: true },
      },
    ],
  ],
};
