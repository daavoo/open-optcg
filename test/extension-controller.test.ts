/**
 * Unit tests for the unified extension's socket matcher and `TabController`
 * (`tools/extension/`), covering both `optcgwebsim.com` and `oplaytcg.com`.
 */
import { describe, expect, it } from "vitest";
import { deckManifests } from "@one-piece-sim/decks";
import type { Decision } from "../tools/table-bridge/decide-core.js";
import type { TableSnapshot } from "../tools/table-bridge/snapshot.js";
import {
  decodeSocketIoMsg,
  encodeSocketIoMsg,
  type WebSimCardView,
  type WebSimMods,
  type WebSimView,
} from "../tools/optcgwebsim/protocol.js";
import { TabController } from "../tools/extension/controller.js";
import {
  detectSite,
  isAllowedOplayPage,
  isMatchSocketUrl,
} from "../tools/extension/match-socket.js";
import type {
  BackgroundToContent,
  MetaStatsStatus,
} from "../tools/extension/messages.js";
import {
  buildMetaStatsBundle,
  harvestMetaStats,
  type MetaDecksApiResponse,
  type MetaSliceApiResponse,
} from "../tools/extension/meta-stats.js";
import {
  extractFlightText,
  extractHistoryMatchIds,
  extractKnownIdsFromBundle,
  harvestReplayTickets,
  parseReplayTicketFromHtml,
} from "../tools/extension/replay-tickets.js";

const LUFFY = "(Red) Monkey.D.Luffy - Starter Deck 31";
const ZORO = "(Green) Roronoa Zoro - Starter Deck 32";

function deckList(deckId: string): string[] {
  return Object.entries(deckManifests[deckId]!.cards).flatMap(
    ([card, copies]) => Array<string>(copies).fill(card),
  );
}

function zeroMods(): WebSimMods {
  return {
    powerTurn: 0,
    powerBattle: 0,
    powerToOwnersStart: 0,
    powerToOwnersEnd: 0,
    powerToOppEnd: 0,
    basePower: 0,
    basePowerToStart: 0,
    basePowerToOppEnd: 0,
    cost: 0,
    costToOppEnd: 0,
  };
}

function card(uid: number, cardId: string | null): WebSimCardView {
  return {
    uid,
    cardId,
    rested: false,
    faceUp: true,
    summonSick: false,
    attachedDon: 0,
    mods: zeroMods(),
    flags: {},
    granted: [],
    usedActions: [false],
    silenced: false,
  };
}

function makeWebSimView(overrides: Partial<WebSimView> = {}): WebSimView {
  return {
    viewer: 0,
    players: [
      {
        name: "P1",
        leader: card(1, deckManifests[LUFFY]!.leader),
        characters: [],
        stage: null,
        life: [card(101, null)],
        deckCount: 40,
        trash: [],
        hand: [],
        handCount: 0,
        donDeck: 5,
        don: [{ uid: 901, rested: false }],
        limboCount: 0,
      },
      {
        name: "P2",
        leader: card(2, deckManifests[ZORO]!.leader),
        characters: [],
        stage: null,
        life: [card(201, null)],
        deckCount: 40,
        trash: [],
        hand: [],
        handCount: 0,
        donDeck: 5,
        don: [{ uid: 911, rested: false }],
        limboCount: 0,
      },
    ],
    turn: {
      goesFirst: 0,
      player: 0,
      round: 2,
      playerTurn: 3,
      pipeline: null,
    },
    phase: "main",
    prompt: null,
    battle: null,
    view: null,
    pendingEffects: [],
    winner: null,
    ...overrides,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 15));

