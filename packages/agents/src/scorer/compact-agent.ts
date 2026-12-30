import {
  getEngineBackend,
  type GameService,
  type SearchConfig,
  type ServiceScorerChoice,
} from "@one-piece-sim/engine-core";
import type {
  Agent,
  GameObservation,
  LegalAction,
  PlayerId,
} from "@one-piece-sim/protocol";
import {
  COMPACT_FEATURES,
  compactDecision,
  ensureLeaderPriorsSynced,
  type CompactContext,
  type CompactDecision,
} from "./compact.js";
import type { CompactBatcher } from "./compact-batch.js";
import type { CompactModel, CompactScore } from "./compact-model.js";
import { prunedActions } from "./dominance.js";
import type { CompactAdapter, CompactPack } from "./pack.js";

interface SharedRustHandle {
  readonly id: number;
  refs: number;
}

const SHARED_HANDLE_TAG = Symbol("shared-rust-handle");

interface SharedRustHandleInit {
  readonly [SHARED_HANDLE_TAG]: SharedRustHandle;
}

function isSharedRustHandleInit(value: unknown): value is SharedRustHandleInit {
  return (
    typeof value === "object" && value !== null && SHARED_HANDLE_TAG in value
  );
}

const rustHandleRegistry =
  typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<SharedRustHandle>((shared) => {
        releaseRustHandle(shared);
      })
    : undefined;

function releaseRustHandle(shared: SharedRustHandle): void {
  shared.refs -= 1;
  if (shared.refs > 0) return;
  try {
    getEngineBackend().scorerDrop(shared.id);
  } catch {
    // Engine may already be torn down or not initialized at GC time.
  }
}

export class CompactScorerAgent implements Agent {
  readonly #model: CompactModel | undefined;
  readonly #batcher: CompactBatcher | undefined;
  readonly #rustHandle: SharedRustHandle | undefined;
  #disposed = false;
  lastValue: number | undefined;
  lastProbabilities: number[] | undefined;

  readonly #context: CompactContext;

  constructor(
    pack: CompactPack | CompactModel | CompactBatcher | SharedRustHandleInit,
    context: CompactContext = {},
    adapter?: CompactAdapter,
  ) {
    if (isSharedRustHandleInit(pack)) {
      const shared = pack[SHARED_HANDLE_TAG];
      shared.refs += 1;
      this.#rustHandle = shared;
      rustHandleRegistry?.register(this, shared, this);
    } else if ("onGpu" in pack) {
      this.#batcher = pack;
      this.#model = pack.model;
    } else if ("score" in pack) {
      this.#model = pack;
    } else {
      const id = getEngineBackend().scorerLoad(
        JSON.stringify(pack),
        adapter ? JSON.stringify(adapter) : null,
      );
      this.#rustHandle = { id, refs: 1 };
      rustHandleRegistry?.register(this, this.#rustHandle, this);
    }
    this.#context = context;
  }

  withDeck(ownDeck: Record<string, number>): CompactScorerAgent {
    if (this.#rustHandle) {
      return new CompactScorerAgent(
        { [SHARED_HANDLE_TAG]: this.#rustHandle },
        { ownDeck },
      );
    }
    return new CompactScorerAgent(this.#batcher ?? this.#model!, { ownDeck });
  }

  get rustHandleId(): number | undefined {
    return this.#rustHandle && !this.#disposed
      ? this.#rustHandle.id
      : undefined;
  }

  dispose(): void {
    if (this.#disposed || !this.#rustHandle) return;
    this.#disposed = true;
    rustHandleRegistry?.unregister(this);
    releaseRustHandle(this.#rustHandle);
  }

  chooseFromService(
    service: GameService,
    gameId: string,
    options?: { playerId?: PlayerId; search?: boolean | SearchConfig },
  ): ServiceScorerChoice | undefined {
    if (!this.#rustHandle) return undefined;
    if (this.#disposed) throw new Error("SCORER_DISPOSED");
    ensureLeaderPriorsSynced();
    const choice = service.chooseAction(gameId, this.#rustHandle.id, {
      ...(options?.playerId ? { playerId: options.playerId } : {}),
      ...(this.#context.ownDeck ? { ownDeck: this.#context.ownDeck } : {}),
      features: COMPACT_FEATURES,
      ...(options?.search !== undefined ? { search: options.search } : {}),
    });
    this.lastValue = choice.value;
    this.lastProbabilities = choice.probs;
    return choice;
  }

  #score(decision: CompactDecision): CompactScore | Promise<CompactScore> {
    return this.#batcher
      ? this.#batcher.score(decision)
      : this.#model!.score(decision);
  }

  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    if (observation.legalActions.length === 1)
      return observation.legalActions[0]!;
    if (this.#rustHandle) {
      if (this.#disposed) throw new Error("SCORER_DISPOSED");
      ensureLeaderPriorsSynced();
      const raw = getEngineBackend().scorerChooseFromObs(
        this.#rustHandle.id,
        JSON.stringify(observation),
        this.#context.ownDeck ? JSON.stringify(this.#context.ownDeck) : null,
        JSON.stringify(COMPACT_FEATURES),
      );
      const parsed = JSON.parse(raw) as {
        actionId: string;
        probs?: number[];
        value?: number;
      };
      this.lastValue = parsed.value;
      this.lastProbabilities = parsed.probs;
      const chosen = observation.legalActions.find(
        (a) => a.actionId === parsed.actionId,
      );
      if (!chosen) {
        throw new Error(`SCORER_ACTION_NOT_OFFERED: ${parsed.actionId}`);
      }
      return chosen;
    }
    const pruned = prunedActions(observation);
    const offered = observation.legalActions.filter((_, i) => !pruned.has(i));
    if (offered.length === 1) return offered[0]!;
    const { probs, value } = await this.#score(
      compactDecision(observation, offered, this.#model!.rows, this.#context),
    );
    this.lastValue = value;
    this.lastProbabilities = probs;
    let best = 0;
    for (let k = 1; k < probs.length; k += 1)
      if (probs[k]! > probs[best]!) best = k;
    return offered[best]!;
  }
}
