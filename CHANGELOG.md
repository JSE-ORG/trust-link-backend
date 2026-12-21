# Changelog

All notable changes to Trust-Link Backend are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `GET /vendor/analytics` stats include `topItems`: up to 10 best-selling items by completed escrow count, each with its `itemRef`, latest item name, completed count and volume per currency. Only `COMPLETED` and `RELEASED` escrows count.
- `GET /vendors/:address` includes `medianShipHours`, the median hours from escrow funding to shipment over the last 90 days. It is `null` with fewer than 5 shipments in that window.
- Vendors can set a unique public `handle` (3 to 30 lowercase letters, digits or hyphens) with `PATCH /vendor/profile`. A handle can be changed at most once every 30 days. `GET /vendors/:addressOrHandle` accepts either a Stellar address or a handle. Reserved names return 400 and handles held by another vendor return 409.
- `POST /admin/workers/:name/run` starts one cycle of the `auto-release` or `tracking-poll` worker now and returns 202. It returns 409 if that worker is already running, and each run is written to the audit log.
- Additional escrow and dispute lifecycle states for creation, cancellation, review, resolution, and abandonment.
- Production Docker Compose profile with service health checks, restart policies, resource limits, and log rotation.
- Optional `SEP10_SIGNING_SECRET` configuration for a dedicated, stable SEP-10 web-auth signing key.
- Required `PRESIGN_SECRET` configuration for a stable, configurable HMAC key used by `S3PresignService` so simulated pre-signed evidence URLs are reproducible across restarts and replicas.
- Database commands for safely applying migrations, resetting a local database, and idempotently seeding development data.
- Persistent notification delivery status and retry information.
- Optional `ACCESS_TOKEN_TTL` configuration for SEP-10 access token lifetime in seconds (default: 3600).
- Optional `ADMIN_NOTIFICATION_EMAIL` configuration to receive email alerts when disputes are opened.
- Optional `WEBHOOK_EVENT_RETENTION_DAYS` configuration to set the retention window (default: 30 days) for daily cleanup of processed Stellar webhook events.
- Optional `NOTIFICATION_RETENTION_DAYS` configuration (default: 180 days) and a daily job that deletes SENT and FAILED notification records older than it; PENDING records are never deleted.
- Docker Compose `dev` profile (`app-dev`) that mounts `src/` and runs `npm run start:dev` against the Compose Postgres and Redis.
- Optional `GIT_SHA` configuration to record the deployed commit SHA in Sentry releases and `GET /version` responses.
- Optional `SENTRY_TRACES_SAMPLE_RATE` configuration (0 to 1) to override the Sentry trace sample rate, which otherwise defaults to 0.2 in production and 1.0 elsewhere.
- Buyer escrow listing (`GET /buyer/escrows`) and buyer CSV export (`GET /buyer/escrows/export`).
- Escrow list filters (`vendorAddress`, multi-state comma-separated filtering) and CSV export across vendor, buyer, and admin escrow endpoints.
- Dedicated admin escrow routes (`GET /admin/escrows`, `GET /admin/escrows/:id`, and `GET /admin/escrows/export`) with UUID parameter validation, search, and sorting.
- Admin escrow timeline route (`GET /admin/escrows/:id/timeline`) returning state events, notifications (type, channel, status), dispute opened/resolved markers, and audit log entries ordered oldest first without buyer contact details.
- Admin vendor detail route (`GET /admin/vendors/:address`) with profile, notification preferences, and escrow counts.
- Admin vendor CSV export (`GET /admin/vendors/export`) using the vendor list filters and spreadsheet-safe cell escaping.
- Admin DLQ CSV export (`GET /admin/dlq/export`) with list filters and an audit-log entry for each export.
- Terminal Africa logistics provider client and integration alongside GIGL.
- In-memory escrow read caching with configurable `ESCROW_CACHE_TTL_SECONDS` and automatic invalidation on state changes.
- Exposed rate-limit headers (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`) in CORS responses.
- Standardized pagination envelopes with `totalPages` and `hasNextPage` fields across paginated responses.
- Vendor analytics chart interval parameter supporting day, week (Monday start), and month bucketing with zero-transaction gap filling.
- Average shipping and delivery duration statistics (`averageHoursToShip` and `averageHoursToDeliver`) in vendor analytics stats.
- Database reset safety guard (`scripts/assert-local-db.cjs`) preventing accidental `npm run db:reset` execution against non-local databases.
- `PATCH /admin/disputes/:id/review` moves an `OPEN` dispute to `UNDER_REVIEW`, records which admin picked it up, and writes a `DISPUTE_UNDER_REVIEW` audit log entry.
- Resolving a dispute now records the outcome (`RELEASE` or `REFUND`), an optional admin `note` (up to 2000 characters) and the resolving admin. `GET /escrow/:id/dispute` returns `resolution` and `resolutionNote` to the buyer and vendor; the resolving admin is not exposed to them.
- `POST /escrow/:id/dispute/response` lets the party that did not open a dispute give their account once, while it is `OPEN` or `UNDER_REVIEW`. The response is returned by `GET /escrow/:id/dispute` and the admin dispute list, and the admin is emailed. Disputes now record who opened them (`openedByRole`).
- Dispute message threads: `GET`/`POST /escrow/:id/dispute/messages` for the buyer and vendor, and `GET`/`POST /admin/disputes/:id/messages` for admins. Posting closes once the dispute is resolved. Other participants are emailed at most once per thread per 10 minutes.
- Optional `SENDGRID_TEMPLATE_DISPUTE_RESPONSE` and `SENDGRID_TEMPLATE_DISPUTE_MESSAGE` configuration for the two new dispute emails.
- `PATCH /escrow/:id/tracking` for vendors and admins to correct shipped tracking details up to three times, with buyer notifications and an audit history; `GET /escrow/:id/receipt` for printable receipts; and escrow response timestamps for auto-release, release and refund lifecycle events.

### Changed

- Admin notification date filters now include the full day for date-only upper bounds and reject invalid channels, types, and reversed ranges.
- `dlq_size` is now an observable gauge read from the database (open records per `status`), so it is correct after a restart and never negative.
- `GiglClient` now rejects 2xx responses whose body does not match the expected `GiglTrackingResponse` schema, surfacing them as `GiglInvalidResponseError` instead of leaking bad payloads downstream. The new behaviour is exercised by the unit-test suite added alongside this change.
- Escrow listings for vendors and buyers are page-based, return newest records first, and default to 20 records per page.
- Creating an escrow requires an `Idempotency-Key`; keys must be UUIDs and are scoped to the authenticated vendor.
- SEP-10 challenge signing now uses a configured key that remains stable across restarts and replicas.
- **Breaking:** `FRONTEND_URL` and `EVIDENCE_STORAGE_BASE_URL` are required when `NODE_ENV=production`; the process fails config validation at boot if either is missing. Outside production they default to `http://localhost:3000` and `http://localhost:9000`.
- **Breaking:** `SENDGRID_FROM_EMAIL` is required whenever `SENDGRID_API_KEY` is set, and must be a valid sender address.
- **Breaking:** Email notifications use SendGrid dynamic templates configured per type through `SENDGRID_TEMPLATE_FUNDED`, `SENDGRID_TEMPLATE_SHIPPED`, `SENDGRID_TEMPLATE_DELIVERED`, `SENDGRID_TEMPLATE_DISPUTED`, `SENDGRID_TEMPLATE_COMPLETED`, and `SENDGRID_TEMPLATE_REFUNDED`. Each must be a `d-` id followed by 32 hex characters or boot fails; a type with no template id is recorded as undeliverable instead of sent.
- **Breaking:** `TWILIO_FROM_NUMBER` is required whenever `TWILIO_ACCOUNT_SID` is set, and must be an E.164 phone number.
- Rate-limit counters are stored in Redis when `REDIS_URL` is set, so limits are shared across replicas; without `REDIS_URL` they remain per-process and in-memory.
- **Breaking:** Per-route `@Throttle` limits are now enforced instead of falling back to the global default. Many routes are stricter than before (for example `POST /escrow` is 10/min); clients exceeding a limit receive `429 Too Many Requests`. See the route map in `SPECIFICATION.md` §5.2.
- **Breaking:** `@stellar/stellar-sdk` is upgraded to 17.1.0, which requires Node.js 22.12 or later.
- `GET /version` response now includes `name` (from `package.json`) and `commit` (from `GIT_SHA` when configured) fields.
- **Breaking:** The application fails config validation at boot if `SOROBAN_RPC_TIMEOUT_MS` is not strictly less than `SOROBAN_POLL_INTERVAL_MS`, preventing hung RPC requests from spanning poll cycles.
- **Breaking:** DLQ `POST /admin/dlq/:id/replay` and `POST /admin/dlq/:id/abandon` now return 409 Conflict when the record is not in `PENDING_REVIEW` status (or in `REPLAYING` before the stale threshold), or when another request wins the concurrent claim race, instead of throwing a 500 on replay or overwriting non-pending records on abandon.

### Fixed

- Concurrent duplicate Stellar webhook deliveries now return the normal duplicate response instead of failing on the unique event-id constraint; invalid oversized or malformed JSON bodies preserve their 4xx status, analytics chart windows begin at local midnight, and stress-test configurations reject blank names or empty profile lists.

- Vendor account details now require ISO 4217 preferred currency codes and limit each payment method to 50 characters (#1064).
- Legacy vendor placeholder profiles can be completed through `POST /vendor/profile`, and the placeholder description is reserved (#1061).
- Auto-release transactions reload the Stellar account sequence before retrying and use an atomic claim to prevent duplicate submissions.
- Dispute creation invalidates the related escrow cache, and administrative dispute resolution records the dispute as resolved.
- Configured SendGrid and Twilio notification clients are now used when their credentials are available.
- Auto-release processing continues with other eligible escrows when an individual submission fails.
- `PATCH /admin/credentials/logistics` rotates and stores the logistics API key instead of failing with a 500 because the credential encryption key could not be read.
- **Breaking:** `POST /escrow` returns 422 when an `Idempotency-Key` is reused with a different request body, instead of returning the first escrow.
- **Breaking:** `POST /escrow` rejects amounts with more than 8 decimal places or exceeding `9,999,999,999` (`ESCROW_AMOUNT_MAX` for the `Decimal(18,8)` column) with 400, instead of silently rounding or failing with a 500.
- `POST /escrow` trims `itemRef`, limits it to 100 characters, and rejects escrows where the buyer is the calling vendor with 400.
- `GET /auth` returns 400 for a missing or invalid `account` instead of a 500; `transaction` and `refreshToken` have maximum lengths, and `POST /auth/challenge` uses the same 5 minute challenge lifetime as `GET /auth`.
- HTTP request logs now honour `LOG_LEVEL`, and successful health probe requests are logged at debug instead of info (#966).
- Only errors named `ValidationError` map to 400; errors whose message merely mentions "validation" now return 500 (#965).
- Sentry receives only server errors, and each server error produces exactly one event (#964).

### Removed

- Support for using a raw Stellar address as a bearer token; API clients must send a valid, signed, unexpired SEP-10 JWT.

### Security

- Client-supplied `x-request-id` values are limited to 128 characters from `[A-Za-z0-9._-]`; anything else is replaced by a generated UUID to prevent log injection (#967).
- Stress-test endpoints now require authenticated administrator access.
- Escrow contact details are rejected unless encrypted before persistence, and logistics API credentials are encrypted at rest.
- JWT validation fails closed when its signing secret is missing, malformed, expired, or has an invalid signature.
- Upgraded `@stellar/stellar-sdk` to 17.1.0, removing the vulnerable `toml` dependency flagged by `npm audit`. The SDK now requires Node.js 22.12 or later.

---

## [1.1.0] - 2026-06-27

### Added

- OpenTelemetry distributed tracing with OTLP export, database spans, and workflow-level context propagation ([#79](https://github.com/JSE-ORG/trust-link-backend/issues/79))
- Security policy with vulnerability disclosure procedures ([#90](https://github.com/JSE-ORG/trust-link-backend/issues/90))
- Incident response runbook for backup restoration and container recovery ([#97](https://github.com/JSE-ORG/trust-link-backend/issues/97))
- Jaeger all-in-one service in Docker Compose for local trace visualization
- `HorizonService` for direct Stellar Horizon API interactions (#341)
- Vendor profile CRUD endpoints with notification preference management (#341)
- Vendor analytics chart data endpoint (#341)
- Database-backed cursor persistence for event replay worker (#339)
- Persistent Dead-Letter Queue (DLQ) with retry and purge admin endpoints (#339)
- Real BullMQ dashboard at `/admin/queue` (#339)
- Integration tests for auto-release collision detection and webhook HMAC verification (#352)
- E2E tests for auto-release, DLQ, escrow cancellation, and dispute resolution (#340)
- Concurrent auto-release collision detection tests (#348)
- Unit tests for `AdminGuard`, `CacheService`, `GlobalExceptionFilter`, and `VendorProfileService` (#346)
- Throttler/rate-limit unit tests (#344)
- Bootstrap error handling and graceful `SIGTERM`/`SIGINT` shutdown (#355)
- Nonce cleanup service to prune expired SEP-10 challenges (#359)
- Enhanced health check endpoint with per-dependency error details (#359)
- Cross-vendor access control enforcement on escrow endpoints (#359)
- `CREATED` and `DISPUTED` states added to `VendorEscrowsQueryDto` filter (#250)

### Changed

- `GET /health` and `GET /version` now report the semver from `package.json`
- `findAutoReleaseEligible` no longer double-subtracts time — the caller (`AutoReleaseService`) owns the 7-day cutoff calculation (#249)
- `NODE_ENV` in default `.env` changed from `test` to `development` so workers and rate limits initialise correctly during local development (#248)
- Strict Content-Security-Policy extended to allow required Stellar origin headers (#334)
- Dead code removed and log noise reduced across services (#354)

### Fixed

- JWT secret minimum-length validation now enforced at startup
- `AdminGuard` correctly rejects non-admin Stellar addresses
- Stellar webhook HMAC signature verification hardened
- `crypto` import corrected to use Node's built-in `node:crypto` module
- Error handling improved across auto-release, tracking, and notification flows

### Security

- Auth and webhook security headers hardened (#333)
- Strict CSP blocks non-Stellar origins in production (#334)

---

## [1.0.0] - 2026-05-29

First stable release of the Trust-Link escrow backend.

### Added

- NestJS 11 application with escrow lifecycle management (`POST/GET/PATCH /escrow`)
- SEP-10 Stellar authentication with JWT challenge/verify flow
- Vendor profile management (`/vendor/profile`, vendor escrow listings)
- Buyer dispute flow with evidence URLs
- Stellar Horizon webhook receiver with HMAC verification and idempotent event processing
- Admin modules: statistics, dispute resolution, API key rotation, BullMQ-style queue dashboard
- Structured JSON logging with configurable `LOG_LEVEL` ([#81](https://github.com/truestlink/trust-link-backend/issues/81))
- CORS configuration via `ALLOWED_ORIGINS` ([#85](https://github.com/truestlink/trust-link-backend/issues/85))
- Rate limiting guard on sensitive endpoints
- Security headers middleware
- Redis response caching with graceful no-op fallback ([#103](https://github.com/truestlink/trust-link-backend/issues/103))
- PostgreSQL schema via Prisma with migrations (escrow, disputes, vendor profiles, webhook cursor)
- Docker multi-stage production image with non-root user and health check
- Docker Compose stack (app, PostgreSQL 15, Redis 7)
- Auto-release worker with optimistic DB locking and exponential-backoff notifications
- Tracking poll worker for shipment status updates
- Multi-currency Stellar asset configuration (including cNGN stablecoin)
- Event replay service for Stellar contract events
- In-process audit log for admin actions ([#94](https://github.com/truestlink/trust-link-backend/issues/94))
- Optional SendGrid email and Twilio SMS notifications
- Stress-test module and CLI runner
- CI workflows: unit tests with coverage threshold, ESLint on PRs
- Architecture documentation (`ARCHITECTURE.md`)
- Environment variable reference (`.env.example`)

### Fixed

- Regenerated `package-lock.json` to resolve missing `@nestjs/axios` dependency entries
- Idempotent auto-release via optimistic lock to prevent duplicate fund releases

### Security

- JWT secret minimum length enforcement (32 characters) via Joi validation
- Webhook signature verification when `STELLAR_WEBHOOK_SECRET` is configured
- Production CORS blocks all origins when `ALLOWED_ORIGINS` is unset

---

## Version History Summary

| Version | Date | Highlights |
|---------|------|------------|
| **1.1.0** | 2026-06-27 | Tracing, persistent DLQ, BullMQ dashboard, HorizonService, vendor analytics, bug fixes |
| **1.0.0** | 2026-05-29 | Initial stable release — escrow, SEP-10 auth, webhooks, admin, Docker |

### Semantic Versioning Guide

| Bump | When |
|------|------|
| **MAJOR** (X.0.0) | Breaking API or database schema changes |
| **MINOR** (1.X.0) | New features, backward-compatible |
| **PATCH** (1.0.X) | Bug fixes and security patches |

[Unreleased]: https://github.com/JSE-ORG/trust-link-backend/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/JSE-ORG/trust-link-backend/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/JSE-ORG/trust-link-backend/releases/tag/v1.0.0
