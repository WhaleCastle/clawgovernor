export interface ReferenceObject {
  $ref: string;
}

export interface SchemaObject {
  type?: string;
  description?: string;
  enum?: Array<string | number | boolean | null>;
  properties?: Record<string, SchemaObject | ReferenceObject>;
  required?: string[];
  items?: SchemaObject | ReferenceObject;
  nullable?: boolean;
  allOf?: Array<SchemaObject | ReferenceObject>;
  oneOf?: Array<SchemaObject | ReferenceObject>;
  anyOf?: Array<SchemaObject | ReferenceObject>;
  additionalProperties?: boolean | SchemaObject | ReferenceObject;
}

export interface ParameterObject {
  name: string;
  in: "query" | "path" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema?: SchemaObject | ReferenceObject;
}

export interface MediaTypeObject {
  schema?: SchemaObject | ReferenceObject;
}

export interface RequestBodyObject {
  required?: boolean;
  content?: Record<string, MediaTypeObject>;
}

export interface ResponseObject {
  description?: string;
  content?: Record<string, MediaTypeObject>;
}

export interface OperationObject {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Array<ParameterObject | ReferenceObject>;
  requestBody?: RequestBodyObject | ReferenceObject;
  responses?: Record<string, ResponseObject | ReferenceObject>;
}

export interface PathItemObject {
  parameters?: Array<ParameterObject | ReferenceObject>;
  get?: OperationObject;
  post?: OperationObject;
  put?: OperationObject;
  patch?: OperationObject;
  delete?: OperationObject;
}

export interface OpenApiDocument {
  openapi: string;
  info?: {
    title?: string;
    version?: string;
    description?: string;
  };
  paths?: Record<string, PathItemObject>;
  components?: {
    schemas?: Record<string, SchemaObject | ReferenceObject>;
    parameters?: Record<string, ParameterObject | ReferenceObject>;
    requestBodies?: Record<string, RequestBodyObject | ReferenceObject>;
    responses?: Record<string, ResponseObject | ReferenceObject>;
  };
}

export interface NormalizedSchema {
  type: "object" | "array" | "string" | "number" | "integer" | "boolean" | "unknown";
  description?: string;
  enumValues?: Array<string | number | boolean | null>;
  properties?: Record<string, NormalizedSchema>;
  required?: string[];
  items?: NormalizedSchema;
  nullable?: boolean;
}

export interface OperationDefinition {
  toolName: string;
  operationKey: string;
  summary: string;
  method: string;
  routePath: string;
  tags: string[];
  pathParams: string[];
  queryParams: string[];
  headerParams: string[];
  cookieParams: string[];
  bodyFieldName?: string;
  schema: NormalizedSchema;
  responseSchema?: NormalizedSchema;
  isMutating: boolean;
}

export interface GeneratorResult {
  pluginId: string;
  pluginName: string;
  pluginDescription: string;
  operations: OperationDefinition[];
  warnings: string[];
}
