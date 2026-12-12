/**
 * ST-38 battle-window programs: `[When Attacking]` and `[Counter]` Events.
 *
 * Split by timing window like every other whole-product import; see
 * `mechanics/README.md`. Comments paraphrase what each program has to do
 * rather than quoting the card -- printed text is a runtime asset, not repo
 * content (`pnpm card:text ST38-0xx` prints it from the local cache).
 */
import { type SetMechanics } from "./registry.js";
import { payFromHand } from "./shared.js";

export const st38BattleMechanics: SetMechanics = {
  whenAttacking: [
    [
      // ST38-001 Mr.0(Crocodile): optionally trash 1 card from hand to draw 1.
      "ST38-001",
      {
        effect: {
          kind: "optional",
          effect: payFromHand(
            { player: "self", zone: "hand" },
            "st38-001-attack-trash",
            1,
            { kind: "draw", player: "self", count: 1 },
          ),
        },
      },
    ],
  ],
  counterEvent: [
    [
      // ST38-015: +3000 Counter for the Leader only.
      "ST38-015",
      {
        cost: 1,
        power: 3_000,
        target: { isLeader: true },
      },
    ],
    [
      // ST38-016: +4000 Counter when 10 or more cards are in trash.
      "ST38-016",
      {
        cost: 1,
        power: 4_000,
        powerWhen: {
          kind: "zone-count",
          player: "self",
          zone: "trash",
          operator: "gte",
          value: 10,
        },
      },
    ],
  ],
};
