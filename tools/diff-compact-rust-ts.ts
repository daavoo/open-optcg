import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { cardRegistry } from "../packages/cards/src/index.js";
import {
  applyAction,
  createGame,
  getLegalActions,
  observe,
} from "../packages/engine-core/src/index.js";
import type { GameAction } from "../packages/engine-core/src/model.js";
import { compactDecision } from "../packages/agents/src/scorer/compact.js";
import { prunedActions } from "../packages/agents/src/scorer/dominance.js";
import { privilegedFeatures } from "../ml/bridge/privileged.js";
import type { LegalAction } from "../packages/protocol/src/index.js";

function toGameAction(legal: LegalAction, revision: number): GameAction {
  const base = { type: legal.type, actionId: legal.actionId, revision };
  switch (legal.type) {
    case "mulligan-decision":
      return { ...base, type: "mulligan-decision", decision: legal.decision };
    case "play-card":
      return {
        ...base,
        type: "play-card",
        cardInstanceId: legal.cardInstanceId,
      };
    case "resolve-effect":
      return { ...base, type: "resolve-effect", optionId: legal.optionId };
    case "attach-don":
      return {
        ...base,
        type: "attach-don",
        targetInstanceId: legal.targetInstanceId,
      };
    case "activate-main":
      return { ...base, type: "activate-main", optionId: legal.optionId };
    case "attack":
      return {
        ...base,
        type: "attack",
        attackerInstanceId: legal.attackerInstanceId,
        targetInstanceId: legal.targetInstanceId,
      };
    case "block":
      return {
        ...base,
        type: "block",
        blockerInstanceId: legal.blockerInstanceId,
      };
    case "counter":
      return { ...base, type: "counter", cardInstanceId: legal.cardInstanceId };
    case "activate-counter-event":
      return {
        ...base,
        type: "activate-counter-event",
        eventInstanceId: legal.eventInstanceId,
      };
    case "resolve-trigger":
      return { ...base, type: "resolve-trigger", optionId: legal.optionId };
    case "pass":
      return { ...base, type: "pass" };
  }
}

interface Resp {
  ok: boolean;
  error?: string;
  finished?: boolean;
  seat?: string;
  offeredIds?: string[];
  cardsCount?: number;
  cardWidth?: number;
  optionsCount?: number;
  optionWidth?: number;
  global?: number[];
  cards?: number[];
  options?: number[];
  privileged?: number[];
}

class Client {
  #proc;
  #rl;
  #queue: ((v: Resp) => void)[] = [];

  constructor(bin: string, bundle: string, assets: string) {
    this.#proc = spawn(bin, [bundle, assets], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.#rl = readline.createInterface({ input: this.#proc.stdout });
    this.#rl.on("line", (line) => {
      const resolve = this.#queue.shift();
      if (resolve) resolve(JSON.parse(line) as Resp);
    });
  }

  send(cmd: Record<string, unknown>): Promise<Resp> {
    return new Promise((resolve, reject) => {
      this.#queue.push(resolve);
      this.#proc.stdin.write(`${JSON.stringify(cmd)}\n`, (err) => {
        if (err) reject(err);
      });
    });
  }

  close(): void {
    this.#proc.stdin.end();
    this.#rl.close();
  }
}

function parseArg(flag: string, fallback: string): string {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1]! : fallback;
}

function countMap(cards: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of cards) out[c] = (out[c] ?? 0) + 1;
  return out;
}

function firstDiff(
  label: string,
  a: number[],
  b: number[],
  tol = 1e-5,
): string | null {
  if (a.length !== b.length)
    return `${label}.length: TS=${a.length} RUST=${b.length}`;
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs(a[i]! - b[i]!);
    if (!Number.isFinite(d) || d > tol) {
      return `${label}[${i}]: TS=${a[i]} RUST=${b[i]} (diff=${d})`;
    }
  }
  return null;
}

function cardDiff(
  tsCards: number[][],
  rustFlat: number[],
  cardW: number,
): string | null {
  const tsFlat = tsCards.flat();
  if (tsFlat.length !== rustFlat.length) {
    return `cards.length: TS=${tsCards.length}x${tsCards[0]?.length ?? cardW} RUST=${rustFlat.length / cardW}x${cardW}`;
  }
  for (let i = 0; i < tsFlat.length; i += 1) {
    const d = Math.abs(tsFlat[i]! - rustFlat[i]!);
    if (!Number.isFinite(d) || d > 1e-5) {
      const tok = Math.floor(i / cardW);
      const col = i % cardW;
      return `cards[tok=${tok}, col=${col} (row=${tsCards[tok]![0]}, zone=${tsCards[tok]![1]})]: TS=${tsFlat[i]} RUST=${rustFlat[i]}`;
    }
  }
  return null;
}

