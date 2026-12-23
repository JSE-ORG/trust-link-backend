import * as Joi from 'joi';
import {
  assertValidStellarPublicKey,
  assertValidStellarSecretKey,
} from '../stellar/key-validation';
import {
  parseTrustProxy,
  TRUST_PROXY_ERROR,
} from '../common/security/trust-proxy.config';
import { DEFAULT_SUPPORTED_CURRENCIES } from './supported-currencies';

/**
 * Single source of truth for environment validation.
 *
 * ConfigModule feeds this straight to NestConfigModule, and the specs validate
 * against this same object. Keeping one definition is deliberate: a second copy
 * previously drifted to 25 of the 44 keys, so the suite was green against a
 * schema the application never loaded.
 */

/**
 * Custom Joi validator for Stellar public keys (G... addresses).
 *
 * Validates by decoding via `Keypair.fromPublicKey`. Rejects secret keys,
 * malformed strings, and checksum failures. Same template-overrides as
 * `stellarSecretKey` so callers see the full reason on `error.message`.
 */
const stellarPublicKey = Joi.string()
  .custom((value: string, helpers) => {
    if (!value.startsWith('G')) {
      return helpers.error('any.invalid', {
        reason: `must be a Stellar public key starting with G, got a value starting with '${value[0]}'`,
      });
    }

    try {
      assertValidStellarPublicKey(value);
      return value; // valid
    } catch {
      return helpers.error('any.invalid', {
        reason:
          `is an invalid Stellar public key — checksum verification failed. ` +
          `Check the value in your environment configuration.`,
      });
    }
  }, 'Stellar public key checksum validation')
  .messages({
    'any.invalid': '{{#label}} {{#reason}}',
  });

/**
 * Custom Joi validator for Stellar secret keys.
 *
 * Validates by DECODING the key via Keypair.fromSecret, not pattern matching
 * alone. This catches checksum errors that the pattern /^S[A-Z2-7]{55}$/ cannot
 * detect.
 *
 * Rejects:
 * - Shape-valid but checksum-invalid keys (e.g. SAAAAAAA...AAAA)
 * - Public keys supplied where a secret key is expected (G... keys)
 * - Completely malformed strings
 */
const stellarSecretKey = Joi.string().custom((value: string, helpers) => {
  const keyName = helpers.state.path ? helpers.state.path.join('.') : 'key';
  // Quick shape check first for better error messages
  if (!value.startsWith('S')) {
    return helpers.message({
      custom:
        `${keyName} must be a Stellar secret key ` +
        `starting with S, got a value starting with '${value[0]}'`,
    });
  }

  try {
    assertValidStellarSecretKey(value);
    return value; // valid — checksum passed
  } catch {
    return helpers.message({
      custom:
        `${keyName} is an invalid Stellar secret key ` +
        `— checksum verification failed. ` +
        `Check the key value in your environment configuration.`,
    });
  }
}, 'Stellar secret key checksum validation');

/**
 * Custom Joi validator asserting the Soroban RPC URL agrees with
 * STELLAR_NETWORK. A URL carrying a "testnet" marker under MAINNET (or a
 * "mainnet" marker under TESTNET) is rejected at startup, so a misconfigured
 * service cannot read events from the wrong chain and apply them to real
 * escrows.
 */
const sorobanRpcUrl = Joi.string()
  .uri()
  .custom((value: string, helpers) => {
    const ancestors = helpers.state.ancestors as
      Array<Record<string, unknown>> | undefined;
    const network = (ancestors?.[0]?.STELLAR_NETWORK as string) ?? 'TESTNET';

    if (network === 'MAINNET' && /testnet/i.test(value)) {
      return helpers.message({
        custom:
          'Config validation error: SOROBAN_RPC_URL points at a testnet ' +
          'endpoint while STELLAR_NETWORK is MAINNET',
      });
    }
    if (network === 'TESTNET' && /mainnet/i.test(value)) {
      return helpers.message({
        custom:
          'Config validation error: SOROBAN_RPC_URL points at a mainnet ' +
          'endpoint while STELLAR_NETWORK is TESTNET',
      });
    }
    return value;
  }, 'Soroban RPC URL / STELLAR_NETWORK agreement');

/** Exported so tests can validate environment shapes without booting Nest. */
/**
 * #839 — Validator for a SendGrid dynamic template id.
 *
 * Dynamic template ids are the literal string `d-` followed by 32 lowercase
 * hex characters. Validating the shape here means a truncated or legacy
 * template id is reported when the process boots, instead of producing a
 * rejected API call on every notification for the lifetime of the deployment.
 */
