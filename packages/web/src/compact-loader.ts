import {
  CompactScorerAgent,
  type CompactAdapter,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";

export function createCompactScorerAgent(
  pack: CompactPack,
  adapter: CompactAdapter | undefined,
): CompactScorerAgent {
  if (adapter) {
    console.info(`Learned model: the ${adapter.deck.id} deck adapter`);
  }
  return new CompactScorerAgent(pack, {}, adapter);
}
