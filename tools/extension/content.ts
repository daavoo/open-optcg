/**
 * Isolated-world content script (`world: "ISOLATED"`, `document_start`).
 *
 * Bridges `hook.ts` (`window.postMessage`) to `background.ts`
 * (`runtime.connect`) and renders a compact floating HUD over both
 * `oplaytcg.com` and `optcgwebsim.com` with mode selection, live move
 * suggestions, W-L / turn-order stats, and JSONL log download.
 */
import { detectSite, isAllowedOplayPage } from "./match-socket.js";
import type {
  BackgroundToContent,
  ContentToBackground,
  ExtApi,
  ExtPort,
  ExtensionMode,
  MetaStatsResponse,
  MetaStatsStatus,
  PopupToContent,
  ReplayBadgeMessage,
  ReplayHarvestResponse,
  ReplayHarvestStatus,
  SessionStats,
  SiteId,
} from "./messages.js";
import {
  META_STATS_STATUS_STORAGE_KEY,
  harvestMetaStats,
} from "./meta-stats.js";
import {
  REPLAY_IDS_STORAGE_KEY,
  REPLAY_STATUS_STORAGE_KEY,
  harvestReplayTickets,
} from "./replay-tickets.js";

const ext = globalThis as unknown as { browser?: ExtApi; chrome?: ExtApi };
const api: ExtApi = (ext.browser ?? ext.chrome)!;

const SITE: SiteId | undefined = detectSite(window.location.hostname);

const downloadBlob = (
  filename: string,
  content: string,
  mimeType: string,
): void => {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 5000);
};

const readStoredReplayIds = async (): Promise<string[]> => {
  const storage = api.storage?.local;
  if (!storage) return [];
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: Record<string, unknown> | undefined): void => {
      if (settled) return;
      settled = true;
      const raw = result?.[REPLAY_IDS_STORAGE_KEY];
      resolve(
        Array.isArray(raw)
          ? raw.filter((v): v is string => typeof v === "string")
          : [],
      );
    };
    try {
      const maybePromise = storage.get([REPLAY_IDS_STORAGE_KEY], (res) => {
        done(res);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        void maybePromise.then(done, () => {
          done(undefined);
        });
      }
    } catch {
      done(undefined);
    }
  });
};

const postActionBadge = (text: string, color: string): void => {
  if (!api.runtime.sendMessage) return;
  try {
    const res = api.runtime.sendMessage({
      type: "replay-badge",
      text,
      color,
    } satisfies ReplayBadgeMessage);
    if (res && typeof res.catch === "function") {
      void res.catch(() => undefined);
    }
  } catch {
    /* badge updates are best-effort */
  }
};

const postReplayBadge = (status: ReplayHarvestStatus): void => {
  const text =
    status.state === "tickets" && status.total
      ? `${status.done ?? 0}/${status.total}`
      : status.state === "done"
        ? "✓"
        : status.state === "error"
          ? "!"
          : status.state === "history"
            ? "…"
            : "";
  const color = status.state === "error" ? "#b00020" : "#1f6f62";
  postActionBadge(text, color);
};

const saveReplayStatus = (status: ReplayHarvestStatus): void => {
  try {
    void api.storage?.local?.set({ [REPLAY_STATUS_STORAGE_KEY]: status });
  } catch {
    /* status persistence is best-effort */
  }
  postReplayBadge(status);
};

const saveMetaStatsStatus = (status: MetaStatsStatus): void => {
  try {
    void api.storage?.local?.set({ [META_STATS_STATUS_STORAGE_KEY]: status });
  } catch {
    /* status persistence is best-effort */
  }
  const text =
    status.state === "done"
      ? "✓"
      : status.state === "error"
        ? "!"
        : status.state === "slice" || status.state === "decks"
          ? "…"
          : "";
  const color = status.state === "error" ? "#b00020" : "#1f6f62";
  postActionBadge(text, color);
};

