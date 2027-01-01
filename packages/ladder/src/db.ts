/**
 * The D1 surface this Worker stands on, declared structurally.
 *
 * Written out rather than imported from `@cloudflare/workers-types` so the
 * suite can satisfy it with Node's built-in SQLite (test/support/ladder-db.ts)
 * and the nightly job with D1's HTTP API, neither of which is Cloudflare's
 * runtime. It is the whole of what the ladder asks of a database.
 */

/* The caller names a row's shape (`first<Player>()`), exactly as D1's own
   binding does. A database cannot check it, so the type parameter is an
   assertion either way, which is what this rule objects to. */
/* eslint-disable @typescript-eslint/no-unnecessary-type-parameters */
export interface PreparedStatement {
  bind(...values: unknown[]): PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
/* eslint-enable @typescript-eslint/no-unnecessary-type-parameters */

export interface Database {
  prepare(sql: string): PreparedStatement;
  /** Runs every statement in one transaction, as D1's `batch` does. */
  batch(statements: PreparedStatement[]): Promise<unknown[]>;
}
