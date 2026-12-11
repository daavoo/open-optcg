/**
 * Isolated-world content script (`world: "ISOLATED"`, `document_start`).
 *
 * Bridges `hook.ts` (`window.postMessage`) to `background.ts` (`runtime.connect`)
 * and renders a compact floating HUD over OPlayTCG for choosing Solo/Assist/Auto
 * mode and viewing model status and move suggestions.
 */
import type {
  BackgroundToContent,
  ContentToBackground,
  ExtApi,
  ExtPort,
  ExtensionMode,
} from "./messages.js";

const ext = globalThis as unknown as { browser?: ExtApi; chrome?: ExtApi };
const api: ExtApi = (ext.browser ?? ext.chrome)!;

const ORIGIN = window.location.origin;
const STORAGE_KEY = "openOptcgMode";

function defaultModeForUrl(): ExtensionMode {
  const params = new URLSearchParams(window.location.search);
  if (params.get("solo") === "1") return "solo";
  if (params.get("cpu") === "1") return "assist";
  return "solo";
}

let currentMode: ExtensionMode = defaultModeForUrl();
let modelText = "Loading model…";
let suggestionText = "Idle — open a Solo or CPU match";

let port: ExtPort | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

function connectPort(): ExtPort {
  if (port) return port;
  const next = api.runtime.connect({ name: "oplaytcg-match" });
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
    mode: currentMode,
  } satisfies ContentToBackground);
  port = next;
  return next;
}

function sendToBackground(msg: ContentToBackground): void {
  try {
    connectPort().postMessage(msg);
  } catch {
    port = null;
    connectPort().postMessage(msg);
  }
}

window.addEventListener("message", (event: MessageEvent) => {
  if (event.origin !== ORIGIN) return;
  const msg = event.data as
    | { source?: string; type?: "open" | "in" | "out" | "close"; data?: string }
    | undefined;
  if (msg?.source !== "open-optcg-hook" || !msg.type) return;
  sendToBackground({
    type: "socket",
    event: msg.type,
    data: msg.data ?? "",
    url: window.location.href,
  });
});

let hudRoot: HTMLDivElement | null = null;
let statusEl: HTMLDivElement | null = null;
let suggestionEl: HTMLDivElement | null = null;
let modeSelect: HTMLSelectElement | null = null;

function ensureHud(): void {
  const body = document.body as HTMLElement | null;
  if (hudRoot || !body) return;
  const root = document.createElement("div");
  root.id = "open-optcg-ext-hud";
  root.style.cssText =
    "position:fixed;top:10px;right:12px;z-index:2147483647;" +
    "background:rgba(17,24,39,0.92);color:#f9fafb;border:1px solid rgba(255,255,255,0.14);" +
    "border-radius:10px;padding:8px 12px;font:500 12px/1.4 system-ui,-apple-system,sans-serif;" +
    "box-shadow:0 8px 24px rgba(0,0,0,0.35);max-width:340px;backdrop-filter:blur(6px)";

  const header = document.createElement("div");
  header.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px";

  const title = document.createElement("span");
  title.textContent = "Open-OPTCG";
  title.style.cssText = "font-weight:700;letter-spacing:0.01em;color:#6cc3b1";

  const select = document.createElement("select");
  select.style.cssText =
    "background:#1f2937;color:#f9fafb;border:1px solid #374151;border-radius:6px;" +
    "padding:2px 6px;font:600 11px system-ui;cursor:pointer";
  for (const [value, label] of [
    ["solo", "Solo (AI = P2)"],
    ["assist", "Assist (Suggest)"],
    ["auto", "Auto (AI = P1)"],
    ["off", "Off"],
  ] as const) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    select.appendChild(opt);
  }
  select.value = currentMode;
  select.addEventListener("change", () => {
    currentMode = select.value as ExtensionMode;
    void api.storage?.local?.set({ [STORAGE_KEY]: currentMode });
    sendToBackground({ type: "set-mode", mode: currentMode });
  });

  const refreshBtn = document.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.textContent = "↻";
  refreshBtn.title = "Check for newer model release";
  refreshBtn.style.cssText =
    "background:#1f2937;color:#d1d5db;border:1px solid #374151;border-radius:6px;" +
    "padding:2px 6px;font:600 11px system-ui;cursor:pointer";
  refreshBtn.addEventListener("click", () => {
    sendToBackground({ type: "refresh-model" });
  });

  header.append(title, select, refreshBtn);

  const status = document.createElement("div");
  status.style.cssText = "font-size:11px;color:#9ca3af;margin-bottom:2px";

  const suggestion = document.createElement("div");
  suggestion.style.cssText =
    "font-size:12px;font-weight:600;color:#f3f4f6;word-break:break-word";

  root.append(header, status, suggestion);
  document.body.appendChild(root);

  hudRoot = root;
  statusEl = status;
  suggestionEl = suggestion;
  modeSelect = select;
  renderHud();
}

function renderHud(): void {
  if (!hudRoot) ensureHud();
  if (modeSelect && modeSelect.value !== currentMode) {
    modeSelect.value = currentMode;
  }
  if (statusEl) statusEl.textContent = modelText;
  if (suggestionEl) suggestionEl.textContent = suggestionText;
}

if (api.storage?.local) {
  api.storage.local.get([STORAGE_KEY], (res) => {
    const saved = res[STORAGE_KEY] as ExtensionMode | undefined;
    if (saved) currentMode = saved;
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
