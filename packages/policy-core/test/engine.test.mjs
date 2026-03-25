import test from "node:test";
import assert from "node:assert/strict";
import { MemoryRateLimitStore, PolicyEngine } from "../dist/engine.js";

const baseConfig = {
  version: "1.0",
  policies: [
    {
      operation: "GET:/users/{id}",
      redact: [
        { jsonPath: "$.email", action: "mask" },
        { jsonPath: "$.ssn", action: "remove" },
      ],
    },
    {
      operation: "PUT:**",
      approval_required: true,
      rate_limit: "3/minute",
    },
    {
      operation: "DELETE:/admin/**",
      blocked: true,
    },
  ],
  content_types: {
    json: "redact",
    text: "regex_only",
    binary: "block",
  },
};

test("PolicyEngine: blocks operations marked as blocked", async () => {
  const engine = new PolicyEngine(baseConfig);
  const result = await engine.evaluatePreExecution("DELETE:/admin/users");
  assert.equal(result.allowed, false);
  assert.match(result.blocked_reason, /blocked by policy/);
});

test("PolicyEngine: allows non-blocked operations", async () => {
  const engine = new PolicyEngine(baseConfig);
  const result = await engine.evaluatePreExecution("GET:/users/{id}");
  assert.equal(result.allowed, true);
  assert.equal(result.approval_required, false);
});

test("PolicyEngine: flags approval_required for write operations", async () => {
  const engine = new PolicyEngine(baseConfig);
  const result = await engine.evaluatePreExecution("PUT:/users/123");
  assert.equal(result.allowed, true);
  assert.equal(result.approval_required, true);
});

test("PolicyEngine: rate limits after threshold", async () => {
  const engine = new PolicyEngine(baseConfig);

  for (let i = 0; i < 3; i += 1) {
    const result = await engine.evaluatePreExecution("PUT:/users/123");
    assert.equal(result.allowed, true, `Request ${i + 1} should be allowed`);
  }

  const result = await engine.evaluatePreExecution("PUT:/users/123");
  assert.equal(result.allowed, false);
  assert.equal(result.rate_limited, true);
});

test("PolicyEngine: supports injected rate limit stores", async () => {
  const engine = new PolicyEngine(baseConfig, undefined, {
    rateLimitStore: new MemoryRateLimitStore(),
  });

  await engine.evaluatePreExecution("PUT:/users/123");
  await engine.evaluatePreExecution("PUT:/users/123");
  await engine.evaluatePreExecution("PUT:/users/123");
  const result = await engine.evaluatePreExecution("PUT:/users/123");

  assert.equal(result.allowed, false);
  assert.equal(result.rate_limited, true);
});

test("PolicyEngine: redacts email with masking", () => {
  const engine = new PolicyEngine(baseConfig);
  const data = { name: "John", email: "john@example.com", ssn: "123-45-6789" };
  const { data: result, redaction_count } = engine.applyPostExecution(
    "GET:/users/{id}",
    data,
    { contentType: "application/json" },
  );

  assert.equal(redaction_count, 2);
  assert.equal(result.name, "John");
  assert.match(result.email, /j\*\*\*@example\.com/);
  assert.equal(result.ssn, undefined);
});

test("PolicyEngine: blocks binary content by default", () => {
  const engine = new PolicyEngine(baseConfig);
  const { data, redaction_count } = engine.applyPostExecution(
    "GET:/users/{id}",
    Buffer.from("binary data"),
    { contentType: "application/octet-stream" },
  );

  assert.equal(data, "[BINARY CONTENT BLOCKED BY POLICY]");
  assert.equal(redaction_count, 1);
});

test("PolicyEngine: applies regex masking to text content", () => {
  const engine = new PolicyEngine(baseConfig);
  const text = "Your key is AKIAIOSFODNN7EXAMPLE and card 4111-1111-1111-1111";
  const { data, redaction_count } = engine.applyPostExecution(
    "GET:/users/{id}",
    text,
    { contentType: "text/plain" },
  );

  assert.ok(typeof data === "string");
  assert.ok(!data.includes("AKIAIOSFODNN7EXAMPLE"), "AWS key should be redacted");
  assert.ok(!data.includes("4111-1111-1111-1111"), "Credit card should be redacted");
  assert.ok(redaction_count >= 2);
});

