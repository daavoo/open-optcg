/**
 * The learned model at optcgwebsim.com's table: `pnpm optcgwebsim:play`.
 *
 *   pnpm optcgwebsim:login                  open the browser profile to sign in
 *   pnpm optcgwebsim:play [options]         play optcgwebsim's AI, or assist
 *
 *   --levels easy,medium,hard,pro,ultra     AI difficulties (default medium)
 *   --mirror                                play each deck against itself
 *   --decks id,id|file                      deck ids, catalog ids, or .txt path
 *   --ai-decks id,id|file                   opponent deck ids or .txt path
 *   --format postban|eb05|standard|op18     meta format (default postban)
 *   --games N                               games per matchup/level (default 2)
 *   --turn-order first|second|balance|policy
 *   --cooldown-ms ms                        pause between games (default 2000)
 *   --assist                                show suggestions while a person plays
 *   --model path [--adapters dir]           pinned pack instead of newest release
 *   --no-adapters                           score with base model alone
 *   --offline                               use cached release only
 *   --out dir                               output dir (analysis/optcgwebsim)
 *   --profile dir                           persistent Playwright profile dir
 *   --headless                              run browser headless (may hit CF)
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { turnOrderChoice } from "@one-piece-sim/agents/local";
import { deckManifests } from "@one-piece-sim/decks";
import { Decider } from "../table-bridge/decide.js";
import { resolveModel } from "../table-bridge/model-source.js";
import { appSupportDir, modelCacheDir } from "../table-bridge/paths.js";
import { unknownCards } from "../table-bridge/position.js";
import {
  fetchMetaDecks,
  openBrowser,
  ORIGIN,
  showSuggestion,
  startAiMatch,
  visit,
} from "./page.js";
import type { WebSimAiLevel, WebSimDeck } from "./protocol.js";
import { WebSimSession, type MatchResult } from "./session.js";
import { parseDeckText } from "./table.js";

const args = process.argv.slice(2);
const command = args[0] === "login" ? "login" : "play";

function flag(name: string): string | undefined {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return args.includes(`--${name}`);
}

function parseLevels(raw: string | undefined): WebSimAiLevel[] {
  const allowed = new Set<WebSimAiLevel>([
    "easy",
    "medium",
    "hard",
    "pro",
    "ultra",
  ]);
  const list = (raw ?? "medium")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const out: WebSimAiLevel[] = [];
  for (const item of list) {
    if (!allowed.has(item as WebSimAiLevel)) {
      throw new Error(`unknown AI level: ${item}`);
    }
    out.push(item as WebSimAiLevel);
  }
  return out;
}

function resolveDeckSpec(spec: string): WebSimDeck | undefined {
  if (existsSync(spec)) {
    return parseDeckText(readFileSync(spec, "utf8"));
  }
  const manifest = deckManifests[spec];
  if (manifest) {
    return {
      leader: manifest.leader,
      cards: Object.entries(manifest.cards).flatMap(([code, count]) =>
        Array<string>(count).fill(code),
      ),
    };
  }
  const byLeader = Object.values(deckManifests).find(
    (entry) => entry.leader.toUpperCase() === spec.toUpperCase(),
  );
  if (byLeader) {
    return {
      leader: byLeader.leader,
      cards: Object.entries(byLeader.cards).flatMap(([code, count]) =>
        Array<string>(count).fill(code),
      ),
    };
  }
  return undefined;
}

async function runLogin(profileDir: string, headless: boolean): Promise<void> {
  const browser = await openBrowser({ profileDir, headless });
  try {
    await visit(browser.page, `${ORIGIN}/play-ai`);
    console.log(
      `Browser open with profile ${profileDir}. Sign in to optcgwebsim.com, then press Enter to close.`,
    );
    await new Promise<void>((resolve) => {
      process.stdin.resume();
      process.stdin.once("data", () => {
        resolve();
      });
    });
  } finally {
    await browser.close();
  }
}

async function runPlay(): Promise<void> {
  const profileDir =
    flag("profile") ?? join(appSupportDir(), "optcgwebsim-profile");
  const outRoot = flag("out") ?? join("analysis", "optcgwebsim");
  const runName = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = join(outRoot, runName);
  const headless = hasFlag("headless");
  const assist = hasFlag("assist");
  const mirror = hasFlag("mirror");
  const format = flag("format") ?? "postban";
  const games = Math.max(1, Number(flag("games") ?? "2"));
  const cooldownMs = Math.max(0, Number(flag("cooldown-ms") ?? "2000"));
  const levels = parseLevels(flag("levels"));
  const turnOrder = flag("turn-order") ?? (mirror ? "balance" : "first");
  const playerName = flag("name") ?? "OpenOPTCG";

  const model = await resolveModel({
    cacheDir: modelCacheDir(),
    ...(flag("model") ? { model: flag("model")! } : {}),
    ...(flag("adapters") ? { adapters: flag("adapters")! } : {}),
    ...(hasFlag("no-adapters") ? { noAdapters: true } : {}),
    offline: hasFlag("offline"),
  });
  const decider = new Decider(model);
  console.log(`Loaded model ${model.release} (${model.pack.source})`);

  const browser = await openBrowser({ profileDir, headless });
  try {
    await visit(browser.page, `${ORIGIN}/play-ai`);

    if (assist) {
      const session = new WebSimSession({
        decider,
        send: (frame) => browser.send(frame),
        mode: "assist",
        onSuggestion: (line) => {
          console.log(`[suggest] ${line}`);
          void showSuggestion(browser.page, line);
        },
        unknownCards,
      });
      browser.listen((dir, data) => {
        if (dir === "in") session.received(data);
        else if (dir === "out") session.sent(data);
      });
      console.log(
        "Assist mode active. Start a game against the AI in the browser window.",
      );
      await session.done;
      return;
    }

    mkdirSync(runDir, { recursive: true });
    const metaDecks = await fetchMetaDecks(browser.page, format).catch(
      () => [],
    );

    const resolveList = (raw: string | undefined): WebSimDeck[] => {
      if (!raw) {
        return metaDecks
          .filter(
            (entry) =>
              unknownCards([entry.deck.leader, ...entry.deck.cards]).length ===
              0,
          )
          .slice(0, 1)
          .map((entry) => entry.deck);
      }
      const decks: WebSimDeck[] = [];
      for (const token of raw.split(",").map((s) => s.trim())) {
        if (!token) continue;
        const found =
          resolveDeckSpec(token) ??
          metaDecks.find(
            (entry) => entry.leader.toUpperCase() === token.toUpperCase(),
          )?.deck;
        if (!found) {
          throw new Error(`could not resolve deck "${token}"`);
        }
        decks.push(found);
      }
      return decks;
    };

    const ourDecks = resolveList(flag("decks"));
    if (ourDecks.length === 0) {
      throw new Error("no decks resolved; pass --decks <leader-or-file>");
    }
    const aiDecks = mirror ? ourDecks : resolveList(flag("ai-decks"));

    const results: (MatchResult & {
      level: WebSimAiLevel;
      ourLeader: string;
      aiLeader: string;
    })[] = [];
    let index = 0;

    for (const level of levels) {
      for (const deck of ourDecks) {
        const opponents = mirror ? [deck] : aiDecks;
        for (const aiDeck of opponents) {
          for (let g = 0; g < games; g++) {
            index++;
            const chooseGoFirst = () => {
              if (turnOrder === "first") return true;
              if (turnOrder === "second") return false;
              if (turnOrder === "policy") {
                return turnOrderChoice(deck.leader) === "first";
              }
              return g % 2 === 0;
            };
            const gameLogPath = join(
              runDir,
              `${index}-${level}-${deck.leader}.jsonl`,
            );
            const session = new WebSimSession({
              decider,
              send: (frame) => browser.send(frame),
              mode: "auto",
              decks: { 0: deck, 1: aiDeck },
              chooseGoFirst,
              autoStepGraceMs: 200,
              unknownCards,
              onSuggestion: (line) => {
                void showSuggestion(browser.page, line);
              },
              onLog: (entry) => {
                appendFileSync(gameLogPath, `${JSON.stringify(entry)}\n`);
              },
              log: (line) => {
                console.log(`[game ${index}] ${line}`);
              },
            });
            browser.listen((dir, data) => {
              if (dir === "in") session.received(data);
              else if (dir === "out") session.sent(data);
            });

            if (index > 1) {
              await visit(browser.page, `${ORIGIN}/play-ai`);
            }
            console.log(
              `[game ${index}] ${deck.leader} vs ${aiDeck.leader} (${level}, format=${format})`,
            );
            await startAiMatch(browser, {
              name: playerName,
              deck,
              aiDeck,
              level,
              format,
            });
            const result = await session.done;
            const row = {
              ...result,
              level,
              ourLeader: deck.leader,
              aiLeader: aiDeck.leader,
            };
            results.push(row);
            appendFileSync(
              join(runDir, "results.jsonl"),
              `${JSON.stringify(row)}\n`,
            );
            const summary = {
              release: model.release,
              format,
              total: results.length,
              wins: results.filter((r) => r.winner === r.seat).length,
              losses: results.filter(
                (r) => r.winner !== null && r.winner !== r.seat,
              ).length,
              aborted: results.filter((r) => r.winner === null).length,
              rejects: results.reduce((sum, r) => sum + r.rejects, 0),
              fallbacks: results.reduce((sum, r) => sum + r.fallbacks, 0),
            };
            writeFileSync(
              join(runDir, "summary.json"),
              `${JSON.stringify(summary, null, 2)}\n`,
            );
            console.log(
              `[game ${index}] done: winner=${result.winner} seat=${result.seat} turns=${result.turns} rejects=${result.rejects} fallbacks=${result.fallbacks} reason=${result.reason}`,
            );
            if (cooldownMs > 0) {
              await browser.page.waitForTimeout(cooldownMs);
            }
          }
        }
      }
    }
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  if (command === "login") {
    await runLogin(
      flag("profile") ?? join(appSupportDir(), "optcgwebsim-profile"),
      hasFlag("headless"),
    );
    return;
  }
  await runPlay();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
