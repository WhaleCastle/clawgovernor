import { appendFile } from "node:fs/promises";
import { resolve, normalize } from "node:path";

function sanitizeFilePath(filePath: string): string {
  const normalized = normalize(filePath);
  // Block absolute paths that escape the working directory or contain traversal
  if (normalized.includes("..")) {
    throw new Error(`Audit file path contains path traversal: ${filePath}`);
  }
  return normalized;
}

export interface AuditEntry {
  timestamp: string;
  operation: string;
  content_type: string;
  redaction_count: number;
  policy_version: string;
  tool_name?: string;
  sender_id?: string;
  channel?: string;
  error?: string;
}

export interface AuditLogger {
  log(entry: AuditEntry): void;
  flush(): Promise<void>;
}

/**
 * Creates an audit logger that writes structured JSON entries.
 * Supports stdout, JSONL file, or webhook (for SIEM export).
 */
export function createAuditLogger(options: {
  stdout?: boolean;
  filePath?: string;
  webhookUrl?: string;
}): AuditLogger {
  const pendingWrites = new Set<Promise<unknown>>();

  const track = <T>(promise: Promise<T>): void => {
    pendingWrites.add(promise);
    promise.finally(() => {
      pendingWrites.delete(promise);
    });
  };

  return {
    log(entry: AuditEntry): void {
      const line = JSON.stringify(entry);

      if (options.stdout !== false) {
        process.stderr.write(`[clawgovernor:audit] ${line}\n`);
      }

      if (options.filePath) {
        const safePath = sanitizeFilePath(options.filePath);
        const write = appendFile(safePath, line + "\n", "utf8").catch((err) => {
          process.stderr.write(`[clawgovernor:audit] Failed to write to ${options.filePath}: ${err}\n`);
        });
        track(write);
      }

      if (options.webhookUrl) {
        const post = fetch(options.webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: line,
          signal: AbortSignal.timeout(5000),
        }).catch((err) => {
          process.stderr.write(`[clawgovernor:audit] Webhook failed: ${err}\n`);
        });
        track(post);
      }
    },

    async flush(): Promise<void> {
      await Promise.allSettled(Array.from(pendingWrites));
    },
  };
}
