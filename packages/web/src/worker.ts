import {
  FirstLegalAgent,
  GenericRulesAgent,
  RegistryRulesAgent,
  SeededRandomAgent,
  type Agent,
} from "@one-piece-sim/agents/local";
import {
  isEngineBootstrapMessage,
  receiveEngineBootstrap,
  type EngineBootstrapMessage,
} from "./engine-bootstrap-source.js";
import {
  isLearnedModelMessage,
  learnedModel,
  receiveLearnedModel,
  type LearnedModelMessage,
} from "./learned-model-source.js";
import {
  adapterFor,
  type CompactAdapter,
  type CompactPack,
  type CompactScorerAgent,
} from "@one-piece-sim/agents/scorer";
import { createCompactScorerAgent } from "./compact-loader.js";
import { findDeckManifest, type DeckManifest } from "@one-piece-sim/decks";
import {
  GameService,
  initEngine,
  type SavedGame,
  type SearchConfig,
} from "@one-piece-sim/engine-core";
import type { GameObservation } from "@one-piece-sim/protocol";
import type { ControllerKind } from "./controller.js";
import { rulesSeatLeader } from "./rules-seat.js";

const scorers = new Map<string, CompactScorerAgent>();

function loadedScorer(
  pack: CompactPack,
  adapter?: CompactAdapter,
): CompactScorerAgent {
  const key = adapter?.deck.id ?? "";
  let scorer = scorers.get(key);
  if (!scorer) {
    scorer = createCompactScorerAgent(pack, adapter);
    scorers.set(key, scorer);
  }
  return scorer;
}

interface ChooseRequest {
  id: number;
  agentKey: string;
  controller: Exclude<ControllerKind, "human">;
  deckId: string;
  deckManifest?: DeckManifest;
  seed: string;
  observation: GameObservation;
  saved?: SavedGame;
  search?: boolean | SearchConfig;
}

type WorkerMessage =
  ChooseRequest | LearnedModelMessage | EngineBootstrapMessage;

const agents = new Map<string, Agent>();
const searchService = new GameService();

async function chooseActionId(request: ChooseRequest): Promise<string> {
  if (request.controller === "scorer" && request.saved !== undefined) {
    const manifest = request.deckManifest ?? findDeckManifest(request.deckId);
    const { pack, adapters } = await learnedModel();
    const adapter = manifest ? adapterFor(adapters, manifest) : undefined;
    const scorer = loadedScorer(pack, adapter);
    const seat = manifest ? scorer.withDeck(manifest.cards) : scorer;
    if (seat.rustHandleId !== undefined) {
      const restored = searchService.restore(request.saved);
      try {
        const choice = seat.chooseFromService(searchService, restored.gameId, {
          playerId: request.observation.activePlayer,
          search: request.search ?? true,
        });
        if (choice) return choice.actionId;
      } finally {
        searchService.drop(restored.gameId);
      }
    }
    return (await seat.chooseAction(request.observation)).actionId;
  }
  const agent = agents.get(request.agentKey) ?? createAgent(request);
  agents.set(request.agentKey, agent);
  return (await agent.chooseAction(request.observation)).actionId;
}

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
        const adapter = manifest ? adapterFor(adapters, manifest) : undefined;
        const scorer = loadedScorer(pack, adapter);
        const seat = own ? scorer.withDeck(own) : scorer;
        return seat.chooseAction(observation);
      },
    };
  }
  const leader = rulesSeatLeader(request.deckId, request.deckManifest);
  return leader ? new RegistryRulesAgent(leader) : new GenericRulesAgent();
}

self.addEventListener("message", (event: MessageEvent<WorkerMessage>) => {
  if (isEngineBootstrapMessage(event.data)) {
    receiveEngineBootstrap(event.data);
    return;
  }
  if (isLearnedModelMessage(event.data)) {
    receiveLearnedModel(event.data);
    return;
  }
  const request = event.data;
  void initEngine()
    .then(() => chooseActionId(request))
    .then((actionId) => {
      self.postMessage({ id: request.id, actionId });
    })
    .catch((error: unknown) => {
      self.postMessage({
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});
