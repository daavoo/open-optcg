/**
 * Build the hosted app with its ladder, and lay it out the way the Worker
 * serves it (packages/ladder/wrangler.toml):
 *
 *   dist/ladder/index.html          the page, built with `--ladder`
 *   dist/ladder/replay.html         the same page opening on the replay loader
 *   dist/ladder/art/                card images, served beside it
 *   dist/ladder/ladder-config.json  the bots and the build id, for the Worker
 *   dist/ladder-upload.json         where the model goes in R2
 *
 * Arguments are passed on to `pnpm web:build`, so `--with-text` and the art
 * flags mean what they mean there; `--ladder` and `--external-art` are added.
 * Fails when any file would be over the 25 MiB cap on a static asset, which is
 * what a deploy would otherwise discover halfway through an upload.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LadderConfig } from "@one-piece-sim/ladder";

const root = process.cwd();
const dist = join(root, "dist");
const out = join(dist, "ladder");
const ASSET_LIMIT_BYTES = 25 * 1024 * 1024;

const passed = process.argv.slice(2);
const built = spawnSync(
  "pnpm",
  [
    "exec",
    "tsx",
    "tools/build-web.ts",
    "--ladder",
    ...(passed.some((argument) => argument.startsWith("--external-art"))
      ? []
      : ["--external-art"]),
    ...passed,
  ],
  { stdio: "inherit" },
);
if (built.status !== 0) process.exit(built.status ?? 1);

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(join(dist, "open-optcg.html"), join(out, "index.html"));
await cp(join(dist, "replay.html"), join(out, "replay.html"));
await cp(join(dist, "ladder-config.json"), join(out, "ladder-config.json"));
await cp(join(dist, "art"), join(out, "art"), { recursive: true }).catch(
  () => undefined,
);

for (const file of ["index.html", "replay.html"]) {
  const { size } = await stat(join(out, file));
  if (size > ASSET_LIMIT_BYTES) {
    throw new Error(
      `${file} is ${(size / 1024 / 1024).toFixed(1)} MiB, over the 25 MiB static asset cap`,
    );
  }
}
const page = await stat(join(out, "index.html"));

const config = JSON.parse(
  await readFile(join(out, "ladder-config.json"), "utf8"),
) as LadderConfig;
// The page asks for learned-model.json?v=<version>, and the version is this
// hash (tools/build-web.ts); the Worker reads the R2 object of that name.
const version = createHash("sha256")
  .update(await readFile(join(dist, "learned-model.json")))
  .digest("hex")
  .slice(0, 16);
await writeFile(
  join(dist, "ladder-upload.json"),
  `${JSON.stringify({ file: "dist/learned-model.json", key: `learned-model/${version}.json` })}\n`,
);
console.log(
  `Staged ${out} (page ${(page.size / 1024 / 1024).toFixed(1)} MiB, build ${config.build}); model goes to R2 as learned-model/${version}.json`,
);
