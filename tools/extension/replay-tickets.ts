/**
 * Pure HTML/JSON parsing helpers and incremental history harvester for
 * OPlayTCG match replay tickets (`/play/history` → `/play/replay/<id>`).
 */
import type { ReplayHarvestStatus } from "./messages.js";

export interface ParsedReplayTicket {
  ticket: unknown;
  sig: string;
  wsUrl: string;
}

export interface HarvestedTicketMatch extends ParsedReplayTicket {
  matchId: string;
}

export interface ReplayTicketBundle {
  generatedAt: string;
  matches: HarvestedTicketMatch[];
}

export interface HarvestResult extends ReplayTicketBundle {
  newIds: string[];
  skipped: number;
}

export interface HarvestOptions {
  knownIds?: ReadonlySet<string>;
  maxPages?: number;
  downloadAll?: boolean;
  delayMs?: number;
  fetchFn?: typeof fetch;
  onProgress?: (status: ReplayHarvestStatus) => void;
}

export const REPLAY_IDS_STORAGE_KEY = "downloadedReplayMatchIds";
export const REPLAY_STATUS_STORAGE_KEY = "replayHarvestStatus";

const HISTORY_ID_RE = /\/play\/replay\/([0-9a-f-]{36})/g;
const FLIGHT_CHUNK_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const SIG_RE = /"sig":"([0-9a-f]{64})"/;
const WS_URL_RE = /"wsUrl":"([^"]+)"/;

const sleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

/** Extracts and concatenates Next.js flight payload string chunks. */
export function extractFlightText(html: string): string {
  const chunks: string[] = [];
  for (const match of html.matchAll(FLIGHT_CHUNK_RE)) {
    try {
      const parsed: unknown = JSON.parse(match[1]!);
      if (typeof parsed === "string") chunks.push(parsed);
    } catch {
      /* ignore malformed flight chunk */
    }
  }
  return chunks.join("");
}

/** Parses `{ ticket, sig, wsUrl }` from a `/play/replay/<id>` HTML response. */
export function parseReplayTicketFromHtml(
  html: string,
): ParsedReplayTicket | null {
  const text = extractFlightText(html);
  const ticketKeyIdx = text.indexOf('"ticket":{');
  if (ticketKeyIdx < 0) return null;
  const openIdx = text.indexOf("{", ticketKeyIdx);
  if (openIdx < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let closeIdx = -1;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        closeIdx = i;
        break;
      }
    }
  }
  if (closeIdx < 0) return null;

  let ticket: unknown;
  try {
    ticket = JSON.parse(text.slice(openIdx, closeIdx + 1));
  } catch {
    return null;
  }
  const sig = SIG_RE.exec(text)?.[1];
  const wsUrl = WS_URL_RE.exec(text)?.[1];
  if (!sig || !wsUrl) return null;
  return { ticket, sig, wsUrl };
}

/** Returns deduplicated replay UUIDs from a `/play/history` page in order. */
export function extractHistoryMatchIds(html: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(HISTORY_ID_RE)) {
    const id = match[1]!;
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/** Extracts known match IDs from a previously downloaded replay ticket JSON file. */
export function extractKnownIdsFromBundle(jsonText: string): string[] {
  const parsed: unknown = JSON.parse(jsonText);
  if (!parsed || typeof parsed !== "object") return [];
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { matches?: unknown }).matches)
      ? (parsed as { matches: unknown[] }).matches
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as { matchId?: unknown; ticket?: { id?: unknown } };
    const id =
      typeof rec.matchId === "string"
        ? rec.matchId
        : typeof rec.ticket?.id === "string"
          ? rec.ticket.id
          : undefined;
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Walks `oplaytcg.com/play/history` newest-first, skipping already-known IDs
 * (and stopping early once a page contains only known IDs) unless
 * `downloadAll` is enabled.
 */
export async function harvestReplayTickets(
  options: HarvestOptions = {},
): Promise<HarvestResult> {
  const knownIds = options.knownIds ?? new Set<string>();
  const downloadAll = options.downloadAll ?? false;
  const maxPages = Math.max(
    1,
    Math.min(100, Math.floor(options.maxPages ?? 40)),
  );
  const delayMs = options.delayMs ?? 120;
  const fetchFn = options.fetchFn ?? fetch;
  const emit = options.onProgress ?? (() => undefined);

  emit({ state: "history", done: 0, total: 0, skipped: 0, at: Date.now() });

  const toFetch: string[] = [];
  const seenOnWalk = new Set<string>();
  let skipped = 0;

  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchFn(
      `https://oplaytcg.com/play/history?page=${page}`,
      {
        cache: "no-store",
        credentials: "include",
      },
    );
    if (!res.ok) break;
    const html = await res.text();
    const found = extractHistoryMatchIds(html);
    if (found.length === 0) break;

    let addedOnPage = 0;
    let unseenOnPage = 0;
    for (const id of found) {
      if (seenOnWalk.has(id)) continue;
      seenOnWalk.add(id);
      addedOnPage++;
      if (!downloadAll && knownIds.has(id)) {
        skipped++;
        continue;
      }
      unseenOnPage++;
      toFetch.push(id);
    }

    if (addedOnPage === 0) break;
    if (!downloadAll && knownIds.size > 0 && unseenOnPage === 0) break;
  }

  emit({
    state: "tickets",
    done: 0,
    total: toFetch.length,
    skipped,
    at: Date.now(),
  });

  const matches: HarvestedTicketMatch[] = [];
  const newIds: string[] = [];
  for (let i = 0; i < toFetch.length; i++) {
    const id = toFetch[i]!;
    try {
      const res = await fetchFn(`https://oplaytcg.com/play/replay/${id}`, {
        cache: "no-store",
        credentials: "include",
      });
      if (res.ok) {
        const parsed = parseReplayTicketFromHtml(await res.text());
        if (parsed) {
          matches.push({ matchId: id, ...parsed });
          newIds.push(id);
        }
      }
    } catch {
      /* skip unreadable match and keep going */
    }
    if ((i + 1) % 5 === 0 || i + 1 === toFetch.length) {
      emit({
        state: "tickets",
        done: i + 1,
        total: toFetch.length,
        skipped,
        at: Date.now(),
      });
    }
    if (i + 1 < toFetch.length) await sleep(delayMs);
  }

  return {
    generatedAt: new Date().toISOString(),
    matches,
    newIds,
    skipped,
  };
}
