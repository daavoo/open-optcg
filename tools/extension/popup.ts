/**
 * Cross-browser MV3 toolbar popup for downloading OPlayTCG match replay
 * tickets (incrementally by default, skipping IDs already saved or imported)
 * and public meta stats slices with optional decklists.
 */
import type {
  ExtApi,
  ExtTab,
  MetaScope,
  MetaStatsResponse,
  MetaStatsStatus,
  MetaWindow,
  PopupToContent,
  ReplayHarvestResponse,
  ReplayHarvestStatus,
} from "./messages.js";
import { META_STATS_STATUS_STORAGE_KEY } from "./meta-stats.js";
import {
  REPLAY_IDS_STORAGE_KEY,
  REPLAY_STATUS_STORAGE_KEY,
  extractKnownIdsFromBundle,
} from "./replay-tickets.js";

const ext = globalThis as unknown as { browser?: ExtApi; chrome?: ExtApi };
const api: ExtApi = (ext.browser ?? ext.chrome)!;

const downloadBtn = document.getElementById(
  "download-btn",
) as HTMLButtonElement;
const importBtn = document.getElementById("import-btn") as HTMLButtonElement;
const importFile = document.getElementById("import-file") as HTMLInputElement;
const allCheckbox = document.getElementById("all-checkbox") as HTMLInputElement;
const maxPagesInput = document.getElementById("max-pages") as HTMLInputElement;
const knownCountEl = document.getElementById("known-count") as HTMLDivElement;
const metaWindowSelect = document.getElementById(
  "meta-window",
) as HTMLSelectElement;
const metaScopeSelect = document.getElementById(
  "meta-scope",
) as HTMLSelectElement;
const metaIncludeDecksCheckbox = document.getElementById(
  "meta-include-decks",
) as HTMLInputElement;
const metaDownloadBtn = document.getElementById(
  "meta-download-btn",
) as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLDivElement;

let knownIds: string[] = [];

const showStatus = (text: string): void => {
  statusEl.textContent = text;
};

const renderKnownCount = (): void => {
  knownCountEl.textContent = `Known IDs saved: ${knownIds.length}`;
};

const renderStatus = (s: ReplayHarvestStatus | undefined): void => {
  if (!s || s.state === "idle") return;
  if (s.state === "history") {
    showStatus("Reading match history…");
  } else if (s.state === "tickets") {
    const skipNote = s.skipped ? ` (skipped ${s.skipped} known)` : "";
    showStatus(
      `Fetching replay tickets ${s.done ?? 0}/${s.total ?? 0}${skipNote}…`,
    );
  } else if (s.state === "done") {
    if ((s.done ?? 0) === 0) {
      showStatus(
        `No new replays found${s.skipped ? ` (skipped ${s.skipped} known)` : ""}.`,
      );
    } else {
      const skipNote = s.skipped ? ` (skipped ${s.skipped} known)` : "";
      showStatus(
        `Done: ${s.done} new ticket(s)${skipNote} → ${s.filename ?? "download"}`,
      );
    }
  } else {
    showStatus(`Error: ${s.error ?? "unknown error"}`);
  }
};

const renderMetaStatus = (s: MetaStatsStatus | undefined): void => {
  if (!s || s.state === "idle") return;
  if (s.state === "slice") {
    showStatus("Fetching meta stats slice…");
  } else if (s.state === "decks") {
    showStatus("Fetching leader decklists…");
  } else if (s.state === "done") {
    const games =
      typeof s.gamesAnalyzed === "number"
        ? ` (${s.gamesAnalyzed.toLocaleString()} matches)`
        : "";
    showStatus(
      `Done: ${s.leaders ?? 0} leaders${games} → ${s.filename ?? "download"}`,
    );
  } else {
    showStatus(`Error: ${s.error ?? "unknown error"}`);
  }
};

