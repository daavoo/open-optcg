// Minimal JSONL worker used strictly for TypeScript heuristic `rules` seats.
// Pure model-vs-model rollouts, traces, snapshots, and frozen scorers run in rust/native-env.
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { createInterface } from "node:readline";
import {
  applyOfferedAction,
  createGame,
  observe,
  rulesStamp,
  simulateAction,
  toGameAction,
  type GameState,
} from "@one-piece-sim/engine-core";
import { acceptsSimulator, type Agent } from "@one-piece-sim/agents/local";
import {
  STANDARD_TIME_LIMIT,
  type LegalAction,
  type PlayerId,
} from "@one-piece-sim/protocol";
import {
  TRAINING_DECK_IDS,
  createTrainingRulesAgent,
  resolveTrainingDeck,
} from "./decks.js";
import {
  compactDecision,
  type CompactDecision,
} from "../../packages/agents/src/scorer/compact.js";
import { prunedActions } from "../../packages/agents/src/scorer/dominance.js";
import { privilegedFeatures } from "./privileged.js";

const PRIVILEGED = process.env.SYS1_PRIVILEGED === "1";

function loadCardRows(path: string): Map<string, number> {
  const numbers = Object.keys(
    JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>,
  ).sort();
  return new Map(numbers.map((number, index) => [number, index]));
}

const CARD_ROWS = process.env.SYS1_CARDS
  ? loadCardRows(process.env.SYS1_CARDS)
  : undefined;

const TRAINING_TIME_LIMIT = STANDARD_TIME_LIMIT;
const MAX_ACTIONS = 1500;

function pack(decision: CompactDecision) {
  const values = [
    ...decision.global,
    ...decision.cards.flat(),
    ...decision.options.flat(),
  ];
  return {
    cards: decision.cards.length,
    options: decision.options.length,
    deflated: deflateRawSync(new Float32Array(values), { level: 1 }).toString(
      "base64",
    ),
  };
}

function floats(values: number[]): string {
  return Buffer.from(new Float32Array(values).buffer).toString("base64");
}

interface RecordedAction {
  revision: number;
  actionId: string;
  turn: number;
  player: PlayerId;
  offered?: string[];
}

interface ResetSpec {
  id: number;
  p1: string;
  p2: string;
  seed: string;
  rules?: PlayerId | "both" | "none";
  startingPlayer?: PlayerId | "random";
  record?: boolean;
}

interface Game {
  state: GameState;
  starting: PlayerId;
  actions: number;
  rules: Partial<Record<PlayerId, Agent>>;
  pending: LegalAction[];
  log?: RecordedAction[];
  spec: ResetSpec & {
    p1: string;
    p2: string;
    timeLimit: typeof TRAINING_TIME_LIMIT;
  };
  taken: string[];
}

const games = new Map<number, Game>();
const deckLists = new Map<string, Record<string, number>>();

function deckList(deckId: string): Record<string, number> {
  let list = deckLists.get(deckId);
  if (!list) {
    list = {};
    for (const number of resolveTrainingDeck(deckId).cards)
      list[number] = (list[number] ?? 0) + 1;
    deckLists.set(deckId, list);
  }
  return list;
}

function pick(seed: string, salt: number, other?: string): string {
  let hash = salt;
  for (let index = 0; index < seed.length; index += 1)
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  const pool = TRAINING_DECK_IDS.filter((deck) => deck !== other);
  return pool[hash % pool.length]!;
}

function rulesAgentFor(deckId: string): Agent {
  try {
    return createTrainingRulesAgent(deckId);
  } catch {
    return createTrainingRulesAgent(TRAINING_DECK_IDS[0]!);
  }
}

function act(game: Game, action: LegalAction, offered?: LegalAction[]): void {
  game.log?.push({
    revision: game.state.revision,
    actionId: action.actionId,
    turn: game.state.turn,
    player: game.state.activePlayer,
    ...(offered ? { offered: offered.map((a) => a.actionId) } : {}),
  });
  game.taken.push(action.actionId);
  game.state = applyOfferedAction(
    game.state,
    toGameAction(action, game.state.revision),
    action,
  ).state;
  game.actions += 1;
}

