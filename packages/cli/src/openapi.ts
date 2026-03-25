import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { parse as parseYaml } from "yaml";
import type {
  GeneratorResult,
  MediaTypeObject,
  NormalizedSchema,
  OpenApiDocument,
  OperationDefinition,
  OperationObject,
  ParameterObject,
  PathItemObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from "./types.js";

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isReferenceObject(value: unknown): value is ReferenceObject {
  return typeof value === "object" && value !== null && "$ref" in value;
}

function sanitizeName(input: string): string {
  const sanitized = input
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_")
    .toLowerCase();
  return sanitized.length > 0 ? sanitized : "generated_api";
}

function toToolName(operationId: string | undefined, method: string, routePath: string): string {
  if (operationId) {
    return sanitizeName(operationId);
  }

  return sanitizeName(`${method}_${routePath}`);
}

function joinDescriptions(values: Array<string | undefined>): string | undefined {
  const filtered = values.map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  return filtered.length > 0 ? filtered.join(" ") : undefined;
}

export async function loadOpenApiDocument(specPath: string): Promise<OpenApiDocument> {
  const raw = await readFile(specPath, "utf8");
  const extension = extname(specPath).toLowerCase();
  const document = extension === ".json" ? JSON.parse(raw) : parseYaml(raw);
  if (!document || typeof document !== "object" || typeof document.openapi !== "string") {
    throw new Error(`Invalid OpenAPI document: ${specPath}`);
  }

  return document as OpenApiDocument;
}

class Resolver {
  private readonly warnings = new Set<string>();

  public constructor(private readonly document: OpenApiDocument) {}

  public getWarnings(): string[] {
    return Array.from(this.warnings).sort();
  }

  public resolveSchema(schema: SchemaObject | ReferenceObject | undefined, trace: string[] = [], seenRefs: string[] = []): NormalizedSchema {
    if (!schema) {
      return { type: "object", properties: {}, required: [] };
    }

    const { resolved, refs } = this.resolveReference(schema, trace, seenRefs);
    if (!resolved) {
      return { type: "unknown" };
    }

    return this.normalizeSchema(resolved, trace, refs);
  }

  public resolveParameter(parameter: ParameterObject | ReferenceObject, trace: string[] = []): ParameterObject {
    const { resolved } = this.resolveReference(parameter, trace, []);
    if (!resolved || !("name" in resolved) || !("in" in resolved)) {
      throw new Error(`Unable to resolve parameter reference at ${trace.join(" -> ")}`);
    }

    return resolved as ParameterObject;
  }

  public resolveRequestBody(requestBody: RequestBodyObject | ReferenceObject | undefined, trace: string[] = []): RequestBodyObject | undefined {
    if (!requestBody) {
      return undefined;
    }

    const { resolved } = this.resolveReference(requestBody, trace, []);
    if (!resolved || !("content" in resolved || "required" in resolved)) {
      throw new Error(`Unable to resolve request body at ${trace.join(" -> ")}`);
    }

    return resolved as RequestBodyObject;
  }

  public resolveResponse(response: ResponseObject | ReferenceObject | undefined, trace: string[] = []): ResponseObject | undefined {
    if (!response) {
      return undefined;
    }

    const { resolved } = this.resolveReference(response, trace, []);
    if (!resolved) {
      return undefined;
    }

    return resolved as ResponseObject;
  }

  private resolveReference<T extends object>(
    value: T | ReferenceObject,
    trace: string[],
    seenRefs: string[],
  ): { resolved: T | undefined; refs: string[] } {
    if (!isReferenceObject(value)) {
      return { resolved: value as T, refs: seenRefs };
    }

    const ref = value.$ref;
    if (!ref.startsWith("#/")) {
      this.warnings.add(`Unsupported external reference: ${ref}`);
      return { resolved: undefined, refs: seenRefs };
    }

    if (seenRefs.includes(ref)) {
      this.warnings.add(`Recursive reference detected at ${trace.join(" -> ")}: ${ref}`);
      return { resolved: undefined, refs: seenRefs };
    }

    const target = ref
      .slice(2)
      .split("/")
      .reduce<unknown>((current, segment) => {
        // Decode JSON Pointer escape sequences per RFC 6901
        const decoded = segment.replace(/~1/g, "/").replace(/~0/g, "~");
        if (current && typeof current === "object" && decoded in current) {
          return (current as Record<string, unknown>)[decoded];
        }
        return undefined;
      }, this.document);

    if (!target || typeof target !== "object") {
      this.warnings.add(`Unresolved reference: ${ref}`);
      return { resolved: undefined, refs: seenRefs };
    }

    return this.resolveReference(target as T | ReferenceObject, trace, [...seenRefs, ref]);
  }

  private normalizeSchema(schema: SchemaObject, trace: string[], seenRefs: string[]): NormalizedSchema {
    if (schema.oneOf || schema.anyOf) {
      this.warnings.add(`Unsupported oneOf/anyOf schema at ${trace.join(" -> ") || "root"}; falling back to object.`);
      return { type: "object", properties: {}, required: [] };
    }

    if (schema.allOf && schema.allOf.length > 0) {
      return this.normalizeAllOf(schema, trace, seenRefs);
    }

    if (schema.enum && schema.enum.length > 0) {
      return {
        type: typeof schema.enum[0] === "number" ? "number" : typeof schema.enum[0] === "boolean" ? "boolean" : "string",
        description: schema.description,
        enumValues: schema.enum,
        nullable: schema.nullable,
      };
    }

    if (schema.type === "object" || schema.properties) {
      const properties: Record<string, NormalizedSchema> = {};
      for (const [propertyName, propertySchema] of Object.entries(schema.properties ?? {})) {
        properties[propertyName] = this.resolveSchema(propertySchema, [...trace, propertyName], seenRefs);
      }

      if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
        this.warnings.add(`additionalProperties is not supported at ${trace.join(" -> ") || "root"}; using object fallback.`);
      }

      return {
        type: "object",
        description: schema.description,
        properties,
        required: schema.required ?? [],
        nullable: schema.nullable,
      };
    }

    if (schema.type === "array") {
      return {
        type: "array",
        description: schema.description,
        items: this.resolveSchema(schema.items, [...trace, "items"], seenRefs),
        nullable: schema.nullable,
      };
    }

    if (schema.type === "string" || schema.type === "number" || schema.type === "integer" || schema.type === "boolean") {
      return {
        type: schema.type,
        description: schema.description,
        nullable: schema.nullable,
      };
    }

    this.warnings.add(`Unsupported schema at ${trace.join(" -> ") || "root"}; falling back to object.`);
    return { type: "object", properties: {}, required: [] };
  }

  private normalizeAllOf(schema: SchemaObject, trace: string[], seenRefs: string[]): NormalizedSchema {
    const base: NormalizedSchema = {
      type: "object",
      description: schema.description,
      properties: {},
      required: [],
      nullable: schema.nullable,
    };

    for (const [index, child] of (schema.allOf ?? []).entries()) {
      const normalized = this.resolveSchema(child, [...trace, `allOf[${index}]`], seenRefs);
      if (normalized.type !== "object") {
        this.warnings.add(`Non-object allOf member at ${trace.join(" -> ") || "root"}; ignoring.`);
        continue;
      }

      Object.assign(base.properties!, normalized.properties ?? {});
      base.required = Array.from(new Set([...(base.required ?? []), ...(normalized.required ?? [])]));
    }

    return base;
  }
}