if (SITE === "oplaytcg" && api.runtime.onMessage) {
  let harvestInFlight = false;
  let metaInFlight = false;
  api.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const msg = raw as PopupToContent | undefined;
    if (msg?.type === "download-meta-stats") {
      if (metaInFlight) {
        sendResponse({
          ok: false,
          error: "A meta stats download is already running in this tab.",
        } satisfies MetaStatsResponse);
        return undefined;
      }
      metaInFlight = true;
      void (async () => {
        try {
          const result = await harvestMetaStats({
            window: msg.window,
            scope: msg.scope,
            includeDecks: msg.includeDecks,
            onProgress: saveMetaStatsStatus,
          });
          downloadBlob(
            result.filename,
            JSON.stringify(result.bundle),
            "application/json",
          );
          saveMetaStatsStatus({
            state: "done",
            leaders: result.bundle.leaders.length,
            gamesAnalyzed: result.bundle.gamesAnalyzed,
            decksIncluded: msg.includeDecks,
            filename: result.filename,
            at: Date.now(),
          });
          sendResponse({
            ok: true,
            leaders: result.bundle.leaders.length,
            gamesAnalyzed: result.bundle.gamesAnalyzed,
            decksIncluded: msg.includeDecks,
            filename: result.filename,
          } satisfies MetaStatsResponse);
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          saveMetaStatsStatus({ state: "error", error, at: Date.now() });
          sendResponse({ ok: false, error } satisfies MetaStatsResponse);
        } finally {
          metaInFlight = false;
        }
      })();
      return true;
    }
    if (msg?.type !== "harvest-replay-tickets") return undefined;
    if (harvestInFlight) {
      sendResponse({
        ok: false,
        error: "A replay download is already running in this tab.",
      } satisfies ReplayHarvestResponse);
      return undefined;
    }
    harvestInFlight = true;
    void (async () => {
      try {
        const storedIds = await readStoredReplayIds();
        const knownSet = new Set<string>([...storedIds, ...msg.knownIds]);
        const result = await harvestReplayTickets({
          knownIds: knownSet,
          maxPages: msg.maxPages,
          downloadAll: msg.downloadAll,
          onProgress: saveReplayStatus,
        });
        let filename: string | undefined;
        if (result.matches.length > 0) {
          filename = `oplaytcg-replay-tickets-${result.generatedAt.slice(0, 10)}.json`;
          downloadBlob(
            filename,
            JSON.stringify({
              generatedAt: result.generatedAt,
              matches: result.matches,
            }),
            "application/json",
          );
          const merged = [...new Set([...knownSet, ...result.newIds])];
          try {
            void api.storage?.local?.set({
              [REPLAY_IDS_STORAGE_KEY]: merged,
            });
          } catch {
            /* best-effort persistence */
          }
        }
        saveReplayStatus({
          state: "done",
          done: result.matches.length,
          total: result.matches.length,
          skipped: result.skipped,
          ...(filename ? { filename } : {}),
          at: Date.now(),
        });
        sendResponse({
          ok: true,
          count: result.matches.length,
          skipped: result.skipped,
          ...(filename ? { filename } : {}),
        } satisfies ReplayHarvestResponse);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        saveReplayStatus({ state: "error", error, at: Date.now() });
        sendResponse({ ok: false, error } satisfies ReplayHarvestResponse);
      } finally {
        harvestInFlight = false;
      }
    })();
    return true;
  });
}

