<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[![Lint](https://github.com/JSE-ORG/trust-link-backend/actions/workflows/lint.yml/badge.svg)](https://github.com/JSE-ORG/trust-link-backend/actions/workflows/lint.yml)

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

Trust-Link Backend — NestJS escrow API for Stellar blockchain payments.

## TypeScript API client

The frontend can generate and consume the typed API client from the backend
OpenAPI document:

```sh
npm run openapi:generate
npm run client:generate
```

Copy or publish `client/` in the frontend project, then use:

```ts
import { TrustLinkClient } from './client';

const client = new TrustLinkClient({
  baseUrl: 'http://localhost:3000',
  getAccessToken: () => localStorage.getItem('accessToken') ?? undefined,
});
```

CI checks that `openapi.json` and `client/` are fresh relative to the source.

## Documentation

| Document | Description |
|----------|-------------|
| [ARCHITECTURE.md](./ARCHITECTURE.md) | System design and module overview |
| [CHANGELOG.md](./CHANGELOG.md) | Version history (semver) |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Local setup and contribution process |
| [SECURITY.md](./SECURITY.md) | Security policy and vulnerability disclosure |
| [DEPLOYMENT.md](./DEPLOYMENT.md) | Production deployment, migration order, and validation milestones |
| [SPECIFICATION.md](./SPECIFICATION.md) | Authoritative product and API requirements |
| [docs/AboutRepo.md](./docs/AboutRepo.md) | Historical backend overview |
| [docs/CHART_OPTIMIZATION_README.md](./docs/CHART_OPTIMIZATION_README.md) | Chart aggregation implementation notes |
| [docs/DATABASE_MIGRATION_README.md](./docs/DATABASE_MIGRATION_README.md) | Historical vendor-data migration notes |
| [docs/EVIDENCE_UPLOAD_RATE_LIMITING.md](./docs/EVIDENCE_UPLOAD_RATE_LIMITING.md) | Evidence-upload rate-limit notes |
| [docs/PARTIAL_BATCH_FAILURE_IMPLEMENTATION.md](./docs/PARTIAL_BATCH_FAILURE_IMPLEMENTATION.md) | Auto-release batch-failure notes |
| [docs/QUERY_PERFORMANCE.md](./docs/QUERY_PERFORMANCE.md) | EXPLAIN ANALYZE query-performance workflow and optimized indexes |
| [docs/STRESS_TEST_README.md](./docs/STRESS_TEST_README.md) | Stress-testing guide |
| [docs/TRACING.md](./docs/TRACING.md) | OpenTelemetry distributed tracing |
| [docs/INCIDENT_RESPONSE_RUNBOOK.md](./docs/INCIDENT_RESPONSE_RUNBOOK.md) | Incident response and recovery procedures |
| [docs/events.md](./docs/events.md) | Event reference |
| [docs/soroban-compatibility.md](./docs/soroban-compatibility.md) | Soroban compatibility notes |
| [docs/state-machine.md](./docs/state-machine.md) | Escrow state-machine reference |
| [.env.example](./.env.example) | Environment variable reference |

## Project setup

Full instructions, including Postgres and environment configuration, are in
[CONTRIBUTING.md](./CONTRIBUTING.md#development-setup). The short version:

```bash
$ nvm use              # Node 22, pinned in .nvmrc
$ npm ci               # not `npm install` — it rewrites the lockfile
$ npx prisma generate  # the Prisma client is generated, not committed
```

Skipping `prisma generate` makes `npm run typecheck` fail with
`Module '"@prisma/client"' has no exported member`. That is a missing step, not
a broken checkout.

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Database scripts

```bash
# Apply all pending migrations (CI / production safe)
$ npm run db:migrate

# Populate the database with realistic test data (idempotent)
$ npm run db:seed

# Reset local database — drops, re-migrates, and re-seeds (development only)
$ npm run db:reset

# Regenerate Prisma client after schema changes
$ npm run db:generate

# Open Prisma Studio visual browser
$ npm run db:studio
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