const sendGridTemplateId = Joi.string()
  .pattern(/^d-[0-9a-f]{32}$/)
  .messages({
    'string.pattern.base':
      'Config validation error: {{#label}} must be a SendGrid dynamic template id ' +
      '(the letter "d", a hyphen, then 32 hexadecimal characters)',
  });

export const configValidationSchema = Joi.object({
  PORT: Joi.number().default(3000),
  API_BASE_URL: Joi.string().uri().default('http://localhost:3000'),
  FRONTEND_URL: Joi.string()
    .uri()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: FRONTEND_URL is required in production',
      }),
      otherwise: Joi.string().uri().default('http://localhost:3000'),
    }),
  // Public host that evidence object keys are served from. Previously a
  // literal (https://storage.trustlink.io) in EscrowService, so every
  // environment returned the same host whether or not it existed there.
  EVIDENCE_STORAGE_BASE_URL: Joi.string()
    .uri()
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: EVIDENCE_STORAGE_BASE_URL is required in production',
      }),
      otherwise: Joi.string().uri().default('http://localhost:9000'),
    }),
  DATABASE_URL: Joi.string().required(),
  CONTACT_ENCRYPTION_KEY: Joi.string()
    .hex()
    .length(64)
    .messages({
      'string.hex':
        'Config validation error: CONTACT_ENCRYPTION_KEY must be a 64-character hexadecimal string',
      'string.length':
        'Config validation error: CONTACT_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)',
    })
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: CONTACT_ENCRYPTION_KEY is required in production',
      }),
      otherwise: Joi.optional(),
    }),
  CREDENTIAL_ENCRYPTION_KEY: Joi.string()
    .hex()
    .length(64)
    .messages({
      'string.hex':
        'Config validation error: CREDENTIAL_ENCRYPTION_KEY must be a 64-character hexadecimal string',
      'string.length':
        'Config validation error: CREDENTIAL_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)',
    })
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: CREDENTIAL_ENCRYPTION_KEY is required in production',
      }),
      otherwise: Joi.optional(),
    }),
  SEP10_JWT_SECRET: Joi.string().min(32).required(),
  // Secret used to sign simulated S3 pre-signed evidence URLs. Required so
  // the signature is reproducible across restarts and replicas rather than
  // regenerate-per-process; refused at startup rather than defaulting to a
  // generated or literal value (same pattern as SEP10_SIGNING_SECRET). Use a
  // cryptographically random string in production. Real S3 integration is
  // separate work.
  PRESIGN_SECRET: Joi.string()
    .required()
    .messages({
      'any.required':
        'Config validation error: PRESIGN_SECRET is required. Set it so ' +
        'presigned evidence URLs are reproducible across restarts and ' +
        'replicas.',
    }),
  // Stellar system signer secret key — validated by Keypair.fromSecret for checksum
  SYSTEM_SIGNER_SECRET: stellarSecretKey.required(),
  // Secret key used to sign SEP-10 challenge transactions. Its public key
  // is what wallets verify against and what a stellar.toml would publish
  // as SIGNING_KEY, so it must be stable across restarts and identical on
  // every replica. Optional: falls back to SYSTEM_SIGNER_SECRET. Set it
  // explicitly to keep web-auth signing separate from transaction signing.
  SEP10_SIGNING_SECRET: stellarSecretKey.optional(),
  // Soroban smart contract ID for the escrow contract
  CONTRACT_ID: Joi.string().required().messages({
    'any.required': 'Config validation error: CONTRACT_ID is required',
  }),
  ADMIN_ADDRESS: stellarPublicKey.required(),
  // Optional email address for admin dispute notifications (issue #946).
  // If unset, admin dispute alerts are skipped with a warning.
  ADMIN_NOTIFICATION_EMAIL: Joi.string().email().optional().messages({
    'string.email':
      'Config validation error: ADMIN_NOTIFICATION_EMAIL must be a valid email address',
  }),
  ADMIN_DAILY_SUMMARY_HOUR: Joi.number()
    .integer()
    .min(0)
    .max(23)
    .optional()
    .messages({
      'number.base':
        'Config validation error: ADMIN_DAILY_SUMMARY_HOUR must be an integer from 0 to 23',
      'number.min':
        'Config validation error: ADMIN_DAILY_SUMMARY_HOUR must be between 0 and 23',
      'number.max':
        'Config validation error: ADMIN_DAILY_SUMMARY_HOUR must be between 0 and 23',
    }),
  DISPUTE_ESCALATION_HOURS: Joi.number()
    .integer()
    .positive()
    .default(72)
    .messages({
      'number.base':
        'Config validation error: DISPUTE_ESCALATION_HOURS must be a positive integer',
      'number.integer':
        'Config validation error: DISPUTE_ESCALATION_HOURS must be a positive integer',
      'number.positive':
        'Config validation error: DISPUTE_ESCALATION_HOURS must be a positive integer',
    }),
  AUTO_RELEASE_SOURCE_ADDRESS: stellarPublicKey.optional(),
  SUPPORTED_CURRENCIES: Joi.string()
    .pattern(/^[A-Za-z0-9]{3,12}(\s*,\s*[A-Za-z0-9]{3,12})*$/)
    .default(DEFAULT_SUPPORTED_CURRENCIES)
    .messages({
      'string.pattern.base':
        'Config validation error: SUPPORTED_CURRENCIES must be a comma-separated list of 3 to 12 letter or digit codes',
    }),
  ESCROW_AMOUNT_LIMITS: Joi.string()
    .allow('')
    .optional()
    .custom((value, helpers) => {
      if (!value) return value;
      for (const entry of value.split(',')) {
        const parts = entry.trim().split(':');
        if (parts.length !== 3) return helpers.error('string.pattern.base');
        const [currency, minRaw, maxRaw] = parts;
        const min = Number(minRaw);
        const max = Number(maxRaw);
        if (
          !currency ||
          !/^[A-Z0-9]{3,12}$/i.test(currency) ||
          !Number.isFinite(min) ||
          !Number.isFinite(max) ||
          min <= 0 ||
          max < min
        ) {
          return helpers.error('string.pattern.base');
        }
      }
      return value;
    })
    .messages({
      'string.pattern.base':
        'Config validation error: ESCROW_AMOUNT_LIMITS must use CURRENCY:MIN:MAX entries',
    }),
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  SENDGRID_API_KEY: Joi.string().optional(),
  // #839 — SendGrid rejects any send that omits `from`, and the previous
  // dispatchEmail() never set one, so every email failed once a real key was
  // configured. Required whenever a key is set: enabling email without a
  // sender is a misconfiguration that must fail at boot, not on first send.
  SENDGRID_FROM_EMAIL: Joi.when('SENDGRID_API_KEY', {
    is: Joi.string().min(1).required(),
    then: Joi.string().email().required().messages({
      'any.required':
        'Config validation error: SENDGRID_FROM_EMAIL is required when SENDGRID_API_KEY is set',
      'string.email':
        'Config validation error: SENDGRID_FROM_EMAIL must be a valid sender email address',
    }),
    otherwise: Joi.string().email().optional(),
  }),
  // #839 — One dynamic template id per notification type. SendGrid dynamic
  // template ids are `d-` followed by 32 hex characters; the old code invented
  // `trustlink-<type>` at send time, which no account has, so the request was
  // rejected. Pattern-validated so a malformed id fails at boot.
  SENDGRID_TEMPLATE_FUNDED: sendGridTemplateId,
  SENDGRID_TEMPLATE_SHIPPED: sendGridTemplateId,
  SENDGRID_TEMPLATE_DELIVERED: sendGridTemplateId,
  SENDGRID_TEMPLATE_DISPUTED: sendGridTemplateId,
  SENDGRID_TEMPLATE_COMPLETED: sendGridTemplateId,
  SENDGRID_TEMPLATE_REFUNDED: sendGridTemplateId,
  SENDGRID_TEMPLATE_CANCELLED: sendGridTemplateId,
  SENDGRID_TEMPLATE_DELAYED: sendGridTemplateId,
  SENDGRID_TEMPLATE_EXCEPTION: sendGridTemplateId,
  SENDGRID_TEMPLATE_RELEASE_REMINDER: sendGridTemplateId,
  SENDGRID_TEMPLATE_SHIP_REMINDER: sendGridTemplateId,
  SENDGRID_TEMPLATE_ADMIN_DAILY_SUMMARY: sendGridTemplateId,
  SENDGRID_TEMPLATE_VENDOR_WEEKLY_SUMMARY: sendGridTemplateId,
  SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY: Joi.string().optional(),
  SENDGRID_TEMPLATE_DISPUTE_RESPONSE: sendGridTemplateId,
  SENDGRID_TEMPLATE_DISPUTE_MESSAGE: sendGridTemplateId,
  SENDGRID_TEMPLATE_STALLED: sendGridTemplateId,
  TWILIO_ACCOUNT_SID: Joi.string().optional(),
  TWILIO_AUTH_TOKEN: Joi.string().optional(),
  TWILIO_FROM_NUMBER: Joi.string()
    .pattern(/^\+[1-9]\d{7,14}$/)
    .when('TWILIO_ACCOUNT_SID', {
      is: Joi.exist(),
      then: Joi.required().messages({
        'any.required':
          'Config validation error: TWILIO_FROM_NUMBER is required when TWILIO_ACCOUNT_SID is set',
      }),
      otherwise: Joi.optional(),
    })
    .messages({
      'string.pattern.base':
        'Config validation error: TWILIO_FROM_NUMBER must be an E.164 phone number',
    }),
  STELLAR_NETWORK: Joi.string().valid('TESTNET', 'MAINNET').default('TESTNET'),
  ALLOWED_ORIGINS: Joi.string().optional(),
  CSP_CONNECT_SRC: Joi.string().optional(),
  STELLAR_WEBHOOK_SECRET: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().required().messages({
      'any.required':
        'Config validation error: STELLAR_WEBHOOK_SECRET is required in production',
    }),
    otherwise: Joi.string().optional(),
  }),
  LOG_LEVEL: Joi.string()
    .valid('trace', 'debug', 'info', 'warn', 'error', 'fatal')
    .default('info'),
  REDIS_URL: Joi.string().uri().optional(),
  ESCROW_CACHE_TTL_SECONDS: Joi.number().integer().min(1).max(60).default(60),
  ANALYTICS_CACHE_TTL_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(3600)
    .default(60),
  DB_POOL_CONNECTION_LIMIT: Joi.number().integer().min(1).default(10),
  DB_POOL_TIMEOUT_MS: Joi.number().integer().min(0).default(10000),
  REQUEST_TIMEOUT_MS: Joi.number().integer().min(1).default(30000),
  OTEL_ENABLED: Joi.string().valid('true', 'false').default('true'),
  OTEL_SERVICE_NAME: Joi.string().default('trustlink-backend'),
  OTEL_SERVICE_VERSION: Joi.string().default('1.0.0'),
  OTEL_EXPORTER_OTLP_ENDPOINT: Joi.string().uri().optional(),
  SENTRY_DSN: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().uri().required(),
    otherwise: Joi.string().uri().allow('').optional(),
  }),
  // #1175 — Optional Sentry trace sample-rate override. The environment-specific
  // defaults (0.2 in production, 1.0 elsewhere) are applied by the Sentry
  // bootstrap, which runs before Nest config is available; this key only
  // validates an operator-supplied override. Out-of-range values fail boot.
  SENTRY_TRACES_SAMPLE_RATE: Joi.number().min(0).max(1).optional().messages({
    'number.base':
      'Config validation error: SENTRY_TRACES_SAMPLE_RATE must be a number between 0 and 1',
    'number.min':
      'Config validation error: SENTRY_TRACES_SAMPLE_RATE must be at least 0',
    'number.max':
      'Config validation error: SENTRY_TRACES_SAMPLE_RATE must not exceed 1',
  }),
  GIT_SHA: Joi.string().optional(),
  // #971 — Behind a load balancer, req.ip is the balancer's address and every
  // client shares one throttle bucket. Off unless set; see trust-proxy.config.
  TRUST_PROXY: Joi.string()
    .custom((value: string, helpers) =>
      parseTrustProxy(value) === null
        ? helpers.message({ custom: TRUST_PROXY_ERROR })
        : value,
    )
    .optional(),
  AUTH_CHALLENGE_LIMIT: Joi.number().integer().min(1).default(10),
  AUTH_CHALLENGE_WINDOW: Joi.number().integer().min(1000).default(60000),
  PUBLIC_LIMIT: Joi.number().integer().min(1).default(60),
  PUBLIC_WINDOW: Joi.number().integer().min(1000).default(60000),
  EVIDENCE_UPLOAD_LIMIT: Joi.number().integer().min(1).default(10),
  EVIDENCE_UPLOAD_TTL: Joi.number().integer().min(1000).default(60000),
  REFRESH_TOKEN_TTL: Joi.number().integer().min(60).default(604800),
  // Lifetime of the SEP-10 access (JWT) token, in seconds. Operators can
  // shorten it below the 1-hour default for higher-security deployments.
  // Must be a positive integer. Default: 3600 (1 hour).
  ACCESS_TOKEN_TTL: Joi.number()
    .integer()
    .min(1)
    .max(86400)
    .default(3600)
    .messages({
      'number.max':
        'Config validation error: ACCESS_TOKEN_TTL must not exceed 86400 seconds (24 hours)',
    }),
  LOGISTICS_API_BASE_URL: Joi.string().uri().optional(),
  LOGISTICS_API_KEY: Joi.string().optional(),
  TERMINAL_AFRICA_API_BASE_URL: Joi.string().uri().optional(),
  TERMINAL_AFRICA_API_KEY: Joi.string().optional(),
  STELLAR_HORIZON_URL: Joi.string().uri().optional(),
  QUERY_TIMEOUT_MS: Joi.number().integer().min(1000).default(30000),
  SLOW_QUERY_THRESHOLD_MS: Joi.number().integer().min(0).default(500),
  // Soroban RPC endpoint for the on-chain event poller. Required in
  // production and whenever STELLAR_NETWORK is MAINNET — there is no safe
  // default mainnet endpoint. Outside production the poller falls back to
  // the public testnet RPC and logs that it did.
  SOROBAN_RPC_URL: sorobanRpcUrl
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: SOROBAN_RPC_URL is required in ' +
          'production — refusing to fall back to a default RPC endpoint',
      }),
    })
    .when('STELLAR_NETWORK', {
      is: 'MAINNET',
      then: Joi.required().messages({
        'any.required':
          'Config validation error: SOROBAN_RPC_URL is required when ' +
          'STELLAR_NETWORK is MAINNET (no default mainnet endpoint exists)',
      }),
    }),
  // Poll cadence for the Soroban event poller. Validated here so a
  // non-numeric or too-small value fails at startup instead of producing
  // setInterval(fn, NaN), which fires as fast as the event loop allows and
  // floods the RPC endpoint. The default lives here, nowhere else.
  // Lets a process boot the module without starting the polling interval —
  // used by the test suites, which would otherwise issue real RPC requests and
  // keep the process alive after the run.
  SOROBAN_POLLER_ENABLED: Joi.boolean().default(true),
  SOROBAN_POLL_INTERVAL_MS: Joi.number()
    .integer()
    .min(1000)
    .default(5000)
    .messages({
      'number.base':
        'Config validation error: SOROBAN_POLL_INTERVAL_MS must be an integer number of milliseconds',
      'number.min':
        'Config validation error: SOROBAN_POLL_INTERVAL_MS must be at least 1000ms — lower values flood the RPC endpoint',
    }),
  // Per-request timeout for Soroban RPC calls. Keep it below
  // SOROBAN_POLL_INTERVAL_MS so a hung request cannot span poll cycles.
  // Validated at startup: equal or greater values are rejected.
  SOROBAN_RPC_TIMEOUT_MS: Joi.number()
    .integer()
    .min(100)
    .default(4000)
    .less(Joi.ref('SOROBAN_POLL_INTERVAL_MS'))
    .messages({
      'number.less':
        'Config validation error: SOROBAN_RPC_TIMEOUT_MS must be less than ' +
        'SOROBAN_POLL_INTERVAL_MS so a hung RPC request cannot span poll cycles',
    }),
  // Optional replay point: with no stored cursor the poller starts a small
  // margin behind the current ledger. Set this to replay from a known ledger
  // after an outage instead.
  SOROBAN_START_LEDGER: Joi.number().integer().min(1).optional(),
  // Retention window (days) for processed webhook event ids. A daily job
  // deletes `ProcessedWebhookEvent` rows older than this. Default: 30.
  WEBHOOK_EVENT_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  WEBHOOK_DELIVERY_RETENTION_DAYS: Joi.number().integer().min(1).default(30),
  // Retention window for resolved DLQ records. Default: 90 days.
  DLQ_RETENTION_DAYS: Joi.number().integer().min(1).default(90),
  // Retention window for SENT and FAILED notification rows (they hold the
  // recipient and message). PENDING rows are never pruned. Default: 180 days.
  NOTIFICATION_RETENTION_DAYS: Joi.number().integer().min(1).default(180),
  // TTL (days) for unfunded escrows before they are automatically cancelled.
  // Escrows in CREATED state with no contractEscrowId are cancelled after this period.
  // Default: 14 days.
  UNFUNDED_ESCROW_TTL_DAYS: Joi.number().integer().min(1).default(14),
});
