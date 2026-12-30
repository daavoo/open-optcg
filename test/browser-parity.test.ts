import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import {
  replayActions as replayInNode,
  type ReplayCheckpoint,
  type ReplayFixture,
  type ResolvedDeck,
} from "@one-piece-sim/engine-core";
import { resolveDeck, type DeckManifest } from "@one-piece-sim/decks";
import { formatDeckManifests } from "../packages/decks/src/generated.js";

const LEGACY_FIXTURE_DECKS = new Map<string, DeckManifest>(
  formatDeckManifests.map((manifest) => [
    manifest.id,
    manifest as unknown as DeckManifest,
  ]),
);

function resolveFixtureDeck(deckId: string): ResolvedDeck {
  const legacy = LEGACY_FIXTURE_DECKS.get(deckId);
  return legacy ? resolveDeck(deckId, legacy) : resolveDeck(deckId);
}

interface StoredReplayFixture extends ReplayFixture {
  final: {
    revision: number;
    stateHash: string;
    winner: string;
    resultReason: string;
  };
}

type Replay = (
  fixture: ReplayFixture,
  resolve: (deckId: string) => ResolvedDeck,
) => ReplayCheckpoint[];

async function loadBrowserReplay(): Promise<Replay> {
  const result = await build({
    stdin: {
      contents: 'export { replayActions } from "@one-piece-sim/engine-core";',
      resolveDir: process.cwd(),
      sourcefile: "browser-replay-entry.ts",
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  const output = result.outputFiles[0];
  if (!output) throw new Error("MISSING_BROWSER_REPLAY_BUNDLE");
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(output.contents).toString("base64")}`;
  const browserModule: unknown = await import(moduleUrl);
  if (
    typeof browserModule !== "object" ||
    browserModule === null ||
    !("replayActions" in browserModule) ||
    typeof browserModule.replayActions !== "function"
  ) {
    throw new Error("MISSING_BROWSER_REPLAY_EXPORT");
  }
  return browserModule.replayActions as Replay;
}

describe("Node/browser replay parity", () => {
  it("produces identical events and hashes for the shared complete-game replay", async () => {
    const fixture = JSON.parse(
      await readFile(
        join(process.cwd(), "fixtures/replay/browser-parity-v1.json"),
        "utf8",
      ),
    ) as StoredReplayFixture;
    const browserReplay = await loadBrowserReplay();
    const nodeCheckpoints = replayInNode(fixture, resolveFixtureDeck);
    const browserCheckpoints = browserReplay(fixture, resolveFixtureDeck);

    expect(browserCheckpoints).toEqual(nodeCheckpoints);
    expect(nodeCheckpoints).toHaveLength(fixture.actions.length);
    expect(nodeCheckpoints.at(-1)).toMatchObject(fixture.final);
  });

  it("reports a fixture recorded under other rules as incompatible", () => {
    const stale: ReplayFixture = {
      version: 1,
      seed: "browser-parity-v1",
      decks: {
        p1: "ST21-001#20",
        p2: "OP12-020#11",
      },
      actions: [],
      rules: {
        rulesVersion: "st31-st32-1.0",
        cardDataHash: "0".repeat(64),
        programHash: "0".repeat(64),
      },
    };

    expect(() => replayInNode(stale, resolveDeck)).toThrow(
      /REPLAY_RULES_MISMATCH.*pnpm fixtures:record/s,
    );
  });
});
