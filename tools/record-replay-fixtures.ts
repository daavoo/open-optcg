import { readFileSync, writeFileSync } from "node:fs";
import {
  GameService,
  nextInt,
  rulesStamp,
  seedRng,
  type RulesStamp,
} from "@one-piece-sim/engine-core";

import { resolveDeck, type DeckManifest } from "@one-piece-sim/decks";
import { formatDeckManifests } from "../packages/decks/src/generated.js";

// The fixture replays the ST31/ST32 starter lists, which the per-Leader catalog
// no longer ships; rust/engine-core/tests/parity.rs and the e2e suite pin the
// same game, so it is recorded from the generated starter manifests.
const STARTER_DECKS = new Map<string, DeckManifest>(
  formatDeckManifests.map((manifest) => [
    manifest.id,
    manifest as unknown as DeckManifest,
  ]),
);

function resolveFixtureDeck(deckId: string) {
  const starter = STARTER_DECKS.get(deckId);
  return starter ? resolveDeck(deckId, starter) : resolveDeck(deckId);
}

interface Fixture {
  name: string;
  seed: string;
  decks: { p1: string; p2: string };
}

const FIXTURES: readonly Fixture[] = [
  {
    name: "browser-parity-v1",
    seed: "browser-parity-v1",
    decks: {
      p1: "(Red) Monkey.D.Luffy - Starter Deck 31",
      p2: "(Green) Roronoa Zoro - Starter Deck 32",
    },
  },
];

const MAX_ACTIONS = 500;

interface StoredFixture {
  version: 1;
  seed: string;
  decks: { p1: string; p2: string };
  rules: RulesStamp;
  actions: string[];
  final: {
    revision: number;
    stateHash: string;
    winner: string;
    resultReason: string;
  };
}

function record(fixture: Fixture): StoredFixture {
  const service = new GameService();
  let observation = service.create({
    p1: resolveFixtureDeck(fixture.decks.p1),
    p2: resolveFixtureDeck(fixture.decks.p2),
    seed: fixture.seed,
  });
  let rng = seedRng(`${fixture.seed}:record`);
  const actions: string[] = [];

  while (observation.phase !== "finished" && actions.length < MAX_ACTIONS) {
    const legal = observation.legalActions;
    if (legal.length === 0) {
      throw new Error(
        `${fixture.name}: no legal action at r${String(observation.revision)} (${observation.phase})`,
      );
    }
    const choice = nextInt(rng, legal.length);
    rng = choice.state;
    const action = legal[choice.value]!;
    actions.push(action.actionId);
    observation = service.act(
      observation.gameId,
      observation.revision,
      action.actionId,
    );
  }

  if (observation.phase !== "finished" || !observation.winner) {
    throw new Error(
      `${fixture.name}: game did not finish within ${String(MAX_ACTIONS)} actions; pick another seed`,
    );
  }

  return {
    version: 1,
    seed: fixture.seed,
    decks: fixture.decks,
    rules: rulesStamp(),
    actions,
    final: {
      revision: observation.revision,
      stateHash: observation.stateHash,
      winner: observation.winner,
      resultReason: observation.resultReason ?? "",
    },
  };
}

function main(): void {
  const check = process.argv.includes("--check");
  let stale = 0;
  for (const fixture of FIXTURES) {
    const path = `fixtures/replay/${fixture.name}.json`;
    const recorded = record(fixture);
    const text = `${JSON.stringify(recorded, null, 2)}\n`;
    if (check) {
      const current = readFileSync(path, "utf8");
      if (current === text) {
        console.log(
          `ok      ${path} (${String(recorded.actions.length)} actions)`,
        );
      } else {
        stale += 1;
        console.log(`stale   ${path} -- run \`pnpm fixtures:record\``);
      }
      continue;
    }
    writeFileSync(path, text);
    console.log(
      `wrote   ${path} (${String(recorded.actions.length)} actions, winner ${recorded.final.winner} by ${recorded.final.resultReason})`,
    );
  }
  if (stale > 0) process.exit(1);
}

main();
