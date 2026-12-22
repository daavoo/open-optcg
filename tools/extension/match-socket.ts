/**
 * Pure URL/host matching helpers shared by `hook.ts` and `content.ts` (and
 * unit-tested directly without a DOM).
 */
import type { SiteId } from "./messages.js";

/** Identifies which supported simulator owns the given page hostname. */
export function detectSite(hostname: string): SiteId | undefined {
  const host = hostname.toLowerCase();
  if (host === "oplaytcg.com" || host.endsWith(".oplaytcg.com")) {
    return "oplaytcg";
  }
  if (host === "optcgwebsim.com" || host === "www.optcgwebsim.com") {
    return "optcgwebsim";
  }
  return undefined;
}

const OPLAY_ALLOWED_SOCKET_PATH = /^\/(cpu|solo)(\/|$)/;

/**
 * Whether `pageHref` is an OPlayTCG Solo (`/play?solo=1`) or CPU
 * (`/play?cpu=1`) page.
 */
export function isAllowedOplayPage(pageHref: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(pageHref);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "oplaytcg.com" && !host.endsWith(".oplaytcg.com")) {
    return false;
  }
  if (parsed.pathname !== "/play") return false;
  return (
    parsed.searchParams.get("cpu") === "1" ||
    parsed.searchParams.get("solo") === "1"
  );
}

/**
 * Whether `rawUrl` is the game WebSocket for `site`, ignoring auxiliary
 * sockets such as optcgwebsim's `wss://den.optcgwebsim.com/api/den/ws` and
 * OPlayTCG's `/presence` or bare-host sockets.
 */
export function isMatchSocketUrl(
  site: SiteId,
  rawUrl: string,
  pageHref: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, pageHref);
  } catch {
    return false;
  }
  if (site === "oplaytcg") {
    return (
      isAllowedOplayPage(pageHref) &&
      parsed.hostname === "coliseum.oplaytcg.com" &&
      OPLAY_ALLOWED_SOCKET_PATH.test(parsed.pathname)
    );
  }
  return (
    parsed.hostname === "optcgwebsim.com" &&
    parsed.pathname.startsWith("/socket.io/")
  );
}
