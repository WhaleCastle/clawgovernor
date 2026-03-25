import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAuditLogger } from "../dist/audit.js";

test("createAuditLogger: flush drains tracked writes without retaining completed promises", async () => {
  const dir = await mkdtemp(join(tmpdir(), "policy-pro-audit-"));
  const filePath = join(dir, "audit.jsonl");
  const logger = createAuditLogger({ stdout: false, filePath });

  logger.log({
    timestamp: new Date().toISOString(),
    operation: "GET:/users/{id}",
    content_type: "application/json",
    redaction_count: 2,
    policy_version: "1.0",
  });

  await logger.flush();
  await logger.flush();

  const contents = await readFile(filePath, "utf8");
  assert.equal(contents.trim().split("\n").length, 1);
});
