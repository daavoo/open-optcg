import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const BUDGET: Readonly<Record<string, number>> = {};

const ROOT = new URL("../packages/engine-core/src/", import.meta.url);
const CARD_NUMBER = /"(?:OP|ST|EB|PRB|P)\d{0,2}-\d{3}"/g;

function kernelFiles(directory = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(new URL(directory || ".", ROOT), {
    withFileTypes: true,
  })) {
    const path = `${directory}${entry.name}`;
    if (entry.isDirectory()) {
      if (path !== "mechanics") files.push(...kernelFiles(`${path}/`));
    } else if (entry.name.endsWith(".ts")) {
      files.push(path);
    }
  }
  return files;
}

describe("card-number literals in the rules kernel", () => {
  const counts = new Map(
    kernelFiles().map((path) => [
      path,
      readFileSync(new URL(path, ROOT), "utf8").match(CARD_NUMBER)?.length ?? 0,
    ]),
  );

  it("do not grow past each file's budget", () => {
    const over = [...counts]
      .filter(([path, count]) => count > (BUDGET[path] ?? 0))
      .map(([path, count]) => `${path}: ${count} > ${BUDGET[path] ?? 0}`);
    expect(over).toEqual([]);
  });

  it("budgets are lowered as literals leave", () => {
    const slack = Object.entries(BUDGET)
      .filter(([path, budget]) => (counts.get(path) ?? 0) < budget)
      .map(
        ([path, budget]) =>
          `${path}: budget ${budget}, now ${counts.get(path) ?? 0}`,
      );
    expect(slack).toEqual([]);
  });
});