async function advance(id: number, game: Game) {
  while (game.state.phase !== "finished" && game.actions < MAX_ACTIONS) {
    const seat = game.state.activePlayer;
    const observation = observe(game.state, seat);
    const agent = game.rules[seat];
    if (agent) {
      if (acceptsSimulator(agent)) {
        const frozen = game.state;
        agent.useSimulator((actionId) =>
          simulateAction(frozen, actionId, seat),
        );
      }
      const picked = await agent.chooseAction(observation);
      const chosen = observation.legalActions.find(
        (offer) => offer.actionId === picked.actionId,
      );
      if (!chosen)
        throw new Error(
          `rules agent ${seat} chose unoffered ${picked.actionId}`,
        );
      act(game, chosen);
      continue;
    }
    const pruned = prunedActions(observation);
    const offered = observation.legalActions.filter((_, i) => !pruned.has(i));
    if (offered.length === 1) {
      act(game, offered[0]!);
      continue;
    }
    game.pending = offered;
    return {
      id,
      seat,
      turn: observation.turn,
      done: false,
      ...(CARD_ROWS
        ? {
            compact: pack(
              compactDecision(observation, offered, CARD_ROWS, {
                ownDeck: deckList(game.spec[seat]),
              }),
            ),
          }
        : {}),
      ...(PRIVILEGED
        ? {
            privileged: {
              packed: floats(privilegedFeatures(game.state, seat)),
            },
          }
        : {}),
    };
  }
  game.pending = [];
  const truncated = game.state.phase !== "finished";
  return {
    id,
    done: true,
    winner: game.state.winner,
    starting: game.starting,
    truncated,
    ...(truncated ? { capped: game.state.turnPlayerId } : {}),
    turn: game.state.turn,
    ...(game.log
      ? {
          trace: {
            rules: rulesStamp(),
            timeLimit: TRAINING_TIME_LIMIT,
            actions: game.log,
          },
        }
      : {}),
  };
}

async function reset(spec: ResetSpec) {
  const p1 = spec.p1 === "random" ? pick(spec.seed, 1) : spec.p1;
  const p2 = spec.p2 === "random" ? pick(spec.seed, 2, p1) : spec.p2;
  const seats: PlayerId[] =
    spec.rules === "both"
      ? ["p1", "p2"]
      : spec.rules && spec.rules !== "none"
        ? [spec.rules]
        : [];
  const state = createGame({
    gameId: `sys1-rl-${spec.id}-${spec.seed}`,
    p1: resolveTrainingDeck(p1),
    p2: resolveTrainingDeck(p2),
    seed: spec.seed,
    startingPlayer: spec.startingPlayer ?? "random",
    timeLimit: TRAINING_TIME_LIMIT,
  });
  const game: Game = {
    state,
    starting: state.activePlayer,
    actions: 0,
    rules: Object.fromEntries(
      seats.map((seat) => [seat, rulesAgentFor(seat === "p1" ? p1 : p2)]),
    ),
    pending: [],
    ...(spec.record ? { log: [] } : {}),
    spec: { ...spec, p1, p2, timeLimit: TRAINING_TIME_LIMIT },
    taken: [],
  };
  games.set(spec.id, game);
  return { ...(await advance(spec.id, game)), p1, p2 };
}

async function guarded(
  id: number,
  run: () => Promise<Record<string, unknown>>,
  requested?: ResetSpec,
): Promise<Record<string, unknown>> {
  try {
    return await run();
  } catch (error) {
    const game = games.get(id);
    games.delete(id);
    return {
      id,
      done: true,
      winner: null,
      truncated: true,
      failed: {
        error: error instanceof Error ? error.message : String(error),
        ...(game
          ? { spec: game.spec, taken: game.taken }
          : { spec: requested, taken: [] }),
      },
    };
  }
}

async function step(id: number, action: number) {
  const game = games.get(id);
  if (!game) throw new Error(`Unknown game ${id}`);
  const chosen = game.pending[action];
  if (!chosen) throw new Error(`game ${id}: no pending action ${action}`);
  act(game, chosen, game.pending);
  return advance(id, game);
}

async function dispatch(request: Record<string, unknown>): Promise<unknown> {
  switch (request.cmd) {
    case "reset": {
      const results = [];
      for (const spec of request.games as ResetSpec[])
        results.push(await guarded(spec.id, () => reset(spec), spec));
      return { results };
    }
    case "step": {
      const results = [];
      for (const entry of request.actions as {
        id: number;
        action: number;
        next?: ResetSpec;
      }[]) {
        const result = await guarded(entry.id, () =>
          step(entry.id, entry.action),
        );
        const next = entry.next;
        results.push(
          result.done && next
            ? {
                ...result,
                next: await guarded(next.id, () => reset(next), next),
              }
            : result,
        );
      }
      return { results };
    }
    default:
      throw new Error(`Unknown cmd ${String(request.cmd)}`);
  }
}

// Requests must stay serialized in arrival order: the client pairs replies by position.
let queue: Promise<void> = Promise.resolve();
createInterface({ input: process.stdin, crlfDelay: Infinity }).on(
  "line",
  (line) => {
    if (!line.trim()) return;
    queue = queue.then(async () => {
      try {
        const request = JSON.parse(line) as Record<string, unknown>;
        const result = await dispatch(request);
        process.stdout.write(`${JSON.stringify(result)}\n`);
      } catch (error) {
        process.stdout.write(
          `${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`,
        );
      }
    });
  },
);
