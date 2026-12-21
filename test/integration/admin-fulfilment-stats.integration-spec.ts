import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Admin Fulfilment Stats (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;

  const ADMIN_ADDRESS = 'GADMIN1TESTADMIN1TESTADMIN1TESTADMIN1TESTADM';
  const VENDOR_ADDRESS = 'GVENDOR1TESTVENDOR1TESTVENDOR1TESTVENDOR1TESTV';
  const BUYER_ADDRESS = 'GBUYER1TESTBUYER1TESTBUYER1TESTBUYER1TESTBUYE';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaService);

    // Create vendor profile
    await prisma.vendorProfile.upsert({
      where: { address: VENDOR_ADDRESS },
      create: {
        address: VENDOR_ADDRESS,
        businessName: 'Test Vendor',
      },
      update: {},
    });

    // Create escrows with different fulfilment times
    const now = new Date();
    const escrows = [
      {
        itemName: 'Item 1',
        itemRef: 'ITEM-001',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED' as const,
        fundedAt: new Date(now.getTime() - 72 * 60 * 60 * 1000), // 72h ago
        shippedAt: new Date(now.getTime() - 48 * 60 * 60 * 1000), // 48h ago (24h to ship)
        deliveredAt: new Date(now.getTime() - 12 * 60 * 60 * 1000), // 12h ago (36h to deliver)
      },
      {
        itemName: 'Item 2',
        itemRef: 'ITEM-002',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED' as const,
        fundedAt: new Date(now.getTime() - 96 * 60 * 60 * 1000), // 96h ago
        shippedAt: new Date(now.getTime() - 48 * 60 * 60 * 1000), // 48h ago (48h to ship)
        deliveredAt: new Date(now.getTime() - 24 * 60 * 60 * 1000), // 24h ago (24h to deliver)
      },
      {
        itemName: 'Item 3',
        itemRef: 'ITEM-003',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED' as const,
        fundedAt: new Date(now.getTime() - 144 * 60 * 60 * 1000), // 144h ago
        shippedAt: new Date(now.getTime() - 72 * 60 * 60 * 1000), // 72h ago (72h to ship)
        deliveredAt: new Date(now.getTime() - 24 * 60 * 60 * 1000), // 24h ago (48h to deliver)
      },
    ];

    await prisma.escrow.createMany({ data: escrows });

    // Mock admin token
    adminToken = 'mock-admin-token';
  });

  afterAll(async () => {
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await app.close();
  });

  describe('GET /admin/stats', () => {
    it('should include fulfilment speed stats', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/stats')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(response.body).toHaveProperty('medianFulfilmentHours');
      expect(response.body).toHaveProperty('p90FulfilmentHours');
      expect(response.body).toHaveProperty('medianDeliveryHours');
      expect(response.body).toHaveProperty('p90DeliveryHours');

      // Check that values are reasonable (within expected ranges)
      if (response.body.medianFulfilmentHours !== null) {
        expect(response.body.medianFulfilmentHours).toBeGreaterThan(0);
        expect(response.body.medianFulfilmentHours).toBeLessThan(200);
      }

      if (response.body.p90FulfilmentHours !== null) {
        expect(response.body.p90FulfilmentHours).toBeGreaterThan(0);
        expect(response.body.p90FulfilmentHours).toBeLessThan(200);
        expect(response.body.p90FulfilmentHours).toBeGreaterThanOrEqual(
          response.body.medianFulfilmentHours || 0,
        );
      }

      if (response.body.medianDeliveryHours !== null) {
        expect(response.body.medianDeliveryHours).toBeGreaterThan(0);
        expect(response.body.medianDeliveryHours).toBeLessThan(200);
      }

      if (response.body.p90DeliveryHours !== null) {
        expect(response.body.p90DeliveryHours).toBeGreaterThan(0);
        expect(response.body.p90DeliveryHours).toBeLessThan(200);
        expect(response.body.p90DeliveryHours).toBeGreaterThanOrEqual(
          response.body.medianDeliveryHours || 0,
        );
      }
    });

    it('should return null stats when no completed escrows exist', async () => {
      // Delete all escrows
      await prisma.escrow.deleteMany();

      const response = await request(app.getHttpServer())
        .get('/admin/stats')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      // Stats should be null when no data
      expect(response.body.medianFulfilmentHours).toBeNull();
      expect(response.body.p90FulfilmentHours).toBeNull();
      expect(response.body.medianDeliveryHours).toBeNull();
      expect(response.body.p90DeliveryHours).toBeNull();
    });
  });
});
