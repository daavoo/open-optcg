import fs from "node:fs";
import path from "node:path";
import { bundleSourceHash } from "./bundle-source-hash.js";
import { cardRegistry } from "../packages/cards/src/index.js";
import {
  deckManifests,
  SELECTABLE_DECK_IDS,
} from "../packages/decks/src/index.js";
import {
  damageReplacementCards,
  donCountReaders,
  leaderWatcherCards,
  onOpponentAttackCards,
  selfWhenRestedCards,
} from "../packages/engine-core/src/index.js";
import { leaderPrior } from "../packages/agents/src/scorer/compact.js";
import {
  EXTRA_DECK_IDS,
  resolveTrainingDeck,
  trainingDeckDivision,
  TRAINING_DECK_IDS,
  TRAINING_DECK_VARIANTS,
} from "../ml/bridge/decks.js";

const outPath = process.argv[2] ?? "dist/compact-assets.json";

const cardNumbers = [...cardRegistry.keys()].sort();
const cardRows: Record<string, number> = {};
for (let i = 0; i < cardNumbers.length; i += 1) {
  cardRows[cardNumbers[i]!] = i;
}

const leaderSet = new Set<string>();
for (const card of cardRegistry.values()) {
  if (card.category === "leader") leaderSet.add(card.cardNumber);
}
for (const manifest of Object.values(deckManifests)) {
  leaderSet.add(manifest.leader);
}

const leaderPriors: Record<string, [string, number][]> = {};
for (const leader of [...leaderSet].sort()) {
  const entries = [...leaderPrior(leader).entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (entries.length > 0) leaderPriors[leader] = entries;
}

const allDeckIds = new Set<string>([
  ...SELECTABLE_DECK_IDS,
  ...TRAINING_DECK_IDS,
  ...EXTRA_DECK_IDS,
  ...Object.values(TRAINING_DECK_VARIANTS).flat(),
]);

const decks: Record<
  string,
  {
    leader: string;
    cards: string[];
    seedKey: string;
    counts: Record<string, number>;
  }
> = {};
for (const deckId of [...allDeckIds].sort()) {
  const resolved = resolveTrainingDeck(deckId);
  const counts: Record<string, number> = {};
  for (const cn of resolved.cards) counts[cn] = (counts[cn] ?? 0) + 1;
  decks[deckId] = {
    leader: resolved.leader,
    cards: [...resolved.cards],
    seedKey: resolved.seedKey ?? deckId,
    counts,
  };
}

const readers = donCountReaders();
const payload = {
  compactVersion: 10,
  sourceHash: bundleSourceHash(),
  cardRows,
  leaderPriors,
  decks,
  trainingDeckIds: [...TRAINING_DECK_IDS],
  trainingDeckDivisions: Object.fromEntries(
    TRAINING_DECK_IDS.map((deck) => [deck, trainingDeckDivision(deck)]),
  ),
  trainingDeckVariants: TRAINING_DECK_VARIANTS,
  selectableDeckIds: [...SELECTABLE_DECK_IDS],
  dominance: {
    onOpponentAttackCards: [...onOpponentAttackCards()].sort(),
    leaderWatcherCards: [...leaderWatcherCards()].sort(),
    selfWhenRestedCards: [...selfWhenRestedCards()].sort(),
    damageReplacementCards: [...damageReplacementCards()].sort(),
    donCountReaders: {
      reactions: [...readers.reactions].sort(),
      ceilings: [...readers.ceilings].sort(),
      ramps: Object.fromEntries(
        [...readers.ramps.entries()].sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      ),
      opponent: [...readers.opponent].sort(),
    },
  },
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(payload)}\n`);
console.log(
  `Exported compact assets -> ${outPath} (${cardNumbers.length} cards, ${Object.keys(leaderPriors).length} leaders, ${Object.keys(decks).length} decks, ${(fs.statSync(outPath).size / 1024).toFixed(0)} KiB)`,
);
