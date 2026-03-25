import test from "node:test";
import assert from "node:assert/strict";
import { SqliteRateLimitStore } from "../dist/sqlite-store.js";

// Mock better-sqlite3 database using in-memory Map-based implementation
function createMockDatabase() {
  const tables = new Map();

  function ensureTable(name) {
    if (!tables.has(name)) tables.set(name, []);
  }

  const db = {
    pragma(source) { /* no-op for mock */ },
    exec(source) {
      if (source.includes("CREATE TABLE")) {
        ensureTable("rate_limits");
      }
    },
    prepare(source) {
      return {
        run(...params) {
          const rows = tables.get("rate_limits") || [];
          if (source.includes("DELETE")) {
            const threshold = params[0];
            const filtered = rows.filter((r) => r.window_start >= threshold);
            tables.set("rate_limits", filtered);
          } else if (source.includes("INSERT")) {
            const [opKey, windowStart, count] = params;
            const existing = rows.find(
              (r) => r.operation_key === opKey && r.window_start === windowStart,
            );
            if (existing) {
              existing.count += 1;
            } else {
              rows.push({ operation_key: opKey, window_start: windowStart, count: count ?? 1 });
            }
          }
        },
        get(...params) {
          const rows = tables.get("rate_limits") || [];
          if (source.includes("SELECT count")) {
            const [opKey, windowStart] = params;
            const found = rows.find(
              (r) => r.operation_key === opKey && r.window_start === windowStart,
            );
            return found ? { count: found.count } : undefined;
          }
          return undefined;
        },
      };
    },
    close() { db._closed = true; },
    _closed: false,
  };

  return db;
}

test("SqliteRateLimitStore: creates table on construction", () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);
  assert.ok(store, "Store should be created without error");
});

test("SqliteRateLimitStore: allows requests under limit", async () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);

  const exceeded = await store.incrementAndCheck("GET:/test", 5, 60_000);
  assert.equal(exceeded, false, "First request should not exceed limit");
});

test("SqliteRateLimitStore: tracks count across calls", async () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);

  for (let i = 0; i < 3; i++) {
    await store.incrementAndCheck("GET:/test", 5, 60_000);
  }

  const exceeded = await store.incrementAndCheck("GET:/test", 5, 60_000);
  assert.equal(exceeded, false, "4th request should still be under limit of 5");
});

test("SqliteRateLimitStore: blocks when limit exceeded", async () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);

  for (let i = 0; i < 5; i++) {
    const result = await store.incrementAndCheck("GET:/test", 5, 60_000);
    assert.equal(result, false, `Request ${i + 1} should be under limit`);
  }

  const exceeded = await store.incrementAndCheck("GET:/test", 5, 60_000);
  assert.equal(exceeded, true, "6th request should exceed limit of 5");
});

test("SqliteRateLimitStore: isolates different operation keys", async () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);

  for (let i = 0; i < 3; i++) {
    await store.incrementAndCheck("GET:/a", 3, 60_000);
  }

  const exceededA = await store.incrementAndCheck("GET:/a", 3, 60_000);
  assert.equal(exceededA, true, "GET:/a should be rate limited");

  const exceededB = await store.incrementAndCheck("GET:/b", 3, 60_000);
  assert.equal(exceededB, false, "GET:/b should not be rate limited");
});

test("SqliteRateLimitStore: close() closes the database", () => {
  const db = createMockDatabase();
  const store = new SqliteRateLimitStore(db);
  store.close();
  assert.equal(db._closed, true, "Database should be closed");
});
