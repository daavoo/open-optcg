/**
 * Builds the unified Chrome and Firefox MV3 WebExtension bundles under
 * `dist/extension/chrome` and `dist/extension/firefox`.
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";

const ROOT = process.cwd();
const SRC = join(ROOT, "tools/extension");
const OUT = join(ROOT, "dist/extension");
const ICON_SIZES = [16, 48, 128] as const;

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Generates a rounded teal badge PNG with a white ring for store manifests. */
function makeIconPng(size: number): Uint8Array {
  const raw = new Uint8Array(size * (1 + size * 4));
  const half = (size - 1) / 2;
  const corner = size * 0.22;
  const inner = size * 0.28;
  const outer = size * 0.42;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const dx = Math.max(Math.abs(x - half) - (half - corner), 0);
      const dy = Math.max(Math.abs(y - half) - (half - corner), 0);
      const inBox = Math.hypot(dx, dy) <= corner + 0.5;
      const r = Math.hypot(x - half, y - half);
      const isRing = r >= inner && r <= outer;
      const offset = rowStart + 1 + x * 4;
      if (!inBox) {
        raw[offset] = 0;
        raw[offset + 1] = 0;
        raw[offset + 2] = 0;
        raw[offset + 3] = 0;
      } else if (isRing) {
        raw[offset] = 246;
        raw[offset + 1] = 247;
        raw[offset + 2] = 245;
        raw[offset + 3] = 255;
      } else {
        raw[offset] = 31;
        raw[offset + 1] = 111;
        raw[offset + 2] = 98;
        raw[offset + 3] = 255;
      }
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, size);
  ihdrView.setUint32(4, size);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

function manifestFor(target: "chrome" | "firefox"): Record<string, unknown> {
  const matches = ["https://oplaytcg.com/*", "https://optcgwebsim.com/*"];
  const base = {
    manifest_version: 3,
    name: "Open-OPTCG Table Bridge",
    version: "0.2.0",
    description:
      "Play against or get live move suggestions from the Open-OPTCG learned AI on OPlayTCG and optcgwebsim.com.",
    icons: Object.fromEntries(
      ICON_SIZES.map((size) => [String(size), `icon-${size}.png`]),
    ),
    action: {
      default_title: "Open-OPTCG Table Bridge",
      default_popup: "popup.html",
      default_icon: Object.fromEntries(
        ICON_SIZES.map((size) => [String(size), `icon-${size}.png`]),
      ),
    },
    permissions: ["storage", "downloads"],
    host_permissions: [
      ...matches,
      "https://api.github.com/*",
      "https://github.com/*",
      "https://objects.githubusercontent.com/*",
      "https://release-assets.githubusercontent.com/*",
    ],
    content_scripts: [
      {
        matches,
        js: ["hook.js"],
        run_at: "document_start",
        world: "MAIN",
      },
      {
        matches,
        js: ["content.js"],
        run_at: "document_start",
        world: "ISOLATED",
      },
    ],
  };

  if (target === "chrome") {
    return {
      ...base,
      background: {
        service_worker: "background.js",
        type: "module",
      },
    };
  }
  return {
    ...base,
    background: {
      scripts: ["background.js"],
      type: "module",
    },
    browser_specific_settings: {
      gecko: {
        id: "table-bridge@open-optcg.org",
        strict_min_version: "128.0",
      },
    },
  };
}

for (const target of ["chrome", "firefox"] as const) {
  const outdir = join(OUT, target);
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: [
      join(SRC, "hook.ts"),
      join(SRC, "content.ts"),
      join(SRC, "background.ts"),
      join(SRC, "popup.ts"),
    ],
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: target === "chrome" ? "chrome120" : "firefox128",
    sourcemap: false,
    minify: true,
  });
  for (const size of ICON_SIZES) {
    writeFileSync(join(outdir, `icon-${size}.png`), makeIconPng(size));
  }
  copyFileSync(join(SRC, "popup.html"), join(outdir, "popup.html"));
  writeFileSync(
    join(outdir, "manifest.json"),
    `${JSON.stringify(manifestFor(target), null, 2)}\n`,
  );
}

console.log(`Built unified Chrome and Firefox extensions in ${OUT}`);
