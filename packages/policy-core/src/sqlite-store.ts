import type { RateLimitStore } from "./engine.js";

interface BetterSqlite3Database {
  pragma(source: string): unknown;
  prepare(source: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
  };
  exec(source: string): void;
  close(): void;
}

/**
 * SQLite-backed rate limit store using better-sqlite3.
 * Persists counters across gateway restarts.
 * Uses WAL mode for concurrent read performance.
 */
const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;

export class SqliteRateLimitStore implements RateLimitStore {
  private readonly db: BetterSqlite3Database;
  private readonly cleanupIntervalMs: number;
  private lastCleanupAt = 0;

  constructor(db: BetterSqlite3Database, options?: { cleanupIntervalMs?: number }) {
    this.db = db;
    this.cleanupIntervalMs = options?.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rate_limits (
        operation_key TEXT NOT NULL,
        window_start INTEGER NOT NULL,
        count INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (operation_key, window_start)
      )
    `);
  }

  async incrementAndCheck(operationKey: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const windowStart = now - (now % windowMs);

    // Periodic cleanup — only run at configured interval, not per-request
    if (now - this.lastCleanupAt > this.cleanupIntervalMs) {
      this.db.prepare("DELETE FROM rate_limits WHERE window_start < ?").run(windowStart - windowMs);
      this.lastCleanupAt = now;
    }

    // Upsert current window
    this.db.prepare(`
      INSERT INTO rate_limits (operation_key, window_start, count)
      VALUES (?, ?, 1)
      ON CONFLICT(operation_key, window_start)
      DO UPDATE SET count = count + 1
    `).run(operationKey, windowStart);

    // Check count
    const row = this.db.prepare(
      "SELECT count FROM rate_limits WHERE operation_key = ? AND window_start = ?",
    ).get(operationKey, windowStart) as { count: number } | undefined;

    return (row?.count ?? 0) > limit;
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Factory: creates a SqliteRateLimitStore if better-sqlite3 is available.
 * Falls back gracefully if not installed.
 */
export async function createSqliteRateLimitStore(
  dbPath: string,
): Promise<SqliteRateLimitStore> {
  let Database: new (path: string) => BetterSqlite3Database;
  try {
    // @ts-ignore — better-sqlite3 is an optional peer dependency
    const mod = await import("better-sqlite3");
    Database = mod.default ?? mod;
  } catch {
    throw new Error(
      "better-sqlite3 is not installed. Install it for durable rate limiting: npm install better-sqlite3",
    );
  }
  const db = new Database(dbPath);
  return new SqliteRateLimitStore(db);
}
