export interface GeneratedFile {
  path: string;
  content: string;
}

export interface OperationTemplateData {
  toolName: string;
  operationKey: string;
  summary: string;
  method: string;
  routePath: string;
  jsonSchema: string;
  pathParams: string[];
  queryParams: string[];
  headerParams: string[];
  cookieParams: string[];
  bodyFieldName?: string;
  isMutating: boolean;
}

export interface PluginTemplateData {
  pluginId: string;
  pluginName: string;
  pluginDescription: string;
  operations: OperationTemplateData[];
}

function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Renders openclaw.plugin.json manifest.
 */
export function renderPluginManifest(data: PluginTemplateData): string {
  return `${JSON.stringify(
    {
      id: data.pluginId,
      name: data.pluginName,
      description: data.pluginDescription,
      version: "0.1.0",
      capabilities: ["tools"],
      configSchema: {
        type: "object",
        additionalProperties: false,
        required: ["baseUrl"],
        properties: {
          baseUrl: {
            type: "string",
            description: "Base URL of the target API",
          },
          auth: {
            type: "object",
            additionalProperties: false,
            properties: {
              mode: {
                type: "string",
                enum: ["none", "bearer", "api-key", "basic"],
                description: "Authentication mode",
              },
              headerName: {
                type: "string",
                description: "Header name for API key auth (default: X-API-Key)",
              },
              tokenSecretRef: {
                type: "string",
                description: "OpenClaw SecretRef name for the auth token (recommended)",
              },
              tokenEnvVar: {
                type: "string",
                description: "Environment variable fallback for auth token (legacy)",
              },
            },
          },
          policyFile: {
            type: "string",
            description: "Path to clawgovernor.policy.yaml (default: ./clawgovernor.policy.yaml)",
          },
          auditFile: {
            type: "string",
            description: "Path for JSONL audit log output",
          },
        },
      },
    },
    null,
    2,
  )}
`;
}

/**
 * Renders package.json for the generated OpenClaw plugin.
 */
export function renderPackageJson(data: PluginTemplateData): string {
  return `${JSON.stringify(
    {
      name: `@clawgovernor/${data.pluginId}`,
      version: "0.1.0",
      private: true,
      type: "module",
      description: data.pluginDescription,
      main: "dist/index.js",
      openclaw: {
        extensions: ["./dist/index.js"],
      },
      scripts: {
        build: "tsc -p tsconfig.json",
      },
      engines: {
        node: ">=18",
      },
      dependencies: {
        "@clawgovernor/policy-core": "^0.1.0-alpha.1",
        undici: "^6.33.0",
        yaml: "^2.7.0",
      },
      devDependencies: {
        "@types/node": "^22.13.10",
        typescript: "^5.8.2",
      },
    },
    null,
    2,
  )}
`;
}

/**
 * Renders tsconfig.json for the generated plugin.
 */
export function renderTsconfig(): string {
  return `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "declaration": true,
    "lib": ["ES2022"],
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}
`;
}

/**
 * Renders the HTTP client for the generated plugin.
 */
