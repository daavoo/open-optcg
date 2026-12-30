import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  applyAction,
  createGame,
  getLegalActions,
  observe,
} from "../packages/engine-core/src/index.js";
import type { GameAction } from "../packages/engine-core/src/model.js";
import {
  deckManifests,
  resolveDeck,
  SELECTABLE_DECK_IDS,
} from "../packages/decks/src/index.js";
import { CompactScorerAgent } from "../packages/agents/src/scorer/compact-agent.js";
import {
  loadCompact,
  type CompactPack,
} from "../packages/agents/src/scorer/pack.js";
import { RegistryRulesAgent } from "../packages/agents/src/rules/local.js";
import type { LegalAction } from "../packages/protocol/src/index.js";

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
      return {
        ...base,
        type: "counter",
        cardInstanceId: legal.cardInstanceId,
      };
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

function firstJsonDiff(a: unknown, b: unknown, p = "$"): string | null {
  if (a === b) return null;
  if (typeof a !== typeof b || a === null || b === null) {
    return `${p}: TS=${JSON.stringify(a)} vs RUST=${JSON.stringify(b)}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return `${p}.length: TS=${a.length} vs RUST=${b.length}\n  TS=${JSON.stringify(a).slice(0, 200)}\n  RUST=${JSON.stringify(b).slice(0, 200)}`;
    }
    for (let i = 0; i < a.length; i += 1) {
      const d = firstJsonDiff(a[i], b[i], `${p}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (typeof a === "object" && typeof b === "object") {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort();
    for (const k of keys) {
      if (!(k in ao))
        return `${p}.${k}: missing in TS, RUST=${JSON.stringify(bo[k])}`;
      if (!(k in bo))
        return `${p}.${k}: TS=${JSON.stringify(ao[k])}, missing in RUST`;
      const d = firstJsonDiff(ao[k], bo[k], `${p}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${p}: TS=${JSON.stringify(a)} vs RUST=${JSON.stringify(b)}`;
}

interface RustResp {
  ok: boolean;
  error?: string;
  stateHash?: string;
  legalActionIds?: string[];
  revision?: number;
  turn?: number;
  phase?: string;
  activePlayer?: string;
  winner?: string | null;
  resultReason?: string | null;
  eventsCount?: number;
  position?: Record<string, unknown>;
  games?: number;
  actions?: number;
  elapsedUs?: number;
  applyOnlyUs?: number;
  fastEventsUs?: number;
  mtUs?: number;
  mtThreads?: number;
  mismatched?: number;
}

class RustClient {
  #proc;
  #rl;
  #queue: ((val: RustResp) => void)[] = [];

  constructor(binPath: string, bundlePath: string) {
    this.#proc = spawn(binPath, [bundlePath], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.#rl = readline.createInterface({ input: this.#proc.stdout });
    this.#rl.on("line", (line) => {
      const resolve = this.#queue.shift();
      if (resolve) resolve(JSON.parse(line) as RustResp);
    });
  }

  send(cmd: Record<string, unknown>): Promise<RustResp> {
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

async function runFixtureCheck(
  rust: RustClient,
  fixturePath: string,
): Promise<void> {
  const fix = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
    seed: string;
    decks: { p1: string; p2: string };
    actions: string[];
  };
  const p1 = resolveDeck(fix.decks.p1);
  const p2 = resolveDeck(fix.decks.p2);
  let state = createGame({ gameId: "parity-v1", p1, p2, seed: fix.seed });
  const initResp = await rust.send({
    cmd: "create",
    gameId: "parity-v1",
    seed: fix.seed,
    p1: { leader: p1.leader, cards: p1.cards, seedKey: p1.seedKey },
    p2: { leader: p2.leader, cards: p2.cards, seedKey: p2.seedKey },
  });
  const verify = async (r: RustResp, label: string) => {
    const obs = observe(state, state.activePlayer);
    const tsLegalIds = getLegalActions(state, state.activePlayer).map(
      (a) => a.actionId,
    );
    if (!r.ok) {
      throw new Error(`Rust error at ${label}: ${r.error}`);
    }
    const legalMatch =
      JSON.stringify(r.legalActionIds) === JSON.stringify(tsLegalIds);
    const hashMatch = r.stateHash === obs.stateHash;
    if (!hashMatch || !legalMatch) {
      const dump = await rust.send({ cmd: "dump_position" });
      const tsPos = { ...state } as Record<string, unknown>;
      delete tsPos.events;
      console.error(`MISMATCH in fixture ${fixturePath} at ${label}`);
      console.error(
        `  hashMatch=${hashMatch} TS=${obs.stateHash} RUST=${r.stateHash}`,
      );
      if (!legalMatch) {
        console.error(`  TS legal (${tsLegalIds.length}):`, tsLegalIds);
        console.error(
          `  RUST legal (${r.legalActionIds?.length}):`,
          r.legalActionIds,
        );
      }
      if (dump.position) {
        const diff = firstJsonDiff(
          JSON.parse(JSON.stringify(tsPos)),
          dump.position,
        );
        console.error(`  First state diff: ${diff}`);
      }
      process.exit(1);
    }
  };
  await verify(initResp, "r0");
  for (let i = 0; i < fix.actions.length; i += 1) {
    const aid = fix.actions[i]!;
    const legal = getLegalActions(state, state.activePlayer);
    const chosen = legal.find((a) => a.actionId === aid);
    if (!chosen)
      throw new Error(`TS missing fixture action ${aid} at index ${i}`);
    state = applyAction(state, toGameAction(chosen, state.revision)).state;
    const r = await rust.send({ cmd: "act", actionId: aid });
    await verify(r, `step ${i} (${aid}) -> r${state.revision}`);
  }
  console.log(
    `FIXTURE OK: ${path.basename(fixturePath)} (${fix.actions.length} actions, winner=${state.winner}, reason=${state.resultReason}, finalHash=${observe(state, state.activePlayer).stateHash})`,
  );
}

async function main(): Promise<void> {
  const modelPath = parseArg(
    "--model",
    path.resolve(process.cwd(), "../../packages/web/src/scorer-model.json"),
  );
  const binPath = parseArg(
    "--bin",
    path.resolve(process.cwd(), "rust/target/release/open_optcg_diff"),
  );
  const bundlePath = parseArg(
    "--bundle",
    path.resolve(process.cwd(), "dist/mechanics-bundle.json"),
  );
  const policy = parseArg("--policy", "model");
  if (policy !== "model" && policy !== "rules" && policy !== "random") {
    throw new Error(
      `Invalid --policy ${policy}; expected model, rules, or random`,
    );
  }
  const gameCount = Number(parseArg("--games", "32"));
  const startIdx = Number(parseArg("--start", "0"));
  const endIdx = Math.min(
    gameCount,
    startIdx + Number(parseArg("--count", String(gameCount - startIdx))),
  );
  const cacheDir = parseArg("--cache", "");
  const replayOnly = process.argv.includes("--replay-only");
  const continueOnMismatch = process.argv.includes("--continue");
  const skipFixture = process.argv.includes("--no-fixture");
  const poolAll = process.argv.includes("--pool-all");
  const skipBench = process.argv.includes("--no-bench");
  const fixtureOnly = process.argv.includes("--fixture-only");

  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });

  const rust = new RustClient(binPath, bundlePath);
  try {
    if (!skipFixture) {
      await runFixtureCheck(rust, "fixtures/replay/browser-parity-v1.json");
    }
    if (fixtureOnly) return;

    let baseAgent: CompactScorerAgent | null = null;
    if (!replayOnly && policy === "model") {
      console.log(`Loading learned model from ${modelPath} ...`);
      const pack = JSON.parse(
        fs.readFileSync(modelPath, "utf8"),
      ) as CompactPack;
      const model = loadCompact(pack);
      console.log(
        `Loaded compact model v${pack.compactVersion} (d=${pack.config.d}, layers=${pack.config.layers})`,
      );
      baseAgent = new CompactScorerAgent(model);
    }

    const deckPool = poolAll
      ? SELECTABLE_DECK_IDS
      : SELECTABLE_DECK_IDS.slice(0, Math.min(20, SELECTABLE_DECK_IDS.length));
    const matchups: [string, string][] = [];
    for (let i = 0; i < gameCount; i += 1) {
      const p1Id = deckPool[i % deckPool.length]!;
      const p2Id = deckPool[(i * 7 + 1) % deckPool.length]!;
      matchups.push([
        p1Id,
        p2Id === p1Id ? deckPool[(i + 2) % deckPool.length]! : p2Id,
      ]);
    }

    const recorded: {
      create: Record<string, unknown>;
      actions: string[];
      expectedFinalHash: string;
    }[] = [];
    let totalDecisions = 0;
    let mismatches = 0;

    for (let g = startIdx; g < endIdx; g += 1) {
      const [p1Id, p2Id] = matchups[g]!;
      const cacheFile = cacheDir
        ? path.join(cacheDir, `game-${String(g + 1).padStart(3, "0")}.json`)
        : "";
      const cached =
        cacheFile && fs.existsSync(cacheFile)
          ? (JSON.parse(fs.readFileSync(cacheFile, "utf8")) as {
              create: {
                gameId: string;
                seed: string;
                p1: { leader: string; cards: string[]; seedKey: string };
                p2: { leader: string; cards: string[]; seedKey: string };
              };
              actions: string[];
              expectedFinalHash: string;
            })
          : null;

      if (replayOnly && !cached) {
        continue;
      }

      const p1Manifest = deckManifests[p1Id]!;
      const p2Manifest = deckManifests[p2Id]!;
      const p1 = cached ? cached.create.p1 : resolveDeck(p1Id);
      const p2 = cached ? cached.create.p2 : resolveDeck(p2Id);
      const seed = cached ? cached.create.seed : `diff-${policy}-${g + 1}`;
      const createPayload = cached
        ? cached.create
        : {
            gameId: seed,
            seed,
            p1: { leader: p1.leader, cards: p1.cards, seedKey: p1.seedKey },
            p2: { leader: p2.leader, cards: p2.cards, seedKey: p2.seedKey },
          };
      const agents =
        cached || policy === "random"
          ? null
          : policy === "rules"
            ? {
                p1: new RegistryRulesAgent(p1.leader),
                p2: new RegistryRulesAgent(p2.leader),
              }
            : {
                p1: baseAgent!.withDeck(p1Manifest.cards),
                p2: baseAgent!.withDeck(p2Manifest.cards),
              };
      const rng = makeRng((g + 1) * 2654435761);

      let state = createGame({ gameId: seed, p1, p2, seed });
      let r = await rust.send({ cmd: "create", ...createPayload });
      const actions: string[] = [];
      let gameFailed = false;

      const verify = async (label: string): Promise<boolean> => {
        const obs = observe(state, state.activePlayer);
        const tsLegalIds = getLegalActions(state, state.activePlayer).map(
          (a) => a.actionId,
        );
        const legalMatch =
          JSON.stringify(r.legalActionIds) === JSON.stringify(tsLegalIds);
        const hashMatch = r.stateHash === obs.stateHash;
        const winMatch =
          r.winner === state.winner && r.resultReason === state.resultReason;
        if (!r.ok || !hashMatch || !legalMatch || !winMatch) {
          const dump = await rust.send({ cmd: "dump_position" });
          const tsPos = { ...state } as Record<string, unknown>;
          delete tsPos.events;
          console.error(
            `MISMATCH in game ${g + 1} (${p1Id} vs ${p2Id}) at ${label}`,
          );
          if (!r.ok) console.error(`  Rust error: ${r.error}`);
          console.error(
            `  hashMatch=${hashMatch} TS=${obs.stateHash} RUST=${r.stateHash}`,
          );
          console.error(
            `  winMatch=${winMatch} TS=${state.winner}/${state.resultReason} RUST=${r.winner}/${r.resultReason}`,
          );
          if (!legalMatch) {
            console.error(
              `  TS legal (${tsLegalIds.length}):`,
              tsLegalIds.slice(0, 30),
            );
            console.error(
              `  RUST legal (${r.legalActionIds?.length}):`,
              r.legalActionIds?.slice(0, 30),
            );
          }
          if (dump.position) {
            const diff = firstJsonDiff(
              JSON.parse(JSON.stringify(tsPos)),
              dump.position,
            );
            console.error(`  First state diff: ${diff}`);
          }
          console.error(`  Last 8 actions:`, actions.slice(-8));
          mismatches += 1;
          gameFailed = true;
          if (!continueOnMismatch) process.exit(1);
          return false;
        }
        return true;
      };

      gameFailed = !(await verify("r0"));
      if (!gameFailed && cached) {
        for (
          let step = 0;
          step < cached.actions.length && state.phase !== "finished";
          step += 1
        ) {
          const aid = cached.actions[step]!;
          const legal = getLegalActions(state, state.activePlayer);
          const chosen = legal.find((a) => a.actionId === aid);
          if (!chosen) {
            throw new Error(
              `Cached action ${aid} missing in TS game ${g + 1} step ${step}`,
            );
          }
          actions.push(aid);
          state = applyAction(
            state,
            toGameAction(chosen, state.revision),
          ).state;
          totalDecisions += 1;
          r = await rust.send({ cmd: "act", actionId: aid });
          if (!(await verify(`r${state.revision} after ${aid}`))) {
            gameFailed = true;
            break;
          }
        }
      } else if (!gameFailed) {
        for (
          let step = 0;
          step < 1500 && state.phase !== "finished";
          step += 1
        ) {
          let chosen: LegalAction;
          if (policy === "random") {
            const legal = getLegalActions(state, state.activePlayer);
            chosen = legal[Math.floor(rng() * legal.length)]!;
          } else {
            const obs = observe(state, state.activePlayer);
            chosen = await agents![state.activePlayer].chooseAction(obs);
          }
          actions.push(chosen.actionId);
          state = applyAction(
            state,
            toGameAction(chosen, state.revision),
          ).state;
          totalDecisions += 1;
          r = await rust.send({ cmd: "act", actionId: chosen.actionId });
          if (!(await verify(`r${state.revision} after ${chosen.actionId}`))) {
            gameFailed = true;
            break;
          }
        }
      }

      const finalHash = observe(state, state.activePlayer).stateHash;
      const rec = {
        create: createPayload,
        actions,
        expectedFinalHash: finalHash,
      };
      if (cacheFile && !cached && state.phase === "finished") {
        fs.writeFileSync(cacheFile, JSON.stringify(rec));
      }
      if (!gameFailed) {
        recorded.push(rec);
        console.log(
          `GAME ${String(g + 1).padStart(2)}/${gameCount} OK: ${p1.leader} vs ${p2.leader} | ${actions.length} steps | turn ${state.turn} | winner=${state.winner} (${state.resultReason})`,
        );
      }
    }

    if (mismatches > 0) {
      console.error(
        `\nFAILED: ${mismatches} mismatched game(s), ${recorded.length} passed (${totalDecisions} decisions).`,
      );
      process.exit(1);
    }

    console.log(
      `\nALL ${recorded.length} ${policy.toUpperCase()} GAMES PASSED (${totalDecisions} decisions, 0 mismatches)!`,
    );

    if (skipBench || recorded.length === 0) return;

    const benchResp = await rust.send({ cmd: "bench_replay", games: recorded });
    if (!benchResp.ok || (benchResp.mismatched ?? 0) > 0) {
      throw new Error(`Rust bench_replay failed: ${JSON.stringify(benchResp)}`);
    }
    const rustSec = (benchResp.elapsedUs ?? 0) / 1e6;
    const rustApplySec = (benchResp.applyOnlyUs ?? 0) / 1e6;
    const rustStepsPerSec = (benchResp.actions ?? 0) / rustSec;
    const rustApplyStepsPerSec = (benchResp.actions ?? 0) / rustApplySec;

    const tsStart = performance.now();
    let tsBenchActions = 0;
    for (const rec of recorded) {
      const c = rec.create as {
        gameId: string;
        seed: string;
        p1: { leader: string; cards: string[]; seedKey: string };
        p2: { leader: string; cards: string[]; seedKey: string };
      };
      let s = createGame({
        gameId: c.gameId,
        seed: c.seed,
        p1: c.p1,
        p2: c.p2,
      });
      for (const aid of rec.actions) {
        const legal = getLegalActions(s, s.activePlayer);
        const chosen = legal.find((a) => a.actionId === aid)!;
        s = applyAction(s, toGameAction(chosen, s.revision)).state;
        tsBenchActions += 1;
      }
    }
    const tsSec = (performance.now() - tsStart) / 1000;
    const tsStepsPerSec = tsBenchActions / tsSec;

    const binLabel = binPath.includes("/release/")
      ? "release"
      : binPath.includes("/debug/")
        ? "debug"
        : path.basename(binPath);
    console.log(
      `\nTHROUGHPUT BENCHMARK (${recorded.length} games, ${tsBenchActions} actions):`,
    );
    console.log(
      `  Rust (${binLabel}, legal+apply): ${(rustSec * 1000).toFixed(1)} ms | ${rustStepsPerSec.toFixed(0)} steps/sec`,
    );
    console.log(
      `  Rust (${binLabel}, apply only):  ${(rustApplySec * 1000).toFixed(1)} ms | ${rustApplyStepsPerSec.toFixed(0)} steps/sec`,
    );
    if (benchResp.fastEventsUs) {
      const fastSec = benchResp.fastEventsUs / 1e6;
      console.log(
        `  Rust (${binLabel}, fast_events): ${(fastSec * 1000).toFixed(1)} ms | ${((benchResp.actions ?? 0) / fastSec).toFixed(0)} steps/sec`,
      );
    }
    if (benchResp.mtUs) {
      const mtSec = benchResp.mtUs / 1e6;
      console.log(
        `  Rust (${binLabel}, ${benchResp.mtThreads ?? "?"}t fast):    ${(mtSec * 1000).toFixed(1)} ms | ${((benchResp.actions ?? 0) / mtSec).toFixed(0)} steps/sec`,
      );
    }
    console.log(
      `  TypeScript (legal+apply):        ${(tsSec * 1000).toFixed(1)} ms | ${tsStepsPerSec.toFixed(0)} steps/sec`,
    );
    console.log(
      `  Speedup (legal+apply):           ${(rustStepsPerSec / tsStepsPerSec).toFixed(1)}x`,
    );
  } finally {
    rust.close();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
