/**
 * What a stranger with a loop can cost, and the one thing that says no.
 *
 * The limit itself is Cloudflare's rate-limiting binding, keyed by the
 * connecting IP, which Cloudflare holds and this Worker never stores. The
 * binding is optional in code because a local run and the suite have none, and
 * `REQUIRE_RATE_LIMIT` (declared in wrangler.toml, beside the binding) is what
 * turns a deploy that lost its binding into a 503 rather than an unlimited API.
 */

/** The one method of Cloudflare's rate-limiting binding this uses. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface RateLimitEnv {
  RATE_LIMITER?: RateLimiter;
  /** Set by a deploy that binds the limiter; absent locally and in tests. */
  REQUIRE_RATE_LIMIT?: string;
}

export type RateLimitVerdict = "allowed" | "refused" | "unconfigured";

export async function rateLimit(
  env: RateLimitEnv,
  request: Request,
): Promise<RateLimitVerdict> {
  const limiter = env.RATE_LIMITER;
  if (!limiter) return env.REQUIRE_RATE_LIMIT ? "unconfigured" : "allowed";
  const key = request.headers.get("cf-connecting-ip") ?? "anonymous";
  const { success } = await limiter.limit({ key });
  return success ? "allowed" : "refused";
}
