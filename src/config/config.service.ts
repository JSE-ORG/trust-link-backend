import { Injectable } from '@nestjs/common';
import { ConfigService as NestConfigService } from '@nestjs/config';

/**
 * Thrown by {@link ConfigService.requireAutoReleaseSourceAddress} when
 * `AUTO_RELEASE_SOURCE_ADDRESS` is unset.
 *
 * A framework-neutral `Error` on purpose: the auto-release worker lets it
 * propagate to its own catch-and-log handler, and `DlqController` catches it
 * and rethrows `ServiceUnavailableException` to surface a 503. The two used
 * to raise different exception types for the same misconfiguration (#672).
 */
export class AutoReleaseSourceNotConfiguredError extends Error {
  constructor() {
    super(
      'AUTO_RELEASE_SOURCE_ADDRESS is not configured, so auto-release is unavailable.',
    );
    this.name = 'AutoReleaseSourceNotConfiguredError';
  }
}

export interface Config {
  PORT: number;
  DATABASE_URL: string;
  FRONTEND_URL: string;
  /** Public base URL evidence objects are served from. */
  EVIDENCE_STORAGE_BASE_URL: string;
  CONTACT_ENCRYPTION_KEY?: string;
  CREDENTIAL_ENCRYPTION_KEY?: string;
  DB_POOL_CONNECTION_LIMIT?: number;
  DB_POOL_TIMEOUT_MS?: number;
  REQUEST_TIMEOUT_MS?: number;
  SEP10_JWT_SECRET: string;
  /** Secret used to sign simulated S3 pre-signed evidence URLs (required). */
  PRESIGN_SECRET: string;
  ADMIN_ADDRESS: string;
  ADMIN_NOTIFICATION_EMAIL?: string;
  ADMIN_DAILY_SUMMARY_HOUR?: number;
  /** Validated threshold for the daily stale-dispute escalation worker. */
  DISPUTE_ESCALATION_HOURS: number;
  AUTO_RELEASE_SOURCE_ADDRESS?: string;
  NODE_ENV: 'development' | 'production' | 'test';
  SENDGRID_API_KEY?: string;
  /** #839 — Verified sender address. Required whenever SENDGRID_API_KEY is set. */
  SENDGRID_FROM_EMAIL?: string;
  /**
   * #839 — Dynamic template id per notification type. A missing id for a type
   * is reported at boot by NotificationsService rather than at send time.
   */
  SENDGRID_TEMPLATE_FUNDED?: string;
  SENDGRID_TEMPLATE_SHIPPED?: string;
  SENDGRID_TEMPLATE_DELIVERED?: string;
  SENDGRID_TEMPLATE_DISPUTED?: string;
  SENDGRID_TEMPLATE_COMPLETED?: string;
  SENDGRID_TEMPLATE_REFUNDED?: string;
  SENDGRID_TEMPLATE_CANCELLED?: string;
  SENDGRID_TEMPLATE_DELAYED?: string;
  SENDGRID_TEMPLATE_EXCEPTION?: string;
  SENDGRID_TEMPLATE_RELEASE_REMINDER?: string;
  SENDGRID_TEMPLATE_SHIP_REMINDER?: string;
  SENDGRID_TEMPLATE_ADMIN_DAILY_SUMMARY?: string;
  SENDGRID_TEMPLATE_VENDOR_WEEKLY_SUMMARY?: string;
  SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY?: string;
  /** Admin alert when the other party responds to a dispute (#1394). */
  SENDGRID_TEMPLATE_DISPUTE_RESPONSE?: string;
  /** New message in a dispute thread (#1395). */
  SENDGRID_TEMPLATE_DISPUTE_MESSAGE?: string;
  SENDGRID_TEMPLATE_STALLED?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM_NUMBER?: string;
  STELLAR_NETWORK: 'TESTNET' | 'MAINNET';
  STELLAR_HORIZON_URL?: string;
  ALLOWED_ORIGINS?: string;
  STELLAR_WEBHOOK_SECRET?: string;
  LOG_LEVEL?: string;
  API_BASE_URL?: string;
  REDIS_URL?: string;
  ESCROW_CACHE_TTL_SECONDS?: number;
  OTEL_ENABLED?: string;
  OTEL_SERVICE_NAME?: string;
  OTEL_SERVICE_VERSION?: string;
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  AUTH_CHALLENGE_WINDOW?: number;
  AUTH_CHALLENGE_LIMIT?: number;
  PUBLIC_WINDOW?: number;
  PUBLIC_LIMIT?: number;
  REFRESH_TOKEN_TTL?: number;
  SENTRY_DSN?: string;
  /** #1175 — Optional validated Sentry trace sample-rate override (0 to 1). */
  SENTRY_TRACES_SAMPLE_RATE?: number;
  GIT_SHA?: string;
  /** #971 — Trusted proxy setting; see common/security/trust-proxy.config. */
  TRUST_PROXY?: string;
  EVIDENCE_UPLOAD_LIMIT?: number;
  EVIDENCE_UPLOAD_TTL?: number;
  SOROBAN_RPC_URL?: string;
  /** Always present: the config schema applies a validated default of 5000. */
  SOROBAN_POLL_INTERVAL_MS: number;
  /** Always present: the config schema applies a validated default of 4000. */
  SOROBAN_RPC_TIMEOUT_MS: number;
  SOROBAN_START_LEDGER?: number;
  /** Always present: the config schema applies a validated default of 30. */
  WEBHOOK_EVENT_RETENTION_DAYS: number;
  /** Always present: the config schema applies a validated default of 90. */
  DLQ_RETENTION_DAYS: number;
  CONTRACT_ID?: string;
}

