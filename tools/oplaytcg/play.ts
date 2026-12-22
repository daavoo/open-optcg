/**
 * The learned model at OPlayTCG's table: `pnpm oplaytcg:play`.
 *
 *   pnpm oplaytcg:login [--har file]    sign in once; the profile keeps it
 *   pnpm oplaytcg:play [options]        play OPlayTCG's AI, or assist a person
 *
 *   --url <play-url>              read `deck`, `cpudeck` and `level` directly
 *                                 from an OPlayTCG `/play?cpu=1...` URL
 *   --levels normal,hard,expert   the AI's difficulties to play (default all,
 *                                 or `--level expert`)
 *   --matrix                      play `--games N` (default 2) in every
 *                                 `(ourDeck x cpuDeck x level)` cell
 *   --rounds R                    full rounds across every selected deck at every
 *                                 level (interleaved round -> deck -> level)
 *   --games N                     games per cell with `--matrix`, or per level
 *                                 when `--rounds` is omitted (default 2)
 *   --decks id,id|adapters|file   our lists: catalog or curated build ids,
 *                                 numeric OPlayTCG deck ids (`1075526`), a deck
 *                                 list `.txt` file, or `adapters` (default)
 *   --oplay-deck id               pinned OPlayTCG saved deck id (`?deck=1075526`)
 *   --cpu-decks id,id|all         OPlayTCG's AI decks (default all, or `--cpu-deck`)
 *   --mirror                      play each AI deck's own list against it, so
 *                                 the result is the pilots' and not the decks'
 *   --no-adapters                 score with the generalist base pack alone
 *                                 (for base vs specialist A/B benchmarks)
 *   --turn-order first|second|balance|policy
 *                                 how to answer won coin tosses (default `balance`
 *                                 in `--mirror` / `--matrix`, `first` otherwise).
 *                                 `policy` takes the Leader's measured seat
 *   --cooldown-ms ms              pause between sequential games (default 2000)
 *   --har file                    import session cookies if not yet signed in
 *   --assist                      a person plays; the model's pick is shown
 *   --out dir                     where games are written (analysis/oplaytcg)
 *   --model path [--adapters dir] a pinned pack instead of the newest release
 *   --offline                     the cached release, no network
 *   --profile dir                 the browser profile (one per OPlayTCG account)
 *
 * Every game is written to `<out>/<run>/<n>-<level>-<deck>.jsonl` (its ticket,
 * frames and decisions) and summarised incrementally in `<out>/<run>/results.jsonl`
 * and `<out>/<run>/summary.json`.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cards as cardDb } from "@one-piece-sim/cards";
import {
  CURATED_BUILDS,
  deckBuildId,
  deckManifests,
} from "@one-piece-sim/decks";
import { adapterFor } from "@one-piece-sim/agents/scorer";
import { turnOrderChoice } from "@one-piece-sim/agents/local";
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
  parseCpuPlayUrl,
  savedDeckList,
  signedIn,
  visit,
  type CpuDeck,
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

const parsedUrl = (() => {
  const raw = flag("url");
  return raw ? parseCpuPlayUrl(raw) : null;
})();

const cooldownMs = (() => {
  const raw = flag("cooldown-ms");
  if (raw === undefined) return 2000;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--cooldown-ms must be a non-negative number (got '${raw}')`);
  }
  return Math.floor(parsed);
})();

const loadedModel = await resolveModel({
  ...(flag("model") ? { modelPath: flag("model")! } : {}),
  ...(flag("adapters") ? { adapterDir: flag("adapters")! } : {}),
  cacheDir: modelCacheDir(),
  offline: has("offline"),
  fallbackPath: join(process.cwd(), "packages/web/src/scorer-model.json"),
  log: (line) => {
    log(`model: ${line}`);
  },
});
const noAdapters = has("no-adapters");
const model = noAdapters
  ? { ...loadedModel, adapters: [] }
  : loadedModel;
const decider = new Decider(model);
const activateIndex = new Map<string, number>();
log(
  `model ${decider.source} (${decider.release}), ${model.adapters.length} active deck adapters${noAdapters ? ` (--no-adapters; ${loadedModel.adapters.length} available for deck list selection)` : ""}`,
);

interface OurDeck {
  id: string;
  name?: string;
  leader: string;
  cards: Record<string, number>;
  adapted?: boolean;
  /** Already-saved numeric OPlayTCG deck id (`?deck=1075526`), skipping deck-builder import. */
  oplayDeckId?: string;
}