function createParameterSchema(
  resolver: Resolver,
  parameters: Array<ParameterObject | ReferenceObject>,
  operationKey: string,
): {
  schema: NormalizedSchema;
  pathParams: string[];
  queryParams: string[];
  headerParams: string[];
  cookieParams: string[];
} {
  const properties: Record<string, NormalizedSchema> = {};
  const required: string[] = [];
  const pathParams: string[] = [];
  const queryParams: string[] = [];
  const headerParams: string[] = [];
  const cookieParams: string[] = [];

  for (const [index, rawParameter] of parameters.entries()) {
    const parameter = resolver.resolveParameter(rawParameter, [operationKey, `parameter[${index}]`]);
    const schema = resolver.resolveSchema(parameter.schema, [operationKey, parameter.name]);
    properties[parameter.name] = {
      ...schema,
      description: joinDescriptions([parameter.description, schema.description]),
    };

    if (parameter.required) {
      required.push(parameter.name);
    }

    if (parameter.in === "path") {
      pathParams.push(parameter.name);
    } else if (parameter.in === "query") {
      queryParams.push(parameter.name);
    } else if (parameter.in === "header") {
      headerParams.push(parameter.name);
    } else if (parameter.in === "cookie") {
      cookieParams.push(parameter.name);
    }
  }

  return {
    schema: {
      type: "object",
      properties,
      required,
    },
    pathParams,
    queryParams,
    headerParams,
    cookieParams,
  };
}

