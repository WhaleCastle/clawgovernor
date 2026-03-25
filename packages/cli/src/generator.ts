import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  renderPluginManifest,
  renderPackageJson,
  renderTsconfig,
  renderClientTs,
  renderPluginEntryTs,
  renderOperationsTs,
  renderDefaultPolicyYaml,
  renderReadme,
  type PluginTemplateData,
  type OperationTemplateData,
} from "@clawgovernor/openclaw-templates";
import { buildGeneratorResult } from "./openapi.js";
import type { NormalizedSchema, OperationDefinition } from "./types.js";

function emitJsonSchema(schema: NormalizedSchema): string {
  const inner = (current: NormalizedSchema): string => {
    const properties: string[] = [];

    switch (current.type) {
      case "object": {
        const childProperties = Object.entries(current.properties ?? {}).map(
          ([key, value]) => `${JSON.stringify(key)}: ${inner(value)}`,
        );
        properties.push(`type: "object"`);
        properties.push(`properties: { ${childProperties.join(", ")} }`);
        if ((current.required ?? []).length > 0) {
          properties.push(`required: ${JSON.stringify(current.required)}`);
        }
        break;
      }
      case "array":
        properties.push(`type: "array"`);
        properties.push(`items: ${inner(current.items ?? { type: "unknown" })}`);
        break;
      case "string":
      case "number":
      case "integer":
      case "boolean":
        properties.push(`type: ${JSON.stringify(current.type === "integer" ? "number" : current.type)}`);
        break;
      default:
        return `{ type: "object", properties: {} }`;
    }

    if (current.description) {
      properties.push(`description: ${JSON.stringify(current.description)}`);
    }
    if (current.enumValues && current.enumValues.length > 0) {
      properties.push(`enum: ${JSON.stringify(current.enumValues)}`);
    }

    return `{ ${properties.join(", ")} }`;
  };

  return inner(schema);
}

function buildOperationTemplate(operation: OperationDefinition): OperationTemplateData {
  return {
    toolName: operation.toolName,
    operationKey: operation.operationKey,
    summary: operation.summary,
    method: operation.method,
    routePath: operation.routePath,
    jsonSchema: emitJsonSchema(operation.schema),
    pathParams: operation.pathParams,
    queryParams: operation.queryParams,
    headerParams: operation.headerParams,
    cookieParams: operation.cookieParams,
    bodyFieldName: operation.bodyFieldName,
    isMutating: operation.isMutating,
  };
}

async function writeProjectFile(root: string, relativePath: string, content: string): Promise<void> {
  const targetPath = resolve(root, relativePath);
  await mkdir(dirname(targetPath), { recursive: true });
  await writeFile(targetPath, content, "utf8");
}

export interface GeneratePluginOptions {
  specPath: string;
  outputDir: string;
  force?: boolean;
  includeTags?: string[];
  excludeTags?: string[];
  maxOperations?: number;
  forceLargeSpec?: boolean;
}

const DEFAULT_MAX_OPERATIONS = 25;

export async function generatePlugin(options: GeneratePluginOptions): Promise<{ warnings: string[]; outputDir: string }> {
  const result = await buildGeneratorResult(options.specPath);

  // Apply tag filtering
  let filteredOperations = result.operations;

  if (options.includeTags && options.includeTags.length > 0) {
    const includeTags = new Set(options.includeTags);
    filteredOperations = filteredOperations.filter(
      (op) => op.tags.some((tag) => includeTags.has(tag)),
    );
  }

  if (options.excludeTags && options.excludeTags.length > 0) {
    const excludeTags = new Set(options.excludeTags);
    filteredOperations = filteredOperations.filter(
      (op) => !op.tags.some((tag) => excludeTags.has(tag)),
    );
  }

  // Enforce operation cap
  const maxOps = options.maxOperations ?? DEFAULT_MAX_OPERATIONS;
  if (filteredOperations.length > maxOps && !options.forceLargeSpec) {
    throw new Error(
      `Spec contains ${filteredOperations.length} operations (limit: ${maxOps}). ` +
      `Use --include-tags or --exclude-tags to reduce scope, or --force-large-spec to override. ` +
      `Large specs can cause context window bloat in LLM agents.`,
    );
  }

  if (options.force) {
    await rm(options.outputDir, { recursive: true, force: true });
  } else {
    try {
      const existing = await readdir(options.outputDir);
      if (existing.length > 0) {
        throw new Error(
          `Output directory "${options.outputDir}" already exists and is not empty. Use --force to overwrite.`,
        );
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  await mkdir(options.outputDir, { recursive: true });

  const templateData: PluginTemplateData = {
    pluginId: result.pluginId,
    pluginName: result.pluginName,
    pluginDescription: result.pluginDescription,
    operations: filteredOperations.map(buildOperationTemplate),
  };

  await Promise.all([
    writeProjectFile(options.outputDir, "openclaw.plugin.json", renderPluginManifest(templateData)),
    writeProjectFile(options.outputDir, "package.json", renderPackageJson(templateData)),
    writeProjectFile(options.outputDir, "tsconfig.json", renderTsconfig()),
    writeProjectFile(options.outputDir, "README.md", renderReadme(templateData)),
    writeProjectFile(options.outputDir, "src/client.ts", renderClientTs()),
    writeProjectFile(options.outputDir, "src/index.ts", renderPluginEntryTs(templateData)),
    writeProjectFile(options.outputDir, "src/operations.ts", renderOperationsTs(templateData)),
    writeProjectFile(options.outputDir, "clawgovernor.policy.yaml", renderDefaultPolicyYaml(templateData)),
  ]);

  return {
    warnings: result.warnings,
    outputDir: options.outputDir,
  };
}
