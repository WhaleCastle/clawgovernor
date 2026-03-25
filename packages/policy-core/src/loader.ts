import { readFile } from "node:fs/promises";
import { normalize } from "node:path";
import type { PolicyConfig } from "./types.js";

/**
 * Loads and validates a clawgovernor.policy.yaml file.
 */
export async function loadPolicyFile(filePath: string): Promise<PolicyConfig> {
  const normalized = normalize(filePath);
  if (normalized.includes("..")) {
    throw new Error(`Policy file path contains path traversal: ${filePath}`);
  }

  const raw = await readFile(normalized, "utf8");

  const { parse } = await import("yaml");
  const parsed = parse(raw);

  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Invalid policy file: ${filePath}`);
  }

  const config = parsed as PolicyConfig;

  if (!config.version) {
    throw new Error(`Policy file missing 'version' field: ${filePath}`);
  }

  if (!Array.isArray(config.policies)) {
    throw new Error(`Policy file missing 'policies' array: ${filePath}`);
  }

  for (const rule of config.policies) {
    if (!rule.operation || typeof rule.operation !== "string") {
      throw new Error(`Policy rule missing 'operation' field in: ${filePath}`);
    }

    if (rule.redact) {
      for (const redactRule of rule.redact) {
        if (!redactRule.jsonPath || !redactRule.action) {
          throw new Error(`Redact rule missing jsonPath or action in operation: ${rule.operation}`);
        }
        if (redactRule.action !== "mask" && redactRule.action !== "remove") {
          throw new Error(`Invalid redact action '${redactRule.action}' in operation: ${rule.operation}. Must be 'mask' or 'remove'.`);
        }
      }
    }

    if (rule.rate_limit) {
      const match = rule.rate_limit.match(/^(\d+)\/(minute|hour)$/);
      if (!match) {
        throw new Error(`Invalid rate_limit format '${rule.rate_limit}' in operation: ${rule.operation}. Use 'N/minute' or 'N/hour'.`);
      }
    }
  }

  // Validate content_types if provided
  if (config.content_types) {
    const ct = config.content_types;
    if (ct.json !== undefined && ct.json !== "redact" && ct.json !== "passthrough") {
      throw new Error(`Invalid content_types.json value '${ct.json}' in: ${filePath}. Must be 'redact' or 'passthrough'.`);
    }
    if (ct.text !== undefined && ct.text !== "regex_only" && ct.text !== "passthrough") {
      throw new Error(`Invalid content_types.text value '${ct.text}' in: ${filePath}. Must be 'regex_only' or 'passthrough'.`);
    }
    if (ct.binary !== undefined && ct.binary !== "block" && ct.binary !== "passthrough") {
      throw new Error(`Invalid content_types.binary value '${ct.binary}' in: ${filePath}. Must be 'block' or 'passthrough'.`);
    }
  }

  // Validate regex_presets if provided
  if (config.regex_presets) {
    if (!Array.isArray(config.regex_presets)) {
      throw new Error(`Policy file 'regex_presets' must be an array: ${filePath}`);
    }
    for (const preset of config.regex_presets) {
      if (!preset.name || !preset.pattern || !preset.replacement) {
        throw new Error(`Regex preset missing name, pattern, or replacement in: ${filePath}`);
      }
      try {
        new RegExp(preset.pattern, "g");
      } catch (err) {
        throw new Error(`Invalid regex pattern '${preset.pattern}' in preset '${preset.name}': ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return config;
}
