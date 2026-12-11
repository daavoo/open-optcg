/**
 * The learned model at OPlayTCG's table: `pnpm oplaytcg:play`.
 *
 *   pnpm oplaytcg:login [--har file]    sign in once; the profile keeps it
 *   pnpm oplaytcg:play [options]        play OPlayTCG's AI, or assist a person
 *
 *   --levels normal,hard,expert   the AI's difficulties to play (default all)
 *   --games N                     games per level (default 2)
 *   --decks id,id|adapters        our lists: catalog deck ids, or every deck
 *                                 the model release has an adapter for (default)
 *   --cpu-decks id,id|all         OPlayTCG's AI decks (default all)
 *   --mirror                      play each AI deck's own list against it, so
 *                                 the result is the pilots' and not the decks'
 *   --assist                      a person plays; the model's pick is shown
 *   --out dir                     where games are written (analysis/oplaytcg)
 *   --model path [--adapters dir] a pinned pack instead of the newest release
 *   --offline                     the cached release, no network
 *   --profile dir                 the browser profile (one per OPlayTCG account)
 *
 * Every game is written to `<out>/<run>/<n>-<level>-<match>.jsonl` (its frames
 * and decisions) and summarised in `<out>/<run>/results.jsonl`; the run ends
 * with a table of wins per level.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deckManifests } from "@one-piece-sim/decks";
import { adapterFor } from "@one-piece-sim/agents/scorer";
import { Decider } from "../table-bridge/decide.js";
import { resolveModel } from "../table-bridge/model-source.js";
import { appSupportDir, modelCacheDir } from "../table-bridge/paths.js";
import { unknownCards } from "../table-bridge/position.js";
import {
  cpuDeckList,
  cpuDecks,
  ensureDeck,
  importHarSession,
  matchUrl,
  openBrowser,
  ORIGIN,
  signedIn,
  visit,
  type OplayBrowser,
} from "./page.js";
import { OplaySession, type MatchResult } from "./session.js";

const args = process.argv.slice(2);
const command = args[0] === "login" ? "login" : "play";
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const has = (name: string): boolean => args.includes(`--${name}`);

const profileDir = flag("profile") ?? join(appSupportDir(), "oplaytcg-profile");
const assist = has("assist");
const log = (line: string): void => {
  console.log(line);
};

/** No state for this long while a game is on is a game that stopped moving. */
const STALL_MS = 120_000;

if (command === "login") {
  const browser = await openBrowser({
    profileDir,
    headless: false,
    fast: false,
  });
  const har = flag("har");
  if (har) await importHarSession(browser.context, har);
  await browser.page.goto(`${ORIGIN}/play`);
  log("Sign in to OPlayTCG in the window; it closes once you are signed in.");
  while (!(await signedIn(browser.page).catch(() => false))) {
    await browser.page.waitForTimeout(3000);
  }
  log(`signed in; the profile is ${profileDir}`);
  await browser.close();
  process.exit(0);
}

const model = await resolveModel({
  ...(flag("model") ? { modelPath: flag("model")! } : {}),
  ...(flag("adapters") ? { adapterDir: flag("adapters")! } : {}),
  cacheDir: modelCacheDir(),
  offline: has("offline"),
  fallbackPath: join(process.cwd(), "packages/web/src/scorer-model.json"),
  log: (line) => {
    log(`model: ${line}`);
  },
});
const decider = new Decider(model);
/** Each card's [Activate: Main] index, found once for the whole run. */
const activateIndex = new Map<string, number>();
log(
  `model ${decider.source} (${decider.release}), ${model.adapters.length} deck adapters`,
);

interface OurDeck {
  id: string;
  leader: string;
  cards: Record<string, number>;
}

function ourDecks(): OurDeck[] {
  const wanted = flag("decks") ?? "adapters";
  if (wanted === "adapters") {
    return model.adapters.map((adapter) => adapter.deck);
  }
  return wanted.split(",").map((id) => {
    const manifest = deckManifests[id];
    if (!manifest) throw new Error(`no catalog deck ${id}`);
    return { id, leader: manifest.leader, cards: manifest.cards };
  });
}

const browser = await openBrowser({
  profileDir,
  // Always a window: Cloudflare, in front of the site, refuses a headless one.
  headless: false,
  fast: !assist,
});
if (!(await signedIn(browser.page))) {
  log("not signed in: run `pnpm oplaytcg:login` first");
  await browser.close();
  process.exit(1);
}

