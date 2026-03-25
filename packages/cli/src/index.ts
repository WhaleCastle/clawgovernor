#!/usr/bin/env node

import process from "node:process";
import { resolve } from "node:path";
import { generatePlugin } from "./generator.js";

function printUsage(): void {
  console.error(`
ClawGovernor — OpenAPI to OpenClaw Plugin Generator
API governance for trusted OpenClaw gateways.

Usage:
  clawgovernor generate --spec <path> [options]

Options:
  --spec              Path to OpenAPI 3.x YAML or JSON spec (required)
  --output            Output directory (default: ./generated-plugin)
  --force             Overwrite existing output directory
  --include-tags      Comma-separated tags to include (filters operations)
  --exclude-tags      Comma-separated tags to exclude
  --max-operations    Max operations before failing (default: 25)
  --force-large-spec  Allow specs with more than --max-operations

Examples:
  clawgovernor generate --spec ./api.yaml
  clawgovernor generate --spec ./petstore.json --output ./my-plugin --force
  clawgovernor generate --spec ./api.yaml --include-tags users,billing
  clawgovernor generate --spec ./large-api.yaml --max-operations 50
  npx @clawgovernor/cli generate --spec ./api.yaml
`);
}

function readArg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index >= 0 && index + 1 < process.argv.length) {
    return process.argv[index + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  const command = process.argv[2];

  if (!command || command === "--help" || command === "-h") {
    printUsage();
    process.exit(0);
  }

  if (command !== "generate") {
    console.error(`Unknown command: ${command}`);
    printUsage();
    process.exit(1);
  }

  const specPath = readArg("--spec");
  if (!specPath) {
    console.error("Error: --spec is required");
    printUsage();
    process.exit(1);
  }

  const outputDir = readArg("--output") ?? "./generated-plugin";
  const force = process.argv.includes("--force");
  const includeTagsRaw = readArg("--include-tags");
  const excludeTagsRaw = readArg("--exclude-tags");
  const maxOperationsRaw = readArg("--max-operations");
  const forceLargeSpec = process.argv.includes("--force-large-spec");

  const includeTags = includeTagsRaw ? includeTagsRaw.split(",").map((t) => t.trim()) : undefined;
  const excludeTags = excludeTagsRaw ? excludeTagsRaw.split(",").map((t) => t.trim()) : undefined;
  let maxOperations: number | undefined;
  if (maxOperationsRaw) {
    maxOperations = parseInt(maxOperationsRaw, 10);
    if (!Number.isInteger(maxOperations) || maxOperations <= 0) {
      console.error("Error: --max-operations must be a positive integer");
      process.exit(1);
    }
  }

  try {
    const result = await generatePlugin({
      specPath: resolve(specPath),
      outputDir: resolve(outputDir),
      force,
      includeTags,
      excludeTags,
      maxOperations,
      forceLargeSpec,
    });

    if (result.warnings.length > 0) {
      console.error("\nWarnings:");
      for (const warning of result.warnings) {
        console.error(`  - ${warning}`);
      }
    }

    console.log(`\nOpenClaw plugin generated at: ${result.outputDir}`);
    console.log(`\nNext steps:`);
    console.log(`  cd ${outputDir}`);
    console.log(`  npm install && npm run build`);
    console.log(`  openclaw plugins install .`);
    console.log(`\nEdit clawgovernor.policy.yaml to configure rate limits, redaction, and approval gates.`);
  } catch (error) {
    console.error("Error:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

main();
