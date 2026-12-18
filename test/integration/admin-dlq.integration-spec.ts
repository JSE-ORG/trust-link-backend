import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { createHmac } from 'crypto';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { ensureVendors } from '../prisma-helpers';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ContractService } from '../../src/stellar/contract.service';

type TestServer = Parameters<typeof request>[0];

describe('Admin DLQ Operations (issue #297)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let configService: ConfigService;
  let contractService: ContractService;
  let adminAddress: string;
  let jwtSecret: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    configService = app.get(ConfigService);
    contractService = app.get(ContractService);
    adminAddress = configService.get('ADMIN_ADDRESS');
    jwtSecret = configService.get('SEP10_JWT_SECRET');
  });

  beforeEach(async () => {
    await prisma.reset();

    jest
      .spyOn(contractService, 'submitAutoRelease')
      .mockResolvedValue('tx-hash-replayed-001');
  });

  afterAll(async () => {
    await app?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function signedJwt(payload: Record<string, unknown>): string {
    const header = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    ).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload }),
    ).toString('base64url');
    const signature = createHmac('sha256', jwtSecret)
      .update(`${header}.${body}`)
      .digest('base64url');
    return `${header}.${body}.${signature}`;
  }

  function adminJwt(): string {
    return signedJwt({ sub: adminAddress, role: 'admin' });
  }

  function vendorJwt(): string {
    return signedJwt({ sub: 'GVENDOR_ADDRESS', role: 'vendor' });
  }

  function httpServer(): TestServer {
    return app.getHttpServer() as TestServer;
  }

  async function seedDlqEntry(
    overrides?: Partial<{
      operation: string;
      escrowId: string | null;
      errorMessage: string;
    }>,
  ) {
    return prisma.failedTransaction.create({
      data: {
        operation: overrides?.operation ?? 'submitAutoRelease',
        escrowId: overrides?.escrowId ?? null,
        errorMessage: overrides?.errorMessage ?? 'Stellar network timeout',
        ledgerFeedback: Prisma.DbNull,
        status: 'PENDING_REVIEW',
        attempts: 1,
      },
    });
  }

  describe('GET /admin/dlq', () => {
    it('lists DLQ entries with pagination defaults', async () => {
      await seedDlqEntry({ operation: 'submitAutoRelease' });
      await seedDlqEntry({
        operation: 'recordDelivery',
        errorMessage: 'Horizon error',
      });

      const res = await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(200);

      expect(res.body).toHaveProperty('data');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.total).toBe(2);
      expect(res.body.page).toBe(1);
      expect(res.body.limit).toBe(20);
    });

    it('filters by status and supports page/limit pagination', async () => {
      const entry = await seedDlqEntry();
      await prisma.failedTransaction.update({
        where: { id: entry.id },
        data: { status: 'ABANDONED' },
      });
      await seedDlqEntry();

      const res = await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({ status: 'PENDING_REVIEW', page: 1, limit: 10 })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].status).toBe('PENDING_REVIEW');
      expect(res.body.total).toBe(1);
      expect(res.body.page).toBe(1);
      expect(res.body.limit).toBe(10);
    });

    it('filters by operation', async () => {
      await seedDlqEntry({ operation: 'submitAutoRelease' });
      await seedDlqEntry({ operation: 'recordDelivery' });

      const res = await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({ operation: 'submitAutoRelease' })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].operation).toBe('submitAutoRelease');
    });

    it('filters by createdAt date range against Postgres', async () => {
      const entry1 = await seedDlqEntry({ operation: 'submitAutoRelease' });
      await prisma.failedTransaction.update({
        where: { id: entry1.id },
        data: { createdAt: new Date('2026-05-10T12:00:00.000Z') },
      });

      const entry2 = await seedDlqEntry({ operation: 'recordDelivery' });
      await prisma.failedTransaction.update({
        where: { id: entry2.id },
        data: { createdAt: new Date('2026-05-20T12:00:00.000Z') },
      });

      const res = await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({
          from: '2026-05-15T00:00:00.000Z',
          to: '2026-05-25T23:59:59.000Z',
        })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe(entry2.id);
    });

    it('covers the whole day when to is date-only', async () => {
      const entry = await seedDlqEntry({ operation: 'submitAutoRelease' });
      await prisma.failedTransaction.update({
        where: { id: entry.id },
        data: { createdAt: new Date('2026-05-10T23:30:00.000Z') },
      });

      const res = await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({
          from: '2026-05-10',
          to: '2026-05-10',
        })
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].id).toBe(entry.id);
    });

    it('rejects request when from is after to with 400', async () => {
      await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({
          from: '2026-05-20',
          to: '2026-05-10',
        })
        .expect(400);
    });

    it.each([
      ['/admin/dlq?page=abc', 'non-numeric page'],
      ['/admin/dlq?limit=101', 'out-of-range limit'],
      ['/admin/dlq?status=BOGUS', 'unknown status'],
    ])('rejects %s with 400 (%s)', async (path) => {
      await request(httpServer())
        .get(path)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(400);
    });
  });

  describe('GET /admin/dlq/:id', () => {
    it('returns a single DLQ entry', async () => {
      const entry = await seedDlqEntry();

      const res = await request(httpServer())
        .get(`/admin/dlq/${entry.id}`)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(200);

      expect(res.body.id).toBe(entry.id);
      expect(res.body.operation).toBe('submitAutoRelease');
      expect(res.body.status).toBe('PENDING_REVIEW');
    });

    it('returns 404 for non-existent entry', async () => {
      await request(httpServer())
        .get('/admin/dlq/00000000-0000-4000-8000-000000000000')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(404);
    });
  });

  describe('GET /admin/dlq/export', () => {
    it('exports filtered CSV rows without ledger payloads and audits the export', async () => {
      const match = await prisma.failedTransaction.create({
        data: {
          operation: 'recordDelivery',
          escrowId: 'escrow-export-001',
          errorMessage: '=HYPERLINK("https://example.test")',
          ledgerFeedback: { resultXdr: 'PRIVATE-PAYLOAD' },
          status: 'PENDING_REVIEW',
          attempts: 2,
          createdAt: new Date('2026-05-10T12:00:00.000Z'),
        },
      });
      await seedDlqEntry({ operation: 'submitAutoRelease' });

      const response = await request(httpServer())
        .get('/admin/dlq/export')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .query({
          operation: 'recordDelivery',
          from: '2026-05-10',
          to: '2026-05-10',
        })
        .expect(200);

      expect(response.headers['content-type']).toContain('text/csv');
      expect(response.headers['content-disposition']).toContain(
        'attachment; filename="dlq.csv"',
      );
      expect(response.text).toContain(
        'id,operation,escrowId,status,attempts,errorMessage,createdAt,updatedAt,reviewedAt,replayedAt',
      );
      expect(response.text).toContain(match.id);
      expect(response.text).toContain(
        '"\'=HYPERLINK(""https://example.test"")"',
      );
      expect(response.text).not.toContain('PRIVATE-PAYLOAD');
      expect(response.text).not.toContain('submitAutoRelease');

      const auditEntries = await prisma.auditLog.findMany({
        where: { action: 'DLQ_EXPORTED' },
      });
      expect(auditEntries).toHaveLength(1);
      expect(auditEntries[0]).toMatchObject({
        adminAddress,
        entityType: 'failed_transaction',
        entityId: 'export',
        details: {
          filters: {
            operation: 'recordDelivery',
            from: '2026-05-10',
            to: '2026-05-10',
          },
        },
      });
    });
  });

  describe('POST /admin/dlq/:id/replay', () => {
    it('replays a submitAutoRelease operation', async () => {
      // Replay translates the DLQ record's backend UUID to the contract's own
      // u64 before calling auto_release, so the escrow row has to exist and
      // carry the mapping.
      await ensureVendors(prisma, 'vendor-replay');
      await prisma.escrow.create({
        data: {
          id: 'escrow-replay-001',
          contractEscrowId: 501n,
          itemName: 'Replay Widget',
          itemRef: 'replay-001',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-replay',
          vendorAddress: 'vendor-replay',
          state: 'DELIVERED',
        },
      });

      const entry = await seedDlqEntry({
        operation: 'submitAutoRelease',
        escrowId: 'escrow-replay-001',
      });

      const res = await request(httpServer())
        .post(`/admin/dlq/${entry.id}/replay`)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(201);

      expect(res.body.status).toBe('REPLAYED');
      expect(res.body.lastReplayTxHash).toBe('tx-hash-replayed-001');
      expect(contractService.submitAutoRelease).toHaveBeenCalledWith(
        501n,
        configService.get('AUTO_RELEASE_SOURCE_ADDRESS'),
      );
    });

    it('handles concurrent replays: exactly one succeeds with 201 and makes contract call, the loser gets 409', async () => {
      await ensureVendors(prisma, 'vendor-replay-race');
      await prisma.escrow.create({
        data: {
          id: 'escrow-replay-race',
          contractEscrowId: 502n,
          itemName: 'Replay Race Widget',
          itemRef: 'replay-race',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-replay-race',
          vendorAddress: 'vendor-replay-race',
          state: 'DELIVERED',
        },
      });

      const entry = await seedDlqEntry({
        operation: 'submitAutoRelease',
        escrowId: 'escrow-replay-race',
      });

      // Launch two concurrent replay requests
      const [res1, res2] = await Promise.all([
        request(httpServer())
          .post(`/admin/dlq/${entry.id}/replay`)
          .set('Authorization', `Bearer ${adminJwt()}`),
        request(httpServer())
          .post(`/admin/dlq/${entry.id}/replay`)
          .set('Authorization', `Bearer ${adminJwt()}`),
      ]);

      const statuses = [res1.status, res2.status].sort();
      expect(statuses).toEqual([201, 409]);
      expect(contractService.submitAutoRelease).toHaveBeenCalledTimes(1);
    });

    it('recovers and replays a record stuck in REPLAYING past the stale threshold', async () => {
      await ensureVendors(prisma, 'vendor-replay-stale');
      await prisma.escrow.create({
        data: {
          id: 'escrow-replay-stale',
          contractEscrowId: 503n,
          itemName: 'Replay Stale Widget',
          itemRef: 'replay-stale',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-replay-stale',
          vendorAddress: 'vendor-replay-stale',
          state: 'DELIVERED',
        },
      });

      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      const entry = await prisma.failedTransaction.create({
        data: {
          operation: 'submitAutoRelease',
          escrowId: 'escrow-replay-stale',
          errorMessage: 'Stuck in replaying',
          ledgerFeedback: Prisma.DbNull,
          status: 'REPLAYING',
          updatedAt: staleTime,
          attempts: 1,
        },
      });

      const res = await request(httpServer())
        .post(`/admin/dlq/${entry.id}/replay`)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(201);

      expect(res.body.status).toBe('REPLAYED');
    });

    it('returns 404 for non-existent entry', async () => {
      await request(httpServer())
        .post('/admin/dlq/00000000-0000-4000-8000-000000000000/replay')
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(404);
    });
  });

  describe('POST /admin/dlq/:id/abandon', () => {
    it('abandons a DLQ entry', async () => {
      const entry = await seedDlqEntry();

      const res = await request(httpServer())
        .post(`/admin/dlq/${entry.id}/abandon`)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(201);

      expect(res.body.status).toBe('ABANDONED');
      expect(res.body.reviewedAt).not.toBeNull();
    });

    it('abandons a record stuck in REPLAYING past the stale threshold', async () => {
      const staleTime = new Date(Date.now() - 10 * 60 * 1000);
      const entry = await prisma.failedTransaction.create({
        data: {
          operation: 'submitAutoRelease',
          escrowId: null,
          errorMessage: 'Stuck in replaying',
          ledgerFeedback: Prisma.DbNull,
          status: 'REPLAYING',
          updatedAt: staleTime,
          attempts: 1,
        },
      });

      const res = await request(httpServer())
        .post(`/admin/dlq/${entry.id}/abandon`)
        .set('Authorization', `Bearer ${adminJwt()}`)
        .expect(201);

      expect(res.body.status).toBe('ABANDONED');
    });
  });

  describe('Authorization', () => {
    it('returns 403 for non-admin users', async () => {
      await request(httpServer())
        .get('/admin/dlq')
        .set('Authorization', `Bearer ${vendorJwt()}`)
        .expect(403);
    });

    it('returns 401 for unauthenticated requests', async () => {
      await request(httpServer()).get('/admin/dlq').expect(401);
    });
  });
});
