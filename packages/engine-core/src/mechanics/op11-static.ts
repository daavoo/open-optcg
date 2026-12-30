import type { RemovalImmunity, StaticAbility } from "../static-abilities.js";
import type { StaticCondition } from "../static-dsl.js";
import {
  and,
  attachedDonAtLeast,
  cmp,
  handCount,
  isOpponentTurn,
  leaderHasName,
  leaderHasType,
  lowLife,
  notLeader,
  restedCardsNum,
  whenVal,
} from "./static-shared.js";

const onlyGermaCharacters: StaticCondition = {
  kind: "board-every",
  player: "self",
  filter: { typesIncludingAny: ["GERMA"] },
};

export const op11StaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP11-023",
    scope: "self",
    costZone: "hand",
    cost: whenVal(
      and(
        leaderHasType("Fish-Man"),
        lowLife(3),
        cmp(restedCardsNum("opponent"), "gte", 5),
      ),
      -3,
    ),
  },
  {
    cardNumber: "OP11-001",
    scope: "controller-aura",
    keyword: {
      keyword: "Rush: Character",
      when: and(notLeader, {
        kind: "card-matches",
        filter: { typesAny: ["SWORD"] },
      }),
    },
  },
  {
    cardNumber: "OP11-096",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, {
        kind: "board-some",
        player: "self",
        filter: {
          category: "character",
          colorsAny: ["Black"],
          typesAny: ["Navy"],
          namesNot: ["Ripper"],
        },
      }),
    },
  },
  {
    cardNumber: "OP11-073",
    scope: "self",
    keyword: { keyword: "Rush", when: leaderHasType("Big Mom Pirates") },
  },
  {
    cardNumber: "OP11-112",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(and(isOpponentTurn, leaderHasName("Shirahoshi")), 4000),
    },
  },
  {
    cardNumber: "OP11-027",
    scope: "self",
    keyword: {
      keyword: "Rush: Character",
      when: leaderHasName("Shirahoshi"),
    },
  },
  {
    cardNumber: "OP11-046",
    scope: "self",
    restImmune: onlyGermaCharacters,
  },
  {
    cardNumber: "OP11-057",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: and(notLeader, cmp(handCount(), "lte", 4)),
    },
  },
  {
    cardNumber: "OP11-058",
    scope: "self",
    attackBlocked: cmp(handCount(), "gte", 5),
  },
  {
    cardNumber: "OP11-065",
    scope: "self",
    keyword: {
      keyword: "Blocker",
      when: {
        kind: "board-some",
        player: "self",
        filter: {
          excludeSelf: true,
          colorsAny: ["Purple"],
          typesAny: ["Big Mom Pirates"],
        },
      },
    },
  },
];

export const op11RemovalImmunities: readonly RemovalImmunity[] = [
  {
    cardNumber: "OP11-005",
    from: "any",
    koOnly: true,
    bySource: { category: "character", attributesNot: ["Special"] },
    when: attachedDonAtLeast(1),
  },
  {
    cardNumber: "OP11-046",
    from: "opponent",
    koOnly: true,
    when: onlyGermaCharacters,
  },
];
