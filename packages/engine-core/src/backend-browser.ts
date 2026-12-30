import {
  cardRegistry,
  loadedPrintedText,
  onPrintedTextChange,
  type CardDefinition,
} from "@one-piece-sim/cards";
import { inflateSync } from "fflate";
import * as wasm from "../wasm/open_optcg_wasm.js";
import { WASM_DEFLATED_BASE64 } from "../wasm/embedded.js";
import {
  BUNDLE_CARD_COUNT,
  DOMINANCE_ASSETS_DEFLATED_BASE64,
  MECHANICS_BUNDLE_DEFLATED_BASE64,
} from "../wasm/bundle.js";
import type { EngineBootstrap, NativeEngineBinding } from "./backend.js";

export type { EngineBootstrap } from "./backend.js";

declare const __ENGINE_BY_MESSAGE__: boolean | undefined;

const textDecoder = new TextDecoder();

let binding: NativeEngineBinding | undefined;
let initPromise: Promise<void> | undefined;
let compiledModule: WebAssembly.Module | undefined;
let bundleDeflatedBytes: Uint8Array | undefined;
let assetsDeflatedBytes: Uint8Array | undefined;
let bundleCardCount = 0;
let defaultAssetsObj: Record<string, unknown> | undefined;
let syncedCardCount = 0;
let printedTextSubscribed = false;
let priorsSynced = false;
let bootstrapResolver: ((bootstrap: EngineBootstrap) => void) | undefined;
let bootstrapArrival: Promise<EngineBootstrap> | undefined;

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function inflateText(bytes: Uint8Array): string {
  return textDecoder.decode(inflateSync(bytes));
}

function getWasmBytes(): Uint8Array {
  if (typeof __ENGINE_BY_MESSAGE__ === "undefined" || !__ENGINE_BY_MESSAGE__) {
    return inflateSync(decodeBase64(WASM_DEFLATED_BASE64));
  }
  throw new Error("ENGINE_NOT_INITIALIZED");
}

function embeddedBundleBytes(): {
  bundleDeflated: Uint8Array;
  assetsDeflated: Uint8Array;
  cardCount: number;
} {
  if (typeof __ENGINE_BY_MESSAGE__ === "undefined" || !__ENGINE_BY_MESSAGE__) {
    return {
      bundleDeflated: decodeBase64(MECHANICS_BUNDLE_DEFLATED_BASE64),
      assetsDeflated: decodeBase64(DOMINANCE_ASSETS_DEFLATED_BASE64),
      cardCount: BUNDLE_CARD_COUNT,
    };
  }
  throw new Error("ENGINE_NOT_INITIALIZED");
}

function bundleCardRecord(card: CardDefinition) {
  return {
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
  };
}

function wrapWasm(): NativeEngineBinding {
  return {
    init: (b, a) => {
      wasm.init(b, a ?? undefined);
    },
    setCompactAssets: (a) => {
      wasm.set_compact_assets(a);
    },
    registerCards: (c) => {
      wasm.register_cards(c);
    },
    setPrintedText: (t) => {
      wasm.set_printed_text(t);
    },
    clearPrintedText: () => {
      wasm.clear_printed_text();
    },
    createGame: (i) => wasm.create_game(i),
    getLegalActions: (s, p) => wasm.get_legal_actions(s, p),
    observe: (s, v, l) => wasm.observe(s, v, l ?? undefined),
    applyAction: (s, r, t, a) => wasm.apply_action(s, r, t, a),
    assertGameStateInvariants: (s, e, u) => {
      wasm.assert_game_state_invariants(s, e, u);
    },
    hashState: (v) => wasm.hash_state(v),
    serviceCreate: (i, k) => wasm.service_create(i, k ?? undefined),
    serviceObserve: (g, v) => wasm.service_observe(g, v),
    serviceAct: (g, r, a) => wasm.service_act(g, r, a),
    serviceSimulate: (g, v, a) => wasm.service_simulate(g, v, a),
    serviceSave: (g) => wasm.service_save(g),
    serviceRestore: (s, k) => wasm.service_restore(s, k ?? undefined),
    serviceDrop: (g) => {
      wasm.service_drop(g);
    },
    currentPower: (s, p, i, d) => Number(wasm.current_power(s, p, i, d)),
    effectiveCost: (s, p, i) => Number(wasm.effective_cost(s, p, i)),
    hasKeyword: (s, p, i, k) => wasm.has_keyword(s, p, i, k),
    canAttack: (s, p, i) => wasm.can_attack(s, p, i),
    couldAttackThisTurn: (s, p, i) => wasm.could_attack_this_turn(s, p, i),
    playCostFromHand: (s, p, c, n) =>
      Number(wasm.play_cost_from_hand(s, p, c, BigInt(n))),
    battleAttackPower: (s) => Number(wasm.battle_attack_power(s)),
    donPowerApplies: (s, p) => wasm.don_power_applies(s, p),
    fieldDonCount: (s, p) => wasm.field_don_count(s, p),
    counterEventPower: (s, p, c) => {
      const res = wasm.counter_event_power(s, p, c);
      return res === undefined ? null : Number(res);
    },
    leaderEffectsNegated: (s, p) => wasm.leader_effects_negated(s, p),
    prunedActionsJson: (o) => Array.from(wasm.pruned_actions_json(o)),
    dominancePredicate: (p, a, o) => wasm.dominance_predicate(p, a, o),
    compactDecisionJson: (o, off, rows, deck, feat) =>
      wasm.compact_decision_json(
        o,
        off,
        rows ?? undefined,
        deck ?? undefined,
        feat ?? undefined,
      ),
    privilegedFeatures: (s, seat) =>
      Array.from(wasm.privileged_features(s, seat)),
    scorerLoad: (p, a) => wasm.scorer_load(p, a ?? undefined),
    scorerDrop: (h) => {
      wasm.scorer_drop(h);
    },
    scorerScoreDecision: (h, d) => wasm.scorer_score_decision(h, d),
    scorerChooseFromObs: (h, o, deck, feat) =>
      wasm.scorer_choose_from_obs(h, o, deck ?? undefined, feat ?? undefined),
    serviceScorerChoose: (g, h, p, deck, feat, search) =>
      wasm.service_scorer_choose(
        g,
        h,
        p ?? undefined,
        deck ?? undefined,
        feat ?? undefined,
        search ?? undefined,
      ),
  };
}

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
  if (cardRegistry.size <= syncedCardCount) return;
  const added = [];
  let index = 0;
  for (const card of cardRegistry.values()) {
    if (index >= syncedCardCount) added.push(bundleCardRecord(card));
    index += 1;
  }
  syncedCardCount = cardRegistry.size;
  if (added.length > 0) native.registerCards(JSON.stringify(added));
}

