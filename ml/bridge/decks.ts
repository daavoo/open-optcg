import { readFileSync } from "node:fs";
import type { Agent } from "@one-piece-sim/agents/local";
import { RegistryRulesAgent } from "@one-piece-sim/agents/local";
import {
  LEADER_IDS,
  SELECTABLE_DECK_IDS,
  defaultDeckId,
  findDeckManifest,
  leaderDeckIds,
  parseDeckId,
  resolveDeck,
  type DeckManifest,
} from "@one-piece-sim/decks";
import type { ResolvedDeck } from "@one-piece-sim/protocol";

export type DeckDivision = "featured" | "starter";

const extra = process.env.SYS1_EXTRA_DECKS;
const EXTRA_DECKS: Record<string, DeckManifest> = extra
  ? (JSON.parse(readFileSync(extra, "utf8")) as Record<string, DeckManifest>)
  : {};
const extraOnly = Boolean(extra) && process.env.SYS1_EXTRA_DECKS_ONLY === "1";

export const TRAINING_DECK_IDS: readonly string[] = extraOnly
  ? Object.keys(EXTRA_DECKS)
  : [...SELECTABLE_DECK_IDS];

export const TRAINING_DECK_VARIANTS: Readonly<Record<string, string[]>> =
  extraOnly
    ? {}
    : Object.fromEntries(
        LEADER_IDS.flatMap((leader) => {
          const def = defaultDeckId(leader);
          const others = leaderDeckIds(leader).filter((id) => id !== def);
          return others.length > 0 ? [[def, others]] : [];
        }),
      );

export function trainingBase(deckId: string): string {
  const parsed = parseDeckId(deckId);
  return parsed ? defaultDeckId(parsed.leader) : deckId;
}

export function trainingManifest(deckId: string): DeckManifest | undefined {
  return EXTRA_DECKS[deckId] ?? findDeckManifest(deckId);
}

export function resolveTrainingDeck(deckId: string): ResolvedDeck {
  return resolveDeck(deckId, EXTRA_DECKS[deckId]);
}

export function createTrainingRulesAgent(deckId: string): Agent {
  const manifest = trainingManifest(deckId);
  if (!manifest) throw new Error(`UNSUPPORTED_DECK: ${deckId}`);
  return new RegistryRulesAgent(manifest.leader);
}

export function trainingDeckDivision(deckId: string): DeckDivision {
  return deckId.length >= 0 ? "featured" : "starter";
}
