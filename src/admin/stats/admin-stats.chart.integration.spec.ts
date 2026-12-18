import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { bearer } from '../../../test/auth-helper';
import { ensureVendors } from '../../../test/prisma-helpers';

const VENDOR_ADDRESS = 'GADMINVENDOR001';
const BUYER_ADDRESS = 'GADMINBUYER001';
const NON_ADMIN_ADDRESS = 'GADMINNONADMIN001';

describe('GET /admin/stats/chart integration', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAddress: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    adminAddress = app.get(ConfigService).get('ADMIN_ADDRESS');
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR_ADDRESS);
  });

  afterAll(async () => {
    await prisma.reset();
    await prisma.$disconnect();
    await app.close();
  });

  it('rejects unauthorized calls', async () => {
    await request(app.getHttpServer()).get('/admin/stats/chart').expect(401);
  });

  it('rejects non-admin callers with 403', async () => {
    await request(app.getHttpServer())
      .get('/admin/stats/chart')
      .set('Authorization', bearer(NON_ADMIN_ADDRESS))
      .expect(403);
  });

  it('rejects invalid days parameter with 400', async () => {
    await request(app.getHttpServer())
      .get('/admin/stats/chart?days=500')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(400);

    await request(app.getHttpServer())
      .get('/admin/stats/chart?days=0')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(400);
  });

  it('returns 30 daily buckets by default with zero-filled gaps', async () => {
    const res = await request(app.getHttpServer())
      .get('/admin/stats/chart')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(200);

    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(30);
    expect(res.body[0]).toHaveProperty('date');
    expect(res.body[0]).toHaveProperty('escrowsCreated');
    expect(res.body[0]).toHaveProperty('volume');
    expect(res.body[0]).toHaveProperty('completed');
    expect(res.body[0]).toHaveProperty('disputed');
  });

  it('aggregates daily escrows, volume, completed, and disputed counts', async () => {
    const now = new Date();
    await prisma.escrow.create({
      data: {
        itemName: 'Test completed escrow',
        itemRef: 'chart-ref-1',
        amount: 500,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED',
        createdAt: now,
      },
    });

    await prisma.escrow.create({
      data: {
        itemName: 'Test disputed escrow',
        itemRef: 'chart-ref-2',
        amount: 250,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'DISPUTED',
        createdAt: now,
      },
    });

    const res = await request(app.getHttpServer())
      .get('/admin/stats/chart?days=7')
      .set('Authorization', bearer(adminAddress, { role: 'admin' }))
      .expect(200);

    expect(res.body).toHaveLength(7);
    const todayKey = now.toISOString().slice(0, 10);
    const todayEntry = res.body.find(
      (item: { date: string }) => item.date === todayKey,
    );

    expect(todayEntry).toBeDefined();
    expect(todayEntry.escrowsCreated).toBe(2);
    expect(todayEntry.volume).toBe(750);
    expect(todayEntry.completed).toBe(1);
    expect(todayEntry.disputed).toBe(1);
  });

  describe('interval and timezone (#1314)', () => {
    const asAdmin = (path: string) =>
      request(app.getHttpServer())
        .get(path)
        .set('Authorization', bearer(adminAddress, { role: 'admin' }));

    const seedEscrow = (itemRef: string, createdAt: Date) =>
      prisma.escrow.create({
        data: {
          itemName: itemRef,
          itemRef,
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'FUNDED',
          createdAt,
        },
      });

    const localDate = (date: Date, timeZone: string) =>
      new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);

    it('buckets by ISO week (Monday) and zero-fills empty weeks', async () => {
      const now = new Date();
      await seedEscrow('week-1', now);

      const res = await asAdmin(
        '/admin/stats/chart?days=28&interval=week',
      ).expect(200);

      const monday = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      const dates = res.body.map((b: { date: string }) => b.date);

      expect(dates.length).toBeGreaterThanOrEqual(4);
      expect(dates.length).toBeLessThanOrEqual(5);
      for (const date of dates) {
        expect(new Date(`${date}T00:00:00Z`).getUTCDay()).toBe(1);
      }
      expect(dates[dates.length - 1]).toBe(monday.toISOString().slice(0, 10));
      expect(res.body[res.body.length - 1].escrowsCreated).toBe(1);
      expect(
        res.body
          .slice(0, -1)
          .every((b: { escrowsCreated: number }) => b.escrowsCreated === 0),
      ).toBe(true);
    });

    it('buckets by month on the first of each month', async () => {
      const now = new Date();
      await seedEscrow('month-1', now);

      const res = await asAdmin(
        '/admin/stats/chart?days=90&interval=month',
      ).expect(200);

      const dates = res.body.map((b: { date: string }) => b.date);
      expect(dates.length).toBeGreaterThanOrEqual(3);
      expect(dates.every((d: string) => d.endsWith('-01'))).toBe(true);
      expect(dates[dates.length - 1]).toBe(
        `${now.toISOString().slice(0, 7)}-01`,
      );
      expect(res.body[res.body.length - 1].escrowsCreated).toBe(1);
    });

    it('buckets days in a non-UTC timezone', async () => {
      // 00:30 UTC is still the previous evening in New York.
      const now = new Date();
      const createdAt = new Date(
        Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
          0,
          30,
        ),
      );
      await seedEscrow('tz-1', createdAt);

      const utc = await asAdmin('/admin/stats/chart?days=3').expect(200);
      const ny = await asAdmin(
        '/admin/stats/chart?days=3&timezone=America/New_York',
      ).expect(200);

      const count = (
        body: Array<{ date: string; escrowsCreated: number }>,
        date: string,
      ) => body.find((b) => b.date === date)?.escrowsCreated;

      const utcKey = localDate(createdAt, 'UTC');
      const nyKey = localDate(createdAt, 'America/New_York');
      expect(nyKey).not.toBe(utcKey);
      expect(count(utc.body, utcKey)).toBe(1);
      expect(count(ny.body, nyKey)).toBe(1);
      expect(count(ny.body, utcKey) ?? 0).toBe(0);
    });

    it('rejects an invalid timezone or interval with 400', async () => {
      await asAdmin('/admin/stats/chart?timezone=Mars/Olympus').expect(400);
      await asAdmin('/admin/stats/chart?interval=year').expect(400);
    });
  });
});
