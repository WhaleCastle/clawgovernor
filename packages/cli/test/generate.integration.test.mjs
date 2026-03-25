import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { generatePlugin } from "../dist/generator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = resolve(__dirname, "fixtures");

describe("generatePlugin", () => {
  it("generates a valid OpenClaw plugin from petstore spec", async () => {
    const outputDir = resolve(__dirname, "__output_petstore");
    try {
      const result = await generatePlugin({
        specPath: resolve(fixturesDir, "petstore.yaml"),
        outputDir,
        force: true,
      });

      assert.ok(result.outputDir);
      assert.ok(Array.isArray(result.warnings));

      // Check plugin manifest exists and is valid JSON
      const manifest = JSON.parse(
        await readFile(resolve(outputDir, "openclaw.plugin.json"), "utf8"),
      );
      assert.ok(manifest.id);
      assert.ok(manifest.name);
      assert.ok(manifest.capabilities.includes("tools"));
      assert.ok(manifest.configSchema);
      assert.ok(manifest.configSchema.properties.baseUrl);

      // Check package.json has openclaw.extensions
      const pkg = JSON.parse(
        await readFile(resolve(outputDir, "package.json"), "utf8"),
      );
      assert.ok(pkg.openclaw);
      assert.ok(pkg.openclaw.extensions.length > 0);

      // Check plugin entry exists with security fixes
      const entry = await readFile(resolve(outputDir, "src/index.ts"), "utf8");
      assert.ok(entry.includes("register(api"));
      assert.ok(entry.includes("registerTool"));
      assert.ok(entry.includes("PolicyEngine"));
      assert.ok(entry.includes("evaluatePreExecution"));
      assert.ok(entry.includes("applyPostExecution"));
      // Verify fail-closed design: must await policyReady before execution
      assert.ok(entry.includes("await policyReady"), "Must await policy loading (fail-closed)");
      // Verify correct execute signature: execute(params) not execute(_id, params)
      assert.ok(entry.includes("async execute(params:"), "Must use execute(params) signature");
      // Verify audit flush after execution
      assert.ok(entry.includes("auditLogger.flush()"), "Must flush audit log");

      // Check operations file exists
      const ops = await readFile(resolve(outputDir, "src/operations.ts"), "utf8");
      assert.ok(ops.includes("generatedOperations"));
      assert.ok(ops.includes("toRequest"));

      // Check client exists
      const client = await readFile(resolve(outputDir, "src/client.ts"), "utf8");
      assert.ok(client.includes("ApiClient"));

      // Check policy file exists
      const policy = await readFile(resolve(outputDir, "clawgovernor.policy.yaml"), "utf8");
      assert.ok(policy.includes("version:"));
      assert.ok(policy.includes("policies:"));

      // Check README exists
      const readme = await readFile(resolve(outputDir, "README.md"), "utf8");
      assert.ok(readme.includes("ClawGovernor"));
      assert.ok(readme.includes("openclaw plugins install"));
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  });

  it("generates operations with isMutating flag", async () => {
    const outputDir = resolve(__dirname, "__output_complex");
    try {
      const result = await generatePlugin({
        specPath: resolve(fixturesDir, "complex.yaml"),
        outputDir,
        force: true,
      });

      const ops = await readFile(resolve(outputDir, "src/operations.ts"), "utf8");
      // POST/PUT/PATCH/DELETE should be isMutating: true
      assert.ok(ops.includes("isMutating: true"));
      // GET should be isMutating: false
      assert.ok(ops.includes("isMutating: false"));
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  });

  it("generates warnings for unsupported features", async () => {
    const outputDir = resolve(__dirname, "__output_unsupported");
    try {
      const result = await generatePlugin({
        specPath: resolve(fixturesDir, "unsupported.yaml"),
        outputDir,
        force: true,
      });

      assert.ok(result.warnings.length > 0);
    } finally {
      await rm(outputDir, { recursive: true, force: true });
    }
  });
});
