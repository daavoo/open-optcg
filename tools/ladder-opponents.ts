/**
 * Choose the ladder's bots: the top Leaders of a learned-model benchmark.
 *
 *   pnpm ladder:opponents <deck-standings.json> [--top 8]
 *
 * Reads a `sys1.deck_standings` report (ml/sys1/deck_standings.py), ranks its
 * decks by win rate, keeps the first deck of each Leader until `--top` Leaders
 * are chosen, and writes them to packages/ladder/opponents.json. Only the
 * Leader is kept: which of its builds the bot plays is `defaultDeckId`, the
 * build `sys1.best_variants` measured best, resolved at build time so a new
 * best variant reaches the ladder without touching this file.
 *
 * A report keys its decks by id; older ones keyed them by a label of the
 * Leader's colours, name and list ("(Blue) Buggy - ..."), which is matched to a
 * Leader by name and colours.
 */
import { readFile, writeFile } from "node:fs/promises";
import { requireKnownCard } from "@one-piece-sim/cards";
import {
  deckDisplayName,
  findDeckManifest,
  SELECTABLE_DECK_IDS,
} from "@one-piece-sim/decks";
import { flagString, parseFlags } from "./cli-helpers.js";

const OUTPUT = new URL("../packages/ladder/opponents.json", import.meta.url);

const flags = parseFlags(process.argv.slice(2));
const file = process.argv
  .slice(2)
  .find((argument) => !argument.startsWith("--"));
if (!file)
  throw new Error(
    "usage: pnpm ladder:opponents <deck-standings.json> [--top 8]",
  );
const top = Number(flagString(flags, "top", "8"));

const report = JSON.parse(await readFile(file, "utf8")) as {
  model?: string;
  decks: Record<string, { winRate: number }>;
};

const byName = new Map<string, string>();
const byLabel = new Map<string, string>();
for (const id of SELECTABLE_DECK_IDS) {
  byName.set(deckDisplayName(id), id);
  const leader = requireKnownCard(findDeckManifest(id)!.leader);
  byLabel.set(`(${leader.colors?.join("/") ?? ""}) ${leader.name}`, id);
}

function deckFor(key: string): string | undefined {
  if (findDeckManifest(key)) return key;
  return byName.get(key) ?? byLabel.get(key.split(" - ")[0]!.trim());
}

const leaders: string[] = [];
const skipped: string[] = [];
for (const [key] of Object.entries(report.decks).sort(
  ([, left], [, right]) => right.winRate - left.winRate,
)) {
  const manifest = findDeckManifest(deckFor(key) ?? "");
  if (!manifest) {
    skipped.push(key);
    continue;
  }
  if (!leaders.includes(manifest.leader)) leaders.push(manifest.leader);
  if (leaders.length === top) break;
}

await writeFile(
  OUTPUT,
  `${JSON.stringify({ source: report.model ?? file, leaders }, null, 2)}\n`,
);
console.log(
  `Wrote ${leaders.length} Leaders from ${report.model ?? file}: ${leaders.join(", ")}`,
);
if (skipped.length > 0)
  console.log(`Not in this catalog, skipped: ${skipped.join("; ")}`);