describe("detectSite and isMatchSocketUrl", () => {
  it("detects supported hosts and rejects unrelated ones", () => {
    expect(detectSite("oplaytcg.com")).toBe("oplaytcg");
    expect(detectSite("www.oplaytcg.com")).toBe("oplaytcg");
    expect(detectSite("optcgwebsim.com")).toBe("optcgwebsim");
    expect(detectSite("www.optcgwebsim.com")).toBe("optcgwebsim");
    expect(detectSite("den.optcgwebsim.com")).toBeUndefined();
    expect(detectSite("example.com")).toBeUndefined();
  });

  it("matches only the game socket for each simulator", () => {
    expect(
      isAllowedOplayPage("https://oplaytcg.com/play?cpu=1&level=expert"),
    ).toBe(true);
    expect(isAllowedOplayPage("https://oplaytcg.com/play?solo=1")).toBe(true);
    expect(isAllowedOplayPage("https://oplaytcg.com/play")).toBe(false);
    expect(isAllowedOplayPage("https://oplaytcg.com/play?cpu=0")).toBe(false);
    expect(
      isAllowedOplayPage("https://oplaytcg.com/es/deck-builder?cpu=1"),
    ).toBe(false);

    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/cpu/?token=abc",
        "https://oplaytcg.com/play?cpu=1",
      ),
    ).toBe(true);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/solo/",
        "https://oplaytcg.com/play?solo=1",
      ),
    ).toBe(true);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/presence",
        "https://oplaytcg.com/play?cpu=1",
      ),
    ).toBe(false);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/",
        "https://oplaytcg.com/play?cpu=1",
      ),
    ).toBe(false);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/ranked",
        "https://oplaytcg.com/play?cpu=1",
      ),
    ).toBe(false);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://coliseum.oplaytcg.com/cpu/",
        "https://oplaytcg.com/play",
      ),
    ).toBe(false);
    expect(
      isMatchSocketUrl(
        "oplaytcg",
        "wss://oplaytcg.com/chat",
        "https://oplaytcg.com/play",
      ),
    ).toBe(false);

    expect(
      isMatchSocketUrl(
        "optcgwebsim",
        "wss://optcgwebsim.com/socket.io/?EIO=4&transport=websocket",
        "https://optcgwebsim.com/play-ai",
      ),
    ).toBe(true);
    expect(
      isMatchSocketUrl(
        "optcgwebsim",
        "/socket.io/?EIO=4&transport=websocket",
        "https://optcgwebsim.com/play-ai",
      ),
    ).toBe(true);
    expect(
      isMatchSocketUrl(
        "optcgwebsim",
        "wss://den.optcgwebsim.com/api/den/ws",
        "https://optcgwebsim.com/play-ai",
      ),
    ).toBe(false);
    expect(
      isMatchSocketUrl(
        "optcgwebsim",
        "wss://evil.example/socket.io/?EIO=4",
        "https://optcgwebsim.com/play-ai",
      ),
    ).toBe(false);
  });
});