export function renderClientTs(): string {
  return `import { fetch, Headers } from "undici";

export interface RequestConfig {
  operationName: string;
  method: string;
  pathTemplate: string;
  pathParams?: Record<string, unknown>;
  queryParams?: Record<string, unknown>;
  headers?: Record<string, string>;
  cookies?: Record<string, unknown>;
  body?: unknown;
}

export interface ClientOptions {
  baseUrl: string;
  authMode?: "none" | "bearer" | "api-key" | "basic";
  authHeaderName?: string;
  authToken?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function coerceQueryValue(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((entry) => coerceQueryValue(entry));
  if (value === null || value === undefined) return [];
  return [String(value)];
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (!Number.isNaN(seconds)) return seconds * 1000;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return null;
  return Math.max(0, timestamp - Date.now());
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly authMode: string;
  private readonly authHeaderName: string;
  private readonly authToken?: string;
  private readonly timeoutMs: number;

  public constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\\/+$/, "");
    this.authMode = options.authMode ?? "none";
    this.authHeaderName = options.authHeaderName ?? "X-API-Key";
    this.authToken = options.authToken;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async request(config: RequestConfig): Promise<unknown> {
    let attempt = 0;
    let rateLimitAttempts = 0;

    while (true) {
      const url = this.buildUrl(config.pathTemplate, config.pathParams, config.queryParams);
      const headers = new Headers(config.headers ?? {});

      if (this.authToken) {
        switch (this.authMode) {
          case "bearer":
            headers.set("Authorization", \`Bearer \${this.authToken}\`);
            break;
          case "api-key":
            headers.set(this.authHeaderName, this.authToken);
            break;
          case "basic":
            headers.set("Authorization", \`Basic \${Buffer.from(this.authToken).toString("base64")}\`);
            break;
        }
      }

      // Serialize cookie parameters into a Cookie header
      if (config.cookies && Object.keys(config.cookies).length > 0) {
        const cookieStr = Object.entries(config.cookies)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => \`\${encodeURIComponent(k)}=\${encodeURIComponent(String(v))}\`)
          .join("; ");
        if (cookieStr) headers.set("Cookie", cookieStr);
      }

      let body: string | undefined;
      if (config.body !== undefined) {
        headers.set("content-type", "application/json");
        body = JSON.stringify(config.body);
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const response = await fetch(url, {
          method: config.method,
          headers,
          body,
          signal: controller.signal,
        });

        if (response.status === 429 && rateLimitAttempts < 2) {
          rateLimitAttempts += 1;
          // Drain response body to release the connection for reuse
          await response.text().catch(() => {});
          const rawWait = parseRetryAfter(response.headers.get("retry-after")) ?? 1000 * rateLimitAttempts;
          // Cap Retry-After at 30 seconds to prevent hostile upstream stalling
          const waitMs = Math.min(rawWait, 30_000);
          await sleep(waitMs);
          continue;
        }

        if (response.status >= 500 && response.status < 600 && attempt < 1) {
          attempt += 1;
          // Drain response body to release the connection for reuse
          await response.text().catch(() => {});
          await sleep(250 * 2 ** attempt);
          continue;
        }

        if (!response.ok) {
          const errorBody = await response.text();
          throw new Error(\`[\${config.operationName}] HTTP \${response.status}: \${errorBody}\`);
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          return await response.json();
        }

        const text = await response.text();
        return text.length > 0 ? text : null;
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  private buildUrl(
    pathTemplate: string,
    pathParams: Record<string, unknown> = {},
    queryParams: Record<string, unknown> = {},
  ): string {
    const path = pathTemplate.replace(/\\{([^}]+)\\}/g, (_, key: string) => {
      const value = pathParams[key];
      if (value === undefined || value === null) {
        throw new Error(\`Missing required path parameter: \${key}\`);
      }
      return encodeURIComponent(String(value));
    });

    const url = new URL(path, \`\${this.baseUrl}/\`);
    for (const [key, value] of Object.entries(queryParams)) {
      for (const entry of coerceQueryValue(value)) {
        url.searchParams.append(key, entry);
      }
    }

    return url.toString();
  }
}
`;
}

/**
 * Renders the plugin entry point (src/index.ts) that registers tools with OpenClaw.
 */
