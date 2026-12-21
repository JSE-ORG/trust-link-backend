import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

type TestServer = Parameters<typeof request>[0];
interface SeedDispute {
  suffix: string;
  status: string;
  createdHoursAgo: number;
  resolvedHoursAgo?: number;
  resolution?: string;
}

const VENDOR =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const BUYER =
  'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

describe('GET /admin/disputes/stats integration (issue #1396)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAddress: string;
  let referenceTime: Date;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    adminAddress = app.get(ConfigService).get('ADMIN_ADDRESS');
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR);
    referenceTime = new Date();
    const disputes: SeedDispute[] = [
      { suffix: 'open-four', status: 'OPEN', createdHoursAgo: 4 },
      { suffix: 'open-eight', status: 'OPEN', createdHoursAgo: 8 },
      { suffix: 'open-twelve', status: 'OPEN', createdHoursAgo: 12 },
      { suffix: 'review', status: 'UNDER_REVIEW', createdHoursAgo: 20 },
      {
        suffix: 'release',
        status: 'RESOLVED',
        createdHoursAgo: 48,
        resolvedHoursAgo: 46,
        resolution: 'RELEASE',
      },
      {
        suffix: 'refund',
        status: 'RESOLVED',
        createdHoursAgo: 72,
        resolvedHoursAgo: 66,
        resolution: 'REFUND',
      },
      { suffix: 'cancelled', status: 'CANCELLED', createdHoursAgo: 100 },
      { suffix: 'abandoned', status: 'ABANDONED', createdHoursAgo: 120 },
    ];

    await prisma.escrow.createMany({
      data: disputes.map((dispute, index) => ({
        id: `stats-escrow-${dispute.suffix}`,
        itemName: `Item ${dispute.suffix}`,
        itemRef: `REF-STATS-${index}`,
        amount: 10 + index,
        currency: 'USDC',
        vendorAddress: VENDOR,
        buyerAddress: BUYER,
        state: dispute.status === 'RESOLVED' ? 'COMPLETED' : 'DISPUTED',
      })),
    });
    await prisma.dispute.createMany({
      data: disputes.map((dispute) => ({
        id: `stats-dispute-${dispute.suffix}`,
        escrowId: `stats-escrow-${dispute.suffix}`,
        reason: 'ITEM_NOT_RECEIVED',
        status: dispute.status,
        createdAt: new Date(
          referenceTime.getTime() - dispute.createdHoursAgo * 3_600_000,
        ),
        ...(dispute.resolvedHoursAgo
          ? {
              resolvedAt: new Date(
                referenceTime.getTime() -
                  dispute.resolvedHoursAgo * 3_600_000,
              ),
              resolution: dispute.resolution,
            }
          : {}),
      })),
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  function server(): TestServer {
    return app.getHttpServer() as TestServer;
  }

  function adminAuth(): string {
    return bearer(adminAddress, { role: 'admin' });
  }

  it('computes status counts, open age percentiles, resolution time and outcomes', async () => {
    const response = await request(server())
      .get('/admin/disputes/stats')
      .set('Authorization', adminAuth())
      .query({
        from: new Date(referenceTime.getTime() - 130 * 3_600_000).toISOString(),
        to: referenceTime.toISOString(),
      })
      .expect(200);

    expect(response.body.countsByStatus).toEqual({
      OPEN: 3,
      UNDER_REVIEW: 1,
      RESOLVED: 2,
      CANCELLED: 1,
      ABANDONED: 1,
    });
    expect(response.body.openDisputeAgeHours.median).toBeCloseTo(8, 1);
    expect(response.body.openDisputeAgeHours.p90).toBeCloseTo(11.2, 1);
    expect(response.body.medianResolutionHoursLast30Days).toBeCloseTo(4, 1);
    expect(response.body.resolutionOutcomes).toEqual({ release: 1, refund: 1 });
  });

  it('returns zero counts and null percentiles when the date range is empty', async () => {
    const response = await request(server())
      .get('/admin/disputes/stats')
      .set('Authorization', adminAuth())
      .query({ from: '2099-01-01' })
      .expect(200);

    expect(response.body.countsByStatus).toEqual({
      OPEN: 0,
      UNDER_REVIEW: 0,
      RESOLVED: 0,
      CANCELLED: 0,
      ABANDONED: 0,
    });
    expect(response.body.openDisputeAgeHours).toEqual({
      median: null,
      p90: null,
    });
    expect(response.body.medianResolutionHoursLast30Days).toBeNull();
    expect(response.body.resolutionOutcomes).toEqual({ release: 0, refund: 0 });
  });

  it('rejects reversed date ranges', async () => {
    await request(server())
      .get('/admin/disputes/stats')
      .set('Authorization', adminAuth())
      .query({ from: '2026-05-10', to: '2026-05-01' })
      .expect(400);
  });
});
