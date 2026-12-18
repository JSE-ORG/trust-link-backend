import * as fs from 'fs';

interface OpenApiSchema {
  type?: string;
  required?: string[];
  properties?: Record<string, OpenApiSchema>;
  $ref?: string;
}

interface OpenApiParameter {
  name: string;
  in: string;
  required?: boolean;
}

interface OpenApiMediaType {
  schema?: OpenApiSchema;
}

interface OpenApiResponse {
  content?: Record<string, OpenApiMediaType>;
}

interface OpenApiOperation {
  parameters?: OpenApiParameter[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, OpenApiMediaType>;
  };
  responses?: Record<string, OpenApiResponse>;
}

interface OpenApiDocument {
  paths?: Record<string, Record<string, OpenApiOperation>>;
  components?: {
    schemas?: Record<string, OpenApiSchema>;
  };
}

const HTTP_METHODS = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
]);

function resolveSchema(
  doc: OpenApiDocument,
  schema?: OpenApiSchema,
): OpenApiSchema | undefined {
  if (!schema) return undefined;
  if (schema.$ref && schema.$ref.startsWith('#/components/schemas/')) {
    const name = schema.$ref.slice('#/components/schemas/'.length);
    return doc.components?.schemas?.[name];
  }
  return schema;
}

export function findBreakingChanges(
  base: OpenApiDocument,
  head: OpenApiDocument,
): string[] {
  const breaking: string[] = [];
  const basePaths = base.paths ?? {};
  const headPaths = head.paths ?? {};

  for (const [route, baseMethods] of Object.entries(basePaths)) {
    const headMethods = headPaths[route];
    if (!headMethods) {
      breaking.push(`Removed path: \`${route}\``);
      continue;
    }

    for (const [method, baseOp] of Object.entries(baseMethods)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue;
      const headOp = headMethods[method];
      if (!headOp) {
        breaking.push(
          `Removed operation: \`${method.toUpperCase()} ${route}\``,
        );
        continue;
      }

      const baseParams = new Map(
        (baseOp.parameters ?? []).map((p) => [`${p.in}:${p.name}`, p]),
      );
      for (const hp of headOp.parameters ?? []) {
        const key = `${hp.in}:${hp.name}`;
        const bp = baseParams.get(key);
        if (hp.required && (!bp || !bp.required)) {
          breaking.push(
            `New required parameter \`${hp.name}\` (${hp.in}) on \`${method.toUpperCase()} ${route}\``,
          );
        }
      }

      const baseBody = resolveSchema(
        base,
        baseOp.requestBody?.content?.['application/json']?.schema,
      );
      const headBody = resolveSchema(
        head,
        headOp.requestBody?.content?.['application/json']?.schema,
      );
      if (headBody?.required) {
        const baseReq = new Set(baseBody?.required ?? []);
        for (const field of headBody.required) {
          if (!baseReq.has(field)) {
            breaking.push(
              `New required request field \`${field}\` on \`${method.toUpperCase()} ${route}\``,
            );
          }
        }
      }

      for (const [status, baseResp] of Object.entries(baseOp.responses ?? {})) {
        if (!status.startsWith('2')) continue;
        const headResp = headOp.responses?.[status];
        if (!headResp) {
          breaking.push(
            `Removed ${status} response on \`${method.toUpperCase()} ${route}\``,
          );
          continue;
        }
        const baseRespSchema = resolveSchema(
          base,
          baseResp.content?.['application/json']?.schema,
        );
        const headRespSchema = resolveSchema(
          head,
          headResp.content?.['application/json']?.schema,
        );
        if (baseRespSchema?.properties && headRespSchema?.properties) {
          for (const prop of Object.keys(baseRespSchema.properties)) {
            if (!(prop in headRespSchema.properties)) {
              breaking.push(
                `Removed response field \`${prop}\` (${status}) on \`${method.toUpperCase()} ${route}\``,
              );
            }
          }
        }
      }
    }
  }

  return breaking;
}

function main(): void {
  const [basePath, headPath] = process.argv.slice(2);
  if (!basePath || !headPath) {
    process.stderr.write(
      'Usage: ts-node scripts/diff-openapi.ts <base.json> <head.json>\n',
    );
    process.exit(1);
  }

  const base = JSON.parse(fs.readFileSync(basePath, 'utf8')) as OpenApiDocument;
  const head = JSON.parse(fs.readFileSync(headPath, 'utf8')) as OpenApiDocument;
  const breaking = findBreakingChanges(base, head);

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (breaking.length === 0) {
    const msg = 'No breaking OpenAPI changes detected.\n';
    process.stdout.write(msg);
    if (summaryPath) {
      fs.appendFileSync(summaryPath, `### OpenAPI Diff\n\n${msg}`);
    }
    process.exit(0);
  }

  const lines = [
    '### Breaking OpenAPI Changes Detected',
    '',
    ...breaking.map((b) => `- ${b}`),
    '',
  ].join('\n');
  process.stderr.write(lines);
  if (summaryPath) {
    fs.appendFileSync(summaryPath, lines);
  }
  process.exit(1);
}

if (require.main === module) {
  main();
}
