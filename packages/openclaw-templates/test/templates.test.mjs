import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  renderPluginManifest,
  renderPackageJson,
  renderTsconfig,
  renderClientTs,
  renderPluginEntryTs,
  renderOperationsTs,
  renderDefaultPolicyYaml,
  renderReadme,
} from "../dist/index.js";

const sampleData = {
  pluginId: "clawgovernor-test-api",
  pluginName: "ClawGovernor: Test API",
  pluginDescription: "Test API plugin",
  operations: [
    {
      toolName: "list_users",
      operationKey: "GET:/users",
      summary: "List all users",
      method: "GET",
      routePath: "/users",
      jsonSchema: '{ type: "object", properties: {} }',
      pathParams: [],
      queryParams: ["limit", "offset"],
      headerParams: ["X-Request-Id"],
      cookieParams: [],
      bodyFieldName: undefined,
      isMutating: false,
    },
    {
      toolName: "create_user",
      operationKey: "POST:/users",
      summary: "Create a user",
      method: "POST",
      routePath: "/users",
      jsonSchema: '{ type: "object", properties: { body: { type: "object" } } }',
      pathParams: [],
      queryParams: [],
      headerParams: [],
      cookieParams: ["session_id"],
      bodyFieldName: "body",
      isMutating: true,
    },
  ],
};

describe("renderPluginManifest", () => {
  it("produces valid JSON with required fields", () => {
    const result = renderPluginManifest(sampleData);
    const manifest = JSON.parse(result);
    assert.equal(manifest.id, "clawgovernor-test-api");
    assert.equal(manifest.name, "ClawGovernor: Test API");
    assert.ok(manifest.capabilities.includes("tools"));
    assert.ok(manifest.configSchema.properties.baseUrl);
    assert.ok(manifest.configSchema.properties.auth);
  });

  it("includes tokenSecretRef in auth config schema", () => {
    const result = renderPluginManifest(sampleData);
    const manifest = JSON.parse(result);
    assert.ok(manifest.configSchema.properties.auth.properties.tokenSecretRef);
    assert.ok(manifest.configSchema.properties.auth.properties.tokenEnvVar);
  });
});

describe("renderPackageJson", () => {
  it("produces valid JSON with openclaw extensions", () => {
    const result = renderPackageJson(sampleData);
    const pkg = JSON.parse(result);
    assert.ok(pkg.openclaw);
    assert.ok(pkg.openclaw.extensions.length > 0);
    assert.equal(pkg.type, "module");
    assert.ok(pkg.dependencies["@clawgovernor/policy-core"]);
  });
});

describe("renderTsconfig", () => {
  it("produces valid JSON tsconfig", () => {
    const result = renderTsconfig();
    const tsconfig = JSON.parse(result);
    assert.equal(tsconfig.compilerOptions.target, "ES2022");
    assert.equal(tsconfig.compilerOptions.module, "NodeNext");
    assert.equal(tsconfig.compilerOptions.strict, true);
  });
});

describe("renderClientTs", () => {
  it("includes ApiClient class", () => {
    const result = renderClientTs();
    assert.ok(result.includes("export class ApiClient"));
    assert.ok(result.includes("export interface RequestConfig"));
    assert.ok(result.includes("export interface ClientOptions"));
  });

  it("includes cookie serialization", () => {
    const result = renderClientTs();
    assert.ok(result.includes("config.cookies"), "Should handle cookies in request config");
    assert.ok(result.includes('headers.set("Cookie"'), "Should set Cookie header");
  });

  it("includes retry logic with response body draining", () => {
    const result = renderClientTs();
    assert.ok(result.includes("response.text().catch"), "Should drain response body on retry");
    assert.ok(result.includes("Math.min(rawWait, 30_000)"), "Should cap Retry-After at 30s");
  });

  it("includes auth modes: bearer, api-key, basic", () => {
    const result = renderClientTs();
    assert.ok(result.includes('"bearer"'));
    assert.ok(result.includes('"api-key"'));
    assert.ok(result.includes('"basic"'));
  });
});

