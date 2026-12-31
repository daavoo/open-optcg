import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import {
  applyAction,
  getLegalActions,
  observe,
  type GameState,
} from "@one-piece-sim/engine-core";
import { compactDecision } from "../../packages/agents/src/scorer/compact.js";
import { prunedActions } from "../../packages/agents/src/scorer/dominance.js";

function loadCardRows(path: string): Map<string, number> {
  const numbers = Object.keys(
    JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>,
  ).sort();
  return new Map(numbers.map((n, i) => [n, i]));
}

const cardsPath = process.env.SYS1_CARDS ?? "ml/data/cards.json";
const cardRows = loadCardRows(cardsPath);

let current: GameState | null = null;
let focusSeat: "p1" | "p2" = "p1";
let seenOwnTurn = 0;

function emitState(): void {
  if (!current) throw new Error("no state loaded");
  if (current.activePlayer === focusSeat && current.turn > seenOwnTurn) {
    seenOwnTurn = current.turn;
  }
  const done =
    current.phase === "finished" ||
    (current.turn > seenOwnTurn && current.activePlayer !== focusSeat);
  if (done) {
    process.stdout.write(
      `${JSON.stringify({
        done: true,
        winner: current.winner,
        turn: current.turn,
        phase: current.phase,
        p1Life: current.players.p1.life.length,
        p2Life: current.players.p2.life.length,
        p1Hand: current.players.p1.hand.length,
        p2Hand: current.players.p2.hand.length,
      })}\n`,
    );
    return;
  }
  const seat = current.activePlayer;
  const obs = observe(current, seat);
  const pruned = prunedActions(obs);
  const offered = obs.legalActions.filter((_, idx) => !pruned.has(idx));
  const compact = compactDecision(obs, offered, cardRows);
  process.stdout.write(
    `${JSON.stringify({
      done: false,
      seat,
      turn: current.turn,
      revision: current.revision,
      offered: offered.map((a) => a.actionId),
      compact,
    })}\n`,
  );
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const msg = JSON.parse(line) as
    | { cmd: "load"; path: string }
    | { cmd: "step"; actionId: string };
  if (msg.cmd === "load") {
    const raw = JSON.parse(readFileSync(msg.path, "utf8")) as {
      seat?: "p1" | "p2";
      state: GameState;
    };
    current = structuredClone(raw.state);
    focusSeat = raw.seat ?? "p1";
    seenOwnTurn = current.turn;
    emitState();
  } else {
    if (!current) throw new Error("no state loaded");
    const pid = current.activePlayer;
    const legal = getLegalActions(current, pid);
    const chosen = legal.find((a) => a.actionId === msg.actionId);
    if (!chosen) throw new Error(`illegal actionId ${msg.actionId}`);
    current = applyAction(current, {
      ...chosen,
      playerId: pid,
      revision: current.revision,
    }).state;
    emitState();
  }
});
