import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const BUDGET: Readonly<Record<string, number>> = {};

const TS_ROOT = new URL("../packages/engine-core/src/", import.meta.url);
const RUST_ROOT = new URL("../rust/engine-core/src/", import.meta.url);
const CARD_NUMBER = /"(?:OP|ST|EB|PRB|P)\d{0,2}-\d{3}"/g;

function walkFiles(root: URL, ext: string, directory = ""): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(new URL(directory || ".", root), {
    withFileTypes: true,
  })) {
    const path = `${directory}${entry.name}`;
    if (entry.isDirectory()) {
      if (path !== "mechanics") files.push(...walkFiles(root, ext, `${path}/`));
    } else if (entry.name.endsWith(ext)) {
      files.push(path);
    }
  }
  return files;
}

describe("card-number literals in the rules kernel", () => {
  const counts = new Map<string, number>();
  for (const path of walkFiles(TS_ROOT, ".ts")) {
    counts.set(
      path,
      readFileSync(new URL(path, TS_ROOT), "utf8").match(CARD_NUMBER)?.length ??
        0,
    );
  }
  for (const path of walkFiles(RUST_ROOT, ".rs")) {
    counts.set(
      `rust/${path}`,
      readFileSync(new URL(path, RUST_ROOT), "utf8").match(CARD_NUMBER)
        ?.length ?? 0,
    );
  }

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
