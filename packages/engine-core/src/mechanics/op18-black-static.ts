import type { StaticAbility } from "../static-abilities.js";
import type { StaticCondition } from "../static-dsl.js";
import {
  and,
  anyCharacterWithCost,
  constVal,
  ELBAPH_COST,
  isOwnTurn,
  leaderHasType,
  trashAtLeast,
  whenVal,
} from "./static-shared.js";

const hasMoriaCharacter: StaticCondition = {
  kind: "board-some",
  player: "self",
  filter: { namesAny: ["Gecko Moria"] },
};

export const op18BlackStaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP18-081",
    scope: "self",
    keyword: { keyword: "Double Attack", when: hasMoriaCharacter },
  },
  {
    cardNumber: "OP18-081",
    scope: "self",
    keyword: { keyword: "Blocker", when: hasMoriaCharacter },
  },
  { cardNumber: "OP18-086", scope: "self", cost: constVal(ELBAPH_COST) },
  { cardNumber: "OP18-089", scope: "self", cost: constVal(ELBAPH_COST) },
  { cardNumber: "OP18-091", scope: "self", cost: constVal(ELBAPH_COST) },
  {
    cardNumber: "OP18-087",
    scope: "self",
    cost: constVal(ELBAPH_COST),
    power: {
      kind: "add",
      value: whenVal(
        {
          kind: "board-every",
          player: "self",
          filter: { minCost: ELBAPH_COST, costRead: "effective" },
        },
        2000,
      ),
    },
  },
  {
    cardNumber: "OP18-092",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(anyCharacterWithCost(ELBAPH_COST), 3000),
    },
    keyword: { keyword: "Rush", when: trashAtLeast(10) },
  },
  {
    cardNumber: "OP18-097",
    scope: "stage-aura",
    handPlayDiscount: whenVal(
      and(leaderHasType("Celestial Dragons"), isOwnTurn, {
        kind: "card-matches",
        filter: {
          category: "character",
          minPrintedCost: 2,
          typesAny: ["Holy Knights of God", "Five Elders"],
        },
      }),
      1,
    ),
  },
];
