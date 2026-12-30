import { escapeHtml } from "../card-text.js";
import { icon } from "../icons.js";
import * as footer from "./footer.js";

export interface ReplayScreenContext {
  loadTraceText(text: string): void;
  goToTournament(): void;
  error: string | null;
}

export function render(ctx: ReplayScreenContext): string {
  const error = ctx.error
    ? `<p class="replay-loader-error" role="alert">${escapeHtml(ctx.error)}</p>`
    : "";
  return `
    <main class="setup-shell replay-loader-shell">
      <header class="setup-topbar">
        <span class="home-brand">
          <svg class="brand-mark small"><use href="#brand-hex" /></svg>
          <span class="setup-wordmark">Open OPTCG — Replay</span>
        </span>
        <button class="text-button" type="button" id="replay-open-tournament">Tournament</button>
      </header>
      <div class="replay-loader-main">
        <section class="menu-card replay-loader-card" aria-labelledby="replay-loader-title">
          <h1 id="replay-loader-title">Watch a replay</h1>
          <p class="muted">Open a <code>.jsonl</code> match trace to step through both sides, inspect model probabilities, and flag moves.</p>
          <div class="replay-dropzone" id="replay-dropzone">
            <button class="primary wide" type="button" id="replay-file-button">${icon("file-up", "")}Open trace (.jsonl)</button>
            <input type="file" id="replay-file-input" accept=".jsonl,.json,application/json" hidden />
            <p class="muted replay-drop-hint">or drag and drop a .jsonl trace file here</p>
          </div>
          ${error}
        </section>
      </div>
      ${footer.render()}
    </main>`;
}

export function bind(ctx: ReplayScreenContext): void {
  footer.bind();
  document
    .querySelector("#replay-open-tournament")
    ?.addEventListener("click", () => {
      ctx.goToTournament();
    });

  const input = document.querySelector<HTMLInputElement>("#replay-file-input");
  const readFile = (file: File | undefined) => {
    if (!file) return;
    void file.text().then((text) => {
      ctx.loadTraceText(text);
    });
  };

  document
    .querySelector("#replay-file-button")
    ?.addEventListener("click", () => {
      input?.click();
    });
  input?.addEventListener("change", () => {
    readFile(input.files?.[0]);
    input.value = "";
  });

  const dropzone = document.querySelector<HTMLElement>("#replay-dropzone");
  if (!dropzone) return;
  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragging");
  });
  dropzone.addEventListener("dragleave", () => {
    dropzone.classList.remove("is-dragging");
  });
  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-dragging");
    readFile(event.dataTransfer?.files[0]);
  });
}
