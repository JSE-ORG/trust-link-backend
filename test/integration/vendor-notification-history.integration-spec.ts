/**
 * Integration tests for GET /vendor/notifications/history.
 *
 * Covers the single remaining history route (issue #1311) and the type,
 * channel and date filters (issue #1321).
 */
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

type NotificationStatusValue = 'PENDING' | 'SENT' | 'FAILED';

describe('GET /vendor/notifications/history (#1311, #1321)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let escrowId: string;

  const VENDOR = 'GVENDORHISTORY001';
  const OTHER_VENDOR = 'GVENDORHISTORY002';
  const BUYER = 'GBUYERHISTORY001';
  const AUTH = bearer(VENDOR);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();

    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR, OTHER_VENDOR);

    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'History item',
        itemRef: 'ref-history-1',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: VENDOR,
        state: 'FUNDED',
      },
    });
    escrowId = escrow.id;

    await prisma.escrow.create({
      data: {
        itemName: 'Other vendor item',
        itemRef: 'ref-history-other',
        amount: 200,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: OTHER_VENDOR,
        state: 'FUNDED',
      },
    });
  });

  afterAll(async () => {
    await prisma.reset();
    await prisma.$disconnect();
    await app.close();
  });

  async function seedNotification(
    overrides: {
      escrowId?: string;
      type?: string;
      channel?: string;
      status?: NotificationStatusValue;
      createdAt?: Date;
    } = {},
  ) {
    return prisma.notification.create({
      data: {
        escrowId: overrides.escrowId ?? escrowId,
        type: overrides.type ?? 'FUNDED',
        channel: overrides.channel ?? 'EMAIL',
        recipientAddress: 'GRECIPIENTHISTORY001',
        message: 'private notification body',
        status: overrides.status ?? 'SENT',
        ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
      },
    });
  }

  const getHistory = (query = '') =>
    request(app.getHttpServer())
      .get(`/vendor/notifications/history${query}`)
      .set('Authorization', AUTH);

  it('rejects unauthenticated requests with 401', async () => {
    await request(app.getHttpServer())
      .get('/vendor/notifications/history')
      .expect(401);
  });

  it('paginates results and omits recipientAddress and message', async () => {
    await seedNotification({
      type: 'FUNDED',
      createdAt: new Date('2026-10-01T10:00:00.000Z'),
    });
    await seedNotification({
      type: 'DELIVERED',
      createdAt: new Date('2026-10-01T11:00:00.000Z'),
    });
    await seedNotification({
      type: 'COMPLETED',
      createdAt: new Date('2026-10-01T12:00:00.000Z'),
    });

    const page1 = await getHistory('?page=1&limit=2').expect(200);

    expect(page1.body.total).toBe(3);
    expect(page1.body.page).toBe(1);
    expect(page1.body.limit).toBe(2);
    expect(page1.body.totalPages).toBe(2);
    expect(page1.body.hasNextPage).toBe(true);
    expect(page1.body.data).toHaveLength(2);
    for (const item of page1.body.data) {
      expect(item).not.toHaveProperty('recipientAddress');
      expect(item).not.toHaveProperty('message');
      expect(item).not.toHaveProperty('lastError');
      expect(item.escrowId).toBe(escrowId);
    }

    const page2 = await getHistory('?page=2&limit=2').expect(200);
    expect(page2.body.data).toHaveLength(1);
    expect(page2.body.hasNextPage).toBe(false);
  });

  it('filters by status', async () => {
    await seedNotification({ status: 'SENT' });
    await seedNotification({ status: 'FAILED' });

    const res = await getHistory('?status=FAILED').expect(200);

    expect(res.body.total).toBe(1);
    expect(res.body.data[0].status).toBe('FAILED');
  });

  it('filters by escrowId', async () => {
    const secondEscrow = await prisma.escrow.create({
      data: {
        itemName: 'Second item',
        itemRef: 'ref-history-2',
        amount: 50,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: VENDOR,
        state: 'FUNDED',
      },
    });
    await seedNotification({ escrowId });
    await seedNotification({ escrowId: secondEscrow.id });

    const res = await getHistory(`?escrowId=${secondEscrow.id}`).expect(200);

    expect(res.body.total).toBe(1);
    expect(res.body.data[0].escrowId).toBe(secondEscrow.id);
  });

  it('filters by type', async () => {
    await seedNotification({ type: 'DELIVERED' });
    await seedNotification({ type: 'SHIPPED' });

    const res = await getHistory('?type=DELIVERED').expect(200);

    expect(res.body.total).toBe(1);
    expect(res.body.data[0].type).toBe('DELIVERED');
  });

  it('filters by channel', async () => {
    await seedNotification({ channel: 'EMAIL' });
    await seedNotification({ channel: 'SMS' });

    const res = await getHistory('?channel=SMS').expect(200);

    expect(res.body.total).toBe(1);
    expect(res.body.data[0].channel).toBe('SMS');
  });

  it('filters by from/to and includes the whole date-only to day', async () => {
    await seedNotification({
      type: 'FUNDED',
      createdAt: new Date('2026-09-30T23:59:59.000Z'),
    });
    await seedNotification({
      type: 'FUNDED',
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
    });
    await seedNotification({
      type: 'FUNDED',
      createdAt: new Date('2026-10-31T23:59:59.000Z'),
    });
    await seedNotification({
      type: 'FUNDED',
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
    });

    const res = await getHistory('?from=2026-10-01&to=2026-10-31').expect(200);

    expect(res.body.total).toBe(2);
    expect(
      res.body.data.every((item: { type: string }) => item.type === 'FUNDED'),
    ).toBe(true);
  });

  it('returns 400 for a reversed date range', async () => {
    await getHistory('?from=2026-11-01&to=2026-10-31').expect(400);
  });

  it('returns 400 for invalid type, channel and date values', async () => {
    await getHistory('?type=NOT_A_TYPE').expect(400);
    await getHistory('?channel=PIGEON').expect(400);
    await getHistory('?from=not-a-date').expect(400);
  });
});
