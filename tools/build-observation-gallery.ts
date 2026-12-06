import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";

const root = process.cwd();
const toolRoot = join(root, "tools/observation-gallery");
const [{ outputFiles: scripts }, { outputFiles: styles }] = await Promise.all([
  build({
    absWorkingDir: root,
    entryPoints: [join(toolRoot, "client.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    target: "es2022",
    minify: true,
    define: {
      "process.env.NODE_ENV": '"development"',
      "process.env.SYS1_COMPACT_FEATURES": '"all"',
    },
  }),
  build({
    absWorkingDir: root,
    entryPoints: [join(toolRoot, "styles.css")],
    bundle: true,
    write: false,
    loader: { ".css": "css" },
    minify: true,
  }),
]);

const faces = [
  [
    "Bricolage Grotesque",
    "200 800",
    "@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2",
  ],
  [
    "Instrument Sans",
    "400 700",
    "@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2",
  ],
  [
    "IBM Plex Mono",
    "400",
    "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
  ],
  [
    "Roboto Condensed",
    "700",
    "@fontsource/roboto-condensed/files/roboto-condensed-latin-700-normal.woff2",
  ],
] as const;
const fontCss = (
  await Promise.all(
    faces.map(async ([family, weight, file]) => {
      const bytes = await readFile(join(root, "node_modules", file));
      return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url("data:font/woff2;base64,${bytes.toString("base64")}") format("woff2")}`;
    }),
  )
).join("\n");
const js = scripts[0]!.text.replaceAll("</script", "<\\/script");
const css = `${fontCss}\n${styles[0]!.text}`;
const icon = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#17191a"/><circle cx="32" cy="32" r="20" fill="none" stroke="#c6674c" stroke-width="3"/><path d="M19 36 32 17l13 19-13 12Z" fill="none" stroke="#efeae1" stroke-width="3"/></svg>`,
);
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="Ten engine observations beside the exact v6 and experimental v7 model inputs.">
<title>Observatory · Open OPTCG model input inspector</title><link rel="icon" href="data:image/svg+xml,${icon}"><style>${css}</style></head>
<body><div id="gallery"><p style="padding:2rem">Building the engine observations…</p></div><script>${js}</script></body></html>`;
if (/(?:src|href)=["'](?!data:|#)/i.test(html))
  throw new Error("Gallery must not fetch runtime files");
const output = join(root, "dist/observation-gallery.html");
await mkdir(join(root, "dist"), { recursive: true });
await writeFile(output, html);
console.log(
  `Built ${output} (${Buffer.byteLength(html).toLocaleString()} bytes, 10 engine scenarios, no runtime fetches)`,
);