describe("TabController on optcgwebsim", () => {
  it("captures decks from createAiRoom, buffers frames during async model load, and exports JSONL logs", async () => {
    const posted: BackgroundToContent[] = [];
    const seenSnapshots: TableSnapshot[] = [];
    let resolveModel!: () => void;
    const modelReady = new Promise<void>((resolve) => {
      resolveModel = resolve;
    });

    const controller = new TabController({
      site: "optcgwebsim",
      activateIndex: new Map(),
      actionDelayMs: { min: 0, max: 0 },
      post: (msg) => posted.push(msg),
      getDecider: async () => {
        await modelReady;
        return {
          async decide(snap: TableSnapshot): Promise<Decision> {
            seenSnapshots.push(snap);
            return {
              move: { kind: "end-turn" },
              summary: "end turn",
              offered: ["end turn"],
            };
          },
        };
      },
    });

    controller.handle({ type: "set-mode", site: "optcgwebsim", mode: "auto" });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "open",
      data: "wss://optcgwebsim.com/socket.io/",
      url: "https://optcgwebsim.com/play-ai",
    });

    const myDeck = {
      leader: deckManifests[LUFFY]!.leader,
      cards: deckList(LUFFY),
    };
    const aiDeck = {
      leader: deckManifests[ZORO]!.leader,
      cards: deckList(ZORO),
    };
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "out",
      data: encodeSocketIoMsg({
        t: "createAiRoom",
        name: "Test",
        deck: myDeck,
        aiDeck,
        pro: false,
        level: "medium",
      }),
      url: "https://optcgwebsim.com/play-ai",
    });

    // Both roomJoined and the first state arrive before getDecider() resolves.
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({ t: "roomJoined", code: "ABC1", seat: 0 }),
      url: "https://optcgwebsim.com/play-ai",
    });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 1,
        view: makeWebSimView(),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });

    resolveModel();
    await flush();

    expect(seenSnapshots).toHaveLength(1);
    expect(seenSnapshots[0]?.players.p1.deckList).toEqual(myDeck.cards);
    expect(seenSnapshots[0]?.players.p2.deckList).toEqual(aiDeck.cards);

    const sentFrames = posted
      .filter(
        (m): m is Extract<BackgroundToContent, { type: "send" }> =>
          m.type === "send",
      )
      .map((m) => decodeSocketIoMsg(m.frame));
    expect(sentFrames).toEqual([
      { t: "action", action: { type: "endTurn", player: 0 } },
    ]);

    controller.handle({ type: "export-logs" });
    const exportMsg = posted.find(
      (m): m is Extract<BackgroundToContent, { type: "logs" }> =>
        m.type === "logs",
    );
    expect(exportMsg).toBeDefined();
    expect(exportMsg!.filename).toMatch(/^open-optcg-optcgwebsim-.*\.jsonl$/);
    const lines = exportMsg!.content.trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(() => JSON.parse(line) as unknown).not.toThrow();
    }
  });

  it("handles rematch on persistent socket, alternates chooseFirst, and updates stats", async () => {
    const posted: BackgroundToContent[] = [];
    const controller = new TabController({
      site: "optcgwebsim",
      activateIndex: new Map(),
      actionDelayMs: { min: 0, max: 0 },
      post: (msg) => posted.push(msg),
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn",
            offered: [],
          };
        },
      }),
    });

    controller.handle({ type: "set-mode", site: "optcgwebsim", mode: "auto" });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({ t: "roomJoined", code: "RM1", seat: 0 }),
      url: "https://optcgwebsim.com/play-ai",
    });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 1,
        view: makeWebSimView({
          phase: "setup",
          prompt: { kind: "chooseFirst", player: 0 },
        }),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 2,
        view: makeWebSimView({
          turn: {
            goesFirst: 0,
            player: 0,
            round: 2,
            playerTurn: 3,
            pipeline: null,
          },
          winner: { player: 0, reason: "life" },
        }),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();

    // Rematch arrives as a fresh state with winner: null on the same socket.
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 1,
        view: makeWebSimView({
          phase: "setup",
          prompt: { kind: "chooseFirst", player: 0 },
        }),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 2,
        view: makeWebSimView({
          turn: {
            goesFirst: 1,
            player: 1,
            round: 2,
            playerTurn: 4,
            pipeline: null,
          },
          winner: { player: 1, reason: "life" },
        }),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();

    const firstChoices = posted
      .filter(
        (m): m is Extract<BackgroundToContent, { type: "send" }> =>
          m.type === "send",
      )
      .map((m) => decodeSocketIoMsg(m.frame))
      .filter(
        (
          msg,
        ): msg is {
          t: "action";
          action: { type: "chooseFirst"; goFirst: boolean };
        } =>
          msg?.t === "action" &&
          (msg as { action?: { type?: string } }).action?.type ===
            "chooseFirst",
      )
      .map((msg) => msg.action.goFirst);

    expect(firstChoices).toEqual([true, false]);
    expect(controller.stats).toEqual({
      games: 2,
      wins: 1,
      losses: 1,
      aborted: 0,
      firstGames: 1,
      firstWins: 1,
      rejects: 0,
      fallbacks: 0,
    });
  });

  it("auto-downloads per-game JSONL when enabled and respects set-auto-download: false", async () => {
    const downloads: { filename: string; content: string }[] = [];
    const controller = new TabController({
      site: "optcgwebsim",
      activateIndex: new Map(),
      post: () => {},
      onAutoDownload: (filename, content) => {
        downloads.push({ filename, content });
      },
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return { move: { kind: "end-turn" }, summary: "pass", offered: [] };
        },
      }),
    });

    controller.handle({ type: "set-mode", site: "optcgwebsim", mode: "auto" });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({ t: "roomJoined", code: "LOG1", seat: 0 }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "gameOver",
        winner: { player: 0, reason: "life" },
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.filename).toMatch(
      /^open-optcg-optcgwebsim-LOG1-.*\.jsonl$/,
    );
    expect(downloads[0]!.content).toContain('"roomJoined"');

    // Turn off auto-download and verify a second game does not trigger it.
    controller.handle({ type: "set-auto-download", enabled: false });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({ t: "roomJoined", code: "LOG2", seat: 0 }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "gameOver",
        winner: { player: 1, reason: "life" },
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();
    expect(downloads).toHaveLength(1);
  });

  it("lazily attaches mid-match when state arrives without roomJoined", async () => {
    const posted: BackgroundToContent[] = [];
    const controller = new TabController({
      site: "optcgwebsim",
      activateIndex: new Map(),
      actionDelayMs: { min: 0, max: 0 },
      post: (msg) => posted.push(msg),
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return {
            move: { kind: "end-turn" },
            summary: "end turn (assist)",
            offered: [],
          };
        },
      }),
    });

    controller.handle({
      type: "set-mode",
      site: "optcgwebsim",
      mode: "assist",
    });
    controller.handle({
      type: "socket",
      site: "optcgwebsim",
      event: "in",
      data: encodeSocketIoMsg({
        t: "state",
        seq: 7,
        view: makeWebSimView(),
      }),
      url: "https://optcgwebsim.com/play-ai",
    });
    await flush();

    expect(
      posted.some(
        (m) => m.type === "suggestion" && m.line === "end turn (assist)",
      ),
    ).toBe(true);
    expect(posted.some((m) => m.type === "send")).toBe(false);
  });
});

