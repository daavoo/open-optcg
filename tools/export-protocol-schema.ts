import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import prettier from "prettier";
import { z } from "zod";
import {
  PROTOCOL_VERSION,
  requestSchema,
  responseSchema,
} from "../packages/protocol/src/index.js";

const outPath = resolve(process.cwd(), "packages/protocol/protocol-schema-v1.json");
const check = process.argv.includes("--check");

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: `Open OPTCG RPC Protocol v${PROTOCOL_VERSION}`,
  description:
    "Versioned JSONL request/response contract shared by open-optcg-server (Rust) and packages/cli/src/jsonl.ts (Node).",
  $defs: {
    ProtocolRequest: z.toJSONSchema(requestSchema),
    ProtocolResponse: z.toJSONSchema(responseSchema),
  },
};

const serialized = await prettier.format(JSON.stringify(schema, null, 2), {
  parser: "json",
});

if (check) {
  let existing: string;
  try {
    existing = readFileSync(outPath, "utf8");
  } catch {
    throw new Error(
      `Missing ${outPath}; run \`pnpm protocol:schema\` to generate it.`,
    );
  }
  if (existing !== serialized) {
    throw new Error(
      `Stale ${outPath}; run \`pnpm protocol:schema\` to regenerate it.`,
    );
  }
  console.log(`ok\t${outPath}`);
} else {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serialized, "utf8");
  console.log(`Wrote ${outPath} (${Buffer.byteLength(serialized)} bytes)`);
}
