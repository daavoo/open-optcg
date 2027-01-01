import { describe, expect, it } from "vitest";
import {
  handleApi,
  MATCH_TTL_MS,
  type LadderConfig,
  type LadderEnv,
} from "@one-piece-sim/ladder";
import { ladderDatabase } from "./support/ladder-db.js";

const config: LadderConfig = {
  build: "build-a",
  model: "model-test",
  clockMs: 15 * 60 * 1000,
  opponents: [{ deck: "OP13-004#0", leader: "OP13-004" }],
};

const KEY = "ab".repeat(32);
const OTHER_KEY = "cd".repeat(32);

function ladder() {
  const db = ladderDatabase();
  const env: LadderEnv = { DB: db, LADDER_CONFIG: JSON.stringify(config) };
  const call = async (
    method: string,
    path: string,
    options: { key?: string; body?: unknown; now?: number } = {},
  ) => {
    const response = await handleApi(
      new Request(`https://ladder.test${path}`, {
        method,
        headers: options.key ? { authorization: `Bearer ${options.key}` } : {},
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
      env,
      options.now ?? 1_000_000,
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  };
  return { db, env, call };
}

const finished = (winner: "p1" | "p2") => ({
  ending: "engine",
  winner,
  startingPlayer: "p1",
  actions: ["r0:mulligan:keep", "r1:mulligan:keep"],
});

describe("ladder API", () => {
  it("stores only the key's hash, a name, a tag and a day for a player", async () => {
    const { db, call } = ladder();
    const named = await call("POST", "/api/player", {
      key: KEY,
      body: { name: "  Nami   Swan " },
    });
    expect(named.status).toBe(200);
    expect(named.body).toMatchObject({
      name: "Nami Swan",
      rating: 1500,
      games: 0,
    });
    const rows = db.sqlite.prepare("SELECT * FROM players").all();
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["created_day", "games", "id", "name", "rating", "tag", "wins"].sort(),
    );
    expect(JSON.stringify(rows)).not.toContain(KEY);
  });

  it("refuses a name that is not 3-20 plain characters", async () => {
    const { call } = ladder();
    for (const name of ["ab", "x".repeat(21), "<script>", ""]) {
      expect(
        (await call("POST", "/api/player", { key: KEY, body: { name } }))
          .status,
      ).toBe(400);
    }
  });

  it("deals a server seed and a configured bot, and rates the reported win", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const start = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    expect(start.status).toBe(200);
    expect(start.body.botDeck).toBe("OP13-004#0");
    expect(String(start.body.seed)).toMatch(/^ranked-[0-9a-f]{32}$/);
    const finish = await call(
      "POST",
      `/api/match/${String(start.body.matchId)}/finish`,
      {
        key: KEY,
        body: finished("p1"),
      },
    );
    expect(finish.body).toMatchObject({
      score: 1,
      delta: 16,
      rating: 1516,
      games: 1,
    });
    const table = await call("GET", "/api/ladder", { key: KEY });
    expect(table.body.you).toMatchObject({
      name: "Nami",
      rating: 1516,
      wins: 1,
    });
    expect(table.body.bots).toEqual([
      {
        deck: "OP13-004#0",
        model: "model-test",
        rating: 1496,
        games: 1,
        wins: 0,
      },
    ]);
  });

  it("asks a page from an older build to reload instead of dealing to it", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const start = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-old", deck: "OP11-041#14" },
    });
    expect(start.status).toBe(409);
  });

  it("counts a match left open as a loss when the next one is dealt", async () => {
    const { db, call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const first = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    const statuses = db.sqlite
      .prepare("SELECT id, status, ending FROM matches ORDER BY seq")
      .all();
    expect(statuses).toEqual([
      { id: first.body.matchId, status: "forfeit", ending: "abandoned" },
      expect.objectContaining({ status: "playing" }),
    ]);
    const late = await call(
      "POST",
      `/api/match/${String(first.body.matchId)}/finish`,
      {
        key: KEY,
        body: finished("p1"),
      },
    );
    expect(late.status).toBe(409);
  });

  it("rates a report that comes after the time budget as a loss", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const start = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    const finish = await call(
      "POST",
      `/api/match/${String(start.body.matchId)}/finish`,
      {
        key: KEY,
        body: finished("p1"),
        now: 1_000_000 + MATCH_TTL_MS + 1,
      },
    );
    expect(finish.body).toMatchObject({ score: 0 });
  });

  it("scores a timeout and a concession as losses whatever winner is claimed", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    for (const ending of ["timeout", "concede"]) {
      const start = await call("POST", "/api/match", {
        key: KEY,
        body: { build: "build-a", deck: "OP11-041#14" },
      });
      const finish = await call(
        "POST",
        `/api/match/${String(start.body.matchId)}/finish`,
        {
          key: KEY,
          body: { ...finished("p1"), ending },
        },
      );
      expect(finish.body.score).toBe(0);
    }
  });

  it("keeps one player's match out of another's reach", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    await call("POST", "/api/player", {
      key: OTHER_KEY,
      body: { name: "Usopp" },
    });
    const start = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    const stolen = await call(
      "POST",
      `/api/match/${String(start.body.matchId)}/finish`,
      {
        key: OTHER_KEY,
        body: finished("p1"),
      },
    );
    expect(stolen.status).toBe(404);
  });

  it("takes a built deck's whole list, and refuses one that is not 50 cards", async () => {
    const { db, call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const list = {
      leader: "OP11-041",
      cards: { "OP11-042": 4, "OP11-043": 46 },
    };
    const ok = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "CUSTOM-1", list },
    });
    expect(ok.status).toBe(200);
    expect(
      JSON.parse(
        String(
          db.sqlite.prepare("SELECT human_deck FROM matches").get()!.human_deck,
        ),
      ),
    ).toEqual({
      id: "CUSTOM-1",
      ...list,
    });
    const short = await call("POST", "/api/match", {
      key: KEY,
      body: {
        build: "build-a",
        deck: "CUSTOM-1",
        list: { leader: "OP11-041", cards: { "OP11-042": 4 } },
      },
    });
    expect(short.status).toBe(400);
  });

  it("forgets a player, dropping their unpublished games and unlinking published ones", async () => {
    const { db, call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    const first = await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    await call("POST", `/api/match/${String(first.body.matchId)}/finish`, {
      key: KEY,
      body: finished("p1"),
    });
    db.sqlite.prepare("UPDATE matches SET published = 1").run();
    await call("POST", "/api/match", {
      key: KEY,
      body: { build: "build-a", deck: "OP11-041#14" },
    });
    expect((await call("DELETE", "/api/player", { key: KEY })).status).toBe(
      200,
    );
    expect(
      db.sqlite.prepare("SELECT COUNT(*) AS n FROM players").get(),
    ).toEqual({ n: 0 });
    expect(
      db.sqlite.prepare("SELECT player_id, published FROM matches").all(),
    ).toEqual([{ player_id: null, published: 1 }]);
  });

  it("lists a player only after a few games", async () => {
    const { call } = ladder();
    await call("POST", "/api/player", { key: KEY, body: { name: "Nami" } });
    for (let game = 0; game < 3; game += 1) {
      const before = await call("GET", "/api/ladder");
      expect(before.body.players).toEqual([]);
      const start = await call("POST", "/api/match", {
        key: KEY,
        body: { build: "build-a", deck: "OP11-041#14" },
      });
      await call("POST", `/api/match/${String(start.body.matchId)}/finish`, {
        key: KEY,
        body: finished("p2"),
      });
    }
    const after = await call("GET", "/api/ladder");
    expect(after.body.players).toEqual([
      expect.objectContaining({ name: "Nami", games: 3, wins: 0 }),
    ]);
  });

  it("refuses writes from a deploy whose rate limiter went missing", async () => {
    const { env } = ladder();
    const response = await handleApi(
      new Request("https://ladder.test/api/player", {
        method: "POST",
        body: "{}",
      }),
      { ...env, REQUIRE_RATE_LIMIT: "1" },
    );
    expect(response.status).toBe(503);
  });
});
