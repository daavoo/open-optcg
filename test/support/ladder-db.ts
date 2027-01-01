import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Database, PreparedStatement } from "@one-piece-sim/ladder";

/**
 * The ladder's D1 surface over Node's built-in SQLite, with the real
 * migrations applied. D1 is SQLite, so the queries the Worker sends run here
 * unchanged.
 */
export function ladderDatabase(): Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(
    readFileSync(
      new URL(
        "../../packages/ladder/migrations/0001_init.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  /* eslint-disable @typescript-eslint/no-unnecessary-type-parameters -- see PreparedStatement */
  const statement = (
    sql: string,
    values: unknown[] = [],
  ): PreparedStatement & {
    exec(): unknown;
  } => {
    const params = values as SQLInputValue[];
    return {
      bind: (...next: unknown[]) => statement(sql, next),
      first: <T>() =>
        Promise.resolve(
          (sqlite.prepare(sql).get(...params) as T | undefined) ?? null,
        ),
      all: <T>() =>
        Promise.resolve({ results: sqlite.prepare(sql).all(...params) as T[] }),
      run: () => Promise.resolve(sqlite.prepare(sql).run(...params)),
      exec: () => sqlite.prepare(sql).run(...params),
    };
  };
  /* eslint-enable @typescript-eslint/no-unnecessary-type-parameters */
  return {
    sqlite,
    prepare: (sql) => statement(sql),
    batch: (statements) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((entry) =>
          (entry as ReturnType<typeof statement>).exec(),
        );
        sqlite.exec("COMMIT");
        return Promise.resolve(results);
      } catch (error) {
        sqlite.exec("ROLLBACK");
        return Promise.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    },
  };
}