export function renderPluginEntryTs(data: PluginTemplateData): string {
  return `import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ApiClient } from "./client.js";
import { generatedOperations } from "./operations.js";
import {
  PolicyEngine,
  loadPolicyFile,
  createAuditLogger,
  type PolicyResult,
} from "@clawgovernor/policy-core";

/**
 * OpenClaw plugin entry point.
 * Registers API tools with in-process policy enforcement.
 * Uses FAIL-CLOSED design: tools block until policy engine is ready.
 */
// Resolve paths relative to this plugin's directory, not process.cwd()
const __pluginDir = fileURLToPath(new URL(".", import.meta.url));

export default function register(api: any) {
  const config = api.config ?? {};
  const baseUrl = config.baseUrl;

  if (!baseUrl) {
    process.stderr.write("[clawgovernor] ERROR: baseUrl is required in plugin config\\n");
    return;
  }

  // Auth token resolution: explicit source only, no silent fallback
  let authToken: string | undefined;
  if (config.auth?.tokenSecretRef) {
    // SecretRef is resolved by the OpenClaw gateway before plugin init
    authToken = config.auth.tokenSecretRef;
    if (!authToken) {
      process.stderr.write("[clawgovernor] ERROR: tokenSecretRef configured but resolved to empty value\\n");
    }
  } else if (config.auth?.tokenEnvVar) {
    authToken = process.env[config.auth.tokenEnvVar];
    if (!authToken) {
      process.stderr.write(\`[clawgovernor] WARNING: tokenEnvVar '\${config.auth.tokenEnvVar}' is not set\\n\`);
    }
  }

  const client = new ApiClient({
    baseUrl,
    authMode: config.auth?.mode ?? "none",
    authHeaderName: config.auth?.headerName ?? "X-API-Key",
    authToken,
  });

  // Initialize policy engine — FAIL-CLOSED: tools wait for policy to load
  let policyEngine: PolicyEngine | undefined;
  let auditLogger: ReturnType<typeof createAuditLogger> | undefined;
  let policyReady: Promise<void>;

  // Resolve policy path: explicit config > plugin directory
  const policyFile = config.policyFile ?? "clawgovernor.policy.yaml";
  const pluginDirPolicy = resolve(__pluginDir, "..", policyFile);
  const policyPath = pluginDirPolicy;

  if (existsSync(policyPath)) {
    policyReady = loadPolicyFile(policyPath)
      .then((policyConfig) => {
        auditLogger = createAuditLogger({
          stdout: true,
          filePath: config.auditFile ?? "clawgovernor-audit.jsonl",
        });
        policyEngine = new PolicyEngine(policyConfig, auditLogger);
        process.stderr.write(\`[clawgovernor] Policy engine loaded from \${policyPath}\\n\`);
      })
      .catch((err) => {
        process.stderr.write(\`[clawgovernor] FATAL: Failed to load policy: \${err}\\n\`);
        // Mark policy as "failed" — tools will refuse to execute
        policyEngine = undefined;
      });
  } else {
    process.stderr.write(\`[clawgovernor] WARNING: No policy file found at \${policyPath}\\n\`);
    process.stderr.write(\`[clawgovernor] FATAL: For safety, all operations are blocked until a policy is configured.\\n\`);
    policyReady = Promise.resolve(); // Resolves, but policyEngine remains undefined.
  }

  // Register each generated operation as an OpenClaw tool
  for (const operation of generatedOperations) {
    const toolDef: any = {
      name: operation.toolName,
      description: operation.summary,
      parameters: operation.parameters,
      async execute(params: Record<string, unknown>) {
        try {
          // FAIL-CLOSED: Wait for policy engine to finish loading before any execution
          await policyReady;

          // If policy engine failed to load or is completely missing, block all operations
          if (!policyEngine) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Policy engine is not initialized. All operations blocked for safety.",
                },
              ],
            };
          }

          // Pre-execution policy check
          if (policyEngine) {
            const pre: PolicyResult = await policyEngine.evaluatePreExecution(
              operation.operationKey,
            );
            if (!pre.allowed) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: pre.blocked_reason ?? "Blocked by policy",
                  },
                ],
              };
            }
            // Enforce approval gates: block mutating operations that require approval
            if (pre.approval_required) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: \`Operation \${operation.operationKey} requires human approval. Enable this tool in your agent's tools.allow list and configure approval in openclaw.json.\`,
                  },
                ],
              };
            }
          }

          // Execute API call
          const result = await client.request(operation.toRequest(params));

          // Post-execution redaction + audit
          if (policyEngine) {
            const post = policyEngine.applyPostExecution(
              operation.operationKey,
              result,
              { context: { toolName: operation.toolName } },
            );
            // Flush audit log before returning to prevent data loss
            if (auditLogger) await auditLogger.flush();
            return formatResult(post.data ?? result);
          }

          return formatResult(result);
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: error instanceof Error ? error.message : String(error),
              },
            ],
          };
        }
      },
    };

    // Register with OpenClaw. Mutating operations are optional by default.
    if (operation.isMutating) {
      api.registerTool(toolDef, { optional: true });
    } else {
      api.registerTool(toolDef);
    }
  }

  // Graceful shutdown: flush audit logs on process exit
  const shutdown = async () => {
    if (auditLogger) {
      try { await auditLogger.flush(); } catch {}
    }
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  process.stderr.write(
    \`[clawgovernor] Registered \${generatedOperations.length} tools from \${${quote(data.pluginName)}}\\n\`,
  );
}

function formatResult(result: unknown) {
  if (result === null || result === undefined) {
    return { content: [{ type: "text" as const, text: "Operation completed." }] };
  }
  if (typeof result === "string") {
    return { content: [{ type: "text" as const, text: result }] };
  }
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: { result },
  };
}
`;
}