@Injectable()
export class ConfigService {
  constructor(
    private readonly nestConfigService: NestConfigService<Config, true>,
  ) {}

  /** Reads a required typed environment value from Nest configuration. */
  get<K extends keyof Config>(key: K): Config[K];
  get<T = unknown>(key: string): T;
  get<T = unknown>(key: string): T {
    return this.nestConfigService.get<T>(key, { infer: true }) as T;
  }

  /** Returns the complete normalized application configuration snapshot. */
  get all(): Config {
    return {
      PORT: this.get('PORT'),
      DATABASE_URL: this.get('DATABASE_URL'),
      FRONTEND_URL: this.get('FRONTEND_URL'),
      EVIDENCE_STORAGE_BASE_URL: this.get('EVIDENCE_STORAGE_BASE_URL'),
      CONTACT_ENCRYPTION_KEY: this.nestConfigService.get(
        'CONTACT_ENCRYPTION_KEY',
        { infer: true },
      ),
      CREDENTIAL_ENCRYPTION_KEY: this.nestConfigService.get(
        'CREDENTIAL_ENCRYPTION_KEY',
        { infer: true },
      ),
      SEP10_JWT_SECRET: this.get('SEP10_JWT_SECRET'),
      PRESIGN_SECRET: this.get('PRESIGN_SECRET'),
      ADMIN_ADDRESS: this.get('ADMIN_ADDRESS'),
      ADMIN_NOTIFICATION_EMAIL: this.nestConfigService.get(
        'ADMIN_NOTIFICATION_EMAIL',
        { infer: true },
      ),
      ADMIN_DAILY_SUMMARY_HOUR: this.nestConfigService.get(
        'ADMIN_DAILY_SUMMARY_HOUR',
        { infer: true },
      ),
      DISPUTE_ESCALATION_HOURS: this.get('DISPUTE_ESCALATION_HOURS'),
      AUTO_RELEASE_SOURCE_ADDRESS: this.nestConfigService.get(
        'AUTO_RELEASE_SOURCE_ADDRESS',
        { infer: true },
      ),
      NODE_ENV: this.get('NODE_ENV'),
      SENDGRID_API_KEY: this.nestConfigService.get('SENDGRID_API_KEY', {
        infer: true,
      }),
      // #839 — Sender and per-type template ids travel with the snapshot so a
      // consumer can see the whole email configuration in one read.
      SENDGRID_FROM_EMAIL: this.nestConfigService.get('SENDGRID_FROM_EMAIL', {
        infer: true,
      }),
      SENDGRID_TEMPLATE_FUNDED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_FUNDED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_SHIPPED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_SHIPPED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_DELIVERED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_DELIVERED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_DISPUTED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_DISPUTED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_COMPLETED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_COMPLETED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_REFUNDED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_REFUNDED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_CANCELLED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_CANCELLED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_DELAYED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_DELAYED',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_EXCEPTION: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_EXCEPTION',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_RELEASE_REMINDER: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_RELEASE_REMINDER',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_SHIP_REMINDER: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_SHIP_REMINDER',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_ADMIN_DAILY_SUMMARY: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_ADMIN_DAILY_SUMMARY',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_VENDOR_WEEKLY_SUMMARY: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_VENDOR_WEEKLY_SUMMARY',
        { infer: true },
      ),
      SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY: this.nestConfigService.get(
        'SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_DISPUTE_RESPONSE: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_DISPUTE_RESPONSE',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_DISPUTE_MESSAGE: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_DISPUTE_MESSAGE',
        { infer: true },
      ),
      SENDGRID_TEMPLATE_STALLED: this.nestConfigService.get(
        'SENDGRID_TEMPLATE_STALLED',
        { infer: true },
      ),
      TWILIO_ACCOUNT_SID: this.nestConfigService.get('TWILIO_ACCOUNT_SID', {
        infer: true,
      }),
      TWILIO_AUTH_TOKEN: this.nestConfigService.get('TWILIO_AUTH_TOKEN', {
        infer: true,
      }),
      TWILIO_FROM_NUMBER: this.nestConfigService.get('TWILIO_FROM_NUMBER', {
        infer: true,
      }),
      STELLAR_NETWORK: this.get('STELLAR_NETWORK'),
      ALLOWED_ORIGINS: this.nestConfigService.get('ALLOWED_ORIGINS', {
        infer: true,
      }),
      STELLAR_WEBHOOK_SECRET: this.nestConfigService.get(
        'STELLAR_WEBHOOK_SECRET',
        { infer: true },
      ),
      LOG_LEVEL: this.nestConfigService.get('LOG_LEVEL', { infer: true }),
      API_BASE_URL: this.nestConfigService.get('API_BASE_URL', { infer: true }),
      SOROBAN_POLL_INTERVAL_MS: this.get('SOROBAN_POLL_INTERVAL_MS'),
      SOROBAN_RPC_TIMEOUT_MS: this.get('SOROBAN_RPC_TIMEOUT_MS'),
      WEBHOOK_EVENT_RETENTION_DAYS: this.get('WEBHOOK_EVENT_RETENTION_DAYS'),
      DLQ_RETENTION_DAYS: this.get('DLQ_RETENTION_DAYS'),
    };
  }

  /**
   * Builds the effective DATABASE_URL by appending Prisma connection-pool
   * parameters when DB_POOL_CONNECTION_LIMIT or DB_POOL_TIMEOUT_MS are set.
   *
   * Prisma reads `connection_limit` and `pool_timeout` from the query string:
   *   postgresql://user:pass@host:5432/db?connection_limit=25&pool_timeout=10
   *
   * Defaults: connection_limit = 10, pool_timeout = 10 (seconds).
   */
  getDatabaseUrl(): string {
    const base = this.get('DATABASE_URL');
    const limit = this.nestConfigService.get('DB_POOL_CONNECTION_LIMIT', {
      infer: true,
    });
    const timeoutMs = this.nestConfigService.get('DB_POOL_TIMEOUT_MS', {
      infer: true,
    });

    if (!limit && !timeoutMs) return base;

    const url = new URL(base);
    if (limit) url.searchParams.set('connection_limit', String(limit));
    if (timeoutMs) {
      // Prisma expects pool_timeout in seconds
      url.searchParams.set('pool_timeout', String(Math.ceil(timeoutMs / 1000)));
    }
    return url.toString();
  }

  /**
   * Returns the list of allowed CORS origins parsed from the ALLOWED_ORIGINS
   * environment variable (comma-separated). Trailing slashes are stripped so
   * `https://app.example.com/` and `https://app.example.com` both match the
   * browser's `Origin` header (issue #973). Falls back to an empty array so
   * that no origin is allowed when the variable is not set in production.
   */
  getAllowedOrigins(): string[] {
    const raw = this.nestConfigService.get('ALLOWED_ORIGINS', { infer: true });
    if (!raw) return [];
    return raw
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean);
  }

  /**
   * Returns the Redis connection URL, defaulting to a local instance when
   * REDIS_URL is not configured (issue #31). Caching/rate-limiting/nonce
   * features degrade gracefully when the resulting URL is unreachable.
   */
  getRedisUrl(): string {
    return (
      this.nestConfigService.get('REDIS_URL', { infer: true }) ??
      'redis://localhost:6379'
    );
  }

  /**
   * True when the app is running in the `development` environment.
   *
   * Reads the *validated* `NODE_ENV` (a `'development' | 'production' | 'test'`
   * enum that defaults to `'development'` in the schema), not `process.env`
   * directly — so this is the canonical environment check and cannot see an
   * unrecognised value. Exactly one of `isDevelopment` / `isProduction` /
   * `isTest` is true at a time.
   */
  isDevelopment(): boolean {
    return this.get('NODE_ENV') === 'development';
  }

  /**
   * True when the app is running in the `production` environment. See
   * {@link isDevelopment} for how `NODE_ENV` is resolved. Prefer gating
   * production-only strictness (required secrets, disabled dev shortcuts) on
   * this rather than on `!isDevelopment()`, since `test` is neither.
   */
  isProduction(): boolean {
    return this.get('NODE_ENV') === 'production';
  }

  /**
   * True when the app is running under Jest (`NODE_ENV=test`). See
   * {@link isDevelopment} for resolution. Used to gate test-only escape
   * hatches such as `PrismaService.reset()` and the auto-release worker's
   * `onModuleInit` no-op.
   */
  isTest(): boolean {
    return this.get('NODE_ENV') === 'test';
  }

  /**
   * Returns `AUTO_RELEASE_SOURCE_ADDRESS`, or throws
   * {@link AutoReleaseSourceNotConfiguredError} when it is unset.
   *
   * Single source of truth for this check (#672) — it was duplicated in
   * `DlqController` and `AutoReleaseWorker`, which disagreed about the
   * failure (a 503 `ServiceUnavailableException` vs a plain `Error`).
   * Resolved on use, never in a constructor: the variable is deliberately
   * optional, so a boot-time throw would take the whole app down instead of
   * just the affected path. Callers that need a 503 catch the error and
   * translate it themselves.
   */
  requireAutoReleaseSourceAddress(): string {
    const address = this.nestConfigService.get('AUTO_RELEASE_SOURCE_ADDRESS', {
      infer: true,
    });
    if (!address) {
      throw new AutoReleaseSourceNotConfiguredError();
    }
    return address;
  }
}
