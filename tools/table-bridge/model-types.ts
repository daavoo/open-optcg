import type { CompactAdapter, CompactPack } from "@one-piece-sim/agents/scorer";

export interface ModelLocation {
  pack: CompactPack;
  adapters: CompactAdapter[];
  /** The `model-*` release tag, or `"local"` for a pack read off disk. */
  release: string;
}