const curatedById = new Map(
  CURATED_BUILDS.map((build) => [deckBuildId(build), build] as const),
);

function parseWantedDeckSpecs(raw: string): string[] {
  if (existsSync(raw) && raw.endsWith(".txt")) {
    return readFileSync(raw, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

async function resolveOurDecks(
  browser: OplayBrowser,
  probeCpuDeck: string,
): Promise<OurDeck[]> {
  const pinnedOplay = flag("oplay-deck") ?? parsedUrl?.deck;
  const wanted =
    flag("decks") ?? (pinnedOplay ? pinnedOplay : "adapters");
  if (wanted === "adapters") {
    const sourceAdapters =
      model.adapters.length > 0 ? model.adapters : loadedModel.adapters;
    return sourceAdapters.map((adapter) => ({
      ...adapter.deck,
      adapted: Boolean(adapterFor(model.adapters, adapter.deck)),
    }));
  }
  const specs = parseWantedDeckSpecs(wanted);
  const out: OurDeck[] = [];
  for (const id of specs) {
    if (/^\d+$/.test(id)) {
      const list = await savedDeckList(browser.page, id, probeCpuDeck);
      const cards: Record<string, number> = {};
      for (const code of list.deck) cards[code] = (cards[code] ?? 0) + 1;
      const adapter = adapterFor(model.adapters, {
        leader: list.leader,
        cards,
      });
      log(
        `saved OPlayTCG deck ${id} (${list.leader}, ${list.deck.length} cards): ${adapter ? `adapter ${adapter.deck.id}` : "base model"}`,
      );
      out.push({
        id: `oplay-${id}`,
        name: `OPlayTCG #${id} (${list.leader})`,
        leader: list.leader,
        cards,
        adapted: Boolean(adapter),
        oplayDeckId: id,
      });
      continue;
    }
    const manifest = deckManifests[id];
    const curated = curatedById.get(id);
    const resolved = manifest
      ? { id, leader: manifest.leader, cards: manifest.cards }
      : curated
        ? { id, leader: curated.leader, cards: { ...curated.cards } }
        : undefined;
    if (!resolved) {
      throw new Error(
        `unknown deck '${id}' (expected catalog deck id, curated build id, numeric OPlayTCG deck id, or .txt deck file)`,
      );
    }
    out.push({
      ...resolved,
      adapted: Boolean(adapterFor(model.adapters, resolved)),
    });
  }
  return out;
}

const browser = await openBrowser({
  profileDir,
  // Always a window: Cloudflare, in front of the site, refuses a headless one.
  headless: false,
  fast: !assist,
});
const harFlag = flag("har");
if (harFlag) {
  try {
    await importHarSession(browser.context, harFlag);
    log(`imported session cookies from ${harFlag}`);
  } catch (error) {
    log(`note: ${String(error)} (falling back to browser profile session)`);
  }
}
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

interface ResultRow extends MatchResult {
  level: string;
  ours: string;
  theirs: string;
  theirName?: string;
  theirLeader?: string;
  leader: string;
  adapted: boolean;
}

function wilson95(wins: number, n: number): [number, number] | null {
  if (n === 0) return null;
  const z = 1.959963984540054;
  const p = wins / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return [round(Math.max(0, center - half)), round(Math.min(1, center + half))];
}

function summarizeGroup(rows: readonly ResultRow[]) {
  const decided = rows.filter((r) => r.winner !== null);
  const won = decided.filter((r) => r.winner === r.seat).length;
  const firstRows = decided.filter((r) => r.wentFirst === true);
  const secondRows = decided.filter((r) => r.wentFirst === false);
  const firstWon = firstRows.filter((r) => r.winner === r.seat).length;
  const secondWon = secondRows.filter((r) => r.winner === r.seat).length;
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const winRate = decided.length > 0 ? round(won / decided.length) : null;
  const firstRate =
    firstRows.length > 0 ? round(firstWon / firstRows.length) : null;
  const secondRate =
    secondRows.length > 0 ? round(secondWon / secondRows.length) : null;
  const balancedWinRate =
    firstRate !== null && secondRate !== null
      ? round(0.5 * (firstRate + secondRate))
      : winRate;

  const dealCosts = rows.flatMap((r) =>
    (r.initialHand ?? r.openingHand ?? [])
      .map((code) => cardDb.get(code)?.cost)
      .filter((c): c is number => typeof c === "number"),
  );
  const cheapCards = dealCosts.filter((c) => c <= 3).length;

  return {
    games: rows.length,
    decided: decided.length,
    won,
    winRate,
    wilson95: wilson95(won, decided.length),
    balancedWinRate,
    first: {
      games: firstRows.length,
      won: firstWon,
      winRate: firstRate,
    },
    second: {
      games: secondRows.length,
      won: secondWon,
      winRate: secondRate,
    },
    avgTurns:
      decided.length > 0
        ? round(decided.reduce((sum, r) => sum + r.turns, 0) / decided.length)
        : null,
    decisions: rows.reduce((sum, r) => sum + r.decisions, 0),
    evaluated: rows.reduce((sum, r) => sum + (r.evaluated ?? 0), 0),
    guesses: rows.reduce((sum, r) => sum + (r.guesses ?? 0), 0),
    fallbacks: rows.reduce((sum, r) => sum + r.fallbacks, 0),
    rejects: rows.reduce((sum, r) => sum + r.rejects, 0),
    deal: {
      cards: dealCosts.length,
      avgCost:
        dealCosts.length > 0
          ? round(dealCosts.reduce((sum, c) => sum + c, 0) / dealCosts.length)
          : null,
      cheapShare:
        dealCosts.length > 0 ? round(cheapCards / dealCosts.length) : null,
    },
  };
}

function buildSummary(
  levels: readonly string[],
  results: readonly ResultRow[],
  runCooldownMs: number,
) {
  const byLevel = levels.map((level) => ({
    level,
    ...summarizeGroup(results.filter((r) => r.level === level)),
    adaptedOnly: summarizeGroup(
      results.filter((r) => r.level === level && r.adapted),
    ),
    baseOnly: summarizeGroup(
      results.filter((r) => r.level === level && !r.adapted),
    ),
  }));
  const deckIds = [...new Set(results.map((r) => r.ours))];
  const byDeck = deckIds.map((deckId) => {
    const deckRows = results.filter((r) => r.ours === deckId);
    const sample = deckRows[0]!;
    return {
      deck: deckId,
      leader: sample.leader,
      adapted: sample.adapted,
      overall: summarizeGroup(deckRows),
      levels: Object.fromEntries(
        levels.map((lvl) => [
          lvl,
          summarizeGroup(deckRows.filter((r) => r.level === lvl)),
        ]),
      ),
    };
  });
  const cpuIds = [...new Set(results.map((r) => r.theirs))];
  const byCpuDeck = cpuIds.map((cpuId) => {
    const cpuRows = results.filter((r) => r.theirs === cpuId);
    const sample = cpuRows[0]!;
    return {
      cpuDeck: cpuId,
      name: sample.theirName ?? cpuId,
      leader: sample.theirLeader ?? null,
      overall: summarizeGroup(cpuRows),
      levels: Object.fromEntries(
        levels.map((lvl) => [
          lvl,
          summarizeGroup(cpuRows.filter((r) => r.level === lvl)),
        ]),
      ),
    };
  });
  const matchupKeys = [
    ...new Set(results.map((r) => `${r.ours}__vs__${r.theirs}`)),
  ];
  const byMatchup = matchupKeys.map((key) => {
    const mRows = results.filter((r) => `${r.ours}__vs__${r.theirs}` === key);
    const sample = mRows[0]!;
    return {
      ours: sample.ours,
      ourLeader: sample.leader,
      adapted: sample.adapted,
      theirs: sample.theirs,
      theirLeader: sample.theirLeader ?? null,
      overall: summarizeGroup(mRows),
    };
  });
  return {
    model: {
      source: decider.source,
      release: decider.release,
      adapters: model.adapters.length,
      noAdapters,
    },
    run: {
      concurrency: 1,
      cooldownMs: runCooldownMs,
    },
    overall: summarizeGroup(results),
    byLevel,
    byDeck,
    byCpuDeck,
    byMatchup,
  };
}

async function runGames(browser: OplayBrowser): Promise<void> {
  const levelsRaw =
    flag("levels") ?? flag("level") ?? parsedUrl?.level ?? "normal,hard,expert";
  const levels = levelsRaw.split(",").map((s) => s.trim()).filter(Boolean);
  const roundsFlag = flag("rounds");
  const gamesCount = Number(flag("games") ?? "2");
  const available = await cpuDecks(browser.page);
  const wantedCpu =
    flag("cpu-decks") ?? flag("cpu-deck") ?? parsedUrl?.cpuDeck ?? "all";
  const cpu: CpuDeck[] =
    wantedCpu === "all"
      ? available
      : available.filter((deck) =>
          wantedCpu
            .split(",")
            .map((s) => s.trim())
            .includes(deck.id),
        );
  if (cpu.length === 0) {
    throw new Error(
      `no matching CPU deck for '${wantedCpu}' (available: ${available.map((d) => d.id).join(", ")})`,
    );
  }
  const mirror = has("mirror");
  const matrix =
    has("matrix") ||
    (!mirror &&
      roundsFlag === undefined &&
      (wantedCpu !== "all" || Boolean(flag("oplay-deck") ?? parsedUrl?.deck)));
  const onlyAdaptedMirrors = mirror && (flag("decks") ?? "adapters") === "adapters";
  const turnOrderMode =
    flag("turn-order") ?? (mirror || matrix ? "balance" : "first");

  const ours = (
    mirror
      ? await mirrorDecks(browser, cpu, onlyAdaptedMirrors)
      : await resolveOurDecks(browser, cpu[0]!.id)
  ).filter((deck) => {
    const missing = unknownCards([deck.leader, ...Object.keys(deck.cards)]);
    if (missing.length > 0) log(`skipping ${deck.id}: ${missing.join(", ")}`);
    return missing.length === 0;
  });
  if (ours.length === 0 || cpu.length === 0) {
    throw new Error("no deck pairing to play");
  }

  const run = new Date().toISOString().replace(/[:.]/g, "-");
  const out = join(flag("out") ?? "analysis/oplaytcg", run);
  mkdirSync(out, { recursive: true });
  const stopSentinel = join(out, "STOP_AFTER_GAME");

  // Build an interleaved schedule so all cells/levels advance in lockstep and
  // `summary.json` is balanced at any partial prefix.
  const schedule: {
    level: string;
    deckSlot: number;
    round: number;
    cpuId?: string;
  }[] = [];
  if (matrix) {
    for (let g = 0; g < gamesCount; g++) {
      for (let d = 0; d < ours.length; d++) {
        for (const foe of cpu) {
          for (const level of levels) {
            schedule.push({ level, deckSlot: d, round: g, cpuId: foe.id });
          }
        }
      }
    }
  } else if (roundsFlag !== undefined) {
    const rounds = Number(roundsFlag);
    for (let r = 0; r < rounds; r++) {
      for (let d = 0; d < ours.length; d++) {
        for (const level of levels) {
          schedule.push({ level, deckSlot: d, round: r });
        }
      }
    }
  } else {
    for (let g = 0; g < gamesCount; g++) {
      const deckSlot = g % ours.length;
      const round = Math.floor(g / ours.length);
      for (const level of levels) {
        schedule.push({ level, deckSlot, round });
      }
    }
  }

  log(
    `${schedule.length} games (${levels.join(", ")}; mode=${mirror ? "mirror" : matrix ? "matrix" : "sweep"}; turn-order=${turnOrderMode}; concurrency=1 (sequential), cooldown=${cooldownMs}ms), written to ${out}`,
  );
  const unsupported = new Set<string>();
  const results: ResultRow[] = [];
  const turnCounts = new Map<string, { first: number; second: number }>();

  let index = 0;
  for (let s = 0; s < schedule.length; s++) {
    if (existsSync(stopSentinel)) {
      log(`STOP_AFTER_GAME detected in ${out}; stopping cleanly after ${results.length} games`);
      break;
    }
    const { level, deckSlot, round, cpuId } = schedule[s]!;
    const playable = cpu.filter((deck) => !unsupported.has(deck.id));
    if (playable.length === 0) {
      throw new Error("every CPU deck has cards the engine lacks");
    }
    const mine = ours[deckSlot % ours.length]!;
    const others = playable.filter((deck) => deck.leader !== mine.leader);
    const pool = others.length > 0 ? others : playable;
    const theirs = cpuId
      ? playable.find((deck) => deck.id === cpuId)
      : mirror
        ? playable.find((deck) => deck.id === mine.id)
        : pool[(deckSlot + round) % pool.length];
    if (!theirs) continue;

    index++;
    const deckId =
      mine.oplayDeckId ??
      (await ensureDeck(
        browser.page,
        profileDir,
        `oo ${mine.leader}`,
        deckLines(mine),
      ));
    const cellKey = `${level}:${mine.id}:${theirs.id}`;
    const cell = turnCounts.get(cellKey) ?? { first: 0, second: 0 };
    const chooseGoFirst = (): boolean => {
      if (turnOrderMode === "second") return false;
      if (turnOrderMode === "balance") return cell.first <= cell.second;
      if (turnOrderMode === "policy")
        return turnOrderChoice(mine.leader) === "first";
      return true;
    };

    log(
      `game ${index}/${schedule.length}: ${level}, our ${mine.id}${mine.adapted ? " [adapter]" : " [base]"} vs their ${theirs.name} (${theirs.id})`,
    );
    const file = join(
      out,
      `${String(index).padStart(3, "0")}-${level}-${theirs.id}.jsonl`,
    );
    let result = await playOne(
      browser,
      file,
      matchUrl({ deckId, cpuDeck: theirs.id, level }),
      chooseGoFirst,
    );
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
        chooseGoFirst,
      );
    }
    if (result.unknown) {
      unsupported.add(theirs.id);
      log(
        `  their ${theirs.id} has cards the engine lacks (${result.unknown.join(", ")}); not counted, skipped from now on`,
      );
      continue;
    }

    if (result.wentFirst === true) cell.first++;
    else if (result.wentFirst === false) cell.second++;
    turnCounts.set(cellKey, cell);

    const row: ResultRow = {
      ...result,
      level,
      ours: mine.id,
      theirs: theirs.id,
      theirName: theirs.name,
      theirLeader: theirs.leader,
      leader: mine.leader,
      adapted: Boolean(mine.adapted),
    };
    results.push(row);
    appendFileSync(join(out, "results.jsonl"), `${JSON.stringify(row)}\n`);
    writeFileSync(
      join(out, "summary.json"),
      `${JSON.stringify(buildSummary(levels, results, cooldownMs), null, 2)}\n`,
    );

    const outcome =
      result.winner === null
        ? `no result (${result.reason})`
        : result.winner === result.seat
          ? "won"
          : "lost";
    const orderTag =
      result.wentFirst === undefined
        ? ""
        : result.wentFirst
          ? " (1st)"
          : " (2nd)";
    log(
      `  ${outcome}${orderTag} in ${result.turns} turns; ${result.decisions} decisions (${result.evaluated ?? 0} val, ${result.guesses ?? 0} guess), ${result.fallbacks} fallbacks, ${result.rejects} refused`,
    );
    if (cooldownMs > 0 && s + 1 < schedule.length && !existsSync(stopSentinel)) {
      await browser.page.waitForTimeout(cooldownMs);
    }
  }

  const finalSummary = buildSummary(levels, results, cooldownMs);
  writeFileSync(
    join(out, "summary.json"),
    `${JSON.stringify(finalSummary, null, 2)}\n`,
  );
  log(
    "\nlevel     games  decided  won   rate  balRate  1st(W/G)  2nd(W/G)  refused  fallbacks",
  );
  for (const row of finalSummary.byLevel) {
    const rate =
      row.winRate === null ? "   -" : `${(row.winRate * 100).toFixed(1)}%`;
    const bal =
      row.balancedWinRate === null
        ? "      -"
        : `${(row.balancedWinRate * 100).toFixed(1)}%`;
    const fStr = `${row.first.won}/${row.first.games}`;
    const sStr = `${row.second.won}/${row.second.games}`;
    log(
      `${row.level.padEnd(9)} ${String(row.games).padStart(5)} ${String(row.decided).padStart(8)} ${String(row.won).padStart(4)} ${rate.padStart(6)} ${bal.padStart(8)} ${fStr.padStart(9)} ${sStr.padStart(9)} ${String(row.rejects).padStart(8)} ${String(row.fallbacks).padStart(10)}`,
    );
  }
  if (finalSummary.byCpuDeck.length > 0) {
    log(
      "\ncpuDeck      games  decided  won   rate     wilson95     balRate  1st(W/G)  2nd(W/G)",
    );
    for (const row of finalSummary.byCpuDeck) {
      const o = row.overall;
      const rate =
        o.winRate === null ? "   -" : `${(o.winRate * 100).toFixed(1)}%`;
      const ci = o.wilson95
        ? `[${(o.wilson95[0] * 100).toFixed(0)}%,${(o.wilson95[1] * 100).toFixed(0)}%]`
        : "          -";
      const bal =
        o.balancedWinRate === null
          ? "      -"
          : `${(o.balancedWinRate * 100).toFixed(1)}%`;
      const fStr = `${o.first.won}/${o.first.games}`;
      const sStr = `${o.second.won}/${o.second.games}`;
      log(
        `${row.cpuDeck.padEnd(12)} ${String(o.games).padStart(5)} ${String(o.decided).padStart(8)} ${String(o.won).padStart(4)} ${rate.padStart(6)} ${ci.padStart(12)} ${bal.padStart(8)} ${fStr.padStart(9)} ${sStr.padStart(9)}`,
      );
    }
  }
}

async function mirrorDecks(
  browser: OplayBrowser,
  cpu: readonly { id: string; name: string }[],
  onlyAdapted: boolean,
): Promise<OurDeck[]> {
  const fallback =
    model.adapters[0]?.deck ??
    Object.entries(deckManifests).map(([id, m]) => ({
      id,
      leader: m.leader,
      cards: m.cards,
    }))[0];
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
    const adapter = adapterFor(model.adapters, { leader: list.leader, cards });
    if (onlyAdapted && !adapter) continue;
    const deck: OurDeck = {
      id: entry.id,
      name: entry.name,
      leader: list.leader,
      cards,
      adapted: Boolean(adapter),
    };
    const missing = unknownCards([deck.leader, ...list.deck]);
    if (missing.length > 0) {
      log(
        `mirror ${entry.name} (${entry.id}): not playable, ${missing.join(", ")}`,
      );
      continue;
    }
    log(
      `mirror ${entry.name} (${entry.id}): ${adapter ? `adapter ${adapter.deck.id}` : "base model, no adapter for this Leader"}`,
    );
    decks.push(deck);
  }
  return decks;
}

function deckLines(deck: {
  leader: string;
  cards: Record<string, number>;
}): string[] {
  return [
    `1x${deck.leader}`,
    ...Object.entries(deck.cards).map(([card, copies]) => `${copies}x${card}`),
  ];
}

async function playOne(
  browser: OplayBrowser,
  file: string,
  url: string,
  chooseGoFirst: () => boolean,
): Promise<MatchResult> {
  const session = new OplaySession({
    decider,
    mode: "auto",
    activateIndex,
    chooseGoFirst,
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
  await page.goto(`${ORIGIN}/play?cpu=1`);
  log("Assisting (CPU mode only): start a CPU game in the window; close it to stop.");
  await new Promise<void>((resolve) => {
    browser.context.on("close", () => {
      resolve();
    });
  });
}
