import {
  cardRegistry,
  loadedPrintedText,
  onPrintedTextChange,
} from "@one-piece-sim/cards";
import { inflateSync } from "fflate";
import * as wasm from "../wasm/open_optcg_wasm.js";
import { WASM_DEFLATED_BASE64 } from "../wasm/embedded.js";
import type { NativeEngineBinding } from "./backend.js";
import {
  buildInMemoryDominanceAssets,
  buildInMemoryMechanicsBundle,
  bundleCardRecord,
} from "./mechanics-meta.js";

let binding: NativeEngineBinding | undefined;
let initPromise: Promise<void> | undefined;
let syncedCards = new Set<string>();
let printedTextSubscribed = false;
let priorsSynced = false;

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getWasmBytes(): Uint8Array {
  return inflateSync(decodeBase64(WASM_DEFLATED_BASE64));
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
  if (cardRegistry.size === syncedCards.size) return;
  const added = [];
  for (const [cardNumber, card] of cardRegistry) {
    if (syncedCards.has(cardNumber)) continue;
    added.push(bundleCardRecord(card));
    syncedCards.add(cardNumber);
  }
  if (added.length > 0) native.registerCards(JSON.stringify(added));
}

function initializeRuntime(): NativeEngineBinding {
  const wrapped = wrapWasm();
  const bundle = buildInMemoryMechanicsBundle();
  const assets = buildInMemoryDominanceAssets();
  wrapped.init(JSON.stringify(bundle), JSON.stringify(assets));
  syncedCards = new Set(cardRegistry.keys());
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

export function getEngineBackend(): NativeEngineBinding {
  if (!binding) {
    wasm.initSync({ module: getWasmBytes() });
    initializeRuntime();
  }
  syncNewCards(binding!);
  return binding!;
}

export function syncCompactLeaderPriors(
  leaderPriors: Record<string, [string, number][]>,
): void {
  if (priorsSynced) return;
  const native = getEngineBackend();
  native.setCompactAssets(
    JSON.stringify(buildInMemoryDominanceAssets(leaderPriors)),
  );
  priorsSynced = true;
}

export function isEngineReady(): boolean {
  return binding !== undefined;
}

export function initEngine(): Promise<void> {
  if (binding) return Promise.resolve();
  if (!initPromise) {
    initPromise = (async () => {
      const module = await WebAssembly.compile(getWasmBytes() as BufferSource);
      wasm.initSync({ module });
      initializeRuntime();
    })();
  }
  return initPromise;
}
