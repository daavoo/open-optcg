/**
 * Page-world WebSocket tap (`world: "MAIN"`, `document_start`).
 *
 * On `optcgwebsim.com`, wraps `window.WebSocket` at `document_start` so
 * Socket.IO's initial connection is captured. On `oplaytcg.com`, waits for
 * `DOMContentLoaded`, skips Cloudflare interstitial pages and non-CPU/Solo
 * pages, and taps only `/cpu` and `/solo` sockets on `WebSocket.prototype`.
 */
import {
  detectSite,
  isAllowedOplayPage,
  isMatchSocketUrl,
} from "./match-socket.js";
import type { SiteId } from "./messages.js";

(() => {
  const MARKER = "__openOptcgUnifiedHooked";
  const win = window as unknown as Record<string, unknown>;
  if (win[MARKER]) return;
  const detected = detectSite(window.location.hostname);
  if (!detected) return;
  const site: SiteId = detected;
  win[MARKER] = true;

  const ORIGIN = window.location.origin;
  const NativeWebSocket = window.WebSocket;
  let activeSocket: WebSocket | null = null;
  const setActive = (socket: WebSocket | null): void => {
    activeSocket = socket;
  };

  const emit = (type: "open" | "in" | "out" | "close", data: string): void => {
    window.postMessage({ source: "open-optcg-hook", type, data }, ORIGIN);
  };

  const looksLikeChallenge = (): boolean =>
    document.querySelector(
      '#challenge-form, #challenge-running, #challenge-stage, script[src*="challenge-platform"], iframe[src*="challenges.cloudflare.com"]',
    ) !== null;

  const bindSendListener = (): void => {
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.origin !== ORIGIN) return;
      const msg = event.data as
        { source?: string; type?: string; frame?: string } | undefined;
      if (msg?.source !== "open-optcg-ext" || msg.type !== "send") return;
      if (
        typeof msg.frame === "string" &&
        activeSocket &&
        activeSocket.readyState === NativeWebSocket.OPEN
      ) {
        activeSocket.send(msg.frame);
      }
    });
  };

  if (site === "oplaytcg") {
    const proto = NativeWebSocket.prototype;
    const tapped = new WeakSet<WebSocket>();

    const nativeMethod = (name: string): unknown => {
      for (
        let holder: object | null = proto;
        holder !== null;
        holder = Object.getPrototypeOf(holder) as object | null
      ) {
        const descriptor = Object.getOwnPropertyDescriptor(holder, name);
        if (typeof descriptor?.value === "function") return descriptor.value;
      }
      return undefined;
    };

    const nativeSend = nativeMethod("send") as
      | ((
          this: WebSocket,
          data: string | ArrayBufferLike | Blob | ArrayBufferView,
        ) => void)
      | undefined;
    const nativeAddEventListener = nativeMethod("addEventListener") as
      | ((
          this: WebSocket,
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: boolean | AddEventListenerOptions,
        ) => void)
      | undefined;

    const startOplay = (): void => {
      if (looksLikeChallenge() || !isAllowedOplayPage(window.location.href)) {
        return;
      }
      if (
        typeof nativeSend !== "function" ||
        typeof nativeAddEventListener !== "function"
      ) {
        return;
      }

      const tap = (socket: WebSocket): void => {
        if (tapped.has(socket)) return;
        const rawUrl = socket.url;
        if (!isMatchSocketUrl("oplaytcg", rawUrl, window.location.href)) return;
        tapped.add(socket);
        setActive(socket);
        emit("open", rawUrl.split("?")[0] ?? rawUrl);
        nativeAddEventListener.call(socket, "message", (event: Event) => {
          const data = (event as MessageEvent).data as unknown;
          if (typeof data === "string") emit("in", data);
        });
        nativeAddEventListener.call(socket, "close", () => {
          if (activeSocket === socket) setActive(null);
          emit("close", "");
        });
      };

      proto.send = function (
        this: WebSocket,
        data: string | ArrayBufferLike | Blob | ArrayBufferView,
      ): void {
        tap(this);
        if (this === activeSocket && typeof data === "string") {
          emit("out", data);
        }
        nativeSend.call(this, data);
      };

      proto.addEventListener = function (
        this: WebSocket,
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ): void {
        tap(this);
        nativeAddEventListener.call(this, type, listener, options);
      };

      bindSendListener();
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", startOplay, { once: true });
    } else {
      startOplay();
    }
    return;
  }

  class TappedWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const rawUrl = String(url);
      if (isMatchSocketUrl(site, rawUrl, window.location.href)) {
        this.#tap(rawUrl);
      }
    }

    #tap(rawUrl: string): void {
      setActive(this);
      emit("open", rawUrl.split("?")[0] ?? rawUrl);
      this.addEventListener("message", (event) => {
        if (typeof event.data === "string") emit("in", event.data);
      });
      this.addEventListener("close", () => {
        if (activeSocket === this) setActive(null);
        emit("close", "");
      });
    }

    override send(
      data: string | Blob | ArrayBufferView<ArrayBuffer> | ArrayBuffer,
    ): void {
      if (this === activeSocket && typeof data === "string") {
        emit("out", data);
      }
      super.send(data);
    }
  }

  window.WebSocket = TappedWebSocket;
  bindSendListener();
})();