function findJsonMediaType(content?: Record<string, MediaTypeObject>): MediaTypeObject | undefined {
  if (!content) {
    return undefined;
  }

  for (const [contentType, mediaType] of Object.entries(content)) {
    if (contentType.includes("application/json")) {
      return mediaType;
    }
  }

  return undefined;
}

function addBodySchema(
  resolver: Resolver,
  parameterSchema: NormalizedSchema,
  requestBody: RequestBodyObject | undefined,
  operationKey: string,
): { schema: NormalizedSchema; bodyFieldName?: string } {
  if (!requestBody) {
    return { schema: parameterSchema };
  }

  const mediaType = findJsonMediaType(requestBody.content);
  if (!mediaType?.schema) {
    return { schema: parameterSchema };
  }

  const bodySchema = resolver.resolveSchema(mediaType.schema, [operationKey, "requestBody"]);
  const properties = { ...(parameterSchema.properties ?? {}) };
  const required = [...(parameterSchema.required ?? [])];
  properties.body = bodySchema;
  if (requestBody.required) {
    required.push("body");
  }

  return {
    bodyFieldName: "body",
    schema: {
      type: "object",
      properties,
      required,
    },
  };
}

function getPrimaryResponseSchema(resolver: Resolver, operation: OperationObject, operationKey: string): NormalizedSchema | undefined {
  const responses = operation.responses ?? {};
  const candidateCodes = Object.keys(responses)
    .filter((code) => /^2\d\d$/.test(code) || code === "default")
    .sort();

  for (const code of candidateCodes) {
    const resolved = resolver.resolveResponse(responses[code], [operationKey, `response:${code}`]);
    const mediaType = findJsonMediaType(resolved?.content);
    if (mediaType?.schema) {
      return resolver.resolveSchema(mediaType.schema, [operationKey, `response:${code}`, "schema"]);
    }
  }

  return undefined;
}

export async function buildGeneratorResult(specPath: string): Promise<GeneratorResult> {
  const document = await loadOpenApiDocument(specPath);
  const resolver = new Resolver(document);
  const operations: OperationDefinition[] = [];

  for (const [routePath, pathItem] of Object.entries(document.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = (pathItem as PathItemObject)[method];
      if (!operation) {
        continue;
      }

      const operationKey = `${method.toUpperCase()}:${routePath}`;
      const toolName = toToolName(operation.operationId, method, routePath);
      const summary = operation.summary ?? operation.description ?? operationKey;
      const combinedParameters = [...(pathItem.parameters ?? []), ...(operation.parameters ?? [])];
      const parameterBundle = createParameterSchema(resolver, combinedParameters, operationKey);
      const requestBody = resolver.resolveRequestBody(operation.requestBody, [operationKey, "requestBody"]);
      const combinedSchema = addBodySchema(resolver, parameterBundle.schema, requestBody, operationKey);
      const responseSchema = getPrimaryResponseSchema(resolver, operation, operationKey);

      const upperMethod = method.toUpperCase();
      operations.push({
        toolName,
        operationKey,
        summary,
        method: upperMethod,
        routePath,
        tags: operation.tags ?? [],
        pathParams: parameterBundle.pathParams,
        queryParams: parameterBundle.queryParams,
        headerParams: parameterBundle.headerParams,
        cookieParams: parameterBundle.cookieParams,
        bodyFieldName: combinedSchema.bodyFieldName,
        schema: combinedSchema.schema,
        responseSchema,
        isMutating: MUTATING_METHODS.has(upperMethod),
      });
    }
  }

  const baseName = sanitizeName(document.info?.title ?? basename(specPath, extname(specPath)));
  const pluginId = `clawgovernor-${baseName}`;
  const pluginName = document.info?.title?.trim() || `${baseName} API`;

  return {
    pluginId,
    pluginName: `ClawGovernor: ${pluginName}`,
    pluginDescription: document.info?.description ?? `Generated OpenClaw plugin for ${pluginName} with policy enforcement.`,
    operations,
    warnings: resolver.getWarnings(),
  };
}