/**
 * Renders the generated operations file with tool metadata and request builders.
 */
export function renderOperationsTs(data: PluginTemplateData): string {
  const operationEntries = data.operations
    .map((op) => {
      const pickKeys = (keys: string[]) =>
        keys.length > 0
          ? `{ ${keys.map((k) => `${quote(k)}: params[${quote(k)}]`).join(", ")} }`
          : "{}";

      const bodyLine = op.bodyFieldName
        ? `      body: params[${quote(op.bodyFieldName)}],\n`
        : "";
      const cookieLine = op.cookieParams.length > 0
        ? `      cookies: ${pickKeys(op.cookieParams)},\n`
        : "";

      return `  {
    toolName: ${quote(op.toolName)},
    operationKey: ${quote(op.operationKey)},
    summary: ${quote(op.summary)},
    isMutating: ${op.isMutating},
    parameters: ${op.jsonSchema},
    toRequest(params: Record<string, unknown>) {
      return {
        operationName: ${quote(op.toolName)},
        method: ${quote(op.method)},
        pathTemplate: ${quote(op.routePath)},
        pathParams: ${pickKeys(op.pathParams)},
        queryParams: ${pickKeys(op.queryParams)},
        headers: ${pickKeys(op.headerParams)},
${cookieLine}${bodyLine}      };
    },
  }`;
    })
    .join(",\n");

  return `/**
 * Generated by ClawGovernor — do not edit manually.
 */
export const generatedOperations = [
${operationEntries}
];
`;
}

/**
 * Renders a default policy file.
 */
export function renderDefaultPolicyYaml(data: PluginTemplateData): string {
  const mutatingOps = data.operations.filter((op) => op.isMutating);
  const approvalRules = mutatingOps
    .map(
      (op) => `  # - operation: "${op.operationKey}"
  #   approval_required: true`,
    )
    .join("\n");

  return `# ClawGovernor Policy Configuration
# See: https://clawgovernor.io/docs/policy
version: "1.0"

policies:
  # Block all operations by default — uncomment to enable
  # - operation: "*"
  #   blocked: true

  # Rate limit all operations to 60 calls per minute
  - operation: "*"
    rate_limit: "60/minute"

${approvalRules ? `  # Require approval for mutating operations (uncomment to enable)\n${approvalRules}\n` : ""}  # Example: Redact sensitive fields from responses
  # - operation: "GET:/users/*"
  #   redact:
  #     - jsonPath: "$.ssn"
  #       action: remove
  #     - jsonPath: "$.email"
  #       action: mask
`;
}

/**
 * Renders README.md for the generated plugin.
 */
export function renderReadme(data: PluginTemplateData): string {
  const tools = data.operations
    .map(
      (op) =>
        `- \`${op.toolName}\` — ${op.summary}${op.isMutating ? " *(optional, requires approval)*" : ""}`,
    )
    .join("\n");

  return `# ${data.pluginName}

Generated by [ClawGovernor](https://clawgovernor.io) — enterprise policy and governance for OpenClaw.

## Installation

\`\`\`bash
cd ${data.pluginId}
npm install && npm run build
openclaw plugins install .
\`\`\`

## Configuration

Add to your \`openclaw.json\` plugins section:

\`\`\`json
{
  "plugins": {
    "${data.pluginId}": {
      "enabled": true,
      "config": {
        "baseUrl": "https://your-api.example.com",
        "auth": {
          "mode": "bearer",
          "tokenSecretRef": "YOUR_API_TOKEN"
        }
      }
    }
  }
}
\`\`\`

## Policy

Edit \`clawgovernor.policy.yaml\` to configure:
- Rate limits per operation
- Field-level response redaction
- Approval gates for mutating operations
- Operation blocking

## Generated Tools

${tools || "- None"}
`;
}