test("PolicyEngine: no redaction for unmatched operations", () => {
  const engine = new PolicyEngine(baseConfig);
  const data = { email: "test@test.com", secret: "password" };
  const { data: result, redaction_count } = engine.applyPostExecution(
    "GET:/public/info",
    data,
  );

  assert.equal(redaction_count, 0);
  assert.equal(result.email, "test@test.com");
});

test("PolicyEngine: supports nested wildcard redaction", () => {
  const engine = new PolicyEngine({
    ...baseConfig,
    policies: [
      {
        operation: "GET:/nested",
        redact: [{ jsonPath: "$.items[*].nested_items[*].secret", action: "remove" }],
      },
    ],
  });

  const data = {
    items: [
      { nested_items: [{ secret: "one", keep: true }, { secret: "two", keep: true }] },
      { nested_items: [{ secret: "three", keep: true }] },
    ],
  };

  const { data: result, redaction_count } = engine.applyPostExecution(
    "GET:/nested",
    data,
  );

  assert.equal(redaction_count, 3);
  assert.deepEqual(result, {
    items: [
      { nested_items: [{ keep: true }, { keep: true }] },
      { nested_items: [{ keep: true }] },
    ],
  });
});

test("PolicyEngine: single * matches one path segment only", async () => {
  const engine = new PolicyEngine({
    version: "1.0",
    policies: [{ operation: "GET:/users/*", blocked: true }],
  });

  // Should match single segment
  const result1 = await engine.evaluatePreExecution("GET:/users/123");
  assert.equal(result1.allowed, false, "GET:/users/123 should be blocked by GET:/users/*");

  // Should NOT match multiple segments
  const result2 = await engine.evaluatePreExecution("GET:/users/123/details");
  assert.equal(result2.allowed, true, "GET:/users/123/details should NOT be blocked by GET:/users/*");
});

test("PolicyEngine: double ** matches across path segments", async () => {
  const engine = new PolicyEngine({
    version: "1.0",
    policies: [{ operation: "DELETE:/admin/**", blocked: true }],
  });

  // Should match single segment
  const result1 = await engine.evaluatePreExecution("DELETE:/admin/users");
  assert.equal(result1.allowed, false, "DELETE:/admin/users should be blocked");

  // Should also match deep segments
  const result2 = await engine.evaluatePreExecution("DELETE:/admin/users/123/details");
  assert.equal(result2.allowed, false, "DELETE:/admin/users/123/details should be blocked by **");
});

test("PolicyEngine: standalone * matches all operations", async () => {
  const engine = new PolicyEngine({
    version: "1.0",
    policies: [{ operation: "*", rate_limit: "10/minute" }],
  });

  const result = await engine.evaluatePreExecution("GET:/anything/at/all");
  assert.equal(result.allowed, true, "Standalone * should match but just rate-limit");
});

test("PolicyEngine: regex masking preserves Date, Map, and Set", () => {
  const engine = new PolicyEngine({
    ...baseConfig,
    policies: [{ operation: "GET:/typed" }],
  });

  const createdAt = new Date("2024-01-01T00:00:00.000Z");
  const data = {
    createdAt,
    tokens: new Set(["AKIAIOSFODNN7EXAMPLE"]),
    metadata: new Map([["key", "value"]]),
    secret: "Bearer abcdef1234567890",
  };

  const { data: result, redaction_count } = engine.applyPostExecution(
    "GET:/typed",
    data,
  );

  assert.equal(redaction_count, 1);
  assert.ok(result.createdAt instanceof Date);
  assert.ok(result.tokens instanceof Set);
  assert.ok(result.metadata instanceof Map);
  assert.match(result.secret, /REDACTED/);
});
