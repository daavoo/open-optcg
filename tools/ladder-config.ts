/**
 * The config a `--ladder` build bakes into the page and writes beside it
 * (`ladder-config.json`) for the Worker to read, so the two cannot disagree on
 * which bots exist or which build is current.
 */
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { defaultDeckId } from "@one-piece-sim/decks";
import { rulesStamp } from "@one-piece-sim/engine-core";
import { LADDER_CLOCK_MS, type LadderConfig } from "@one-piece-sim/ladder";

export async function buildLadderConfig(options: {
  root: string;
  /** The content hash of learned-model.json (tools/build-web.ts). */
  modelVersion: string;
}): Promise<LadderConfig> {
  const opponents = JSON.parse(
    await readFile(`${options.root}/packages/ladder/opponents.json`, "utf8"),
  ) as { leaders: string[] };
  // Written by `pnpm model:fetch`; a model from elsewhere is named by its hash.
  const release = await readFile(
    `${options.root}/packages/web/src/scorer-model-release.txt`,
    "utf8",
  )
    .then((text) => text.trim())
    .catch(() => `model-${options.modelVersion}`);
  const build = createHash("sha256")
    .update(options.modelVersion)
    .update(JSON.stringify(rulesStamp()))
    .digest("hex")
    .slice(0, 16);
  return {
    build,
    model: release,
    clockMs: LADDER_CLOCK_MS,
    opponents: opponents.leaders.map((leader) => ({
      deck: defaultDeckId(leader),
      leader,
    })),
  };
}
