import { COMPACT_VERSION } from "./compact.js";
import { CompactModel, type CompactConfig } from "./compact-model.js";

export interface CompactPack {
  kind: "compact";
  version: number;
  compactVersion: number;
  source: string;
  trainedOnPrintedText?: boolean;
  config: CompactConfig;
  cards: string[];
  tensors: Record<string, { offset: number; shape: number[] }>;
  data: string;
}

export function isCompactPack(pack: unknown): pack is CompactPack {
  return (
    typeof pack === "object" &&
    pack !== null &&
    "kind" in pack &&
    pack.kind === "compact"
  );
}

export interface CompactAdapter {
  kind: "compact-adapter";
  version: number;
  deck: { id: string; leader: string; cards: Record<string, number> };
  scope?: "list";
  base: string;
  source: string;
  trainedOnPrintedText?: boolean;
  playPayoff?: boolean;
  rank: number;
  cardRows?: string[];
  tensors: Record<string, { offset: number; shape: number[] }>;
  data: string;
}

function sharedCards(
  left: Record<string, number>,
  right: Record<string, number>,
): number {
  let shared = 0;
  for (const [card, count] of Object.entries(left))
    shared += Math.min(count, right[card] ?? 0);
  return shared;
}

function listSize(cards: Record<string, number>): number {
  let size = 0;
  for (const count of Object.values(cards)) size += count;
  return size;
}

export function adapterFor(
  adapters: readonly CompactAdapter[],
  deck: { leader: string; cards: Record<string, number> },
): CompactAdapter | undefined {
  let best: CompactAdapter | undefined;
  let bestShared = -1;
  for (const adapter of adapters) {
    if (adapter.deck.leader !== deck.leader) continue;
    const shared = sharedCards(adapter.deck.cards, deck.cards);
    if (
      adapter.scope === "list" &&
      (shared !== listSize(adapter.deck.cards) ||
        shared !== listSize(deck.cards))
    )
      continue;
    if (shared > bestShared) [best, bestShared] = [adapter, shared];
  }
  return best;
}

export function loadCompact(
  pack: CompactPack,
  adapter?: CompactAdapter,
): CompactModel {
  if (pack.version !== 1) throw new Error("COMPACT_PACK_VERSION");
  // Older compactVersions are accepted because new versions only append fields, which older models drop via #known.
  if (
    !Number.isInteger(pack.compactVersion) ||
    pack.compactVersion < 1 ||
    pack.compactVersion > COMPACT_VERSION
  )
    throw new Error(
      `COMPACT_ENCODING_MISMATCH: the model reads compact version ${pack.compactVersion}, this build writes ${COMPACT_VERSION}`,
    );
  if (adapter) {
    if (adapter.version !== 1) throw new Error("COMPACT_ADAPTER_VERSION");
    if (adapter.base !== pack.source)
      throw new Error(
        `ADAPTER_BASE_MISMATCH: the ${adapter.deck.id} adapter was trained over ${adapter.base}, not ${pack.source}`,
      );
  }
  // The Rust scorer decodes the pack and applies the adapter's factors.
  return new CompactModel(
    adapter?.playPayoff ? { ...pack.config, playPayoff: true } : pack.config,
    pack.cards,
    {
      packJson: JSON.stringify(pack),
      adapterJson: adapter ? JSON.stringify(adapter) : null,
    },
  );
}
