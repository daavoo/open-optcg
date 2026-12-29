import { describe, expect, it } from "vitest";
import {
  DON_RETURNED_REACTIONS,
  REACTION_RULES,
  REMOVAL_IMMUNITIES,
  STATIC_ABILITIES,
  activateMainPrograms,
  counterEventPrograms,
  damageReplacementPrograms,
  eventMainPrograms,
  leaderWatcherPrograms,
  onBlockPrograms,
  onEndOfYourTurnPrograms,
  onKoPrograms,
  onOpponentAttackPrograms,
  onPlayPrograms,
  onStartOfYourTurnPrograms,
  replacementPrograms,
  triggerPrograms,
  whenAttackingPrograms,
  whenRestedPrograms,
} from "@one-piece-sim/engine-core";

function findNonJson(value: unknown, path: string, issues: string[]): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) issues.push(`${path}: non-finite number`);
    return;
  }
  if (typeof value === "function") {
    issues.push(`${path}: function`);
    return;
  }
  if (typeof value !== "object") {
    issues.push(`${path}: unsupported type ${typeof value}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value) || value[i] === undefined) {
        issues.push(`${path}[${i}]: undefined array element`);
      } else {
        findNonJson(value[i], `${path}[${i}]`, issues);
      }
    }
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    findNonJson(entry, `${path}.${key}`, issues);
  }
}

describe("static and mechanics DSL JSON purity", () => {
  const registries: readonly [string, unknown][] = [
    ["STATIC_ABILITIES", STATIC_ABILITIES],
    ["REMOVAL_IMMUNITIES", REMOVAL_IMMUNITIES],
    ["REACTION_RULES", REACTION_RULES],
    ["DON_RETURNED_REACTIONS", DON_RETURNED_REACTIONS],
    ["eventMainPrograms", Object.fromEntries(eventMainPrograms)],
    ["counterEventPrograms", Object.fromEntries(counterEventPrograms)],
    ["onOpponentAttackPrograms", Object.fromEntries(onOpponentAttackPrograms)],
    ["leaderWatcherPrograms", Object.fromEntries(leaderWatcherPrograms)],
    ["whenAttackingPrograms", Object.fromEntries(whenAttackingPrograms)],
    ["whenRestedPrograms", Object.fromEntries(whenRestedPrograms)],
    ["activateMainPrograms", Object.fromEntries(activateMainPrograms)],
    ["onPlayPrograms", Object.fromEntries(onPlayPrograms)],
    ["onBlockPrograms", Object.fromEntries(onBlockPrograms)],
    ["onKoPrograms", Object.fromEntries(onKoPrograms)],
    ["onEndOfYourTurnPrograms", Object.fromEntries(onEndOfYourTurnPrograms)],
    [
      "onStartOfYourTurnPrograms",
      Object.fromEntries(onStartOfYourTurnPrograms),
    ],
    ["triggerPrograms", Object.fromEntries(triggerPrograms)],
    ["replacementPrograms", Object.fromEntries(replacementPrograms)],
    [
      "damageReplacementPrograms",
      Object.fromEntries(damageReplacementPrograms),
    ],
  ];

  it("contains zero functions or non-JSON values across all registries", () => {
    const issues: string[] = [];
    for (const [name, value] of registries) {
      findNonJson(value, name, issues);
    }
    expect(issues).toEqual([]);
  });

  it("round-trips every registry through JSON cleanly", () => {
    for (const [name, value] of registries) {
      const roundTripped: unknown = JSON.parse(JSON.stringify(value));
      expect(roundTripped, name).toEqual(value);
    }
  });
});
