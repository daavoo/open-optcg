/**
 * The Worker: the ranked API, the learned model, and the page.
 *
 * One origin for all three, so the page talks to `/api/*` without CORS and
 * reads the model from the path the build already points it at. The page and
 * card art are static assets; `wrangler.toml` routes only `/api/*` and the
 * model through this code, so serving the page costs no Worker invocation.
 */
import { handleApi, type LadderEnv } from "./api.js";

/** The one method of an R2 bucket this uses. */
interface ModelBucket {
  get(key: string): Promise<{ body: ReadableStream; httpEtag: string } | null>;
}

interface WorkerEnv extends LadderEnv {
  MODELS?: ModelBucket;
}

/**
 * `learned-model.json?v=<version>` from R2.
 *
 * The model is ~40 MB, over the 25 MiB cap on a static asset, so the deploy
 * uploads it to R2 under its version and this streams it back. The version is
 * a content hash (tools/build-web.ts), so the response may be cached forever.
 */
async function serveModel(request: Request, env: WorkerEnv): Promise<Response> {
  const version = new URL(request.url).searchParams.get("v");
  if (!version || !/^[0-9a-f]{16}$/.test(version) || !env.MODELS)
    return new Response("Not found", { status: 404 });
  const object = await env.MODELS.get(`learned-model/${version}.json`);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      "content-type": "application/json",
      etag: object.httpEtag,
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request, env);
    if (pathname === "/learned-model.json") return serveModel(request, env);
    return env.ASSETS
      ? env.ASSETS.fetch(request)
      : new Response("Not found", { status: 404 });
  },
};
