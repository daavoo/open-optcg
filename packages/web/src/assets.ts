import { loadedPrintedTextCount, loadPrintedText } from "@one-piece-sim/cards";

/**
 * Card art and printed text are build inputs, not runtime ones: a build
 * carries them inlined, serves the images beside the page (`--external-art`),
 * or ships without them. Every painted surface in packages/web/src/styles/
 * reads a CSS custom property first — an "anchor" — and falls back to a drawn,
 * IP-safe placeholder when the anchor is `none`; every place that shows card
 * text asks `printedText()` and says "not loaded" when it has none. See
 * docs/asset-packs.md.
 */
function assetKey(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, "")
    .trim()
    .toUpperCase();
}

export function assetUrl(cardNumber: string): string | null {
  const key = assetKey(cardNumber);
  // `typeof` (not a direct reference) so this stays callable from a plain
  // unit test, where esbuild never substitutes this build-time global.
  const builtIn =
    typeof __BUILT_IN_CARD_ART__ !== "undefined" ? __BUILT_IN_CARD_ART__ : {};
  return builtIn[key] ?? null;
}

/**
 * Registers a `--with-text` build's own pack. Zero for a build without one.
 *
 * `typeof` (not a direct reference) for the same reason `assetUrl` does it:
 * this stays callable from a unit test, where esbuild never substitutes a
 * build-time global.
 */
export function loadBuiltInPrintedText(): number {
  const builtIn =
    typeof __BUILT_IN_PRINTED_TEXT__ !== "undefined"
      ? __BUILT_IN_PRINTED_TEXT__
      : null;
  if (!builtIn) return 0;
  return loadPrintedText(builtIn);
}

/** How many cards have printed text, from the build or a test's own load. */
export function printedTextCount(): number {
  return loadedPrintedTextCount();
}
