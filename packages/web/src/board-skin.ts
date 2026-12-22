/**
 * Which 1v1 tabletop UI the browser renders: the original Open OPTCG sea-chart
 * board (`classic`, default, labeled "Default") or the OPlayTCG-inspired Arena
 * board (`arena`), selectable in the UI or via `?skin=default` / `?skin=classic`
 * / `?skin=arena` / `?skin=oplaytcg`.
 */
import type { StorageLike } from "./match-resume.js";

export type BoardSkin = "arena" | "classic";

export const BOARD_SKIN_KEY = "open-optcg.board-skin";
export const DEFAULT_BOARD_SKIN: BoardSkin = "classic";

function parseBoardSkin(value: string | null | undefined): BoardSkin | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "arena" || normalized === "oplaytcg") return "arena";
  if (
    normalized === "classic" ||
    normalized === "default" ||
    normalized === "open-optcg"
  ) {
    return "classic";
  }
  return null;
}

/**
 * Resolve the active board skin: URL `?skin=` override first, then persisted
 * preference from storage, else {@link DEFAULT_BOARD_SKIN}.
 */
export function resolveBoardSkin(
  search: string,
  storage?: Pick<StorageLike, "getItem">,
): BoardSkin {
  try {
    const query = new URLSearchParams(search).get("skin");
    const fromQuery = parseBoardSkin(query);
    if (fromQuery) return fromQuery;
  } catch {
    // Malformed search string: fall through to storage / default.
  }
  if (storage) {
    try {
      const fromStorage = parseBoardSkin(storage.getItem(BOARD_SKIN_KEY));
      if (fromStorage) return fromStorage;
    } catch {
      // Blocked storage: fall through to default.
    }
  }
  return DEFAULT_BOARD_SKIN;
}

/** Persist the selected board UI; ignores quota or privacy errors. */
export function rememberBoardSkin(
  storage: Pick<StorageLike, "setItem">,
  skin: BoardSkin,
): void {
  try {
    storage.setItem(BOARD_SKIN_KEY, skin);
  } catch {
    // Storage full or blocked: choice still applies for this session.
  }
}

/** Shared segmented toggle for switching between Default (Open OPTCG) and OPlayTCG UIs. */
export function renderBoardSkinPicker(
  skin: BoardSkin,
  options?: { compact?: boolean },
): string {
  const compact = Boolean(options?.compact);
  return `<div class="board-skin-picker${compact ? " is-compact" : ""}" role="group" aria-label="Board UI">
    ${compact ? "" : `<span class="board-skin-picker-label">Board UI</span>`}
    <button type="button" class="board-skin-option${skin === "classic" ? " is-active" : ""}" data-switch-board-skin="classic" aria-pressed="${String(skin === "classic")}">Default</button>
    <button type="button" class="board-skin-option${skin === "arena" ? " is-active" : ""}" data-switch-board-skin="arena" aria-pressed="${String(skin === "arena")}">OPlayTCG</button>
  </div>`;
}

/** Bind click handlers for all rendered {@link renderBoardSkinPicker} buttons. */
export function bindBoardSkinPicker(onSelect: (skin: BoardSkin) => void): void {
  document
    .querySelectorAll<HTMLElement>("[data-switch-board-skin]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const next = parseBoardSkin(button.dataset.switchBoardSkin);
        if (next) onSelect(next);
      });
    });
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
