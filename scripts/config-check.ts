import * as fs from 'fs';
import * as path from 'path';
import { configValidationSchema } from '../src/config/config.schema';

export interface ConfigCheckResult {
  ok: boolean;
  errors: string[];
}

export function parseEnvFile(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

function sanitizeDetail(
  key: string,
  message: string,
  rawValue: unknown,
): string {
  let clean = message;
  if (typeof rawValue === 'string' && rawValue.length > 0) {
    clean = clean.split(rawValue).join('<redacted>');
  }
  return key ? `${key}: ${clean}` : clean;
}

export function checkConfig(
  env: Record<string, string | undefined>,
): ConfigCheckResult {
  const { error } = configValidationSchema.validate(env, {
    abortEarly: false,
    allowUnknown: true,
  });

  if (!error) {
    return { ok: true, errors: [] };
  }

  const errors = error.details.map((detail) => {
    const key = detail.path.join('.');
    const rawValue = key ? env[key] : undefined;
    return sanitizeDetail(key, detail.message, rawValue);
  });

  return { ok: false, errors };
}

function main(): void {
  const fileArg = process.argv[2];
  let env: Record<string, string | undefined>;

  if (fileArg) {
    const resolved = path.resolve(fileArg);
    if (!fs.existsSync(resolved)) {
      process.stderr.write(`Config file not found: ${resolved}\n`);
      process.exit(1);
    }
    env = parseEnvFile(fs.readFileSync(resolved, 'utf8'));
  } else {
    env = process.env;
  }

  const result = checkConfig(env);
  if (result.ok) {
    process.stdout.write('Configuration is valid.\n');
    process.exit(0);
  }

  process.stderr.write(
    `Configuration validation failed (${result.errors.length} error${result.errors.length === 1 ? '' : 's'}):\n`,
  );
  for (const err of result.errors) {
    process.stderr.write(`  - ${err}\n`);
  }
  process.exit(1);
}

if (require.main === module) {
  main();
}