function optDiff(
  tsOpts: number[][],
  rustFlat: number[],
  optW: number,
  ids: string[],
): string | null {
  const tsFlat = tsOpts.flat();
  if (tsFlat.length !== rustFlat.length) {
    return `options.length: TS=${tsOpts.length}x${tsOpts[0]?.length ?? optW} RUST=${rustFlat.length / optW}x${optW}`;
  }
  for (let i = 0; i < tsFlat.length; i += 1) {
    const d = Math.abs(tsFlat[i]! - rustFlat[i]!);
    if (!Number.isFinite(d) || d > 1e-5) {
      const oi = Math.floor(i / optW);
      const col = i % optW;
      return `options[oi=${oi} (${ids[oi]}), col=${col} (n=${col - 5})]: TS=${tsFlat[i]} RUST=${rustFlat[i]}`;
    }
  }
  return null;
}

async function main(): Promise<void> {
  const bin = parseArg("--bin", "rust/target/release/open_optcg_compact_diff");
  const bundle = parseArg("--bundle", "dist/mechanics-bundle.json");
  const assets = parseArg("--assets", "dist/compact-assets.json");
  const cacheDir = parseArg("--cache", "");
  const fastEvents = process.argv.includes("--fast-events");
  const continueOnErr = process.argv.includes("--continue");

  if (!cacheDir) throw new Error("--cache <dir> required");

  const cardRows = new Map(
    [...cardRegistry.keys()].sort().map((cn, idx) => [cn, idx]),
  );
  const files = fs
    .readdirSync(cacheDir)
    .filter((f) => f.startsWith("game-") && f.endsWith(".json"))
    .sort();

  const client = new Client(bin, bundle, assets);
  let checkedDecisions = 0;
  let encodedDecisions = 0;
  let mismatches = 0;
  try {
    for (const file of files) {
      const rec = JSON.parse(
        fs.readFileSync(path.join(cacheDir, file), "utf8"),
      ) as {
        create: {
          gameId: string;
          seed: string;
          p1: { leader: string; cards: string[]; seedKey: string };
          p2: { leader: string; cards: string[]; seedKey: string };
        };
        actions: string[];
      };
      const ownDecks = {
        p1: countMap(rec.create.p1.cards),
        p2: countMap(rec.create.p2.cards),
      };
      let state = createGame(rec.create);
      await client.send({ cmd: "create", ...rec.create, fastEvents });
      let failed = false;

      for (
        let step = 0;
        step < rec.actions.length && state.phase !== "finished";
        step += 1
      ) {
        const seat = state.activePlayer;
        const obs = observe(state, seat);
        const pruned = prunedActions(obs);
        const offered = obs.legalActions.filter((_, i) => !pruned.has(i));
        const tsOfferedIds = offered.map((a) => a.actionId);

        const r = await client.send({ cmd: "inspect" });
        checkedDecisions += 1;
        if (!r.ok) {
          console.error(`${file} step ${step}: Rust error ${r.error}`);
          mismatches += 1;
          failed = true;
          break;
        }
        if (JSON.stringify(r.offeredIds) !== JSON.stringify(tsOfferedIds)) {
          console.error(
            `${file} step ${step} (r${state.revision}, ${seat}): offeredIds mismatch`,
          );
          console.error("  TS:  ", tsOfferedIds);
          console.error("  RUST:", r.offeredIds);
          mismatches += 1;
          failed = true;
          break;
        }
        if (offered.length > 1) {
          encodedDecisions += 1;
          const dec = compactDecision(obs, offered, cardRows, {
            ownDeck: ownDecks[seat],
          });
          const priv = privilegedFeatures(state, seat);
          const gd = firstDiff("global", dec.global, r.global ?? []);
          const cd = cardDiff(dec.cards, r.cards ?? [], r.cardWidth ?? 40);
          const od = optDiff(
            dec.options,
            r.options ?? [],
            r.optionWidth ?? 135,
            tsOfferedIds,
          );
          const pd = firstDiff("privileged", priv, r.privileged ?? []);
          const err = gd ?? cd ?? od ?? pd;
          if (err) {
            console.error(
              `${file} step ${step} (r${state.revision}, ${seat}, phase=${state.phase}): ${err}`,
            );
            console.error(
              "  last action:",
              step > 0 ? rec.actions[step - 1] : "<init>",
            );
            mismatches += 1;
            failed = true;
            break;
          }
        }

        const aid = rec.actions[step]!;
        const legal = getLegalActions(state, seat);
        const chosen = legal.find((a) => a.actionId === aid);
        if (!chosen)
          throw new Error(`${file} step ${step}: missing action ${aid}`);
        state = applyAction(state, toGameAction(chosen, state.revision)).state;
        const actR = await client.send({ cmd: "act", actionId: aid });
        if (!actR.ok) {
          console.error(`${file} act ${aid}: ${actR.error}`);
          mismatches += 1;
          failed = true;
          break;
        }
      }
      if (failed && !continueOnErr) process.exit(1);
      if (!failed) {
        console.log(`${file} OK (${rec.actions.length} steps)`);
      }
    }
    if (mismatches > 0) {
      console.error(
        `\nFAILED: ${mismatches} mismatched game(s) (${checkedDecisions} checked, ${encodedDecisions} encoded).`,
      );
      process.exit(1);
    }
    console.log(
      `\nALL ${files.length} GAMES MATCHED COMPACT V10 + DOMINANCE + PRIVILEGED (${checkedDecisions} decisions, ${encodedDecisions} encoded, fastEvents=${fastEvents}, 0 mismatches)!`,
    );
  } finally {
    client.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
