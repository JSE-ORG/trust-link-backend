/**
 * Integration tests for GET /admin/stats (issue #639).
 *
 * Exercises the AdminStatsController over HTTP through the Nest testing
 * module.  Verifies authentication, admin-only authorisation, and the
 * response shape returned by AdminStatsService.getStats().
 */
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';

describe('Admin Stats (issue #639)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let configService: ConfigService;
  let adminAddress: string;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();

    prisma = app.get(PrismaService);
    configService = app.get(ConfigService);
    adminAddress = configService.get('ADMIN_ADDRESS');
    await prisma.reset();
  });

  afterEach(async () => {
    await app.close();
  });

  async function seedEscrow(overrides?: {
    vendorAddress?: string;
    amount?: number;
    currency?: string;
    createdAt?: Date;
  }) {
    const vendorAddress = overrides?.vendorAddress ?? 'GVENDORSTATS001';
    await prisma.vendorProfile.upsert({
      where: { address: vendorAddress },
      update: {},
      create: {
        address: vendorAddress,
        businessName: `Vendor ${vendorAddress}`,
      },
    });

    return prisma.escrow.create({
      data: {
        itemName: 'Test Item',
        itemRef: `ref-stats-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        amount: overrides?.amount ?? 250,
        currency: overrides?.currency ?? 'USDC',
        buyerAddress: 'GBUYER001',
        vendorAddress,
        state: 'FUNDED',
        ...(overrides?.createdAt ? { createdAt: overrides.createdAt } : {}),
      },
    });
  }

  // ── Successful retrieval ────────────────────────────────────────────────

  it('returns aggregated stats for the platform', async () => {
    await seedEscrow({ vendorAddress: 'GVENDORSTATS001', amount: 100 });
    await seedEscrow({ vendorAddress: 'GVENDORSTATS001', amount: 200 });
    await seedEscrow({ vendorAddress: 'GVENDORSTATS002', amount: 50 });

    const res = await request(app.getHttpServer())
      .get('/admin/stats')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(200);

    expect(res.body.totalEscrows).toBe(3);
    expect(res.body.totalVolume).toBe(350);
    expect(res.body.uniqueVendors).toBe(2);
    expect(res.body.uniqueBuyers).toBeGreaterThanOrEqual(1);
    expect(res.body).toHaveProperty('escrowsByState');
    expect(res.body).toHaveProperty('totalDisputes');
    expect(res.body).toHaveProperty('openDisputes');
    expect(typeof res.body.averageEscrowAmount).toBe('number');
  });

  it('reports volume per currency without changing the summed totals', async () => {
    await seedEscrow({ amount: 10 });
    await seedEscrow({ amount: 30 });
    await seedEscrow({ amount: 10, currency: 'XLM' });

    const res = await request(app.getHttpServer())
      .get('/admin/stats')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(200);

    expect(res.body.totalVolume).toBe(50);
    const byCurrency = [...res.body.volumeByCurrency].sort(
      (a: { currency: string }, b: { currency: string }) =>
        a.currency.localeCompare(b.currency),
    );
    expect(byCurrency).toEqual([
      { currency: 'USDC', total: 40, count: 2, average: 20 },
      { currency: 'XLM', total: 10, count: 1, average: 10 },
    ]);
  });

  it('returns zero stats when no data exists', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/stats')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(200);

    expect(res.body.totalEscrows).toBe(0);
    expect(res.body.totalVolume).toBe(0);
    expect(res.body.uniqueVendors).toBe(0);
    expect(res.body.uniqueBuyers).toBe(0);
    expect(res.body.totalDisputes).toBe(0);
    expect(res.body.openDisputes).toBe(0);
    expect(res.body.averageEscrowAmount).toBe(0);
    expect(res.body.volumeByCurrency).toEqual([]);
  });

  // ── Optional createdAt range (#1315) ─────────────────────────────────────

  describe('date range filters', () => {
    const asAdmin = (path: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', bearer(adminAddress, { role: 'admin' }));

    it('filters escrow stats to the range and includes a date-only to day', async () => {
      await seedEscrow({
        vendorAddress: 'GVENDORSTATS001',
        amount: 100,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      });
      await seedEscrow({
        vendorAddress: 'GVENDORSTATS002',
        amount: 50,
        createdAt: new Date('2026-10-31T23:30:00.000Z'),
      });
      await seedEscrow({
        vendorAddress: 'GVENDORSTATS003',
        amount: 700,
        createdAt: new Date('2026-09-30T23:59:59.000Z'),
      });
      await seedEscrow({
        vendorAddress: 'GVENDORSTATS004',
        amount: 900,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });

      const res = await asAdmin(
        '/admin/stats?from=2026-10-01&to=2026-10-31',
      ).expect(200);

      expect(res.body.totalEscrows).toBe(2);
      expect(res.body.totalVolume).toBe(150);
      expect(res.body.volumeByCurrency).toEqual([
        { currency: 'USDC', total: 150, count: 2, average: 75 },
      ]);
      expect(res.body.escrowsByState).toEqual({ FUNDED: 2 });
      expect(res.body.uniqueVendors).toBe(2);
      expect(res.body.averageEscrowAmount).toBe(75);
    });

    it('keeps all-time totals when from/to are omitted', async () => {
      await seedEscrow({
        amount: 100,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      });
      await seedEscrow({
        amount: 900,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });

      const res = await asAdmin('/admin/stats').expect(200);

      expect(res.body.totalEscrows).toBe(2);
      expect(res.body.totalVolume).toBe(1000);
    });

    it('accepts a single from or to bound', async () => {
      await seedEscrow({
        amount: 100,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      });
      await seedEscrow({
        amount: 200,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      });

      const fromOnly = await asAdmin('/admin/stats?from=2026-10-15').expect(
        200,
      );
      expect(fromOnly.body.totalVolume).toBe(200);

      const toOnly = await asAdmin('/admin/stats?to=2026-10-31').expect(200);
      expect(toOnly.body.totalVolume).toBe(100);
    });

    it('returns 400 for a reversed range', async () => {
      await asAdmin('/admin/stats?from=2026-11-01&to=2026-10-31').expect(400);
    });

    it('returns 400 for an invalid date', async () => {
      await asAdmin('/admin/stats?from=not-a-date').expect(400);
    });
  });

  // ── Authentication and authorisation ─────────────────────────────────────

  it('returns 401 for unauthenticated requests', async () => {
    await request(app.getHttpServer()).get('/admin/stats').expect(401);
  });

  it('returns 403 for non-admin users', async () => {
    await request(app.getHttpServer())
      .get('/admin/stats')
      .set('Authorization', bearer('GVENDORNOTADMIN'))
      .expect(403);
  });
});
