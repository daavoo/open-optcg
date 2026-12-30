import { describe, expect, it } from "vitest";
import {
  CompactScorerAgent,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";
import { GameService, getEngineBackend } from "@one-piece-sim/engine-core";
import { cardRegistry } from "@one-piece-sim/cards";
import { resolveDeck, SELECTABLE_DECK_IDS } from "@one-piece-sim/decks";

function buildZeroCompactPackJson(): string {
  const cards = [...cardRegistry.keys()].sort();
  const nCards = cards.length;
  const d = 8;
  let offset = 0;
  const tensors: Record<string, { offset: number; shape: number[] }> = {};
  const push = (name: string, shape: number[]) => {
    const size = shape.reduce((a, b) => a * b, 1);
    tensors[name] = { offset, shape };
    offset += size;
  };
  push("card.weight", [nCards + 1, d]);
  push("zone.weight", [28, d]);
  push("type.weight", [11, d]);
  push("kind.weight", [13, d]);
  for (const [name, inp] of [
    ["glob", 43],
    ["card_num", 38],
    ["option_num", 130],
    ["policy", d],
    ["value", d],
  ] as const) {
    push(`${name}.layers.0.w`, [inp, d]);
    push(`${name}.layers.0.b`, [d]);
    push(`${name}.layers.2.w`, [d, d]);
    push(`${name}.layers.2.b`, [d]);
  }
  for (const name of [
    "ptr1",
    "ptr2",
    "option_card",
    "searched_card",
    "v10_ptr1",
    "v10_ptr2",
    "v10_searched",
    "pool",
  ]) {
    push(`${name}.w`, [d, d]);
    push(`${name}.b`, [d]);
  }
  push("blocks.0.adaln.w", [d, 4 * d]);
  push("blocks.0.adaln.b", [4 * d]);
  push("blocks.0.norm1.weight", [d]);
  push("blocks.0.norm1.bias", [d]);
  push("blocks.0.norm2.weight", [d]);
  push("blocks.0.norm2.bias", [d]);
  push("blocks.0.qkv.w", [d, 3 * d]);
  push("blocks.0.qkv.b", [3 * d]);
  push("blocks.0.out.w", [d, d]);
  push("blocks.0.out.b", [d]);
  push("blocks.0.ff.layers.0.w", [d, 2 * d]);
  push("blocks.0.ff.layers.0.b", [2 * d]);
  push("blocks.0.ff.layers.2.w", [2 * d, d]);
  push("blocks.0.ff.layers.2.b", [d]);
  push("norm.weight", [d]);
  push("norm.bias", [d]);
  push("policy_out.w", [d, 1]);
  push("policy_out.b", [1]);
  push("value_out.w", [d, 1]);
  push("value_out.b", [1]);

  const data = Buffer.alloc(offset * 2).toString("base64");
  return JSON.stringify({
    kind: "compact",
    version: 1,
    compactVersion: 10,
    source: "vitest-zero",
    trainedOnPrintedText: false,
    config: {
      d,
      layers: 1,
      heads: 2,
      cards: nCards,
      leaderAdaln: false,
      oppLeaderAdaln: false,
      playPayoff: true,
    },
    cards,
    tensors,
    data,
  });
}

describe("GameService zero-copy scorer and determinized tactical search", () => {
  it("chooses legal actions via 0-ply and determinized search without GameState JSON round-trips", () => {
    const backend = getEngineBackend();
    const handle = backend.scorerLoad(buildZeroCompactPackJson());
    const service = new GameService();
    try {
      const obs = service.create({
        p1: resolveDeck(SELECTABLE_DECK_IDS[0]!),
        p2: resolveDeck(SELECTABLE_DECK_IDS[1]!),
        seed: "svc-search-test",
        startingPlayer: "p1",
      });
      const legalIds = new Set(obs.legalActions.map((a) => a.actionId));

      const zeroPly = service.chooseAction(obs.gameId, handle);
      expect(legalIds.has(zeroPly.actionId)).toBe(true);
      expect(zeroPly.probs?.length).toBe(2);

      const searched = service.chooseAction(obs.gameId, handle, {
        search: { determinizations: 2, topK: 2, maxDepth: 1 },
      });
      expect(legalIds.has(searched.actionId)).toBe(true);
      expect(searched.qValues?.length).toBe(2);
      expect(typeof searched.rootValue).toBe("number");

      const next = service.act(obs.gameId, obs.revision, searched.actionId);
      expect(next.revision).toBe(obs.revision + 1);
      expect(service.drop(obs.gameId)).toBe(true);
    } finally {
      backend.scorerDrop(handle);
    }
  });

  it("supports CompactScorerAgent.chooseFromService with search and cleans up cleanly", () => {
    const pack = JSON.parse(buildZeroCompactPackJson()) as CompactPack;
    const agent = new CompactScorerAgent(pack);
    const service = new GameService();
    let gameId: string | undefined;
    try {
      const obs = service.create({
        p1: resolveDeck(SELECTABLE_DECK_IDS[0]!),
        p2: resolveDeck(SELECTABLE_DECK_IDS[1]!),
        seed: "svc-agent-search-test",
        startingPlayer: "p1",
      });
      gameId = obs.gameId;
      expect(typeof agent.rustHandleId).toBe("number");

      const legalIds = new Set(obs.legalActions.map((a) => a.actionId));
      const choice = agent.chooseFromService(service, obs.gameId, {
        playerId: obs.activePlayer,
        search: { determinizations: 2, topK: 2, maxDepth: 1 },
      });
      expect(choice).toBeDefined();
      expect(legalIds.has(choice!.actionId)).toBe(true);
      expect(agent.lastProbabilities?.length).toBe(2);
      expect(typeof agent.lastValue).toBe("number");
    } finally {
      if (gameId) service.drop(gameId);
      agent.dispose();
    }
  });
});
