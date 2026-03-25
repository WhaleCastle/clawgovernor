export interface RedactRule {
  /** JSONPath expression targeting the field to redact */
  jsonPath: string;
  /** Action to take: "mask" partially hides, "remove" deletes the field */
  action: "mask" | "remove";
}

export interface PolicyRule {
  /** Operation identity: "METHOD:/path" e.g. "GET:/users/{id}" or "PUT:*" for wildcards */
  operation: string;
  /** Fields to redact from the response */
  redact?: RedactRule[];
  /** Whether this operation requires explicit approval before execution */
  approval_required?: boolean;
  /** Rate limit in "N/minute" or "N/hour" format */
  rate_limit?: string;
  /** Whether to block this operation entirely */
  blocked?: boolean;
}

export interface ContentTypePolicy {
  /** How to handle JSON responses */
  json?: "redact" | "passthrough";
  /** How to handle plain text responses */
  text?: "regex_only" | "passthrough";
  /** How to handle binary responses */
  binary?: "block" | "passthrough";
}

export interface RegexPreset {
  name: string;
  pattern: string;
  replacement: string;
}

export interface PolicyConfig {
  version: string;
  policies: PolicyRule[];
  content_types?: ContentTypePolicy;
  regex_presets?: RegexPreset[];
}
