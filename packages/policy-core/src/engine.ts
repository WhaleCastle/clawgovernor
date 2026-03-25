import type { PolicyConfig, PolicyRule, RedactRule, ContentTypePolicy } from "./types.js";
import type { AuditLogger, AuditEntry } from "./audit.js";

/** Default regex presets for common secret patterns */
const DEFAULT_REGEX_PRESETS = [
  { name: "aws_key", pattern: "AKIA[0-9A-Z]{16}", replacement: "AKIA****REDACTED" },
  { name: "aws_secret", pattern: "(?<=['\"])[A-Za-z0-9/+=]{40}(?=['\"])", replacement: "****REDACTED_SECRET****" },
  { name: "credit_card", pattern: "\\b\\d{4}[- ]?\\d{4}[- ]?\\d{4}[- ]?\\d{4}\\b", replacement: "****-****-****-****" },
  { name: "bearer_token", pattern: "Bearer\\s+[A-Za-z0-9._~+/=-]+", replacement: "Bearer ****REDACTED****" },
  { name: "api_key_value", pattern: "(api[_-]?key|apikey|x-api-key|API[_-]?KEY)([\"']?\\s*[:=]\\s*[\"']?)([A-Za-z0-9_.-]{20,})", replacement: "$1$2****REDACTED****" },
];

export interface PolicyResult {
  allowed: boolean;
  blocked_reason?: string;
  approval_required: boolean;
  rate_limited: boolean;
  redaction_count: number;
}

interface RateLimitEntry {
  count: number;
  window_start: number;
  window_ms: number;
}

interface CompiledPolicyRule {
  rule: PolicyRule;
  matcher: (operationKey: string) => boolean;
}

export interface RateLimitStore {
  incrementAndCheck(operationKey: string, limit: number, windowMs: number): Promise<boolean>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, RateLimitEntry>();
  private lastCleanupAt = 0;
  private readonly cleanupIntervalMs: number;

  constructor(options?: { cleanupIntervalMs?: number }) {
    this.cleanupIntervalMs = options?.cleanupIntervalMs ?? 60_000;
  }

  async incrementAndCheck(operationKey: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();

    if (now - this.lastCleanupAt > this.cleanupIntervalMs) {
      for (const [key, entry] of this.entries) {
        if (now - entry.window_start > entry.window_ms) {
          this.entries.delete(key);
        }
      }
      this.lastCleanupAt = now;
    }

    const entry = this.entries.get(operationKey);

    if (!entry || now - entry.window_start > windowMs) {
      this.entries.set(operationKey, { count: 1, window_start: now, window_ms: windowMs });
      return false;
    }

    entry.count += 1;
    return entry.count > limit;
  }
}

export class PolicyEngine {
  private readonly config: PolicyConfig;
  private readonly auditLogger?: AuditLogger;
  private readonly rateLimitStore: RateLimitStore;
  private readonly compiledRegexes: Array<{ name: string; regex: RegExp; replacement: string }>;
  private readonly compiledPolicies: CompiledPolicyRule[];

  constructor(
    config: PolicyConfig,
    auditLogger?: AuditLogger,
    options: { rateLimitStore?: RateLimitStore } = {},
  ) {
    this.config = config;
    this.auditLogger = auditLogger;
    this.rateLimitStore = options.rateLimitStore ?? new MemoryRateLimitStore();

    const presets = config.regex_presets ?? DEFAULT_REGEX_PRESETS;
    this.compiledRegexes = presets.map((preset) => ({
      name: preset.name,
      regex: new RegExp(preset.pattern, "g"),
      replacement: preset.replacement,
    }));

    this.compiledPolicies = config.policies.map((rule) => ({
      rule,
      matcher: this.compileOperationMatcher(rule.operation),
    }));
  }

