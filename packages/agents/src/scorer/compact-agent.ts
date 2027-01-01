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
  ensureLeaderPriorsSynced,
  type CompactContext,
} from "./compact.js";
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
  readonly #rustHandle: SharedRustHandle;
  #disposed = false;
  lastValue: number | undefined;
  lastProbabilities: number[] | undefined;

  readonly #context: CompactContext;

  constructor(
    pack: CompactPack | SharedRustHandleInit,
    context: CompactContext = {},
    adapter?: CompactAdapter,
  ) {
    if (isSharedRustHandleInit(pack)) {
      const shared = pack[SHARED_HANDLE_TAG];
      shared.refs += 1;
      this.#rustHandle = shared;
      rustHandleRegistry?.register(this, shared, this);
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
    return new CompactScorerAgent(
      { [SHARED_HANDLE_TAG]: this.#rustHandle },
      { ownDeck },
    );
  }

  get rustHandleId(): number | undefined {
    return this.#disposed ? undefined : this.#rustHandle.id;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    rustHandleRegistry?.unregister(this);
    releaseRustHandle(this.#rustHandle);
  }

  chooseFromService(
    service: GameService,
    gameId: string,
    options?: { playerId?: PlayerId; search?: boolean | SearchConfig },
  ): ServiceScorerChoice | undefined {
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

  async chooseAction(observation: GameObservation): Promise<LegalAction> {
    if (observation.legalActions.length === 1)
      return observation.legalActions[0]!;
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
}
