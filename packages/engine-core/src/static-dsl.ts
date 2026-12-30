export type StaticCmp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
export type StaticPlayer = "self" | "opponent" | "source-owner";
export type StaticCostRead = "printed" | "base-effective" | "effective";
export type StaticPowerRead =
  "printed" | "stored-base" | "base" | "board" | "board-own-turn-don";

export interface StaticDefFilter {
  cardNumber?: string;
  category?: "leader" | "character" | "event" | "stage";
  colorsAny?: readonly string[];
  colorsNot?: readonly string[];
  typesAny?: readonly string[];
  typesAll?: readonly string[];
  typesNot?: readonly string[];
  typesIncludingAny?: readonly string[];
  typesIncludingNot?: readonly string[];
  namesAny?: readonly string[];
  namesNot?: readonly string[];
  nameIncludes?: string;
  attributesAny?: readonly string[];
  attributesNot?: readonly string[];
  hasTrigger?: boolean;
  minPrintedCost?: number;
  maxPrintedCost?: number;
  printedCostEq?: number;
  minPrintedPower?: number;
  maxPrintedPower?: number;
  printedPowerEq?: number;
  minBasePower?: number;
  maxBasePower?: number;
  counterEq?: number;
  maxCounter?: number;
  minCounter?: number;
}

export interface StaticBoardFilter extends StaticDefFilter {
  excludeSelf?: true;
  rested?: boolean;
  minAttachedDon?: number;
  maxAttachedDon?: number;
  minCost?: number;
  maxCost?: number;
  costEq?: number;
  costRead?: StaticCostRead;
  minPower?: number;
  maxPower?: number;
  powerRead?: StaticPowerRead;
  includeLeader?: true;
}

export type StaticNumExpr =
  | { kind: "const"; value: number }
  | {
      kind: "zone-count";
      player: StaticPlayer;
      zone: "hand" | "life" | "trash" | "board" | "deck";
      filter?: StaticDefFilter;
      distinctNames?: true;
    }
  | { kind: "board-count"; player: StaticPlayer; filter: StaticBoardFilter }
  | { kind: "field-don"; player: StaticPlayer }
  | { kind: "active-don"; player: StaticPlayer }
  | { kind: "rested-don"; player: StaticPlayer }
  | { kind: "attached-don" }
  | { kind: "leader-attached-don"; player: StaticPlayer }
  | { kind: "total-given-don"; player: StaticPlayer }
  | { kind: "rested-cards"; player: StaticPlayer }
  | { kind: "card-cost"; costRead: StaticCostRead }
  | { kind: "card-power"; powerRead: StaticPowerRead }
  | {
      kind: "leader-power";
      player: StaticPlayer;
      mode: "no-static" | "with-layers" | "stored-base";
    }
  | { kind: "trash-event-count"; player: StaticPlayer }
  | { kind: "floor-div"; expr: StaticNumExpr; divisor: number }
  | { kind: "mul"; expr: StaticNumExpr; factor: number }
  | { kind: "add"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "sub"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "min"; left: StaticNumExpr; right: StaticNumExpr }
  | { kind: "max"; left: StaticNumExpr; right: StaticNumExpr };

export interface StaticAttackerFilter {
  isLeader?: boolean;
  attributesAny?: readonly string[];
  attributesNot?: readonly string[];
}

export type StaticCondition =
  | { kind: "always" }
  | { kind: "not"; cond: StaticCondition }
  | { kind: "and"; all: readonly StaticCondition[] }
  | { kind: "or"; any: readonly StaticCondition[] }
  | { kind: "is-leader" }
  | { kind: "is-own-turn" }
  | { kind: "is-source-owner-turn" }
  | { kind: "is-rested" }
  | { kind: "is-on-board" }
  | { kind: "is-attacking" }
  | { kind: "is-attacking-target-is-leader" }
  | { kind: "leader-rested"; player: StaticPlayer }
  | { kind: "leader-multicolored"; player: StaticPlayer }
  | { kind: "leader-has-type"; player: StaticPlayer; type: string }
  | { kind: "leader-type-including"; player: StaticPlayer; text: string }
  | { kind: "leader-has-name"; player: StaticPlayer; name: string }
  | { kind: "leader-name-including"; player: StaticPlayer; text: string }
  | { kind: "leader-card-number"; player: StaticPlayer; cardNumber: string }
  | { kind: "leader-not-negated"; player: StaticPlayer }
  | { kind: "leader-attribute"; player: StaticPlayer; attribute: string }
  | { kind: "card-matches"; filter: StaticDefFilter }
  | { kind: "card-number-is"; cardNumber: string }
  | { kind: "hand-trashed-this-turn"; player: StaticPlayer }
  | { kind: "field-has-name"; player: StaticPlayer; name: string }
  | { kind: "trash-has-name"; player: StaticPlayer; name: string }
  | {
      kind: "board-some";
      player: StaticPlayer | "either";
      filter: StaticBoardFilter;
    }
  | {
      kind: "board-every";
      player: StaticPlayer;
      filter: StaticBoardFilter;
      nonEmpty?: boolean;
    }
  | {
      kind: "compare";
      left: StaticNumExpr;
      op: StaticCmp;
      right: StaticNumExpr;
    }
  | { kind: "attacker-matches"; filter: StaticAttackerFilter }
  | {
      kind: "cost-stays-at-least";
      excludeCardNumber: string;
      min: number;
      delta: number;
    }
  | { kind: "opponent-leader-or-board-base-power-gte"; value: number }
  | {
      kind: "event-activated-this-turn";
      player: StaticPlayer;
      minCost?: number;
    }
  | { kind: "character-koed-this-turn"; player: StaticPlayer };

export type StaticValueExpr =
  | { kind: "const"; value: number }
  | { kind: "expr"; expr: StaticNumExpr }
  | {
      kind: "when";
      condition: StaticCondition;
      then: StaticNumExpr;
      else?: StaticNumExpr;
    };

export interface StaticSetBaseExpr {
  when: StaticCondition;
  value: StaticNumExpr;
}
