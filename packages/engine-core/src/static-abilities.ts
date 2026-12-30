import type {
  StaticCondition,
  StaticDefFilter,
  StaticSetBaseExpr,
  StaticValueExpr,
} from "./static-dsl.js";

export type Keyword =
  | "Blocker"
  | "Rush"
  | "Rush: Character"
  | "Unblockable"
  | "Double Attack"
  | "Banish";

export type PowerLayer =
  | { kind: "set-base"; value: StaticSetBaseExpr }
  | { kind: "add"; value: StaticValueExpr };

export interface StaticHandCounter {
  filter: StaticDefFilter;
  when?: StaticCondition;
  setTo?: number;
  add?: number;
  zeroCounterOnly?: true;
}

export interface StaticAbility {
  cardNumber: string;
  scope:
    | "self"
    | "controller-aura"
    | "board-aura"
    | "opponent-aura"
    | "opponent-board-aura"
    | "stage-aura"
    | "opponent-stage-aura";
  // Read by card-support tests for continuous rows implementing timed clauses.
  implementsClause?: "[When Attacking]";
  power?: PowerLayer;
  // Per Bandai OP-17 Q&A, scope: "self" cost layers apply only on the controller's field unless costZone is set.
  cost?: StaticValueExpr;
  costZone?: "hand";
  handCounter?: StaticHandCounter;
  keyword?: { keyword: Keyword; when: StaticCondition };
  readsDon?: readonly DonCountRead[];
  attacksActive?: StaticCondition;
  charactersPlayRested?: StaticCondition;
  trashPlayRush?: StaticCondition;
  // Applies only to rules-based Life damage (not effects that add a Life card to hand).
  faceUpLifeGoesToDeckBottom?: StaticCondition;
  donPhaseDonToLeader?: StaticCondition;
  battleKoImmune?: StaticCondition;
  winsOnOpponentBlock?: StaticCondition;
  onPlayNegated?: StaticCondition;
  attackBlocked?: StaticCondition;
  blocksRefresh?: StaticCondition;
  handPlayDiscount?: StaticValueExpr;
  effectPlayFromHandBarred?: StaticCondition;
  restImmune?: StaticCondition;
  negatesOwnExceptTypeIncluding?: string;
  selfNegatedWhen?: StaticCondition;
  blocksOwnRemovalOfOpponent?: StaticCondition;
  taunt?: StaticCondition;
}

export interface RemovalImmunity {
  cardNumber: string;
  from: "opponent" | "any";
  koOnly?: true;
  protects?: StaticDefFilter;
  when?: StaticCondition;
  readsDon?: readonly DonCountRead[];
  bySource?: StaticDefFilter;
}

type DonCountRead = "own-ceiling" | "opponent";

export let REMOVAL_IMMUNITIES: readonly RemovalImmunity[] = [];
export let STATIC_ABILITIES: readonly StaticAbility[] = [];
export let STATIC_OWN_DON_CEILING_CARDS: ReadonlySet<string> = new Set();
export let STATIC_OPPONENT_DON_READERS: ReadonlySet<string> = new Set();

function collectDonReaders(): void {
  const own = new Set<string>();
  const opponent = new Set<string>();
  for (const row of [...STATIC_ABILITIES, ...REMOVAL_IMMUNITIES]) {
    for (const read of row.readsDon ?? []) {
      (read === "own-ceiling" ? own : opponent).add(row.cardNumber);
    }
  }
  STATIC_OWN_DON_CEILING_CARDS = own;
  STATIC_OPPONENT_DON_READERS = opponent;
}

export function registerRemovalImmunities(
  immunities: readonly RemovalImmunity[],
): void {
  REMOVAL_IMMUNITIES = immunities;
  collectDonReaders();
}

export function registerStaticAbilities(
  abilities: readonly StaticAbility[],
): void {
  STATIC_ABILITIES = abilities;
  collectDonReaders();
}
