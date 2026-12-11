/**
 * Shared message types between the isolated-world content script and the
 * extension background script.
 */
export type ExtensionMode = "solo" | "assist" | "auto" | "off";

export interface ExtPort {
  name: string;
  postMessage(message: unknown): void;
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export interface ExtApi {
  runtime: {
    connect(connectInfo: { name: string }): ExtPort;
    onConnect: { addListener(cb: (port: ExtPort) => void): void };
  };
  storage?: {
    local?: {
      get(
        keys: string[],
        callback: (result: Record<string, unknown>) => void,
      ): void;
      set(items: Record<string, unknown>): Promise<void> | void;
    };
  };
}

export type ContentToBackground =
  | {
      type: "socket";
      event: "open" | "in" | "out" | "close";
      data: string;
      url: string;
    }
  | { type: "set-mode"; mode: ExtensionMode }
  | { type: "refresh-model" }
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
  | { type: "info"; text: string };
