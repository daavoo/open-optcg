import type { StaticAbility } from "../static-abilities.js";
import type { StaticCondition } from "../static-dsl.js";
import {
  and,
  cmp,
  fieldHasName,
  isOpponentTurn,
  isOwnTurn,
  leaderHasType,
  mul,
  notLeader,
  whenVal,
} from "./static-shared.js";

const animalAlabastaCharacter: StaticCondition = and(notLeader, {
  kind: "card-matches",
  filter: { category: "character", typesAll: ["Animal", "Alabasta"] },
});

const ownPowerAtLeast = (min: number): StaticCondition =>
  and(
    notLeader,
    cmp({ kind: "card-power", powerRead: "board-own-turn-don" }, "gte", min),
  );

const alabastaLeader = leaderHasType("Alabasta");

export const op18RedStaticAbilities: readonly StaticAbility[] = [
  {
    cardNumber: "OP18-001",
    scope: "controller-aura",
    power: { kind: "add", value: whenVal(animalAlabastaCharacter, 1_000) },
    keyword: { keyword: "Rush", when: animalAlabastaCharacter },
  },
  {
    cardNumber: "OP18-004",
    scope: "self",
    keyword: { keyword: "Rush", when: ownPowerAtLeast(5_000) },
  },
  {
    cardNumber: "OP18-004",
    scope: "self",
    keyword: { keyword: "Banish", when: ownPowerAtLeast(6_000) },
  },
  {
    cardNumber: "OP18-004",
    scope: "self",
    keyword: { keyword: "Unblockable", when: ownPowerAtLeast(7_000) },
  },
  // Counts itself and any Leader answering to [Kung Fu Jugon] (e.g. all-names Leaders, Q1506).
  {
    cardNumber: "OP18-005",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(
        isOwnTurn,
        mul(
          {
            kind: "board-count",
            player: "self",
            filter: { namesAny: ["Kung Fu Jugon"], includeLeader: true },
          },
          1_000,
        ),
      ),
    },
  },
  {
    cardNumber: "OP18-006",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(fieldHasName("Nefeltari Vivi"), 1_000),
    },
    keyword: { keyword: "Rush", when: fieldHasName("Nefeltari Vivi") },
  },
  {
    cardNumber: "OP18-007",
    scope: "self",
    power: {
      kind: "add",
      value: whenVal(leaderHasType("Navy"), 1_000),
    },
    keyword: { keyword: "Banish", when: leaderHasType("Navy") },
  },
  {
    cardNumber: "OP18-008",
    scope: "self",
    keyword: { keyword: "Rush", when: alabastaLeader },
  },
  {
    cardNumber: "OP18-013",
    scope: "self",
    keyword: { keyword: "Rush", when: alabastaLeader },
  },
  {
    cardNumber: "OP18-011",
    scope: "board-aura",
    power: { kind: "add", value: whenVal(animalAlabastaCharacter, 1_000) },
  },
  {
    cardNumber: "OP18-011",
    scope: "self",
    power: { kind: "add", value: whenVal(isOpponentTurn, 6_000) },
    keyword: { keyword: "Blocker", when: isOpponentTurn },
  },
];