if (SITE && (SITE !== "oplaytcg" || isAllowedOplayPage(window.location.href))) {
  const site: SiteId = SITE;
  const ORIGIN = window.location.origin;
  const oplaySubMode =
    site === "oplaytcg"
      ? new URLSearchParams(window.location.search).get("solo") === "1"
        ? "solo"
        : "cpu"
      : null;
  const STORAGE_KEY = oplaySubMode
    ? `openOptcgMode:oplaytcg:${oplaySubMode}`
    : `openOptcgMode:${site}`;
  const AUTO_DOWNLOAD_KEY = "openOptcgAutoDownload";
  let autoDownload = true;

  const modeOptions: readonly (readonly [ExtensionMode, string])[] =
    site === "oplaytcg"
      ? oplaySubMode === "solo"
        ? [
            ["solo", "Solo (AI = P2)"],
            ["assist", "Assist (Suggest)"],
            ["auto", "Auto (AI = P1)"],
            ["off", "Off"],
          ]
        : [
            ["assist", "Assist (Suggest)"],
            ["auto", "Auto (AI = P1)"],
            ["off", "Off"],
          ]
      : [
          ["assist", "Assist (Suggest)"],
          ["auto", "Auto (Play AI)"],
          ["off", "Off"],
        ];

  const defaultModeForSite = (): ExtensionMode => {
    if (oplaySubMode === "solo") return "solo";
    return "assist";
  };

  const isChallengePage = (): boolean =>
    document.querySelector(
      '#challenge-form, #challenge-running, #challenge-stage, script[src*="challenge-platform"], iframe[src*="challenges.cloudflare.com"]',
    ) !== null;

  let currentMode: ExtensionMode = defaultModeForSite();
  let modelText = "Loading model…";
  let suggestionText =
    site === "oplaytcg"
      ? "Idle — open a Solo or CPU match"
      : "Idle — start an AI match";
  let statsText = "";

  let port: ExtPort | null = null;
  let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

  const formatStats = (stats: SessionStats): string => {
    if (stats.games === 0) return "";
    const secondGames = stats.games - stats.aborted - stats.firstGames;
    const secondWins = stats.wins - stats.firstWins;
    const parts = [
      `${stats.wins}-${stats.losses}${stats.aborted > 0 ? ` (${stats.aborted} abd)` : ""}`,
      `1st ${stats.firstWins}/${stats.firstGames}`,
      `2nd ${Math.max(0, secondWins)}/${Math.max(0, secondGames)}`,
    ];
    if (stats.rejects > 0 || stats.fallbacks > 0) {
      parts.push(`rej ${stats.rejects} · fb ${stats.fallbacks}`);
    }
    return parts.join(" · ");
  };

  const downloadJsonl = (filename: string, content: string): void => {
    downloadBlob(filename, content, "application/x-ndjson");
  };

  const connectPort = (): ExtPort => {
    if (port) return port;
    const next = api.runtime.connect({ name: "open-optcg-match" });
    if (keepaliveTimer) clearInterval(keepaliveTimer);
    keepaliveTimer = setInterval(() => {
      try {
        next.postMessage({ type: "ping" } satisfies ContentToBackground);
      } catch {
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    }, 20_000);
    next.onMessage.addListener((raw: unknown) => {
      const msg = raw as BackgroundToContent;
      if (msg.type === "send") {
        window.postMessage(
          { source: "open-optcg-ext", type: "send", frame: msg.frame },
          ORIGIN,
        );
      } else if (msg.type === "status") {
        modelText = msg.error
          ? `Error: ${msg.error}`
          : msg.loading
            ? msg.model
            : `Model: ${msg.model}`;
        renderHud();
      } else if (msg.type === "suggestion") {
        suggestionText = msg.line;
        renderHud();
      } else if (msg.type === "stats") {
        statsText = formatStats(msg.stats);
        renderHud();
      } else if (msg.type === "logs") {
        if (!msg.content) {
          suggestionText = "No logs recorded yet";
          renderHud();
        } else {
          downloadJsonl(msg.filename, msg.content);
        }
      } else {
        suggestionText = msg.text;
        renderHud();
      }
    });
    next.onDisconnect.addListener(() => {
      if (port === next) port = null;
    });
    next.postMessage({
      type: "set-mode",
      site,
      mode: currentMode,
    } satisfies ContentToBackground);
    next.postMessage({
      type: "set-auto-download",
      enabled: autoDownload,
    } satisfies ContentToBackground);
    port = next;
    return next;
  };

  const sendToBackground = (msg: ContentToBackground): void => {
    try {
      connectPort().postMessage(msg);
    } catch {
      port = null;
      connectPort().postMessage(msg);
    }
  };

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.origin !== ORIGIN) return;
    const msg = event.data as
      | {
          source?: string;
          type?: "open" | "in" | "out" | "close";
          data?: string;
        }
      | undefined;
    if (msg?.source !== "open-optcg-hook" || !msg.type) return;
    sendToBackground({
      type: "socket",
      site,
      event: msg.type,
      data: msg.data ?? "",
      url: window.location.href,
    });
  });

  let hudRoot: HTMLDivElement | null = null;
  let statusEl: HTMLDivElement | null = null;
  let suggestionEl: HTMLDivElement | null = null;
  let statsEl: HTMLDivElement | null = null;
  let modeSelect: HTMLSelectElement | null = null;
  let autoLogCheckbox: HTMLInputElement | null = null;

  const ensureHud = (): void => {
    const body = document.body as HTMLElement | null;
    if (hudRoot || !body || isChallengePage()) return;
    const root = document.createElement("div");
    root.id = "open-optcg-ext-hud";
    root.style.cssText =
      "position:fixed;top:10px;right:12px;z-index:2147483647;" +
      "background:rgba(17,24,39,0.92);color:#f9fafb;border:1px solid rgba(255,255,255,0.14);" +
      "border-radius:10px;padding:8px 12px;font:500 12px/1.4 system-ui,-apple-system,sans-serif;" +
      "box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:360px;backdrop-filter:blur(6px)";

    const header = document.createElement("div");
    header.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px";

    const title = document.createElement("span");
    title.textContent = "Open-OPTCG";
    title.style.cssText =
      "font-weight:700;letter-spacing:0.01em;color:#6cc3b1;white-space:nowrap";

    const select = document.createElement("select");
    select.style.cssText =
      "background:#1f2937;color:#f9fafb;border:1px solid #374151;border-radius:6px;" +
      "padding:2px 6px;font:600 11px system-ui;cursor:pointer";
    for (const [value, label] of modeOptions) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    }
    if (!modeOptions.some(([v]) => v === currentMode)) {
      currentMode = modeOptions[0]![0];
    }
    select.value = currentMode;
    select.addEventListener("change", () => {
      currentMode = select.value as ExtensionMode;
      void api.storage?.local?.set({ [STORAGE_KEY]: currentMode });
      sendToBackground({ type: "set-mode", site, mode: currentMode });
    });

    const btnStyle =
      "background:#1f2937;color:#d1d5db;border:1px solid #374151;border-radius:6px;" +
      "padding:2px 6px;font:600 11px system-ui;cursor:pointer";

    const logBtn = document.createElement("button");
    logBtn.type = "button";
    logBtn.textContent = "Log";
    logBtn.title = "Download recorded session logs (.jsonl)";
    logBtn.style.cssText = btnStyle;
    logBtn.addEventListener("click", () => {
      sendToBackground({ type: "export-logs" });
    });

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.textContent = "↻";
    refreshBtn.title = "Check for newer model release";
    refreshBtn.style.cssText = btnStyle;
    refreshBtn.addEventListener("click", () => {
      sendToBackground({ type: "refresh-model" });
    });

    header.append(title, select, logBtn, refreshBtn);

    const status = document.createElement("div");
    status.style.cssText = "font-size:11px;color:#9ca3af;margin-bottom:2px";

    const suggestion = document.createElement("div");
    suggestion.style.cssText =
      "font-size:12px;font-weight:600;color:#f3f4f6;word-break:break-word";

    const stats = document.createElement("div");
    stats.style.cssText =
      "font-size:11px;color:#6cc3b1;margin-top:2px;display:none";

    const footer = document.createElement("div");
    footer.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;margin-top:4px;font-size:10px;color:#9ca3af";

    const autoLogLabel = document.createElement("label");
    autoLogLabel.style.cssText =
      "display:flex;align-items:center;gap:4px;cursor:pointer;user-select:none";
    const autoLogInput = document.createElement("input");
    autoLogInput.type = "checkbox";
    autoLogInput.checked = autoDownload;
    autoLogInput.style.cssText = "margin:0;cursor:pointer";
    autoLogInput.addEventListener("change", () => {
      autoDownload = autoLogInput.checked;
      void api.storage?.local?.set({ [AUTO_DOWNLOAD_KEY]: autoDownload });
      sendToBackground({
        type: "set-auto-download",
        enabled: autoDownload,
      });
    });
    autoLogLabel.append(autoLogInput, document.createTextNode("Auto-log"));
    footer.append(autoLogLabel);

    root.append(header, status, suggestion, stats, footer);
    document.body.appendChild(root);

    hudRoot = root;
    statusEl = status;
    suggestionEl = suggestion;
    statsEl = stats;
    modeSelect = select;
    autoLogCheckbox = autoLogInput;
    renderHud();
  };

  const renderHud = (): void => {
    if (!hudRoot) ensureHud();
    if (modeSelect && modeSelect.value !== currentMode) {
      modeSelect.value = currentMode;
    }
    if (autoLogCheckbox && autoLogCheckbox.checked !== autoDownload) {
      autoLogCheckbox.checked = autoDownload;
    }
    if (statusEl) statusEl.textContent = modelText;
    if (suggestionEl) suggestionEl.textContent = suggestionText;
    if (statsEl) {
      statsEl.textContent = statsText;
      statsEl.style.display = statsText ? "block" : "none";
    }
  };

  if (api.storage?.local) {
    void api.storage.local.get([STORAGE_KEY, AUTO_DOWNLOAD_KEY], (res) => {
      const saved = res[STORAGE_KEY];
      if (typeof saved === "string" && modeOptions.some(([v]) => v === saved)) {
        currentMode = saved as ExtensionMode;
      }
      if (typeof res[AUTO_DOWNLOAD_KEY] === "boolean") {
        autoDownload = res[AUTO_DOWNLOAD_KEY];
      }
      connectPort();
      renderHud();
    });
  } else {
    connectPort();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      ensureHud();
    });
  } else {
    ensureHud();
  }
}