describe("TabController on oplaytcg", () => {
  it("opens an OplaySession on socket open and handles solo mode cleanly", async () => {
    const posted: BackgroundToContent[] = [];
    const controller = new TabController({
      site: "oplaytcg",
      activateIndex: new Map(),
      post: (msg) => posted.push(msg),
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return { move: { kind: "end-turn" }, summary: "pass", offered: [] };
        },
      }),
    });

    controller.handle({ type: "set-mode", site: "oplaytcg", mode: "solo" });
    controller.handle({
      type: "socket",
      site: "oplaytcg",
      event: "open",
      data: "wss://coliseum.oplaytcg.com/solo/",
      url: "https://oplaytcg.com/play?solo=1",
    });
    await flush();

    expect(
      posted.some(
        (m) => m.type === "info" && m.text === "Connected (AI piloting Seat 2)",
      ),
    ).toBe(true);

    controller.handle({
      type: "socket",
      site: "oplaytcg",
      event: "in",
      data: JSON.stringify({
        t: "welcome",
        matchId: "m1",
        seat: 0,
        cards: [],
      }),
      url: "https://oplaytcg.com/play?solo=1",
    });
    await flush();
    controller.handle({ type: "export-logs" });
    const exportMsg = posted.find(
      (m): m is Extract<BackgroundToContent, { type: "logs" }> =>
        m.type === "logs",
    );
    expect(exportMsg?.filename).toMatch(/^open-optcg-oplaytcg-.*\.jsonl$/);
    expect(exportMsg?.content).toContain('"welcome"');
  });

  it("ignores /presence and plain /play sockets on oplaytcg", async () => {
    const posted: BackgroundToContent[] = [];
    const controller = new TabController({
      site: "oplaytcg",
      activateIndex: new Map(),
      post: (msg) => posted.push(msg),
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return { move: { kind: "end-turn" }, summary: "pass", offered: [] };
        },
      }),
    });

    controller.handle({ type: "set-mode", site: "oplaytcg", mode: "auto" });
    controller.handle({
      type: "socket",
      site: "oplaytcg",
      event: "open",
      data: "wss://coliseum.oplaytcg.com/presence",
      url: "https://oplaytcg.com/play?cpu=1",
    });
    controller.handle({
      type: "socket",
      site: "oplaytcg",
      event: "open",
      data: "wss://coliseum.oplaytcg.com/cpu/",
      url: "https://oplaytcg.com/play",
    });
    await flush();

    expect(
      posted.some((m) => m.type === "info" && m.text.startsWith("Connected")),
    ).toBe(false);
  });

  it("alternates chooseGoFirst across consecutive oplaytcg games", async () => {
    const posted: BackgroundToContent[] = [];
    const controller = new TabController({
      site: "oplaytcg",
      activateIndex: new Map(),
      post: (msg) => posted.push(msg),
      getDecider: async () => ({
        async decide(): Promise<Decision> {
          return { move: { kind: "end-turn" }, summary: "pass", offered: [] };
        },
      }),
    });

    controller.handle({ type: "set-mode", site: "oplaytcg", mode: "auto" });
    for (const matchId of ["m1", "m2"]) {
      controller.handle({
        type: "socket",
        site: "oplaytcg",
        event: "open",
        data: "wss://coliseum.oplaytcg.com/cpu/",
        url: "https://oplaytcg.com/play?cpu=1",
      });
      await flush();
      controller.handle({
        type: "socket",
        site: "oplaytcg",
        event: "out",
        data: JSON.stringify({
          t: "cpu",
          ticket: {
            human: {
              leader: deckManifests[LUFFY]!.leader,
              deck: deckList(LUFFY),
            },
            cpu: {
              cpuDeckId: "op09-062",
              level: "expert",
              leader: deckManifests[ZORO]!.leader,
              deck: deckList(ZORO),
            },
          },
        }),
        url: "https://oplaytcg.com/play?cpu=1",
      });
      controller.handle({
        type: "socket",
        site: "oplaytcg",
        event: "in",
        data: JSON.stringify({ t: "welcome", matchId, seat: 0, cards: [] }),
        url: "https://oplaytcg.com/play?cpu=1",
      });
      controller.handle({
        type: "socket",
        site: "oplaytcg",
        event: "in",
        data: JSON.stringify({
          t: "state",
          seq: 1,
          events: [],
          view: {
            turnPlayer: 0,
            turnNumber: 1,
            phase: "setup",
            firstPlayer: 0,
            players: {
              "0": {
                id: 0,
                leaderInstanceId: "p0-l",
                deck: [],
                hand: [],
                characters: [],
                stage: null,
                trash: [],
                life: [],
                donDeck: [],
                costArea: [],
              },
              "1": {
                id: 1,
                leaderInstanceId: "p1-l",
                deck: [],
                hand: [],
                characters: [],
                stage: null,
                trash: [],
                life: [],
                donDeck: [],
                costArea: [],
              },
            },
            instances: {
              "p0-l": {
                instanceId: "p0-l",
                code: deckManifests[LUFFY]!.leader,
                owner: 0,
                zone: "leader",
                orientation: "active",
                attachedDon: [],
                enteredTurn: null,
              },
              "p1-l": {
                instanceId: "p1-l",
                code: deckManifests[ZORO]!.leader,
                owner: 1,
                zone: "leader",
                orientation: "active",
                attachedDon: [],
                enteredTurn: null,
              },
            },
            battle: null,
            setup: { pendingFirstChoice: { chooser: 0 } },
            result: { kind: "ongoing" },
          },
        }),
        url: "https://oplaytcg.com/play?cpu=1",
      });
      await flush();
      controller.handle({
        type: "socket",
        site: "oplaytcg",
        event: "close",
        data: "",
        url: "https://oplaytcg.com/play?cpu=1",
      });
      await flush();
    }

    const choices = posted
      .filter(
        (m): m is Extract<BackgroundToContent, { type: "send" }> =>
          m.type === "send",
      )
      .map(
        (m) =>
          JSON.parse(m.frame) as {
            intent?: { type?: string; goFirst?: boolean };
          },
      )
      .filter((f) => f.intent?.type === "chooseTurnOrder")
      .map((f) => f.intent?.goFirst);
    expect(choices).toEqual([true, false]);
  });
});

