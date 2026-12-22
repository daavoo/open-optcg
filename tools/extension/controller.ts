/**
 * Pure, browser-API-free tab controller managing one simulator tab for either
 * `oplaytcg.com` or `optcgwebsim.com`.
 *
 * Key difference between the two sites:
 * - OPlayTCG opens a fresh WebSocket per match (`open` = new `OplaySession`).
 * - optcgwebsim reuses one persistent Socket.IO connection across games and
 *   rematches, so we capture decklists off outbound `createAiRoom` /
 *   `createUltraRoom` frames and start a fresh `WebSimSession` on each
 *   `roomJoined`, rematch `state`, or mid-match `state`.
 */
import { unknownCards } from "../table-bridge/position.js";
import { OplaySession, type Decide } from "../oplaytcg/session.js";
import {
  decodeSocketIoMsg,
  type WebSimDeck,
  type WebSimSeat,
  type WebSimStateMessage,
} from "../optcgwebsim/protocol.js";
import { WebSimSession } from "../optcgwebsim/session.js";
import { isAllowedOplayPage, isMatchSocketUrl } from "./match-socket.js";
import type {
  BackgroundToContent,
  ContentToBackground,
  ExtensionMode,
  SessionStats,
  SiteId,
} from "./messages.js";

const MAX_LOG_LINES = 10_000;

export interface TabControllerOptions {
  site: SiteId;
  getDecider: () => Promise<Decide>;
  post: (msg: BackgroundToContent) => void;
  activateIndex: Map<string, number>;
  /** Optional hook to auto-download a single game's JSONL when it ends. */
  onAutoDownload?: (filename: string, content: string) => void;
  /** Override human-like action delay (ms) for optcgwebsim Auto mode. */
  actionDelayMs?: { min: number; max: number };
}

function emptyStats(): SessionStats {
  return {
    games: 0,
    wins: 0,
    losses: 0,
    aborted: 0,
    firstGames: 0,
    firstWins: 0,
    rejects: 0,
    fallbacks: 0,
  };
}

export class TabController {
  readonly #options: TabControllerOptions;
  #mode: ExtensionMode;
  #oplaySession: OplaySession | undefined;
  #oplayStarting = false;
  #oplayBuffer: { dir: "in" | "out"; data: string }[] = [];
  #webSimSession: WebSimSession | undefined;
  #webSimStarting = false;
  #webSimBuffer: { dir: "in" | "out"; data: string }[] = [];
  #pendingDecks: Partial<Record<WebSimSeat, WebSimDeck>> | undefined;
  #pendingLevel: string | undefined;
  #pendingRoomLine: string | undefined;
  #lastWebSimSeat: WebSimSeat | undefined;
  #goFirstCounter = 0;
  #autoDownload = true;
  #stats: SessionStats = emptyStats();
  #logs: string[] = [];
  #currentGameLogs: string[] = [];

  constructor(options: TabControllerOptions) {
    this.#options = options;
    this.#mode = options.site === "oplaytcg" ? "solo" : "assist";
  }

  get stats(): SessionStats {
    return { ...this.#stats };
  }

  get logCount(): number {
    return this.#logs.length;
  }

  handle(msg: ContentToBackground): void {
    switch (msg.type) {
      case "set-mode":
        this.#setMode(msg.mode);
        break;
      case "set-auto-download":
        this.#autoDownload = msg.enabled;
        break;
      case "socket":
        this.#onSocket(msg.event, msg.data, msg.url);
        break;
      case "export-logs":
        this.#options.post({
          type: "logs",
          filename: `open-optcg-${this.#options.site}-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
          content: this.#logs.length > 0 ? `${this.#logs.join("\n")}\n` : "",
        });
        break;
      case "clear-logs":
        this.#logs = [];
        this.#currentGameLogs = [];
        this.#stats = emptyStats();
        this.#options.post({ type: "stats", stats: this.stats });
        this.#options.post({ type: "info", text: "Logs & stats cleared" });
        break;
      case "ping":
      case "refresh-model":
        break;
    }
  }

  dispose(): void {
    this.#oplaySession = undefined;
    this.#oplayBuffer = [];
    this.#webSimSession = undefined;
    this.#webSimBuffer = [];
  }