  // Wildcard matching:
  //   ** matches across path segments (e.g. "DELETE:/admin/**" matches "DELETE:/admin/users/123")
  //   *  matches within a single path segment (e.g. "GET:/users/*" matches "GET:/users/123" but NOT "GET:/users/123/details")
  // When used alone (e.g. operation: "*"), matches everything.
  private compileOperationMatcher(pattern: string): (operationKey: string) => boolean {
    if (!pattern.includes("*")) {
      return (operationKey: string) => operationKey === pattern;
    }

    // Exact "*" means match all
    if (pattern === "*") {
      return () => true;
    }

    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    // Replace ** first (cross-segment), then * (single-segment)
    const withGlobstar = escaped.replace(/\*\*/g, "\0GLOBSTAR\0");
    const withStar = withGlobstar.replace(/\*/g, "[^/]*");
    const final = withStar.replace(/\0GLOBSTAR\0/g, ".*");

    const regex = new RegExp("^" + final + "$");
    return (operationKey: string) => regex.test(operationKey);
  }

  private findMatchingRules(operationKey: string): PolicyRule[] {
    return this.compiledPolicies.filter(({ matcher }) => matcher(operationKey)).map(({ rule }) => rule);
  }

  private async checkRateLimit(operationKey: string, rateLimit: string): Promise<boolean> {
    const match = rateLimit.match(/^(\d+)\/(minute|hour)$/);
    if (!match) return false;

    const limit = parseInt(match[1], 10);
    const windowMs = match[2] === "minute" ? 60_000 : 3_600_000;

    return this.rateLimitStore.incrementAndCheck(operationKey, limit, windowMs);
  }

  // Mutates data in-place. Caller must clone beforehand if original must be preserved.
  private applyRedactionInPlace(data: unknown, rules: RedactRule[]): { count: number } {
    if (data === null || data === undefined || typeof data !== "object") {
      return { count: 0 };
    }

    let count = 0;
    for (const rule of rules) {
      const tokens = this.parseJsonPath(rule.jsonPath);
      if (tokens.length === 0) continue;
      count += this.redactAtPath(data, tokens, rule.action);
    }

    return { count };
  }

  private parseJsonPath(jsonPath: string): string[] {
    const normalized = jsonPath.trim().replace(/^\$\.?/, "");
    if (!normalized) return [];

    const tokens = normalized.match(/([^[.\]]+)|\[\*\]/g) ?? [];
    return tokens.map((token) => (token === "[*]" ? "*" : token));
  }

  private redactAtPath(node: unknown, pathParts: string[], action: "mask" | "remove"): number {
    if (pathParts.length === 0 || node === null || node === undefined) return 0;

    const [current, ...rest] = pathParts;
    let count = 0;

    if (current === "*") {
      if (Array.isArray(node)) {
        for (const item of node) {
          count += this.redactAtPath(item, rest, action);
        }
      }
      return count;
    }

    if (typeof node !== "object") return 0;

    const obj = node as Record<string, unknown>;

    if (rest.length === 0) {
      if (!(current in obj)) return 0;

      if (action === "remove") {
        delete obj[current];
        return 1;
      }

      obj[current] = this.maskValue(obj[current]);
      return 1;
    }

    return this.redactAtPath(obj[current], rest, action);
  }

  private maskValue(value: unknown): unknown {
    if (typeof value === "string") return this.maskString(value);
    return "****";
  }

  private maskString(value: string): string {
    if (value.length <= 2) return "**";
    if (value.includes("@")) {
      const [local, ...domainParts] = value.split("@");
      const domain = domainParts.join("@");
      if (local.length > 0) {
        return `${local[0]}***@${domain}`;
      } else {
        return `***@${domain}`;
      }
    }
    return `${value[0]}${"*".repeat(Math.min(value.length - 2, 8))}${value[value.length - 1]}`;
  }

  private applyRegexMasking(text: string): { result: string; count: number } {
    let count = 0;
    let result = text;

    for (const { regex, replacement } of this.compiledRegexes) {
      result = result.replace(regex, () => {
        count += 1;
        return replacement;
      });
    }

    return { result, count };
  }