describe("extension replay-ticket helpers", () => {
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  const id3 = "33333333-3333-4333-8333-333333333333";
  const sig = "a".repeat(64);

  const replayHtml = (id: string): string => {
    const payload = JSON.stringify({
      ticket: { id, record: { nested: { text: 'escaped "}" brace' } } },
      sig,
      wsUrl: "wss://coliseum.oplaytcg.com/cpu/",
    });
    return `<script>self.__next_f.push([1,${JSON.stringify(payload.slice(0, 30))}])</script><script>self.__next_f.push([1,${JSON.stringify(payload.slice(30))}])</script>`;
  };

  const historyHtml = (ids: string[]): string =>
    ids.map((id) => `<a href="/play/replay/${id}">Replay</a>`).join("");

  it("extracts flight chunks, parses nested ticket JSON, and deduplicates history IDs", () => {
    const html = replayHtml(id1);
    expect(extractFlightText(html)).toContain(`"id":"${id1}"`);
    expect(parseReplayTicketFromHtml(html)).toEqual({
      ticket: { id: id1, record: { nested: { text: 'escaped "}" brace' } } },
      sig,
      wsUrl: "wss://coliseum.oplaytcg.com/cpu/",
    });
    expect(parseReplayTicketFromHtml("<html>no ticket</html>")).toBeNull();
    expect(extractHistoryMatchIds(historyHtml([id1, id2, id1, id3]))).toEqual([
      id1,
      id2,
      id3,
    ]);
  });

  it("extracts known match IDs from previous ticket bundles", () => {
    const json = JSON.stringify({
      matches: [{ matchId: id1 }, { ticket: { id: id2 } }, { matchId: id1 }],
    });
    expect(extractKnownIdsFromBundle(json)).toEqual([id1, id2]);
  });

  it("stops paging early and skips known IDs in incremental mode", async () => {
    const requested: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requested.push(url);
      if (url.endsWith("/play/history?page=1")) {
        return new Response(historyHtml([id3, id2]), { status: 200 });
      }
      if (url.endsWith("/play/history?page=2")) {
        return new Response(historyHtml([id1]), { status: 200 });
      }
      if (url.endsWith(`/play/replay/${id3}`)) {
        return new Response(replayHtml(id3), { status: 200 });
      }
      if (url.endsWith(`/play/replay/${id2}`)) {
        return new Response(replayHtml(id2), { status: 200 });
      }
      if (url.endsWith(`/play/replay/${id1}`)) {
        return new Response(replayHtml(id1), { status: 200 });
      }
      return new Response("", { status: 404 });
    };

    const inc = await harvestReplayTickets({
      knownIds: new Set([id2, id1]),
      downloadAll: false,
      maxPages: 5,
      delayMs: 0,
      fetchFn: fetchMock,
    });
    expect(inc.newIds).toEqual([id3]);
    expect(inc.skipped).toBe(2);
    expect(requested).toEqual([
      "https://oplaytcg.com/play/history?page=1",
      "https://oplaytcg.com/play/history?page=2",
      `https://oplaytcg.com/play/replay/${id3}`,
    ]);

    requested.length = 0;
    const all = await harvestReplayTickets({
      knownIds: new Set([id2, id1]),
      downloadAll: true,
      maxPages: 2,
      delayMs: 0,
      fetchFn: fetchMock,
    });
    expect(all.newIds).toEqual([id3, id2, id1]);
    expect(all.skipped).toBe(0);
    expect(requested).toEqual([
      "https://oplaytcg.com/play/history?page=1",
      "https://oplaytcg.com/play/history?page=2",
      `https://oplaytcg.com/play/replay/${id3}`,
      `https://oplaytcg.com/play/replay/${id2}`,
      `https://oplaytcg.com/play/replay/${id1}`,
    ]);
  });
});

