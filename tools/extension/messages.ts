/**
 * Shared types between the isolated-world content script, the page-world hook,
 * the tab controller, and the extension background script.
 */
export type SiteId = "oplaytcg" | "optcgwebsim";

export type ExtensionMode = "solo" | "assist" | "auto" | "off";

export interface SessionStats {
  games: number;
  wins: number;
  losses: number;
  aborted: number;
  firstGames: number;
  firstWins: number;
  rejects: number;
  fallbacks: number;
}

export interface ExtPort {
  name: string;
  postMessage(message: unknown): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface ExtTab {
  id?: number;
  url?: string;
}

export interface ExtApi {
  runtime: {
    connect(connectInfo: { name: string }): ExtPort;
    onConnect: { addListener(cb: (port: ExtPort) => void): void };
    sendMessage?(message: unknown): Promise<unknown> | undefined;
    onMessage?: {
      addListener(
        cb: (
          message: unknown,
          sender: unknown,
          sendResponse: (response?: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  };
  action?: {
    setBadgeText(details: { text: string }): Promise<void> | undefined;
    setBadgeBackgroundColor(details: {
      color: string;
    }): Promise<void> | undefined;
  };
  tabs?: {
    query(
      queryInfo: { active?: boolean; currentWindow?: boolean },
      callback?: (tabs: ExtTab[]) => void,
    ): Promise<ExtTab[]> | undefined;
    sendMessage(
      tabId: number,
      message: unknown,
      callback?: (response: unknown) => void,
    ): Promise<unknown> | undefined;
  };
  storage?: {
    local?: {
      get(
        keys: string[],
        callback?: (result: Record<string, unknown>) => void,
      ): Promise<Record<string, unknown>> | undefined;
      set(items: Record<string, unknown>): Promise<void> | undefined;
    };
    onChanged?: {
      addListener(
        cb: (
          changes: Record<string, { newValue?: unknown }>,
          areaName?: string,
        ) => void,
      ): void;
    };
  };
  downloads?: {
    download(options: {
      url: string;
      filename: string;
      saveAs?: boolean;
    }): Promise<number> | undefined;
  };
}

export type MetaWindow = "d7" | "d30" | "fmt";

export type MetaScope = "ranked" | "top20" | "casual" | "all";

export interface ReplayHarvestStatus {
  state: "idle" | "history" | "tickets" | "done" | "error";
  done?: number;
  total?: number;
  skipped?: number;
  filename?: string;
  error?: string;
  at: number;
}

export interface MetaStatsStatus {
  state: "idle" | "slice" | "decks" | "done" | "error";
  leaders?: number;
  gamesAnalyzed?: number;
  decksIncluded?: boolean;
  filename?: string;
  error?: string;
  at: number;
}

export type PopupToContent =
  | {
      type: "harvest-replay-tickets";
      downloadAll: boolean;
      maxPages: number;
      knownIds: string[];
    }
  | {
      type: "download-meta-stats";
      window: MetaWindow;
      scope: MetaScope;
      includeDecks: boolean;
    };

export interface ReplayHarvestResponse {
  ok: boolean;
  count?: number;
  skipped?: number;
  filename?: string;
  error?: string;
}

export interface MetaStatsResponse {
  ok: boolean;
  leaders?: number;
  gamesAnalyzed?: number;
  decksIncluded?: boolean;
  filename?: string;
  error?: string;
}

export type ReplayBadgeMessage = {
  type: "replay-badge";
  text: string;
  color: string;
};

export type ContentToBackground =
  | {
      type: "socket";
      site: SiteId;
      event: "open" | "in" | "out" | "close";
      data: string;
      url: string;
    }
  | { type: "set-mode"; site: SiteId; mode: ExtensionMode }
  | { type: "set-auto-download"; enabled: boolean }
  | { type: "refresh-model" }
  | { type: "export-logs" }
  | { type: "clear-logs" }
  | { type: "ping" };

export type BackgroundToContent =
  | { type: "send"; frame: string }
  | {
      type: "status";
      model: string;
      loading: boolean;
      error?: string;
    }
  | { type: "suggestion"; line: string; value?: number }
  | { type: "stats"; stats: SessionStats }
  | { type: "logs"; filename: string; content: string }
  | { type: "info"; text: string };
