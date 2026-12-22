/**
 * Unified MV3 background worker (`service_worker` in Chrome MV3, background
 * `scripts` in Firefox MV3).
 *
 * Downloads and caches the latest `model-*` release + deck adapters from
 * GitHub Releases via Cache API, then creates a `TabController` per connected
 * OPlayTCG or optcgwebsim tab.
 */
import {
  isCompactPack,
  type CompactAdapter,
  type CompactPack,
} from "@one-piece-sim/agents/scorer";
import { DeciderCore } from "../table-bridge/decide-core.js";
import type { ModelLocation } from "../table-bridge/model-types.js";
import { TabController } from "./controller.js";
import type {
  BackgroundToContent,
  ContentToBackground,
  ExtApi,
  ExtPort,
  ReplayBadgeMessage,
  SiteId,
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
  forceRefresh = false,
): Promise<T> {
  if (cache && !forceRefresh) {
    const hit = await cache.match(url);
    if (hit) return (await hit.json()) as T;
  }
  const response = await fetch(
    url,
    forceRefresh ? { cache: "no-store" } : undefined,
  );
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
  const release = releases
    .filter((r) => !r.draft && r.tag_name.startsWith(MODEL_TAG_PREFIX))
    .sort((a, b) => runNumber(b.tag_name) - runNumber(a.tag_name))[0];
  if (!release) throw new Error("No model-* release found");

  const packAsset = release.assets.find((a) => a.name === PACK_ASSET);
  if (!packAsset) throw new Error(`${release.tag_name} has no ${PACK_ASSET}`);

  const adapterAssets = release.assets.filter((a) =>
    ADAPTER_ASSET.test(a.name),
  );
  const pack = await fetchJsonCached<CompactPack>(
    cache,
    packAsset.browser_download_url,
    forceRefresh,
  );
  if (!isCompactPack(pack)) {
    throw new Error(`${release.tag_name} pack is not a compact pack`);
  }
  const adapters = (
    await Promise.all(
      adapterAssets.map((a) =>
        fetchJsonCached<CompactAdapter>(
          cache,
          a.browser_download_url,
          forceRefresh,
        ),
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
const activateIndex = new Map<string, number>();

function postTo(port: ExtPort, msg: BackgroundToContent): void {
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
    postTo(port, {
      type: "status",
      loading,
      model,
      ...(error ? { error } : {}),
    });
  }
}

api.runtime.onConnect.addListener((port) => {
  if (port.name !== "open-optcg-match") return;
  activePorts.add(port);

  let controller: TabController | undefined;
  let controllerSite: SiteId | undefined;

  const ensureController = (site: SiteId): TabController => {
    if (controller && controllerSite === site) return controller;
    controller?.dispose();
    controllerSite = site;
    controller = new TabController({
      site,
      getDecider: () => getDecider(),
      post: (msg) => {
        postTo(port, msg);
      },
      onAutoDownload: (filename, content) => {
        if (api.downloads?.download) {
          const url = `data:application/x-ndjson;charset=utf-8,${encodeURIComponent(content)}`;
          try {
            const res = api.downloads.download({
              url,
              filename,
              saveAs: false,
            });
            void res?.catch(() => {
              postTo(port, { type: "logs", filename, content });
            });
            return;
          } catch {
            // Fall through to content-script Blob download.
          }
        }
        postTo(port, { type: "logs", filename, content });
      },
      activateIndex,
    });
    return controller;
  };

  void getDecider().then(() => {
    postTo(port, { type: "status", loading: false, model: loadedLabel });
  });

  port.onMessage.addListener((raw: unknown) => {
    const msg = raw as ContentToBackground;
    if (msg.type === "ping") return;
    if (msg.type === "refresh-model") {
      void getDecider(true);
      return;
    }
    if (msg.type === "set-mode" || msg.type === "socket") {
      ensureController(msg.site).handle(msg);
      return;
    }
    controller?.handle(msg);
  });

  port.onDisconnect.addListener(() => {
    activePorts.delete(port);
    controller?.dispose();
    controller = undefined;
  });
});

api.runtime.onMessage?.addListener((raw) => {
  const msg = raw as ReplayBadgeMessage | undefined;
  if (msg?.type !== "replay-badge" || !api.action) return undefined;
  try {
    void api.action.setBadgeText({ text: msg.text });
    void api.action.setBadgeBackgroundColor({ color: msg.color });
  } catch {
    /* badge updates are best-effort */
  }
  return undefined;
});
