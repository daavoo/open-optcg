import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cardRegistry } from "@one-piece-sim/cards";
import { canonicalJson, rulesStamp } from "@one-piece-sim/engine-core";
import { buildMechanicsBundle } from "../tools/export-mechanics-bundle.js";

describe("mechanics bundle export", () => {
  it("exports a deterministic, JSON-pure versioned bundle", () => {
    const first = buildMechanicsBundle();
    const second = buildMechanicsBundle();

    expect(first.schemaVersion).toBe(1);
    expect(first.rules).toEqual(rulesStamp());
    expect(first.cards.length).toBe(cardRegistry.size);

    const firstJson = canonicalJson(first);
    const secondJson = canonicalJson(second);
    expect(firstJson).toBe(secondJson);
    expect(JSON.parse(firstJson)).toEqual(JSON.parse(JSON.stringify(first)));
  });

  it("never leaks printed effect or trigger text into the bundle", () => {
    const bundle = buildMechanicsBundle();
    const serialized = canonicalJson(bundle);
    const printedPath = resolve(
      process.cwd(),
      "packages/cards/printed-text.json",
    );
    if (!existsSync(printedPath)) return;

    const printed = JSON.parse(readFileSync(printedPath, "utf8")) as {
      cards: Record<string, { effect?: string; trigger?: string }>;
    };
    const samples = Object.values(printed.cards)
      .flatMap((entry) => [entry.effect ?? "", entry.trigger ?? ""])
      .filter((text) => text.length > 30)
      .slice(0, 50);

    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      expect(serialized).not.toContain(sample);
    }
  });
});
