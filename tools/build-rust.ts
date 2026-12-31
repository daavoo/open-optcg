import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { buildInMemoryDominanceAssets } from "../packages/engine-core/src/mechanics-meta.js";

const root = process.cwd();
const rustDir = join(root, "rust");
const args = new Set(process.argv.slice(2));
const wasmOnly = args.has("--wasm-only");
const nodeOnly = args.has("--node-only");
const nativeOnly = args.has("--native-only");

function nodeAddonSource(): string {
  if (process.platform === "darwin") {
    return join(rustDir, "target/release/libopen_optcg_node.dylib");
  }
  if (process.platform === "win32") {
    return join(rustDir, "target/release/open_optcg_node.dll");
  }
  return join(rustDir, "target/release/libopen_optcg_node.so");
}

function buildNode(): void {
  execFileSync("cargo", ["build", "--release", "-p", "open-optcg-node"], {
    cwd: rustDir,
    stdio: "inherit",
  });
  const dest = resolve(root, "packages/engine-core/native/open-optcg.node");
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(nodeAddonSource(), dest);
  console.log(`Built Node addon -> ${dest}`);
}

function formatMiB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function buildWasm(): void {
  execFileSync(
    "cargo",
    [
      "build",
      "--profile",
      "wasm-release",
      "--target",
      "wasm32-unknown-unknown",
      "-p",
      "open-optcg-wasm",
    ],
    {
      cwd: rustDir,
      stdio: "inherit",
    },
  );
  const outDir = resolve(root, "packages/engine-core/wasm");
  mkdirSync(outDir, { recursive: true });
  const rawWasmPath = join(
    rustDir,
    "target/wasm32-unknown-unknown/wasm-release/open_optcg_wasm.wasm",
  );
  execFileSync(
    "wasm-bindgen",
    ["--target", "web", "--out-dir", outDir, rawWasmPath],
    { stdio: "inherit" },
  );
  const bgWasm = readFileSync(join(outDir, "open_optcg_wasm_bg.wasm"));
  const deflated = deflateRawSync(bgWasm, { level: 9 });
  const gzipped = gzipSync(bgWasm, { level: 9 });
  const embeddedJs = `export const WASM_DEFLATED_BASE64 = ${JSON.stringify(deflated.toString("base64"))};\n`;
  const embeddedDts = `export declare const WASM_DEFLATED_BASE64: string;\n`;
  writeFileSync(join(outDir, "embedded.js"), embeddedJs);
  writeFileSync(join(outDir, "embedded.d.ts"), embeddedDts);

  const bundlePath = join(root, "dist/mechanics-bundle.json");
  if (!existsSync(bundlePath)) {
    throw new Error(
      `Missing ${bundlePath}; run \`pnpm mechanics:export\` before building WASM.`,
    );
  }
  const bundleRaw = readFileSync(bundlePath);
  const bundleCardCount = (
    JSON.parse(bundleRaw.toString("utf8")) as { cards: unknown[] }
  ).cards.length;
  const bundleDeflated = deflateRawSync(bundleRaw, { level: 9 });
  const dominanceRaw = Buffer.from(
    JSON.stringify(buildInMemoryDominanceAssets()),
    "utf8",
  );
  const dominanceDeflated = deflateRawSync(dominanceRaw, { level: 9 });
  const bundleJs =
    `export const MECHANICS_BUNDLE_DEFLATED_BASE64 = ${JSON.stringify(bundleDeflated.toString("base64"))};\n` +
    `export const DOMINANCE_ASSETS_DEFLATED_BASE64 = ${JSON.stringify(dominanceDeflated.toString("base64"))};\n` +
    `export const BUNDLE_CARD_COUNT = ${bundleCardCount};\n`;
  const bundleDts =
    `export declare const MECHANICS_BUNDLE_DEFLATED_BASE64: string;\n` +
    `export declare const DOMINANCE_ASSETS_DEFLATED_BASE64: string;\n` +
    `export declare const BUNDLE_CARD_COUNT: number;\n`;
  writeFileSync(join(outDir, "bundle.js"), bundleJs);
  writeFileSync(join(outDir, "bundle.d.ts"), bundleDts);

  console.log(
    `Built WASM -> ${outDir} (raw ${formatMiB(bgWasm.length)}, deflate ${formatMiB(deflated.length)}, gzip ${formatMiB(gzipped.length)}; bundle ${Math.round(bundleDeflated.length / 1024)} KiB + dominance ${Math.round(dominanceDeflated.length / 1024)} KiB deflate, ${bundleCardCount} cards)`,
  );
}

function buildNativeEnv(): void {
  execFileSync("cargo", ["build", "--release", "-p", "open-optcg-native"], {
    cwd: rustDir,
    stdio: "inherit",
  });
  console.log(`Built native-env library in ${join(rustDir, "target/release")}`);
}

if (!wasmOnly && !nodeOnly) buildNativeEnv();
if (!wasmOnly && !nativeOnly) buildNode();
if (!nodeOnly && !nativeOnly) buildWasm();
