import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import prettier from "prettier";
import { stateFormatJsonSchema } from "../packages/state-format/src/index.js";

const outPath = resolve(
  process.cwd(),
  "packages/state-format/state-format-v0.schema.json",
);
const check = process.argv.includes("--check");

const serialized = await prettier.format(
  JSON.stringify(stateFormatJsonSchema(), null, 2),
  { parser: "json" },
);

if (check) {
  let existing: string;
  try {
    existing = readFileSync(outPath, "utf8");
  } catch {
    throw new Error(
      `Missing ${outPath}; run \`pnpm state-format:schema\` to generate it.`,
    );
  }
  if (existing !== serialized) {
    throw new Error(
      `Stale ${outPath}; run \`pnpm state-format:schema\` to regenerate it.`,
    );
  }
  console.log(`ok\t${outPath}`);
} else {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serialized, "utf8");
  console.log(`Wrote ${outPath} (${Buffer.byteLength(serialized)} bytes)`);
}
