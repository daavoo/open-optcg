/**
 * Page-world WebSocket tap (`world: "MAIN"`, `document_start`).
 *
 * Wraps `window.WebSocket` before OPlayTCG's client bundle loads so every match
 * socket to `coliseum.oplaytcg.com` (`/cpu`, `/solo`, ...) forwards its frames
 * to `content.ts` and accepts outbound intents from it.
 */
(() => {
  const MARKER = "__openOptcgHooked";
  const win = window as unknown as Record<string, unknown>;
  if (win[MARKER]) return;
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

  class TappedWebSocket extends NativeWebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const rawUrl = String(url);
      if (rawUrl.includes("coliseum.oplaytcg.com/")) {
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
})();