  #setMode(mode: ExtensionMode): void {
    this.#mode = mode;
    this.#oplaySession = undefined;
    this.#oplayStarting = false;
    this.#oplayBuffer = [];
    this.#webSimSession = undefined;
    this.#webSimStarting = false;
    this.#webSimBuffer = [];
    this.#options.post({
      type: "info",
      text:
        mode === "off" ? "Paused" : `Mode: ${mode} — start or reload a match`,
    });
  }

  #appendLog(entry: Record<string, unknown>): void {
    const line = JSON.stringify({ site: this.#options.site, ...entry });
    this.#logs.push(line);
    if (this.#logs.length > MAX_LOG_LINES) {
      this.#logs.splice(0, this.#logs.length - MAX_LOG_LINES);
    }
    this.#currentGameLogs.push(line);
    if (this.#currentGameLogs.length > MAX_LOG_LINES) {
      this.#currentGameLogs.splice(
        0,
        this.#currentGameLogs.length - MAX_LOG_LINES,
      );
    }
  }

  #recordOutcome(outcome: {
    winner: 0 | 1 | null;
    seat: 0 | 1;
    wentFirst?: boolean;
    rejects: number;
    fallbacks: number;
    roomCode?: string;
    matchId?: string;
  }): void {
    this.#stats.games++;
    this.#stats.rejects += outcome.rejects;
    this.#stats.fallbacks += outcome.fallbacks;
    if (outcome.winner === null) {
      this.#stats.aborted++;
    } else if (outcome.winner === outcome.seat) {
      this.#stats.wins++;
    } else {
      this.#stats.losses++;
    }
    if (outcome.wentFirst === true) {
      this.#stats.firstGames++;
      if (outcome.winner === outcome.seat) this.#stats.firstWins++;
    }
    this.#options.post({ type: "stats", stats: this.stats });
    if (this.#autoDownload && this.#currentGameLogs.length > 0) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const rawId = outcome.roomCode || outcome.matchId || "";
      const idPart = rawId ? `${rawId.replace(/[^A-Za-z0-9_-]/g, "")}-` : "";
      const filename = `open-optcg-${this.#options.site}-${idPart}${stamp}.jsonl`;
      const content = `${this.#currentGameLogs.join("\n")}\n`;
      if (this.#options.onAutoDownload) {
        this.#options.onAutoDownload(filename, content);
      } else {
        this.#options.post({ type: "logs", filename, content });
      }
    }
  }

  #onSocket(
    event: "open" | "in" | "out" | "close",
    data: string,
    url: string,
  ): void {
    if (this.#options.site === "oplaytcg") {
      this.#onOplaySocket(event, data, url);
    } else {
      this.#onWebSimSocket(event, data);
    }
  }

  #onOplaySocket(
    event: "open" | "in" | "out" | "close",
    data: string,
    url: string,
  ): void {
    if (!isAllowedOplayPage(url)) return;
    if (event === "open") {
      if (!isMatchSocketUrl("oplaytcg", data, url)) return;
      this.#oplaySession = undefined;
      this.#oplayBuffer = [];
      this.#currentGameLogs = [];
      if (this.#mode === "off") return;
      this.#oplayStarting = true;
      const mode = this.#mode;
      const goFirst = this.#goFirstCounter++ % 2 === 0;
      void this.#options
        .getDecider()
        .then((decider) => {
          if (this.#mode !== mode || !this.#oplayStarting) return;
          const session = new OplaySession({
            decider,
            mode: mode === "assist" ? "assist" : "auto",
            playSeat: mode === "solo" ? 1 : 0,
            chooseGoFirst: () => goFirst,
            activateIndex: this.#options.activateIndex,
            unknownCards,
            send: (frame) => {
              this.#options.post({ type: "send", frame });
            },
            onSuggestion: (line) => {
              this.#options.post({ type: "suggestion", line });
            },
            onLog: (entry) => {
              this.#appendLog(entry);
            },
            log: (text) => {
              this.#options.post({ type: "info", text });
            },
          });
          this.#oplaySession = session;
          this.#oplayStarting = false;
          void session.done.then((result) => {
            this.#recordOutcome(result);
          });
          const pending = this.#oplayBuffer;
          this.#oplayBuffer = [];
          for (const item of pending) {
            if (item.dir === "out") session.sent(item.data);
            else session.received(item.data);
          }
          this.#options.post({
            type: "info",
            text:
              mode === "solo"
                ? "Connected (AI piloting Seat 2)"
                : mode === "assist"
                  ? "Connected (Assist active)"
                  : "Connected (AI piloting Seat 1)",
          });
        })
        .catch(() => {
          this.#oplayStarting = false;
          this.#oplayBuffer = [];
        });
      return;
    }

    if (event === "close") {
      this.#oplaySession = undefined;
      this.#oplayStarting = false;
      this.#oplayBuffer = [];
      return;
    }

    if (this.#oplaySession) {
      if (event === "out") this.#oplaySession.sent(data);
      else this.#oplaySession.received(data);
    } else if (this.#oplayStarting) {
      this.#oplayBuffer.push({ dir: event, data });
    }
  }

  #onWebSimSocket(event: "open" | "in" | "out" | "close", data: string): void {
    if (event === "open") {
      this.#options.post({
        type: "info",
        text:
          this.#mode === "off"
            ? "Paused"
            : `Connected (${this.#mode}) — start an AI match`,
      });
      return;
    }

    if (event === "close") {
      this.#webSimSession = undefined;
      this.#webSimStarting = false;
      this.#webSimBuffer = [];
      return;
    }

    if (this.#mode === "off") return;

    const decoded = decodeSocketIoMsg(data);
    if (event === "out") {
      if (
        decoded &&
        (decoded.t === "createAiRoom" || decoded.t === "createUltraRoom")
      ) {
        const raw = decoded as {
          deck?: WebSimDeck;
          aiDeck?: WebSimDeck;
          level?: string;
        };
        if (raw.deck || raw.aiDeck) {
          this.#pendingDecks = {
            ...(raw.deck ? { 0: raw.deck } : {}),
            ...(raw.aiDeck ? { 1: raw.aiDeck } : {}),
          };
        }
        this.#pendingLevel =
          decoded.t === "createUltraRoom" ? "ultra" : raw.level;
        const metaEntry = {
          at: Date.now(),
          event: decoded.t,
          level: this.#pendingLevel,
          ...(raw.deck ? { deckLeader: raw.deck.leader } : {}),
          ...(raw.aiDeck ? { aiDeckLeader: raw.aiDeck.leader } : {}),
        };
        this.#pendingRoomLine = JSON.stringify({
          site: this.#options.site,
          ...metaEntry,
        });
        this.#appendLog(metaEntry);
      }
      if (this.#webSimSession) {
        this.#webSimSession.sent(data);
      } else if (this.#webSimStarting) {
        this.#webSimBuffer.push({ dir: "out", data });
      }
      return;
    }

    // Inbound frame: start a fresh session on `roomJoined`, on a rematch `state`
    // after a completed game, or lazily on a mid-match `state`.
    if (decoded?.t === "roomJoined") {
      const seat = (decoded as { seat?: WebSimSeat }).seat;
      if (seat === 0 || seat === 1) this.#lastWebSimSeat = seat;
      this.#startWebSimSession(seat, data);
      return;
    }

    if (decoded?.t === "state") {
      const stateMsg = decoded as WebSimStateMessage;
      const isFinished = this.#webSimSession?.result !== undefined;
      const noWinner = stateMsg.view.winner === null;
      if (
        noWinner &&
        (isFinished || (!this.#webSimSession && !this.#webSimStarting))
      ) {
        const seat = this.#lastWebSimSeat ?? stateMsg.view.viewer;
        this.#lastWebSimSeat = seat;
        this.#startWebSimSession(seat, data);
        return;
      }
    }

    if (this.#webSimSession) {
      this.#webSimSession.received(data);
    } else if (this.#webSimStarting) {
      this.#webSimBuffer.push({ dir: "in", data });
    }
  }

  #startWebSimSession(
    seat: WebSimSeat | undefined,
    initialFrame: string,
  ): void {
    this.#webSimSession = undefined;
    this.#webSimBuffer = [{ dir: "in", data: initialFrame }];
    this.#webSimStarting = true;
    this.#currentGameLogs = this.#pendingRoomLine
      ? [this.#pendingRoomLine]
      : [];
    this.#pendingRoomLine = undefined;
    const mode = this.#mode;
    const decks = this.#pendingDecks;
    const level = this.#pendingLevel;
    const goFirst = this.#goFirstCounter++ % 2 === 0;

    void this.#options
      .getDecider()
      .then((decider) => {
        if (this.#mode !== mode || !this.#webSimStarting) return;
        const session = new WebSimSession({
          decider,
          mode: mode === "assist" ? "assist" : "auto",
          ...(seat !== undefined ? { seat } : {}),
          ...(decks ? { decks } : {}),
          chooseGoFirst: () => goFirst,
          autoStepGraceMs: 200,
          actionDelayMs: this.#options.actionDelayMs ?? {
            min: 450,
            max: 1100,
          },
          unknownCards,
          send: (frame) => {
            this.#options.post({ type: "send", frame });
          },
          onSuggestion: (line) => {
            this.#options.post({ type: "suggestion", line });
          },
          onLog: (entry) => {
            this.#appendLog({
              ...(level ? { level } : {}),
              ...entry,
            });
          },
          log: (text) => {
            this.#options.post({ type: "info", text });
          },
        });
        this.#webSimSession = session;
        this.#webSimStarting = false;
        void session.done.then((result) => {
          if (this.#lastWebSimSeat === undefined) {
            this.#lastWebSimSeat = result.seat;
          }
          this.#recordOutcome(result);
        });
        const pending = this.#webSimBuffer;
        this.#webSimBuffer = [];
        for (const item of pending) {
          if (item.dir === "out") session.sent(item.data);
          else session.received(item.data);
        }
        const levelSuffix = level ? ` vs ${level}` : "";
        this.#options.post({
          type: "info",
          text:
            mode === "assist"
              ? `Connected (Assist${levelSuffix})`
              : `Connected (Auto${levelSuffix})`,
        });
      })
      .catch(() => {
        this.#webSimStarting = false;
        this.#webSimBuffer = [];
      });
  }
}
