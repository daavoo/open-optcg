/**
 * Extension background worker (`service_worker` in Chrome MV3, event/background
 * `scripts` in Firefox MV3).
 *
 * Downloads and caches the latest `model-*` release + deck adapters from
 * GitHub Releases via Cache API, then runs `DeciderCore` + `OplaySession` for
 * each connected OPlayTCG tab.
 */
import {
  isCompactPack,
  type CompactAdapter,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";
import { DeciderCore } from "../table-bridge/decide-core.js";
import type { ModelLocation } from "../table-bridge/model-types.js";
import { unknownCards } from "../table-bridge/position.js";
import { OplaySession } from "../oplaytcg/session.js";
import type {
  BackgroundToContent,
  ContentToBackground,
  ExtApi,
  ExtPort,
  ExtensionMode,
} from "./messages.js";

const ext = globalThis as unknown as { browser?: ExtApi; chrome?: ExtApi };
const api: ExtApi = (ext.browser ?? ext.chrome)!;

const REPO = "daavoo/open-optcg";
const CACHE_NAME = "open-optcg-models-v1";
const MODEL_TAG_PREFIX = "model-";
const PACK_ASSET = "scorer-model.json";
const ADAPTER_ASSET = /^scorer-adapter-.+\.json$/;

interface GithubRelease {
  tag_name: string;
  draft: boolean;
  assets: { name: string; browser_download_url: string }[];
}

function runNumber(tag: string): number {
  const match = /^model-v?(\d+)/.exec(tag);
  return match ? Number(match[1]) : -1;
}

async function fetchJsonCached<T>(
  cache: Cache | undefined,
  url: string,
): Promise<T> {
  if (cache) {
    const hit = await cache.match(url);
    if (hit) return (await hit.json()) as T;
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }
  const copy = response.clone();
  const data = (await response.json()) as T;
  if (cache) await cache.put(url, copy);
  return data;
}

async function loadLatestModel(forceRefresh = false): Promise<ModelLocation> {
  const cache =
    typeof caches !== "undefined" ? await caches.open(CACHE_NAME) : undefined;

  if (!forceRefresh && cache) {
    const keys = await cache.keys();
    const manifestReq = keys
      .filter((req) => req.url.includes("/release-manifest/"))
      .sort(
        (a, b) =>
          runNumber(b.url.split("/").pop() ?? "") -
          runNumber(a.url.split("/").pop() ?? ""),
      )[0];
    if (manifestReq) {
      const cached = await cache.match(manifestReq);
      if (cached) {
        const meta = (await cached.json()) as {
          tag: string;
          packUrl: string;
          adapterUrls: string[];
        };
        const pack = await fetchJsonCached<CompactPack>(cache, meta.packUrl);
        if (isCompactPack(pack)) {
          const adapters = (
            await Promise.all(
              meta.adapterUrls.map((u) =>
                fetchJsonCached<CompactAdapter>(cache, u),
              ),
            )
          ).filter((a) => a.base === pack.source);
          return { pack, adapters, release: meta.tag };
        }
      }
    }
  }

  const releasesRes = await fetch(
    `https://api.github.com/repos/${REPO}/releases?per_page=20`,
  );
  if (!releasesRes.ok) {
    throw new Error(`GitHub releases API returned ${releasesRes.status}`);
  }
  const releases = (await releasesRes.json()) as GithubRelease[];
  const release = releases.find(
    (r) => !r.draft && r.tag_name.startsWith(MODEL_TAG_PREFIX),
  );
  if (!release) throw new Error("No model-* release found");

  const packAsset = release.assets.find((a) => a.name === PACK_ASSET);
  if (!packAsset) throw new Error(`${release.tag_name} has no ${PACK_ASSET}`);

  const adapterAssets = release.assets.filter((a) =>
    ADAPTER_ASSET.test(a.name),
  );
  const pack = await fetchJsonCached<CompactPack>(
    cache,
    packAsset.browser_download_url,
  );
  if (!isCompactPack(pack)) {
    throw new Error(`${release.tag_name} pack is not a compact pack`);
  }
  const adapters = (
    await Promise.all(
      adapterAssets.map((a) =>
        fetchJsonCached<CompactAdapter>(cache, a.browser_download_url),
      ),
    )
  ).filter((a) => a.base === pack.source);

  if (cache) {
    await cache.put(
      `https://open-optcg.local/release-manifest/${release.tag_name}`,
      new Response(
        JSON.stringify({
          tag: release.tag_name,
          packUrl: packAsset.browser_download_url,
          adapterUrls: adapterAssets.map((a) => a.browser_download_url),
        }),
      ),
    );
  }
  return { pack, adapters, release: release.tag_name };
}

let modelPromise: Promise<DeciderCore> | null = null;
let loadedLabel = "Loading model…";

function getDecider(forceRefresh = false): Promise<DeciderCore> {
  if (!modelPromise || forceRefresh) {
    loadedLabel = "Downloading model…";
    broadcastStatus(true, loadedLabel);
    modelPromise = loadLatestModel(forceRefresh)
      .then((loc) => {
        const decider = new DeciderCore(loc);
        loadedLabel = `${loc.release} (${loc.adapters.length} adapters)`;
        broadcastStatus(false, loadedLabel);
        return decider;
      })
      .catch((err: unknown) => {
        modelPromise = null;
        const msg = err instanceof Error ? err.message : String(err);
        broadcastStatus(false, loadedLabel, msg);
        throw err;
      });
  }
  return modelPromise;
}

const activePorts = new Set<ExtPort>();

function post(port: ExtPort, msg: BackgroundToContent): void {
  try {
    port.postMessage(msg);
  } catch {
    activePorts.delete(port);
  }
}

function broadcastStatus(
  loading: boolean,
  model: string,
  error?: string,
): void {
  for (const port of activePorts) {
    post(port, { type: "status", loading, model, ...(error ? { error } : {}) });
  }
}

const activateIndex = new Map<string, number>();

api.runtime.onConnect.addListener((port) => {
  if (port.name !== "oplaytcg-match") return;
  activePorts.add(port);

  let mode: ExtensionMode = "solo";
  let session: OplaySession | undefined;

  void getDecider().then(() => {
    post(port, { type: "status", loading: false, model: loadedLabel });
  });

  const startSession = async (): Promise<OplaySession | undefined> => {
    if (mode === "off") return undefined;
    const decider = await getDecider();
    const next = new OplaySession({
      decider,
      mode: mode === "assist" ? "assist" : "auto",
      playSeat: mode === "solo" ? 1 : 0,
      activateIndex,
      unknownCards,
      send: (frame) => {
        post(port, { type: "send", frame });
      },
      onSuggestion: (line) => {
        post(port, { type: "suggestion", line });
      },
      log: (text) => {
        post(port, { type: "info", text });
      },
    });
    return next;
  };

  port.onMessage.addListener((raw: unknown) => {
    const msg = raw as ContentToBackground;
    if (msg.type === "set-mode") {
      mode = msg.mode;
      session = undefined;
      post(port, {
        type: "info",
        text:
          mode === "off" ? "Paused" : `Mode: ${mode} — start or reload a match`,
      });
      return;
    }
    if (msg.type === "ping") return;
    if (msg.type === "refresh-model") {
      void getDecider(true);
      return;
    }
    if (msg.event === "open") {
      void startSession().then((created) => {
        session = created;
        if (created) {
          post(port, {
            type: "info",
            text:
              mode === "solo"
                ? "Connected (AI piloting Seat 2)"
                : mode === "assist"
                  ? "Connected (Assist active)"
                  : "Connected (AI piloting Seat 1)",
          });
        }
      });
    } else if (msg.event === "out") {
      session?.sent(msg.data);
    } else if (msg.event === "in") {
      session?.received(msg.data);
    } else {
      session = undefined;
    }
  });

  port.onDisconnect.addListener(() => {
    activePorts.delete(port);
    session = undefined;
  });
});