describe("extension meta-stats helpers", () => {
  const fixedNow = new Date("2026-12-22T12:00:00.000Z");

  const sampleSlice: MetaSliceApiResponse = {
    v: 1,
    gen: "2026-12-20T11:07:15.868Z",
    slice: {
      n: 1000,
      firstWins: 510,
      leadersSeen: 42,
      leaders: [
        {
          l: "OP18-060",
          g: 200,
          w: 96,
          gf: 100,
          wf: 52,
          m: [{ o: "ST38-001", g: 40, w: 19 }],
        },
        {
          l: "ST38-001",
          g: 300,
          w: 150,
          gf: 160,
          wf: 81,
          m: [{ o: "OP18-060", g: 40, w: 21 }],
        },
      ],
    },
    cards: {
      "ST38-001": { n: "Mr.0(Crocodile)", c: ["Black", "Blue"], t: "LEADER" },
      "OP18-060": { n: "Saint Gunko", c: ["Yellow"], t: "LEADER" },
    },
  };

  const sampleDecks: MetaDecksApiResponse = {
    v: 1,
    gen: "2026-12-20T11:07:15.868Z",
    decks: {
      "d7|ranked|ST38-001": {
        c: [{ k: "OP05-082", p: 0.9 }],
        d: [{ g: 100, k: [] }],
      },
      "all|ranked|OP18-060": {
        c: [{ k: "OP18-061", p: 0.8 }],
        d: [{ g: 50, k: [] }],
      },
      "d7|ranked|OTHER-001": { c: [], d: [] },
    },
    ap: {
      "d7|ranked|ST38-001": { score: 12 },
      "all|ranked|OP18-060": { score: 9 },
    },
    cards: {
      "OP05-082": { n: "Sabo", c: ["Black"], t: "CHARACTER" },
    },
  };

  it("ranks leaders, computes rates, preserves slice, and attaches decks with all fallback", () => {
    const bundle = buildMetaStatsBundle({
      sliceResponse: sampleSlice,
      decksResponse: sampleDecks,
      window: "d7",
      scope: "ranked",
      now: fixedNow,
    });

    expect(bundle.source).toBe("https://oplaytcg.com/en/meta-stats");
    expect(bundle.mode).toBe("Ranked");
    expect(bundle.window).toBe("7d");
    expect(bundle.retrievedAt).toBe("2026-12-22");
    expect(bundle.generatedAt).toBe("2026-12-20T11:07:15.868Z");
    expect(bundle.gamesAnalyzed).toBe(1000);
    expect(bundle.firstWins).toBe(510);
    expect(bundle.leadersSeen).toBe(42);
    expect(bundle.leaders).toEqual([
      {
        code: "ST38-001",
        name: "Mr.0(Crocodile)",
        colors: ["Black", "Blue"],
        games: 300,
        wins: 150,
        firstGames: 160,
        firstWins: 81,
        winRate: 0.5,
        adjWinRate: 0.5,
        playRate: 0.15,
        rank: 1,
      },
      {
        code: "OP18-060",
        name: "Saint Gunko",
        colors: ["Yellow"],
        games: 200,
        wins: 96,
        firstGames: 100,
        firstWins: 52,
        winRate: 0.48,
        adjWinRate: 0.48,
        playRate: 0.1,
        rank: 2,
      },
    ]);
    expect(bundle.slice).toEqual(sampleSlice.slice);
    expect(bundle.cards["OP05-082"]?.n).toBe("Sabo");
    expect(bundle.decks).toEqual({
      "ST38-001": sampleDecks.decks!["d7|ranked|ST38-001"],
      "OP18-060": sampleDecks.decks!["all|ranked|OP18-060"],
    });
    expect(bundle.ap).toEqual({
      "ST38-001": { score: 12 },
      "OP18-060": { score: 9 },
    });
  });

  it("fetches only the slice endpoint when includeDecks is false", async () => {
    const requested: string[] = [];
    const statuses: MetaStatsStatus["state"][] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requested.push(url);
      return new Response(JSON.stringify(sampleSlice), { status: 200 });
    };

    const result = await harvestMetaStats({
      window: "d7",
      scope: "ranked",
      includeDecks: false,
      fetchFn: fetchMock,
      onProgress: (s) => statuses.push(s.state),
      now: fixedNow,
    });

    expect(requested).toEqual([
      "https://oplaytcg.com/api/meta/slice/en/d7/ranked",
    ]);
    expect(statuses).toEqual(["slice"]);
    expect(result.filename).toBe(
      "oplaytcg-meta-stats-d7-ranked-2026-12-22.json",
    );
    expect(result.bundle.decks).toBeUndefined();
  });

  it("fetches slice and decks endpoints when includeDecks is true", async () => {
    const requested: string[] = [];
    const statuses: MetaStatsStatus["state"][] = [];
    const decks30: MetaDecksApiResponse = {
      decks: { "d30|top20|ST38-001": { c: [], d: [{ g: 77, k: [] }] } },
      cards: {},
    };
    const fetchMock: typeof fetch = async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      requested.push(url);
      if (url.endsWith("/api/meta/slice/en/d30/top20")) {
        return new Response(JSON.stringify(sampleSlice), { status: 200 });
      }
      if (url.endsWith("/api/meta/decks/en")) {
        return new Response(JSON.stringify(decks30), { status: 200 });
      }
      return new Response("", { status: 404 });
    };

    const result = await harvestMetaStats({
      window: "d30",
      scope: "top20",
      includeDecks: true,
      fetchFn: fetchMock,
      onProgress: (s) => statuses.push(s.state),
      now: fixedNow,
    });

    expect(requested).toEqual([
      "https://oplaytcg.com/api/meta/slice/en/d30/top20",
      "https://oplaytcg.com/api/meta/decks/en",
    ]);
    expect(statuses).toEqual(["slice", "decks"]);
    expect(result.filename).toBe(
      "oplaytcg-meta-stats-d30-top20-2026-12-22.json",
    );
    expect(result.bundle.mode).toBe("Top 20%");
    expect(result.bundle.window).toBe("30d");
    expect(result.bundle.decks).toEqual({
      "ST38-001": { c: [], d: [{ g: 77, k: [] }] },
    });
  });

  it("rejects cleanly on HTTP errors and invalid payloads", async () => {
    await expect(
      harvestMetaStats({
        fetchFn: async () => new Response("boom", { status: 500 }),
      }),
    ).rejects.toThrow("HTTP 500");

    await expect(
      harvestMetaStats({
        fetchFn: async () =>
          new Response(JSON.stringify({ ok: true }), { status: 200 }),
      }),
    ).rejects.toThrow("Invalid meta stats slice payload");
  });
});
