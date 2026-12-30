import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { UNIMPLEMENTED_CLAUSES, cardRegistry } from "@one-piece-sim/cards";
import {
  STATIC_ABILITIES,
  mechanicProgramCards,
  mechanicProgramsByClause,
} from "@one-piece-sim/engine-core";

const TIMING_MARKERS = [
  "[On Play]",
  "[On K.O.]",
  "[Activate: Main]",
  "[When Attacking]",
  "[Main]",
  "[Counter]",
  "[On Your Opponent's Attack]",
  "[On Opponent's Attack]",
  "[On Block]",
  "[When Blocking]",
  "[End of Your Turn]",
  "[End of Turn]",
  "[On Your Turn]",
  "[Your Turn]",
  "[Opponent's Turn]",
  "[Once Per Turn]",
] as const;

const LEGACY_IMPERATIVE_CARDS: readonly string[] = [];

const IMPERATIVE_BUDGET = 0;

const UNIMPLEMENTED_CLAUSE_BUDGET = 0;

function imperativeSources(): string {
  const root = "packages/engine-core/src";
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "mechanics") walk(path);
      } else if (
        entry.name.endsWith(".ts") &&
        entry.name !== "card-mechanics.ts"
      ) {
        files.push(path);
      }
    }
  };
  walk(root);
  return files.map((file) => readFileSync(file, "utf8")).join("\n");
}

function clauseIsAcknowledged(cardNumber: string, clause: string): boolean {
  return UNIMPLEMENTED_CLAUSES.some(
    (entry) => entry.cardNumber === cardNumber && entry.clause === clause,
  );
}

function requiresHandler(cardNumber: string): boolean {
  const card = cardRegistry.get(cardNumber);
  if (!card) return false;
  return (
    TIMING_MARKERS.some((marker) => card.rules.tokens.includes(marker)) ||
    card.rules.hasTrigger
  );
}

function registryClaimed(): ReadonlySet<string> {
  return new Set([
    ...mechanicProgramCards(),
    ...STATIC_ABILITIES.map((ability) => ability.cardNumber),
  ]);
}

describe("card support coverage", () => {
  it("every card with printed timing text has a registered handler", () => {
    const claimed = registryClaimed();
    const acknowledged = new Set([
      ...LEGACY_IMPERATIVE_CARDS,
      ...UNIMPLEMENTED_CLAUSES.map((entry) => entry.cardNumber),
    ]);
    const orphans = [...cardRegistry.keys()]
      .filter(requiresHandler)
      .filter((number) => !claimed.has(number) && !acknowledged.has(number))
      .sort();

    expect(orphans).toEqual([]);
  });

  it("every acknowledged imperative card has a branch to point at", () => {
    const sources = imperativeSources();
    const absent = LEGACY_IMPERATIVE_CARDS.filter(
      (cardNumber) => !sources.includes(`"${cardNumber}"`),
    );

    expect(absent).toEqual([]);
  });

  it("every printed clause has a handler for that clause's timing", () => {
    const byClause = new Map(mechanicProgramsByClause());
    for (const ability of STATIC_ABILITIES) {
      if (!ability.implementsClause) continue;
      byClause.set(
        ability.implementsClause,
        new Set([
          ...(byClause.get(ability.implementsClause) ?? []),
          ability.cardNumber,
        ]),
      );
    }
    const sources = imperativeSources();
    const gaps: string[] = [];
    for (const [cardNumber, card] of cardRegistry) {
      if (sources.includes(`"${cardNumber}"`)) continue;
      for (const [clause, claimed] of byClause) {
        const printed =
          clause === "[Trigger]"
            ? card.rules.hasTrigger
            : card.rules.clauses.includes(clause);
        if (!printed || claimed.has(cardNumber)) continue;
        if (clauseIsAcknowledged(cardNumber, clause)) continue;
        gaps.push(`${cardNumber} ${clause}`);
      }
    }

    expect(gaps).toEqual([]);
  });

  it("the acknowledged clause gaps do not grow", () => {
    expect(UNIMPLEMENTED_CLAUSES.length).toBeLessThanOrEqual(
      UNIMPLEMENTED_CLAUSE_BUDGET,
    );
  });

  it("the imperative tail does not grow", () => {
    expect(LEGACY_IMPERATIVE_CARDS.length).toBeLessThanOrEqual(
      IMPERATIVE_BUDGET,
    );
  });

  it("the debt register lists no card a registry already claims", () => {
    const claimed = registryClaimed();
    const migrated = LEGACY_IMPERATIVE_CARDS.filter((number) =>
      claimed.has(number),
    );

    expect(migrated).toEqual([]);
  });

  it("every listed card still exists in the registry", () => {
    const unknown = LEGACY_IMPERATIVE_CARDS.filter(
      (number) => !cardRegistry.has(number),
    );
    expect(unknown).toEqual([]);
  });
});
