import {
  FirstLegalAgent,
  GenericRulesAgent,
  RegistryRulesAgent,
  SeededRandomAgent,
  type Agent,
} from "@one-piece-sim/agents/local";
import {
  isLearnedModelMessage,
  learnedModel,
  receiveLearnedModel,
  type LearnedModelMessage,
} from "./learned-model-source.js";
import {
  CompactScorerAgent,
  GpuEncoder,
  ScorerAgent,
  adapterFor,
  isCompactPack,
  loadScorer,
  requestGpuDevice,
  type CompactAdapter,
  type CompactPack,
  type ScorerPack,
} from "@one-piece-sim/agents/scorer";
import { createCompactScorerAgent } from "./compact-loader.js";
import { findDeckManifest, type DeckManifest } from "@one-piece-sim/decks";
import type { GameObservation } from "@one-piece-sim/protocol";
import type { ControllerKind } from "./controller.js";
import { rulesSeatLeader } from "./rules-seat.js";

const scorers = new Map<string, Promise<Agent>>();
let gpuDevice: ReturnType<typeof requestGpuDevice> | undefined;

function loadedScorer(
  pack: ScorerPack | CompactPack,
  adapter?: CompactAdapter,
): Promise<Agent> {
  const key = adapter?.deck.id ?? "";
  const cached = scorers.get(key);
  if (cached) return cached;
  const loading = (async () => {
    if (isCompactPack(pack)) {
      const device = await (gpuDevice ??= requestGpuDevice());
      return createCompactScorerAgent(pack, adapter, device);
    }
    const loaded = loadScorer(pack);
    const device = await requestGpuDevice();
    if (device) loaded.model.useGpu(new GpuEncoder(device, loaded.model));
    return new ScorerAgent(loaded);
  })();
  scorers.set(key, loading);
  return loading;
}

interface ChooseRequest {
  id: number;
  agentKey: string;
  controller: Exclude<ControllerKind, "human">;
  deckId: string;
  deckManifest?: DeckManifest;
  seed: string;
  observation: GameObservation;
}

type WorkerMessage = ChooseRequest | LearnedModelMessage;

const agents = new Map<string, Agent>();

function createAgent(request: ChooseRequest): Agent {
  if (request.controller === "first") return new FirstLegalAgent();
  if (request.controller === "random") {
    return new SeededRandomAgent(`${request.seed}:${request.agentKey}`);
  }
  if (request.controller === "scorer") {
    const manifest = request.deckManifest ?? findDeckManifest(request.deckId);
    const own = manifest?.cards;
    return {
      async chooseAction(observation) {
        const { pack, adapters } = await learnedModel();
        const adapter =
          manifest && isCompactPack(pack)
            ? adapterFor(adapters, manifest)
            : undefined;
        const scorer = await loadedScorer(pack, adapter);
        const seat =
          own && scorer instanceof CompactScorerAgent
            ? scorer.withDeck(own)
            : scorer;
        return seat.chooseAction(observation);
      },
    };
  }
  const leader = rulesSeatLeader(request.deckId, request.deckManifest);
  return leader ? new RegistryRulesAgent(leader) : new GenericRulesAgent();
}

self.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
  if (isLearnedModelMessage(event.data)) {
    receiveLearnedModel(event.data);
    return;
  }
  const request = event.data;
  const agent = agents.get(request.agentKey) ?? createAgent(request);
  agents.set(request.agentKey, agent);
  void agent
    .chooseAction(request.observation)
    .then((action) => {
      self.postMessage({ id: request.id, actionId: action.actionId });
    })
    .catch((error: unknown) => {
      self.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});
