/**
 * optcgwebsim.com's web client, driven from Playwright: taps the Socket.IO v4
 * `/socket.io/` WebSocket before the app loads so `WebSimSession` sees every
 * `"msg"` frame and can send actions or room-creation messages on the same
 * Cloudflare-authenticated connection.
 */
import { mkdirSync } from "node:fs";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import {
  encodeSocketIoMsg,
  type WebSimAiLevel,
  type WebSimClientMessage,
  type WebSimDeck,
} from "./protocol.js";
import { parseDeckText } from "./table.js";

export const ORIGIN = "https://optcgwebsim.com";

const PAGE_HOOK = `(() => {
  const Native = window.WebSocket;
  class Tapped extends Native {
    constructor(url, protocols) {
      super(url, protocols);
      let isGameSocket = false;
      try {
        const parsed = new URL(String(url), window.location.href);
        isGameSocket =
          parsed.hostname === "optcgwebsim.com" &&
          parsed.pathname.startsWith("/socket.io/");
      } catch {}
      if (isGameSocket) {
        window.__wsSocket = this;
        window.__wsFrame("open", String(url).split("?")[0]);
        this.addEventListener("message", (event) => {
          if (typeof event.data === "string") window.__wsFrame("in", event.data);
        });
        this.addEventListener("close", () => window.__wsFrame("close", ""));
      }
    }
    send(data) {
      if (this === window.__wsSocket && typeof data === "string") {
        window.__wsFrame("out", data);
      }
      return super.send(data);
    }
  }
  window.WebSocket = Tapped;
  window.__wsSend = (frame) => {
    const socket = window.__wsSocket;
    if (!socket || socket.readyState !== 1) return false;
    socket.send(frame);
    return true;
  };
  window.__wsOpen = () => Boolean(window.__wsSocket && window.__wsSocket.readyState === 1);
})();`;

export type FrameListener = (
  direction: "open" | "in" | "out" | "close",
  data: string,
) => void;

export interface WebSimBrowser {
  context: BrowserContext;
  page: Page;
  listen(listener: FrameListener): void;
  send(frame: string): Promise<void>;
  waitForSocket(timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

export async function openBrowser(options: {
  profileDir: string;
  headless: boolean;
}): Promise<WebSimBrowser> {
  mkdirSync(options.profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(options.profileDir, {
    headless: options.headless,
    viewport: { width: 1440, height: 900 },
  });
  let listener: FrameListener = () => {};
  await context.exposeBinding(
    "__wsFrame",
    (_source, direction: string, data: string) => {
      listener(direction as Parameters<FrameListener>[0], data);
    },
  );
  await context.addInitScript(PAGE_HOOK);
  const page = context.pages()[0] ?? (await context.newPage());
  page.on("dialog", (dialog) => {
    void dialog.accept();
  });

  return {
    context,
    page,
    listen(next) {
      listener = next;
    },
    async send(frame) {
      const sent = await page.evaluate(
        (value) =>
          (window as unknown as { __wsSend: (f: string) => boolean }).__wsSend(
            value,
          ),
        frame,
      );
      if (!sent) throw new Error("the game socket is not open");
    },
    async waitForSocket(timeoutMs = 20000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const ready = await page.evaluate(() =>
          (window as unknown as { __wsOpen: () => boolean }).__wsOpen(),
        );
        if (ready) return;
        await page.waitForTimeout(200);
      }
      throw new Error("timed out waiting for optcgwebsim game socket");
    },
    async close() {
      await context.close();
    },
  };
}

export async function visit(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
}

export async function showSuggestion(page: Page, line: string): Promise<void> {
  await page.evaluate((text) => {
    let banner = document.getElementById("__oo-websim-banner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "__oo-websim-banner";
      banner.style.cssText =
        "position:fixed;left:12px;bottom:12px;z-index:2147483647;" +
        "max-width:480px;padding:8px 12px;border-radius:8px;" +
        "background:rgba(15,23,42,0.92);color:#f8fafc;font:13px/1.4 system-ui,sans-serif;" +
        "border:1px solid rgba(148,163,184,0.4);pointer-events:none;";
      document.body.appendChild(banner);
    }
    banner.textContent = text;
  }, line);
}

export async function startAiMatch(
  browser: WebSimBrowser,
  options: {
    name: string;
    deck: WebSimDeck;
    aiDeck: WebSimDeck;
    level: WebSimAiLevel;
    format?: string;
  },
): Promise<void> {
  await browser.waitForSocket();
  const format = options.format;
  let createMsg: WebSimClientMessage;
  if (options.level === "ultra") {
    createMsg = {
      t: "createUltraRoom",
      name: options.name,
      deck: options.deck,
      aiDeck: options.aiDeck,
      ...(format === "op18" ? { op18: true } : {}),
      ...(format === "postban" ? { postban: true } : {}),
    };
  } else {
    const grandLine =
      format === "postban"
        ? { postban: true }
        : format === "op18"
          ? { op18: true }
          : format === "heroines"
            ? { heroines: true }
            : undefined;
    createMsg = {
      t: "createAiRoom",
      name: options.name,
      deck: options.deck,
      aiDeck: options.aiDeck,
      pro: options.level === "pro",
      level: options.level,
      ...(grandLine ? { grandLine } : {}),
    };
  }
  await browser.send(encodeSocketIoMsg(createMsg));
  if (options.level !== "ultra") {
    await browser.send(
      encodeSocketIoMsg({ t: "aiPace", slow: false, learn: false }),
    );
  }
}

export interface MetaDeckEntry {
  leader: string;
  deck: WebSimDeck;
  event: string;
}

export async function fetchMetaDecks(
  page: Page,
  format = "postban",
): Promise<MetaDeckEntry[]> {
  const payload = await page.evaluate(async (fmt) => {
    const res = await fetch(`/api/meta?f=${encodeURIComponent(fmt)}`);
    if (!res.ok) throw new Error(`/api/meta?f=${fmt} returned ${res.status}`);
    return (await res.json()) as {
      leaders?: {
        ld: string;
        lists?: { ev?: string; text: string }[];
      }[];
    };
  }, format);

  const out: MetaDeckEntry[] = [];
  for (const leader of payload.leaders ?? []) {
    const first = leader.lists?.[0];
    if (!first?.text) continue;
    try {
      const deck = parseDeckText(first.text);
      out.push({ leader: leader.ld, deck, event: first.ev ?? "" });
    } catch {
      // Skip malformed lists.
    }
  }
  return out;
}
