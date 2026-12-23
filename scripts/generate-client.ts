import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Schema {
  type?: string;
  format?: string;
  $ref?: string;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  enum?: Array<string | number | boolean>;
  allOf?: Schema[];
  oneOf?: Schema[];
  nullable?: boolean;
}

interface Operation {
  operationId?: string;
  parameters?: Array<{ name: string; in: string; required?: boolean; schema?: Schema }>;
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}

interface OpenApiDocument {
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Schema> };
}

const root = resolve(process.cwd());
const spec = JSON.parse(
  readFileSync(resolve(root, 'openapi.json'), 'utf8'),
) as OpenApiDocument;

function identifier(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_$]/g, '_');
  return /^[A-Za-z_$]/.test(cleaned) ? cleaned : `_${cleaned}`;
}

function refName(ref: string): string {
  return identifier(ref.split('/').pop() ?? 'Unknown');
}

function toType(schema: Schema | undefined): string {
  if (!schema) return 'unknown';
  if (schema.$ref) return refName(schema.$ref);
  if (schema.oneOf?.length) return schema.oneOf.map(toType).join(' | ');
  if (schema.allOf?.length) return schema.allOf.map(toType).join(' & ');
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  if (schema.type === 'array') return `Array<${toType(schema.items)}>`;
  if (schema.type === 'integer' || schema.type === 'number') return 'number';
  if (schema.type === 'boolean') return 'boolean';
  if (schema.type === 'string') return 'string';
  if (schema.type === 'object' || schema.properties) {
    const required = new Set(schema.required ?? []);
    const fields = Object.entries(schema.properties ?? {}).map(
      ([name, property]) =>
        `${JSON.stringify(name)}${required.has(name) ? '' : '?'}: ${toType(property)};`,
    );
    if (!fields.length && schema.additionalProperties) {
      return `Record<string, ${typeof schema.additionalProperties === 'object' ? toType(schema.additionalProperties) : 'unknown'}>`;
    }
    return `{ ${fields.join(' ')} }`;
  }
  return 'unknown';
}

const schemaNames = Object.keys(spec.components?.schemas ?? {});
const declarations = schemaNames.map((name) => {
  const schema = spec.components?.schemas?.[name];
  return `export type ${identifier(name)} = ${toType(schema)};\n`;
});

const methods: string[] = [];
for (const [path, pathItem] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!operation || !['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
    const name =
      operation.operationId ??
      `${method}_${path.replace(/[^A-Za-z0-9]+/g, '_')}`;
    const parameters = operation.parameters ?? [];
    const args = parameters
      .filter((parameter) => parameter.in === 'path' || parameter.in === 'query')
      .map(
        (parameter) =>
          `${identifier(parameter.name)}${parameter.required ? '' : '?'}: ${toType(parameter.schema)}`,
      );
    const bodySchema =
      operation.requestBody?.content?.['application/json']?.schema;
    if (bodySchema) args.push(`body: ${toType(bodySchema)}`);
    const success = Object.entries(operation.responses ?? {}).find(([status]) =>
      /^2/.test(status),
    )?.[1];
    const responseSchema =
      success?.content?.['application/json']?.schema ??
      success?.content?.['application/problem+json']?.schema;
    const responseType = toType(responseSchema);
    const pathParams = parameters
      .filter((parameter) => parameter.in === 'path')
      .map((parameter) => [parameter.name, `params.${identifier(parameter.name)}`] as const);
    let url = JSON.stringify(path);
    for (const [name, expression] of pathParams) {
      url = `(${url}).replace(${JSON.stringify(`{${name}}`)}, encodeURIComponent(String(${expression})))`;
    }
    methods.push(
      `  ${identifier(name)}(${args.length ? `params: { ${args.join('; ')} }` : ''}): Promise<${responseType}> { return this.request(${method.toUpperCase()}, ${url}, ${bodySchema ? 'params.body' : 'undefined'}); }`,
    );
  }
}

const output = `export interface TrustLinkClientOptions { baseUrl: string; getAccessToken?: () => string | undefined }\n\n${declarations.join('\n')}\nexport class TrustLinkClient {\n  private readonly baseUrl: string;\n  private readonly getAccessToken?: () => string | undefined;\n  constructor(options: TrustLinkClientOptions) { this.baseUrl = options.baseUrl.replace(/\\/$/, ''); this.getAccessToken = options.getAccessToken; }\n  private async request<T>(method: string, path: string, body?: unknown): Promise<T> { const token = this.getAccessToken?.(); const response = await fetch(this.baseUrl + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); if (!response.ok) throw new Error('TrustLink request failed: ' + response.status); return await response.json() as T; }\n${methods.join('\n')}\n}\n`;

mkdirSync(resolve(root, 'client'), { recursive: true });
writeFileSync(resolve(root, 'client', 'index.ts'), output);