const storageGet = (keys: string[]): Promise<Record<string, unknown>> =>
  new Promise((resolve) => {
    const storage = api.storage?.local;
    if (!storage) {
      resolve({});
      return;
    }
    let settled = false;
    const done = (res: Record<string, unknown> | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(res ?? {});
    };
    try {
      const maybePromise = storage.get(keys, (res) => {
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

const storageSet = async (items: Record<string, unknown>): Promise<void> => {
  try {
    await api.storage?.local?.set(items);
  } catch {
    /* best-effort persistence */
  }
};

const queryActiveTab = (): Promise<ExtTab | undefined> =>
  new Promise((resolve) => {
    const tabs = api.tabs;
    if (!tabs) {
      resolve(undefined);
      return;
    }
    let settled = false;
    const done = (list: ExtTab[] | undefined): void => {
      if (settled) return;
      settled = true;
      resolve(list?.[0]);
    };
    try {
      const maybePromise = tabs.query(
        { active: true, currentWindow: true },
        (list) => {
          done(list);
        },
      );
      if (maybePromise && typeof maybePromise.then === "function") {
        void maybePromise.then(done, () => {
          done(undefined);
        });
      }
    } catch {
      done(undefined);
    }
  });

const sendToTab = <T>(
  tabId: number,
  message: PopupToContent,
): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    const tabs = api.tabs;
    if (!tabs) {
      reject(new Error("Tabs API unavailable."));
      return;
    }
    let settled = false;
    const done = (res: unknown): void => {
      if (settled) return;
      settled = true;
      resolve(res as T | undefined);
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    try {
      const maybePromise = tabs.sendMessage(tabId, message, (res) => {
        done(res);
      });
      if (maybePromise && typeof maybePromise.then === "function") {
        void maybePromise.then(done, fail);
      }
    } catch (err) {
      fail(err);
    }
  });

const updateDownloadLabel = (): void => {
  downloadBtn.textContent = allCheckbox.checked
    ? "Download all tickets"
    : "Download new tickets";
};

allCheckbox.addEventListener("change", updateDownloadLabel);

importBtn.addEventListener("click", () => {
  importFile.click();
});

importFile.addEventListener("change", () => {
  const file = importFile.files?.[0];
  importFile.value = "";
  if (!file) return;
  void (async () => {
    try {
      const text = await file.text();
      const imported = extractKnownIdsFromBundle(text);
      if (imported.length === 0) {
        showStatus(`No match IDs found in ${file.name}.`);
        return;
      }
      const before = knownIds.length;
      knownIds = [...new Set([...knownIds, ...imported])];
      await storageSet({ [REPLAY_IDS_STORAGE_KEY]: knownIds });
      renderKnownCount();
      showStatus(
        `Imported ${knownIds.length - before} new ID(s) from ${file.name} (${knownIds.length} total saved).`,
      );
    } catch (err) {
      showStatus(
        `Failed to read ${file.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  })();
});

downloadBtn.addEventListener("click", () => {
  void (async () => {
    const tab = await queryActiveTab();
    if (
      !tab ||
      tab.id === undefined ||
      !/^https:\/\/([a-z0-9-]+\.)*oplaytcg\.com\//i.test(tab.url ?? "")
    ) {
      showStatus("Open a logged-in oplaytcg.com tab first, then click again.");
      return;
    }
    const maxPages = Math.max(
      1,
      Math.min(100, Number.parseInt(maxPagesInput.value, 10) || 40),
    );
    maxPagesInput.value = String(maxPages);
    downloadBtn.disabled = true;
    showStatus("Starting…");
    try {
      const res = await sendToTab<ReplayHarvestResponse>(tab.id, {
        type: "harvest-replay-tickets",
        downloadAll: allCheckbox.checked,
        maxPages,
        knownIds,
      });
      if (res?.ok) {
        if ((res.count ?? 0) === 0) {
          showStatus(
            `No new replays found${res.skipped ? ` (skipped ${res.skipped} known)` : ""}.`,
          );
        } else {
          const skipNote = res.skipped ? ` (skipped ${res.skipped} known)` : "";
          showStatus(
            `Done: ${res.count} ticket(s)${skipNote} → ${res.filename ?? "download"}`,
          );
        }
        const refreshed = await storageGet([REPLAY_IDS_STORAGE_KEY]);
        const rawIds = refreshed[REPLAY_IDS_STORAGE_KEY];
        if (Array.isArray(rawIds)) {
          knownIds = rawIds.filter((v): v is string => typeof v === "string");
          renderKnownCount();
        }
      } else if (res?.error) {
        showStatus(`Error: ${res.error}`);
      }
    } catch {
      showStatus(
        "Could not reach the page script. Reload the oplaytcg.com tab and click again.",
      );
    } finally {
      downloadBtn.disabled = false;
    }
  })();
});

metaDownloadBtn.addEventListener("click", () => {
  void (async () => {
    const tab = await queryActiveTab();
    if (
      !tab ||
      tab.id === undefined ||
      !/^https:\/\/([a-z0-9-]+\.)*oplaytcg\.com\//i.test(tab.url ?? "")
    ) {
      showStatus("Open an oplaytcg.com tab first, then click again.");
      return;
    }
    metaDownloadBtn.disabled = true;
    showStatus("Starting meta stats download…");
    try {
      const res = await sendToTab<MetaStatsResponse>(tab.id, {
        type: "download-meta-stats",
        window: metaWindowSelect.value as MetaWindow,
        scope: metaScopeSelect.value as MetaScope,
        includeDecks: metaIncludeDecksCheckbox.checked,
      });
      if (res?.ok) {
        const games =
          typeof res.gamesAnalyzed === "number"
            ? ` (${res.gamesAnalyzed.toLocaleString()} matches)`
            : "";
        showStatus(
          `Done: ${res.leaders ?? 0} leaders${games} → ${res.filename ?? "download"}`,
        );
      } else if (res?.error) {
        showStatus(`Error: ${res.error}`);
      }
    } catch {
      showStatus(
        "Could not reach the page script. Reload the oplaytcg.com tab and click again.",
      );
    } finally {
      metaDownloadBtn.disabled = false;
    }
  })();
});

void storageGet([
  REPLAY_IDS_STORAGE_KEY,
  REPLAY_STATUS_STORAGE_KEY,
  META_STATS_STATUS_STORAGE_KEY,
]).then((res) => {
  const rawIds = res[REPLAY_IDS_STORAGE_KEY];
  if (Array.isArray(rawIds)) {
    knownIds = rawIds.filter((v): v is string => typeof v === "string");
  }
  renderKnownCount();
  const replayStatus = res[REPLAY_STATUS_STORAGE_KEY] as
    ReplayHarvestStatus | undefined;
  const metaStatus = res[META_STATS_STATUS_STORAGE_KEY] as
    MetaStatsStatus | undefined;
  const replayAt =
    replayStatus && replayStatus.state !== "idle" ? replayStatus.at : 0;
  const metaAt = metaStatus && metaStatus.state !== "idle" ? metaStatus.at : 0;
  if (metaAt > replayAt) {
    renderMetaStatus(metaStatus);
  } else {
    renderStatus(replayStatus);
  }
});

api.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName && areaName !== "local") return;
  const statusChange = changes[REPLAY_STATUS_STORAGE_KEY];
  if (statusChange) {
    renderStatus(statusChange.newValue as ReplayHarvestStatus | undefined);
  }
  const metaStatusChange = changes[META_STATS_STATUS_STORAGE_KEY];
  if (metaStatusChange) {
    renderMetaStatus(metaStatusChange.newValue as MetaStatsStatus | undefined);
  }
  const idsChange = changes[REPLAY_IDS_STORAGE_KEY];
  if (idsChange && Array.isArray(idsChange.newValue)) {
    knownIds = idsChange.newValue.filter(
      (v): v is string => typeof v === "string",
    );
    renderKnownCount();
  }
});
