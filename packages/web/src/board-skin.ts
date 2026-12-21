/**
 * Which 1v1 tabletop UI the browser renders: the OPlayTCG-inspired Arena board
 * (always the default), with a URL query parameter (`?skin=arena` /
 * `?skin=classic`) for automated tests.
 */
import type { StorageLike } from "./match-resume.js";

export type BoardSkin = "arena" | "classic";

export const BOARD_SKIN_KEY = "open-optcg.board-skin";
export const DEFAULT_BOARD_SKIN: BoardSkin = "arena";

function parseBoardSkin(value: string | null | undefined): BoardSkin | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "arena" || normalized === "classic") return normalized;
  return null;
}

/**
 * Resolve the active board skin from the URL query string, else
 * {@link DEFAULT_BOARD_SKIN}. Stale values in storage are ignored so removed
 * UI choices can never trap a returning browser off Arena.
 */
export function resolveBoardSkin(search: string): BoardSkin {
  try {
    const query = new URLSearchParams(search).get("skin");
    const fromQuery = parseBoardSkin(query);
    if (fromQuery) return fromQuery;
  } catch {
    // Malformed search string: fall through to default.
  }
  return DEFAULT_BOARD_SKIN;
}

export type ArenaTheme = "light" | "dark";

export const ARENA_THEME_KEY = "open-optcg.arena-theme";
export const DEFAULT_ARENA_THEME: ArenaTheme = "light";

/** Resolve the Arena day/night theme from storage, defaulting to `"light"`. */
export function resolveArenaTheme(
  storage: Pick<StorageLike, "getItem">,
): ArenaTheme {
  try {
    const raw = storage.getItem(ARENA_THEME_KEY)?.trim().toLowerCase();
    if (raw === "dark" || raw === "light") return raw;
  } catch {
    // Blocked storage: fall through to default.
  }
  return DEFAULT_ARENA_THEME;
}

/** Persist the selected Arena day/night theme; ignores quota or privacy errors. */
export function rememberArenaTheme(
  storage: Pick<StorageLike, "setItem">,
  theme: ArenaTheme,
): void {
  try {
    storage.setItem(ARENA_THEME_KEY, theme);
  } catch {
    // Storage full or blocked: choice still applies for this session.
  }
}

export type ArenaDonAssign = "cards" | "panel";

export const ARENA_DON_ASSIGN_KEY = "open-optcg.arena-don-assign";
export const DEFAULT_ARENA_DON_ASSIGN: ArenaDonAssign = "cards";

/** Resolve how the Arena Give DON!! flow works, defaulting to `"cards"`. */
export function resolveArenaDonAssign(
  storage: Pick<StorageLike, "getItem">,
): ArenaDonAssign {
  try {
    const raw = storage.getItem(ARENA_DON_ASSIGN_KEY)?.trim().toLowerCase();
    if (raw === "cards" || raw === "panel") return raw;
  } catch {
    // Blocked storage: fall through to default.
  }
  return DEFAULT_ARENA_DON_ASSIGN;
}

/** Persist the selected Arena Give DON!! mode; ignores quota or privacy errors. */
export function rememberArenaDonAssign(
  storage: Pick<StorageLike, "setItem">,
  mode: ArenaDonAssign,
): void {
  try {
    storage.setItem(ARENA_DON_ASSIGN_KEY, mode);
  } catch {
    // Storage full or blocked: choice still applies for this session.
  }
}

export type ArenaAnimTier = "immersive" | "reduced" | "competitive";

export const ARENA_ANIM_TIER_KEY = "open-optcg.arena-anim-tier";
export const DEFAULT_ARENA_ANIM_TIER: ArenaAnimTier = "immersive";

/** Resolve the Arena animation tier from storage, defaulting to `"immersive"`. */
export function resolveArenaAnimTier(
  storage: Pick<StorageLike, "getItem">,
): ArenaAnimTier {
  try {
    const raw = storage.getItem(ARENA_ANIM_TIER_KEY)?.trim().toLowerCase();
    if (raw === "immersive" || raw === "reduced" || raw === "competitive") {
      return raw;
    }
  } catch {
    // Blocked storage: fall through to default.
  }
  return DEFAULT_ARENA_ANIM_TIER;
}

/** Persist the selected Arena animation tier; ignores quota or privacy errors. */
export function rememberArenaAnimTier(
  storage: Pick<StorageLike, "setItem">,
  tier: ArenaAnimTier,
): void {
  try {
    storage.setItem(ARENA_ANIM_TIER_KEY, tier);
  } catch {
    // Storage full or blocked: choice still applies for this session.
  }
}
