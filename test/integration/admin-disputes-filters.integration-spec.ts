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

interface DisputeItem {
  id: string;
  escrowId: string;
  reason: string;
  status: string;
  createdAt: string;
  ageHours: number;
}

interface DisputesResponseBody {
  data: DisputeItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNextPage: boolean;
}

const VENDOR_A = 'GB3LCRCZEETCBYV4PEIPV2PD2R3AJMC6S2OOBMV5MA6WCOKEMN3XA3K3';
const VENDOR_B = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const BUYER_A = 'GDAMQCBXJI72A6R4QOTF6BJTXVLE5P7G2RT7ADADDB4UKMILJ3YF77F2';
const BUYER_B = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

describe('GET /admin/disputes filtering and sorting integration (issue #1295)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAddress: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    const configService = app.get(ConfigService);
    adminAddress = configService.get('ADMIN_ADDRESS');
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR_A, VENDOR_B);

    await prisma.escrow.createMany({
      data: [
        {
          id: 'escrow-filter-1',
          itemName: 'Item 1',
          itemRef: 'REF-F1',
          amount: 100,
          currency: 'USDC',
          vendorAddress: VENDOR_A,
          buyerAddress: BUYER_A,
          state: 'DISPUTED',
        },
        {
          id: 'escrow-filter-2',
          itemName: 'Item 2',
          itemRef: 'REF-F2',
          amount: 200,
          currency: 'USDC',
          vendorAddress: VENDOR_A,
          buyerAddress: BUYER_B,
          state: 'DISPUTED',
        },
        {
          id: 'escrow-filter-3',
          itemName: 'Item 3',
          itemRef: 'REF-F3',
          amount: 300,
          currency: 'USDC',
          vendorAddress: VENDOR_B,
          buyerAddress: BUYER_A,
          state: 'COMPLETED',
        },
      ],
    });

    await prisma.dispute.createMany({
      data: [
        {
          id: 'dispute-filter-1',
          escrowId: 'escrow-filter-1',
          reason: 'ITEM_NOT_RECEIVED',
          description: 'Oldest dispute',
          status: 'OPEN',
          createdAt: new Date('2026-05-01T10:00:00.000Z'),
        },
        {
          id: 'dispute-filter-2',
          escrowId: 'escrow-filter-2',
          reason: 'DAMAGED_ITEM',
          description: 'Middle dispute late in UTC day',
          status: 'UNDER_REVIEW',
          createdAt: new Date('2026-05-02T23:30:00.000Z'),
        },
        {
          id: 'dispute-filter-3',
          escrowId: 'escrow-filter-3',
          reason: 'ITEM_NOT_RECEIVED',
          description: 'Newest dispute',
          status: 'RESOLVED',
          resolvedAt: new Date('2026-05-05T12:00:00.000Z'),
          createdAt: new Date('2026-05-05T09:00:00.000Z'),
        },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  function adminAuth(): string {
    return bearer(adminAddress, { role: 'admin' });
  }

  function httpServer(): TestServer {
    return app.getHttpServer() as TestServer;
  }

  it('filters by vendorAddress and updates total', async () => {
    const res = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ vendorAddress: VENDOR_A })
      .expect(200);
    const body = res.body as DisputesResponseBody;

    expect(body.total).toBe(2);
    expect(body.data.map((d) => d.id)).toEqual([
      'dispute-filter-2',
      'dispute-filter-1',
    ]);
  });

  it('filters by buyerAddress and updates total', async () => {
    const res = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ buyerAddress: BUYER_B })
      .expect(200);
    const body = res.body as DisputesResponseBody;

    expect(body.total).toBe(1);
    expect(body.data.map((d) => d.id)).toEqual(['dispute-filter-2']);
  });

  it('filters by reason and updates total', async () => {
    const res = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ reason: 'ITEM_NOT_RECEIVED' })
      .expect(200);
    const body = res.body as DisputesResponseBody;

    expect(body.total).toBe(2);
    expect(body.data.map((d) => d.id)).toEqual([
      'dispute-filter-3',
      'dispute-filter-1',
    ]);
  });

  it('filters by from/to and includes the whole UTC day for date-only to', async () => {
    const res = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ from: '2026-05-01', to: '2026-05-02' })
      .expect(200);
    const body = res.body as DisputesResponseBody;

    expect(body.total).toBe(2);
    expect(body.data.map((d) => d.id)).toEqual([
      'dispute-filter-2',
      'dispute-filter-1',
    ]);
  });

  it('sorts by createdAt ascending when sort=asc and descending by default', async () => {
    const ascRes = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ sort: 'asc' })
      .expect(200);
    const ascBody = ascRes.body as DisputesResponseBody;
    expect(ascBody.data.map((d) => d.id)).toEqual([
      'dispute-filter-1',
      'dispute-filter-2',
      'dispute-filter-3',
    ]);

    const descRes = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .expect(200);
    const descBody = descRes.body as DisputesResponseBody;
    expect(descBody.data.map((d) => d.id)).toEqual([
      'dispute-filter-3',
      'dispute-filter-2',
      'dispute-filter-1',
    ]);
  });

  it('sorts by escrow amount, filters by minimum amount, and returns ageHours', async () => {
    const sorted = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ sort: 'amount', direction: 'asc' })
      .expect(200);
    const sortedBody = sorted.body as DisputesResponseBody;
    expect(sortedBody.data.map((dispute) => dispute.id)).toEqual([
      'dispute-filter-1',
      'dispute-filter-2',
      'dispute-filter-3',
    ]);
    expect(sortedBody.data[0]?.ageHours).toEqual(expect.any(Number));

    const filtered = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ minAmount: 200 })
      .expect(200);
    const filteredBody = filtered.body as DisputesResponseBody;
    expect(filteredBody.total).toBe(2);
    expect(filteredBody.data.map((dispute) => dispute.id)).toEqual([
      'dispute-filter-3',
      'dispute-filter-2',
    ]);
  });

  it('rejects a reversed date range with 400', async () => {
    await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({ from: '2026-05-10', to: '2026-05-01' })
      .expect(400);
  });

  it('combines filters and reflects them in total with pagination', async () => {
    const res = await request(httpServer())
      .get('/admin/disputes')
      .set('Authorization', adminAuth())
      .query({
        vendorAddress: VENDOR_A,
        reason: 'ITEM_NOT_RECEIVED',
        page: 1,
        limit: 1,
      })
      .expect(200);
    const body = res.body as DisputesResponseBody;

    expect(body.total).toBe(1);
    expect(body.totalPages).toBe(1);
    expect(body.hasNextPage).toBe(false);
    expect(body.data.map((d) => d.id)).toEqual(['dispute-filter-1']);
  });
});