describe("renderPluginEntryTs", () => {
  it("includes fail-closed policy design", () => {
    const result = renderPluginEntryTs(sampleData);
    assert.ok(result.includes("await policyReady"), "Must await policy loading");
    assert.ok(result.includes("PolicyEngine"), "Must use PolicyEngine");
    assert.ok(result.includes("evaluatePreExecution"), "Must check pre-execution policy");
    assert.ok(result.includes("applyPostExecution"), "Must apply post-execution redaction");
  });

  it("uses explicit auth source selection (no silent fallback)", () => {
    const result = renderPluginEntryTs(sampleData);
    assert.ok(result.includes("config.auth?.tokenSecretRef"), "Should check tokenSecretRef");
    assert.ok(result.includes("config.auth?.tokenEnvVar"), "Should check tokenEnvVar");
    // Should NOT have a chained ?? fallback from SecretRef to env
    assert.ok(!result.includes("tokenSecretRef ??"), "Must not silently fall back from SecretRef to env");
  });

  it("registers mutating tools as optional", () => {
    const result = renderPluginEntryTs(sampleData);
    assert.ok(result.includes("optional: true"), "Mutating tools should be registered as optional");
  });

  it("flushes audit log before returning", () => {
    const result = renderPluginEntryTs(sampleData);
    assert.ok(result.includes("auditLogger.flush()"), "Must flush audit log");
  });
});

describe("renderOperationsTs", () => {
  it("includes all operations with toRequest", () => {
    const result = renderOperationsTs(sampleData);
    assert.ok(result.includes("list_users"));
    assert.ok(result.includes("create_user"));
    assert.ok(result.includes("toRequest"));
    assert.ok(result.includes("generatedOperations"));
  });

  it("includes query params for GET operation", () => {
    const result = renderOperationsTs(sampleData);
    assert.ok(result.includes('"limit"'));
    assert.ok(result.includes('"offset"'));
  });

  it("includes body field for POST operation", () => {
    const result = renderOperationsTs(sampleData);
    assert.ok(result.includes('body: params["body"]'));
  });

  it("includes cookie params when present", () => {
    const result = renderOperationsTs(sampleData);
    assert.ok(result.includes("cookies:"), "Should emit cookies for operations with cookie params");
    assert.ok(result.includes('"session_id"'));
  });

  it("sets isMutating correctly", () => {
    const result = renderOperationsTs(sampleData);
    assert.ok(result.includes("isMutating: false"));
    assert.ok(result.includes("isMutating: true"));
  });
});

describe("renderDefaultPolicyYaml", () => {
  it("includes version and policies", () => {
    const result = renderDefaultPolicyYaml(sampleData);
    assert.ok(result.includes('version: "1.0"'));
    assert.ok(result.includes("policies:"));
  });

  it("includes rate limit rule", () => {
    const result = renderDefaultPolicyYaml(sampleData);
    assert.ok(result.includes('rate_limit: "60/minute"'));
  });

  it("has approval rules commented out by default", () => {
    const result = renderDefaultPolicyYaml(sampleData);
    // Mutating ops should have approval rules but COMMENTED OUT
    assert.ok(result.includes("POST:/users"), "Should mention the mutating operation");
    assert.ok(result.includes("# - operation:") || result.includes("#   approval_required"),
      "Approval rules should be commented out");
    // Should NOT have an uncommented approval_required line
    const lines = result.split("\n");
    const activeApprovalLines = lines.filter(
      (l) => l.includes("approval_required: true") && !l.trim().startsWith("#"),
    );
    assert.equal(activeApprovalLines.length, 0, "No active (uncommented) approval_required lines");
  });
});

describe("renderReadme", () => {
  it("includes plugin name and install instructions", () => {
    const result = renderReadme(sampleData);
    assert.ok(result.includes("ClawGovernor: Test API"));
    assert.ok(result.includes("openclaw plugins install"));
    assert.ok(result.includes("clawgovernor.policy.yaml"));
  });

  it("marks mutating tools as optional", () => {
    const result = renderReadme(sampleData);
    assert.ok(result.includes("create_user"));
    assert.ok(result.includes("optional, requires approval"));
  });

  it("lists all generated tools", () => {
    const result = renderReadme(sampleData);
    assert.ok(result.includes("list_users"));
    assert.ok(result.includes("create_user"));
  });
});
