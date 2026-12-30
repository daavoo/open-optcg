import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cardRegistry } from "@one-piece-sim/cards";
import { bundleSourceHash } from "./bundle-source-hash.js";
import { DON_RETURNED_REACTIONS } from "../packages/engine-core/src/don-reactions.js";
import { REACTION_RULES } from "../packages/engine-core/src/reaction-rules.js";
import {
  REMOVAL_IMMUNITIES,
  STATIC_ABILITIES,
} from "../packages/engine-core/src/static-abilities.js";
import {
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
} from "../packages/engine-core/src/mechanics/index.js";
import { canonicalJson } from "../packages/engine-core/src/canonical.js";
import { rulesStamp } from "../packages/engine-core/src/provenance.js";

function sortedEntries<T>(map: ReadonlyMap<string, T>): [string, T][] {
  return [...map.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
}

export function buildMechanicsBundle() {
  const cards = [...cardRegistry.values()]
    .sort((left, right) => left.cardNumber.localeCompare(right.cardNumber))
    .map((card) => ({
      cardNumber: card.cardNumber,
      name: card.name,
      category: card.category,
      colors: card.colors ? [...card.colors] : [],
      types: [...card.types],
      attribute: card.attribute,
      cost: card.cost,
      power: card.power,
      counter: card.counter,
      rarity: card.rarity,
      rules: card.rules,
    }));

  return {
    schemaVersion: 1 as const,
    sourceHash: bundleSourceHash(),
    rules: rulesStamp(),
    cards,
    mechanics: {
      eventMain: sortedEntries(eventMainPrograms),
      counterEvent: sortedEntries(counterEventPrograms),
      onOpponentAttack: sortedEntries(onOpponentAttackPrograms),
      leaderWatcher: sortedEntries(leaderWatcherPrograms),
      whenAttacking: sortedEntries(whenAttackingPrograms),
      whenRested: sortedEntries(whenRestedPrograms),
      activateMain: sortedEntries(activateMainPrograms),
      onPlay: sortedEntries(onPlayPrograms),
      onBlock: sortedEntries(onBlockPrograms),
      onKo: sortedEntries(onKoPrograms),
      onEndOfYourTurn: sortedEntries(onEndOfYourTurnPrograms),
      onStartOfYourTurn: sortedEntries(onStartOfYourTurnPrograms),
      trigger: sortedEntries(triggerPrograms),
      replacement: sortedEntries(replacementPrograms),
      damageReplacement: sortedEntries(damageReplacementPrograms),
    },
    staticAbilities: STATIC_ABILITIES,
    removalImmunities: REMOVAL_IMMUNITIES,
    reactionRules: REACTION_RULES,
    donReturnedReactions: DON_RETURNED_REACTIONS,
  };
}

export function exportMechanicsBundle(
  outPath = resolve(process.cwd(), "dist/mechanics-bundle.json"),
): { outPath: string; bytes: number; cardCount: number } {
  const bundle = buildMechanicsBundle();
  const serialized = `${canonicalJson(bundle)}\n`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serialized, "utf8");
  return {
    outPath,
    bytes: Buffer.byteLength(serialized, "utf8"),
    cardCount: bundle.cards.length,
  };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const result = exportMechanicsBundle();
  console.log(
    `Exported mechanics bundle: ${result.outPath} (${result.cardCount} cards, ${(result.bytes / 1024).toFixed(1)} KiB)`,
  );
}
