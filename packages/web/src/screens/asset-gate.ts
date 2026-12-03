import { escapeHtml } from "../card-text.js";
import { icon } from "../icons.js";
import * as footer from "./footer.js";

/**
 * The card art and printed text, and the one screen that asks for them.
 *
 * The app ships with neither -- both are Bandai's, and the project distributes
 * only its own work -- so a build without them is not played: until a pack is
 * in, this screen is the whole app (see `assetsReady()` in ../assets.ts). The
 * hosted page is built with the cards inlined or served beside it and never
 * reaches here; a plain build loads a pack the player picked.
 *
 * The same status line and control are printed in the Configure dialog once a
 * pack is in, which is where a newer one is loaded after a new set.
 */
export interface AssetGateContext {
  /** What is loaded so far; see `assetSummary()` in ../assets.ts. */
  assets: () => { images: number; textCards: number };
  /** Loads the files the player picked and re-renders with the new counts. */
  loadAssets: (files: readonly File[]) => Promise<void>;
  /**
   * A one-line note about the last load -- "Loading…", or why it was not a
   * pack -- under the status line; null when there is nothing to say.
   */
  assetNotice: () => string | null;
}

function renderStatus(ctx: AssetGateContext): string {
  const { images, textCards } = ctx.assets();
  const loaded =
    images === 0 && textCards === 0
      ? "No card images or printed text loaded yet."
      : `Loaded ${images} image${images === 1 ? "" : "s"} and printed text for ${textCards} card${textCards === 1 ? "" : "s"}.`;
  const notice = ctx.assetNotice();
  return `<p class="home-assets-status">${escapeHtml(loaded)}</p>
    ${notice ? `<p class="home-assets-notice">${escapeHtml(notice)}</p>` : ""}`;
}

const ZIP_CONTROL = `<label class="home-assets-load">
      ${icon("package-open", "")}<span>Load asset pack (.zip)</span>
      <input type="file" data-asset-zip accept=".zip,application/zip,application/x-zip-compressed" hidden />
    </label>`;

/** The steps and the zip control, wherever the gate's ask is printed. */
function renderSteps(ctx: AssetGateContext): string {
  return `<ol>
          <li>Get an asset pack: a zip holding <code>printed-text.json</code> and one image per card number. <code>pnpm assets:download</code> writes that folder from Bandai's card list; zip it.</li>
          <li>Load it below.</li>
        </ol>
        <div class="home-assets">
          ${renderStatus(ctx)}
          ${ZIP_CONTROL}
        </div>`;
}

/** The whole app until a pack is in. */
export function render(ctx: AssetGateContext): string {
  return `
    <main class="setup-shell home-shell asset-gate">
      <header class="setup-topbar">
        <span class="home-brand">
          <svg class="brand-mark small"><use href="#brand-hex" /></svg>
          <span class="setup-wordmark">Open OPTCG</span>
        </span>
      </header>
      <section class="asset-gate-panel" aria-label="Card text and art">
        <h1>Load the card art and text</h1>
        <p class="asset-gate-lede">Card images and printed text are Bandai's, so this build ships without them. The hosted page is built with them.</p>
        ${renderSteps(ctx)}
      </section>
      ${footer.render()}
    </main>`;
}

/**
 * The same steps, printed on a page that shows itself before the cards are in
 * (the pre-release lobby), whose play buttons stay disabled until they are.
 * A pack loaded before the set came out is ready for the rest of the app but
 * lacks that set's cards, so this page asks for a fuller pack.
 */
export function renderPanel(ctx: AssetGateContext): string {
  return `<section class="asset-gate-panel asset-gate-inline" aria-label="Card text and art">
      <h2>Get the cards</h2>
      <p class="asset-gate-lede">This page needs the cards it is missing.</p>
      ${renderSteps(ctx)}
    </section>`;
}

/**
 * The same status and control as a setting, printed in the Configure dialog:
 * for a player who already has a pack it is not a thing to do but a thing they
 * might change, which is what that dialog is.
 */
export function renderSetting(ctx: AssetGateContext): string {
  return `<div class="dialog-assets" data-asset-setting>
    <h3>Card text and art</h3>
    ${renderStatus(ctx)}
    ${ZIP_CONTROL}
  </div>`;
}

/** Wires the zip control wherever it is printed: the gate or the dialog. */
export function bindControls(ctx: AssetGateContext): void {
  document
    .querySelectorAll<HTMLInputElement>("[data-asset-zip]")
    .forEach((input) => {
      input.addEventListener("change", (event) => {
        const picker = event.currentTarget as HTMLInputElement;
        const files = [...(picker.files ?? [])];
        if (files.length > 0) void ctx.loadAssets(files);
      });
    });
}

export function bind(ctx: AssetGateContext): void {
  bindControls(ctx);
  footer.bind();
}