if (assist) {
  await runAssist(browser);
} else {
  await runGames(browser);
}
await browser.close();

async function runGames(browser: OplayBrowser): Promise<void> {
  const levels = (flag("levels") ?? "normal,hard,expert").split(",");
  const games = Number(flag("games") ?? "2");
  const available = await cpuDecks(browser.page);
  const wantedCpu = flag("cpu-decks") ?? "all";
  const cpu =
    wantedCpu === "all"
      ? available
      : available.filter((deck) => wantedCpu.split(",").includes(deck.id));
  const mirror = has("mirror");
  const ours = (mirror ? await mirrorDecks(browser, cpu) : ourDecks()).filter(
    (deck) => {
      const missing = unknownCards([deck.leader, ...Object.keys(deck.cards)]);
      if (missing.length > 0) log(`skipping ${deck.id}: ${missing.join(", ")}`);
      return missing.length === 0;
    },
  );
  if (ours.length === 0 || cpu.length === 0) {
    throw new Error("no deck pairing to play");
  }
  const run = new Date().toISOString().replace(/[:.]/g, "-");
  const out = join(flag("out") ?? "analysis/oplaytcg", run);
  mkdirSync(out, { recursive: true });
  log(`${levels.length} levels x ${games} games, written to ${out}`);
  /** CPU decks with cards the engine lacks, found by playing them once. */
  const unsupported = new Set<string>();
  const results: (MatchResult & { level: string; ours: string })[] = [];
  let index = 0;
  for (const [levelIndex, level] of levels.entries()) {
    for (let game = 0; game < games; game++) {
      const playable = cpu.filter((deck) => !unsupported.has(deck.id));
      if (playable.length === 0)
        throw new Error("every CPU deck has cards the engine lacks");
      // A mirror plays the same decks at every level, so levels compare.
      const mine = mirror
        ? ours[game % ours.length]!
        : ours[(game + index) % ours.length]!;
      // Outside a mirror, the AI plays a different Leader: a same-Leader
      // pairing is a mirror in all but the list, and `--mirror` measures that.
      const others = playable.filter((deck) => deck.leader !== mine.leader);
      const pool = others.length > 0 ? others : playable;
      const theirs = mirror
        ? playable.find((deck) => deck.id === mine.id)!
        : pool[(game + levelIndex) % pool.length]!;
      index++;
      const deckId = await ensureDeck(
        browser.page,
        profileDir,
        `oo ${mine.leader}`,
        deckLines(mine),
      );
      log(
        `game ${index}: ${level}, our ${mine.id} vs their ${theirs.name} (${theirs.id})`,
      );
      const file = join(
        out,
        `${String(index).padStart(3, "0")}-${level}.jsonl`,
      );
      let result = await playOne(
        browser,
        file,
        matchUrl({ deckId, cpuDeck: theirs.id, level }),
      );
      // A match left stuck stays open on the server until it times out, and
      // the next one is refused until then.
      for (
        let wait = 0;
        wait < 10 && result.reason.startsWith("rejected:");
        wait++
      ) {
        log(`  ${result.reason}; trying again in a minute`);
        await browser.page.waitForTimeout(60_000);
        result = await playOne(
          browser,
          file,
          matchUrl({ deckId, cpuDeck: theirs.id, level }),
        );
      }
      if (result.unknown) {
        unsupported.add(theirs.id);
        log(
          `  their ${theirs.id} has cards the engine lacks (${result.unknown.join(", ")}); not counted, skipped from now on`,
        );
        game--;
        continue;
      }
      const row = { ...result, level, ours: mine.id, theirs: theirs.id };
      results.push(row);
      appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(row)}\n`);
      const outcome =
        result.winner === null
          ? `no result (${result.reason})`
          : result.winner === result.seat
            ? "won"
            : "lost";
      log(
        `  ${outcome} in ${result.turns} turns; ${result.decisions} decisions, ${result.fallbacks} fallbacks, ${result.rejects} refused`,
      );
    }
  }
  const summary = levels.map((level) => {
    const rows = results.filter((row) => row.level === level);
    const won = rows.filter((row) => row.winner === row.seat).length;
    const decided = rows.filter((row) => row.winner !== null).length;
    return { level, games: rows.length, decided, won };
  });
  writeFileSync(
    join(out, "summary.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  log("\nlevel     games  decided  won");
  for (const row of summary) {
    log(
      `${row.level.padEnd(9)} ${String(row.games).padStart(5)} ${String(row.decided).padStart(8)} ${String(row.won).padStart(4)}`,
    );
  }
}

/**
 * Each AI deck's own list as ours, for the decks whose every card the engine
 * knows; `id` is the AI deck's, which is what pairs a mirror.
 */
async function mirrorDecks(
  browser: OplayBrowser,
  cpu: readonly { id: string; name: string }[],
): Promise<OurDeck[]> {
  const fallback = ourDecks()[0];
  if (!fallback) throw new Error("no deck of ours to open the CPU setup with");
  const anyDeck = await ensureDeck(
    browser.page,
    profileDir,
    `oo ${fallback.leader}`,
    deckLines(fallback),
  );
  const decks: OurDeck[] = [];
  for (const entry of cpu) {
    const list = await cpuDeckList(browser.page, anyDeck, entry.id);
    const cards: Record<string, number> = {};
    for (const card of list.deck) cards[card] = (cards[card] ?? 0) + 1;
    const deck = { id: entry.id, leader: list.leader, cards };
    const missing = unknownCards([deck.leader, ...list.deck]);
    if (missing.length > 0) {
      log(
        `mirror ${entry.name} (${entry.id}): not playable, ${missing.join(", ")}`,
      );
      continue;
    }
    const adapter = adapterFor(model.adapters, deck);
    log(
      `mirror ${entry.name} (${entry.id}): ${adapter ? `adapter ${adapter.deck.id}` : "base model, no adapter for this Leader"}`,
    );
    decks.push(deck);
  }
  return decks;
}

function deckLines(deck: OurDeck): string[] {
  return [
    `1x${deck.leader}`,
    ...Object.entries(deck.cards).map(([card, copies]) => `${copies}x${card}`),
  ];
}

async function playOne(
  browser: OplayBrowser,
  file: string,
  url: string,
): Promise<MatchResult> {
  const session = new OplaySession({
    decider,
    mode: "auto",
    activateIndex,
    send: (frame) => browser.send(frame),
    unknownCards,
    onLog: (entry) => {
      appendFileSync(file, `${JSON.stringify(entry)}\n`);
    },
    log: (line) => {
      log(`  ${line}`);
    },
  });
  browser.listen((direction, data) => {
    if (direction === "out") session.sent(data);
    if (direction === "in") session.received(data);
  });
  await visit(browser.page, url);
  let lastSeq = -1;
  let lastMove = Date.now();
  let conceded = false;
  for (;;) {
    const result = await Promise.race([
      session.done,
      new Promise<undefined>((resolve) => setTimeout(resolve, 5000)),
    ]);
    if (result) return result;
    if (session.seq !== lastSeq) {
      lastSeq = session.seq;
      lastMove = Date.now();
      continue;
    }
    if (Date.now() - lastMove < STALL_MS) continue;
    if (!conceded) {
      conceded = true;
      lastMove = Date.now();
      await session.concede("the game stopped moving").catch(() => {});
      continue;
    }
    return {
      matchId: session.matchId,
      seat: 0,
      winner: null,
      reason: "stalled",
      turns: 0,
      decisions: 0,
      fallbacks: 0,
      rejects: 0,
    };
  }
}

/**
 * Assist mode: a person plays in the window, and every decision of theirs
 * gets the model's pick in a banner over the table. Nothing is sent.
 */
async function runAssist(browser: OplayBrowser): Promise<void> {
  const page = browser.page;
  const show = async (line: string): Promise<void> => {
    await page
      .evaluate((text) => {
        let banner = document.getElementById("open-optcg-assist");
        if (!banner) {
          banner = document.createElement("div");
          banner.id = "open-optcg-assist";
          banner.style.cssText =
            "position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483647;" +
            "background:#111827;color:#f9fafb;font:600 14px system-ui;padding:8px 14px;" +
            "border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3);pointer-events:none";
          document.body.appendChild(banner);
        }
        banner.textContent = `open-optcg: ${text}`;
      }, line)
      .catch(() => {});
  };
  let session: OplaySession | undefined;
  browser.listen((direction, data) => {
    if (direction === "open") {
      session = new OplaySession({
        decider,
        mode: "assist",
        send: () => {},
        unknownCards,
        onSuggestion: (line) => {
          void show(line);
        },
      });
      return;
    }
    if (direction === "out") session?.sent(data);
    if (direction === "in") session?.received(data);
  });
  await page.goto(`${ORIGIN}/play`);
  log("Assisting: start a game in the window; close it to stop.");
  await new Promise<void>((resolve) => {
    browser.context.on("close", () => {
      resolve();
    });
  });
}
