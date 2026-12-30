import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SOURCE_DIRS = [
  "packages/cards/src",
  "packages/engine-core/src/mechanics",
] as const;

const SOURCE_FILES = [
  "packages/engine-core/src/static-abilities.ts",
  "packages/engine-core/src/reaction-rules.ts",
  "packages/engine-core/src/don-reactions.ts",
] as const;

export function bundleSourceHash(root = resolve(process.cwd())): string {
  const paths: string[] = [...SOURCE_FILES];
  for (const dir of SOURCE_DIRS) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".ts")) {
        paths.push(`${dir}/${entry.name}`);
      }
    }
  }
  paths.sort();
  const hash = createHash("sha256");
  for (const rel of paths) {
    hash.update(rel, "utf8");
    hash.update("\0");
    hash.update(readFileSync(join(root, rel)));
    hash.update("\0");
  }
  return hash.digest("hex");
}
