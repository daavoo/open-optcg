import { createInterface } from "node:readline";
import {
  PROTOCOL_VERSION,
  requestSchema,
  type ProtocolRequest,
  type ResolvedDeck,
} from "@one-piece-sim/protocol";
import {
  EngineError,
  GameService,
  rulesStamp,
  type SavedGame,
} from "@one-piece-sim/engine-core";
import { cardRegistry } from "@one-piece-sim/cards";
import { deckManifests, resolveDeck } from "@one-piece-sim/decks";

const service = new GameService();

function toResolvedDeck(d: {
  leader: string;
  cards: readonly string[];
  seedKey?: string | undefined;
}): ResolvedDeck {
  return d.seedKey !== undefined
    ? { leader: d.leader, cards: d.cards, seedKey: d.seedKey }
    : { leader: d.leader, cards: d.cards };
}

function dispatch(request: ProtocolRequest): unknown {
  switch (request.method) {
    case "server.info":
      return {
        protocolVersion: PROTOCOL_VERSION,
        rules: rulesStamp(),
        cardCount: cardRegistry.size,
        deckCount: Object.keys(deckManifests).length,
        scorerLoaded: false,
      };
    case "game.create": {
      const p1 = request.params.p1
        ? toResolvedDeck(request.params.p1)
        : resolveDeck(request.params.p1Deck!);
      const p2 = request.params.p2
        ? toResolvedDeck(request.params.p2)
        : resolveDeck(request.params.p2Deck!);
      return service.create({
        p1,
        p2,
        seed: request.params.seed,
        ...(request.params.seedMode
          ? { seedMode: request.params.seedMode }
          : {}),
        ...(request.params.startingPlayer
          ? { startingPlayer: request.params.startingPlayer }
          : {}),
        ...(request.params.timeLimit
          ? { timeLimit: request.params.timeLimit }
          : {}),
      });
    }
    case "game.observe":
      return service.observe(request.params.gameId, request.params.playerId);
    case "game.act":
      return service.act(
        request.params.gameId,
        request.params.revision,
        request.params.actionId,
      );
    case "game.save":
      return service.save(request.params.gameId);
    case "game.restore":
      return service.restore(request.params.saved as unknown as SavedGame);
    case "game.drop":
      return { dropped: service.drop(request.params.gameId) };
    case "scorer.choose":
      throw new EngineError(
        "ILLEGAL_ACTION",
        "scorer.choose requires the standalone Rust server (open-optcg-server --model ...)",
      );
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  let id: string | null = null;
  try {
    const parsed: unknown = JSON.parse(line);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof parsed.id === "string"
    )
      id = parsed.id;
    const request = requestSchema.parse(parsed);
    process.stdout.write(
      `${JSON.stringify({ v: "1", id: request.id, result: dispatch(request) })}\n`,
    );
  } catch (error) {
    const code = error instanceof EngineError ? error.code : "INVALID_REQUEST";
    const message = error instanceof Error ? error.message : "Unknown error";
    process.stdout.write(
      `${JSON.stringify({ v: "1", id, error: { code, message } })}\n`,
    );
  }
});
