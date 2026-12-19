import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';

describe('GET /admin/stats/chart', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;

  const ADMIN_ADDRESS = 'GBADMINCHART0000000000000000000000000000000000000000';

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
    const adminAddress = app.get(ConfigService).get<string>('ADMIN_ADDRESS');
    adminAuth = bearer(adminAddress, { role: 'admin' });
  });

  beforeEach(async () => {
    await prisma.reset();
    await prisma.escrow.createMany({
      data: [
        {
          vendorAddress: 'GBVENDORCHART001',
          buyerAddress: 'GBUYERCHART001',
          itemName: 'Test item',
          itemRef: 'chart-item-1',
          amount: 10,
          currency: 'USDC',
          state: 'COMPLETED',
          createdAt: new Date('2026-01-15T10:00:00Z'),
        },
        {
          vendorAddress: 'GBVENDORCHART001',
          buyerAddress: 'GBUYERCHART001',
          itemName: 'Test item 2',
          itemRef: 'chart-item-2',
          amount: 20,
          currency: 'USDC',
          state: 'COMPLETED',
          createdAt: new Date('2026-01-16T10:00:00Z'),
        },
        {
          vendorAddress: 'GBVENDORCHART001',
          buyerAddress: 'GBUYERCHART001',
          itemName: 'Test item 3',
          itemRef: 'chart-item-3',
          amount: 15,
          currency: 'USDC',
          state: 'DISPUTED',
          createdAt: new Date('2026-01-17T10:00:00Z'),
        },
      ],
    });
    await prisma.vendorProfile.create({
      data: {
        address: 'GBVENDORCHART001',
        businessName: 'Test Vendor',
      },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .get('/admin/stats/chart')
      .expect(401);
  });

  it('forbids non-admin', async () => {
    await request(app.getHttpServer())
      .get('/admin/stats/chart')
      .set('Authorization', bearer('GNONADMINVENDOR001'))
      .expect(403);
  });

  it('returns chart data for the default 30-day range', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/stats/chart')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body.length).toBeGreaterThan(0);
    expect(response.body[0]).toMatchObject({
      date: expect.any(String),
      escrowsCreated: expect.any(Number),
      volume: expect.any(Number),
      completed: expect.any(Number),
      disputed: expect.any(Number),
    });
  });
});
