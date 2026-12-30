import { createRequire } from "node:module";
import {
  cardRegistry,
  loadedPrintedText,
  onPrintedTextChange,
} from "@one-piece-sim/cards";
import type { EngineBootstrap, NativeEngineBinding } from "./backend.js";
import {
  getEngineBackend as getWasmBackend,
  getEngineBootstrap as getWasmBootstrap,
  initEngine as initWasmEngine,
  isEngineReady as isWasmReady,
  syncCompactLeaderPriors as syncWasmLeaderPriors,
} from "./backend-browser.js";

export type { EngineBootstrap } from "./backend.js";
import {
  buildInMemoryDominanceAssets,
  buildInMemoryMechanicsBundle,
  bundleCardRecord,
} from "./mechanics-meta.js";

const require = createRequire(import.meta.url);

let binding: NativeEngineBinding | undefined;
let usingWasmFallback = false;
let syncedCards = new Set<string>();
let printedTextSubscribed = false;
let priorsSynced = false;

function syncPrintedText(native: NativeEngineBinding): void {
  const entries: Record<string, { effect: string; trigger: string }> = {};
  for (const cardNumber of cardRegistry.keys()) {
    const text = loadedPrintedText(cardNumber);
    if (text) entries[cardNumber] = text;
  }
  if (Object.keys(entries).length === 0) native.clearPrintedText();
  else native.setPrintedText(JSON.stringify(entries));
}

function syncNewCards(native: NativeEngineBinding): void {
  if (cardRegistry.size === syncedCards.size) return;
  const added = [];
  for (const [cardNumber, card] of cardRegistry) {
    if (syncedCards.has(cardNumber)) continue;
    added.push(bundleCardRecord(card));
    syncedCards.add(cardNumber);
  }
  if (added.length > 0) native.registerCards(JSON.stringify(added));
}

export function getEngineBackend(): NativeEngineBinding {
  if (usingWasmFallback) return getWasmBackend();
  if (!binding) {
    let loaded: NativeEngineBinding;
    try {
      loaded = require("../native/open-optcg.node") as NativeEngineBinding;
    } catch {
      usingWasmFallback = true;
      return getWasmBackend();
    }
    const bundle = buildInMemoryMechanicsBundle();
    const assets = buildInMemoryDominanceAssets();
    loaded.init(JSON.stringify(bundle), JSON.stringify(assets));
    syncedCards = new Set(cardRegistry.keys());
    syncPrintedText(loaded);
    if (!printedTextSubscribed) {
      printedTextSubscribed = true;
      onPrintedTextChange(() => {
        if (binding) syncPrintedText(binding);
      });
    }
    binding = loaded;
  }
  syncNewCards(binding);
  return binding;
}

export function syncCompactLeaderPriors(
  leaderPriors: Record<string, [string, number][]>,
): void {
  if (priorsSynced) return;
  const native = getEngineBackend();
  // When getEngineBackend() falls back to WASM, module-local `binding` stays undefined.
  if (!binding) {
    syncWasmLeaderPriors(leaderPriors);
    return;
  }
  native.setCompactAssets(
    JSON.stringify(buildInMemoryDominanceAssets(leaderPriors)),
  );
  priorsSynced = true;
}

export function isEngineReady(): boolean {
  return usingWasmFallback ? isWasmReady() : binding !== undefined;
}

export function getEngineBootstrap(): EngineBootstrap {
  if (usingWasmFallback) return getWasmBootstrap();
  throw new Error("ENGINE_BOOTSTRAP_WASM_ONLY");
}

export function initEngine(bootstrap?: EngineBootstrap): Promise<void> {
  if (usingWasmFallback) return initWasmEngine(bootstrap);
  try {
    getEngineBackend();
    return Promise.resolve();
  } catch {
    usingWasmFallback = true;
    return initWasmEngine(bootstrap);
  }
}