  private applyRegexMaskingInPlace(data: unknown): { count: number } {
    let count = 0;
    const MAX_DEPTH = 64;

    const visit = (node: unknown, depth: number): void => {
      if (depth > MAX_DEPTH || node === null || node === undefined) return;
      if (node instanceof Date || node instanceof Map || node instanceof Set || node instanceof RegExp) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          const item = node[i];
          if (typeof item === "string") {
            const masked = this.applyRegexMasking(item);
            if (masked.count > 0) {
              node[i] = masked.result;
              count += masked.count;
            }
          } else {
            visit(item, depth + 1);
          }
        }
        return;
      }
      if (typeof node === "object") {
        const obj = node as Record<string, unknown>;
        for (const key of Object.keys(obj)) {
          const value = obj[key];
          if (typeof value === "string") {
            const masked = this.applyRegexMasking(value);
            if (masked.count > 0) {
              obj[key] = masked.result;
              count += masked.count;
            }
          } else {
            visit(value, depth + 1);
          }
        }
      }
    };

    visit(data, 0);
    return { count };
  }

  private getContentTypePolicy(): ContentTypePolicy {
    return this.config.content_types ?? { json: "redact", text: "regex_only", binary: "block" };
  }

  /**
   * Evaluate policy BEFORE tool execution. Returns whether the call is allowed.
   */
  async evaluatePreExecution(operationKey: string): Promise<PolicyResult> {
    const rules = this.findMatchingRules(operationKey);

    for (const rule of rules) {
      if (rule.blocked) {
        return {
          allowed: false,
          blocked_reason: `Operation ${operationKey} is blocked by policy.`,
          approval_required: false,
          rate_limited: false,
          redaction_count: 0,
        };
      }
    }

    for (const rule of rules) {
      if (rule.rate_limit && (await this.checkRateLimit(operationKey, rule.rate_limit))) {
        return {
          allowed: false,
          blocked_reason: `Rate limit exceeded for ${operationKey}.`,
          approval_required: false,
          rate_limited: true,
          redaction_count: 0,
        };
      }
    }

    return {
      allowed: true,
      approval_required: rules.some((rule) => rule.approval_required),
      rate_limited: false,
      redaction_count: 0,
    };
  }

  /**
   * Apply post-execution redaction and audit logging.
   */
  applyPostExecution(
    operationKey: string,
    responseData: unknown,
    options?: {
      context?: { toolName?: string; senderId?: string; channel?: string };
      contentType?: string;
    },
  ): { data: unknown; redaction_count: number } {
    const context = options?.context;
    const contentType = options?.contentType ?? "application/json";
    const rules = this.findMatchingRules(operationKey);
    const ctPolicy = this.getContentTypePolicy();
    let totalRedactions = 0;
    let processedData = responseData;

    if (contentType.includes("application/json") || contentType.includes("text/json")) {
      if (ctPolicy.json === "passthrough") {
        return { data: responseData, redaction_count: 0 };
      }

      const redactionRules = rules.flatMap((rule) => rule.redact ?? []);
      const needsRedaction = redactionRules.length > 0;
      const needsRegex = this.compiledRegexes.length > 0;

      // Clone once if any mutation will happen, to avoid modifying the original
      if (needsRedaction || needsRegex) {
        if (processedData !== null && processedData !== undefined && typeof processedData === "object") {
          processedData = structuredClone(processedData);
        }
      }

      if (needsRedaction) {
        const { count } = this.applyRedactionInPlace(processedData, redactionRules);
        totalRedactions += count;
      }

      if (needsRegex) {
        const { count } = this.applyRegexMaskingInPlace(processedData);
        totalRedactions += count;
      }
    } else if (contentType.includes("text/")) {
      if (ctPolicy.text === "passthrough") {
        return { data: responseData, redaction_count: 0 };
      }

      if (typeof responseData === "string") {
        const { result, count } = this.applyRegexMasking(responseData);
        processedData = result;
        totalRedactions += count;
      }
    } else if (ctPolicy.binary === "block") {
      return { data: "[BINARY CONTENT BLOCKED BY POLICY]", redaction_count: 1 };
    }

    if (this.auditLogger) {
      const entry: AuditEntry = {
        timestamp: new Date().toISOString(),
        operation: operationKey,
        content_type: contentType,
        redaction_count: totalRedactions,
        policy_version: this.config.version,
        tool_name: context?.toolName,
        sender_id: context?.senderId,
        channel: context?.channel,
      };
      this.auditLogger.log(entry);
    }

    return { data: processedData, redaction_count: totalRedactions };
  }
}
