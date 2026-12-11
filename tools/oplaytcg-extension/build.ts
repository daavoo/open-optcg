/**
 * Builds the Chrome and Firefox MV3 WebExtension bundles under
 * `dist/extension/chrome` and `dist/extension/firefox`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const ROOT = process.cwd();
const SRC = join(ROOT, "tools/oplaytcg-extension");
const OUT = join(ROOT, "dist/extension");

function manifestFor(target: "chrome" | "firefox"): Record<string, unknown> {
  const base = {
    manifest_version: 3,
    name: "Open-OPTCG for OPlayTCG",
    version: "0.1.0",
    description:
      "Play against or get live move suggestions from the Open-OPTCG learned AI on OPlayTCG.",
    permissions: ["storage"],
    host_permissions: [
      "https://oplaytcg.com/*",
      "https://api.github.com/*",
      "https://github.com/*",
      "https://objects.githubusercontent.com/*",
      "https://release-assets.githubusercontent.com/*",
    ],
    content_scripts: [
      {
        matches: ["https://oplaytcg.com/*"],
        js: ["hook.js"],
        run_at: "document_start",
        world: "MAIN",
      },
      {
        matches: ["https://oplaytcg.com/*"],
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
        id: "oplaytcg@open-optcg.org",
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
    ],
    outdir,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: target === "chrome" ? "chrome120" : "firefox128",
    sourcemap: false,
    minify: true,
  });
  writeFileSync(
    join(outdir, "manifest.json"),
    `${JSON.stringify(manifestFor(target), null, 2)}\n`,
  );
}

console.log(`Built Chrome and Firefox extensions in ${OUT}`);