function initializeRuntime(
  bundleDeflated: Uint8Array,
  assetsDeflated: Uint8Array,
  cardCount: number,
): NativeEngineBinding {
  const wrapped = wrapWasm();
  const bundleJson = inflateText(bundleDeflated);
  const assetsJson = inflateText(assetsDeflated);
  defaultAssetsObj = JSON.parse(assetsJson) as Record<string, unknown>;
  wrapped.init(bundleJson, assetsJson);
  syncedCardCount = cardCount;
  syncNewCards(wrapped);
  syncPrintedText(wrapped);
  if (!printedTextSubscribed) {
    printedTextSubscribed = true;
    onPrintedTextChange(() => {
      if (binding) syncPrintedText(binding);
    });
  }
  binding = wrapped;
  return wrapped;
}

function applyBootstrap(bootstrap: EngineBootstrap): void {
  compiledModule = bootstrap.wasmModule;
  bundleDeflatedBytes = bootstrap.bundleDeflated;
  assetsDeflatedBytes = bootstrap.assetsDeflated;
  bundleCardCount = bootstrap.bundleCardCount;
  wasm.initSync({ module: bootstrap.wasmModule });
  initializeRuntime(
    bootstrap.bundleDeflated,
    bootstrap.assetsDeflated,
    bootstrap.bundleCardCount,
  );
}

export function getEngineBackend(): NativeEngineBinding {
  if (!binding) {
    if (typeof __ENGINE_BY_MESSAGE__ !== "undefined" && __ENGINE_BY_MESSAGE__) {
      throw new Error("ENGINE_NOT_INITIALIZED");
    }
    const module = new WebAssembly.Module(getWasmBytes() as BufferSource);
    const { bundleDeflated, assetsDeflated, cardCount } = embeddedBundleBytes();
    applyBootstrap({
      wasmModule: module,
      bundleDeflated,
      assetsDeflated,
      bundleCardCount: cardCount,
    });
  }
  syncNewCards(binding!);
  return binding!;
}

export function getEngineBootstrap(): EngineBootstrap {
  if (
    !compiledModule ||
    !bundleDeflatedBytes ||
    !assetsDeflatedBytes ||
    bundleCardCount === 0
  ) {
    throw new Error("ENGINE_NOT_INITIALIZED");
  }
  return {
    wasmModule: compiledModule,
    bundleDeflated: bundleDeflatedBytes,
    assetsDeflated: assetsDeflatedBytes,
    bundleCardCount,
  };
}

export function syncCompactLeaderPriors(
  leaderPriors: Record<string, [string, number][]>,
): void {
  if (priorsSynced) return;
  const native = getEngineBackend();
  native.setCompactAssets(
    JSON.stringify({ ...defaultAssetsObj, leaderPriors }),
  );
  priorsSynced = true;
}

export function isEngineReady(): boolean {
  return binding !== undefined;
}

export function initEngine(bootstrap?: EngineBootstrap): Promise<void> {
  if (binding) return Promise.resolve();
  if (bootstrap) {
    if (bootstrapResolver) {
      const resolve = bootstrapResolver;
      bootstrapResolver = undefined;
      resolve(bootstrap);
      return initPromise ?? Promise.resolve();
    }
    applyBootstrap(bootstrap);
    initPromise = Promise.resolve();
    return initPromise;
  }
  if (!initPromise) {
    if (typeof __ENGINE_BY_MESSAGE__ !== "undefined" && __ENGINE_BY_MESSAGE__) {
      bootstrapArrival ??= new Promise<EngineBootstrap>((resolve) => {
        bootstrapResolver = resolve;
      });
      initPromise = bootstrapArrival.then((received) => {
        if (!binding) applyBootstrap(received);
      });
    } else {
      initPromise = (async () => {
        const module = await WebAssembly.compile(
          getWasmBytes() as BufferSource,
        );
        if (isEngineReady()) return;
        const { bundleDeflated, assetsDeflated, cardCount } =
          embeddedBundleBytes();
        applyBootstrap({
          wasmModule: module,
          bundleDeflated,
          assetsDeflated,
          bundleCardCount: cardCount,
        });
      })();
    }
  }
  return initPromise;
}
