import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Admin Top Vendors (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;

  const BUYER_ADDRESS = 'GBUYER1TESTBUYER1TESTBUYER1TESTBUYER1TESTBUYE';
  const vendors = [
    { address: 'GVENDOR1AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', name: 'Vendor A' },
    { address: 'GVENDOR2BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', name: 'Vendor B' },
    { address: 'GVENDOR3CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC', name: 'Vendor C' },
  ];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaService);

    // Create vendor profiles
    for (const vendor of vendors) {
      await prisma.vendorProfile.upsert({
        where: { address: vendor.address },
        create: {
          address: vendor.address,
          businessName: vendor.name,
        },
        update: {},
      });
    }

    // Create escrows for vendors with different volumes and counts
    // Vendor A: High volume, low count (3 escrows, 3000 total)
    await prisma.escrow.createMany({
      data: [
        {
          itemName: 'Item A1',
          itemRef: 'A-001',
          amount: 1000,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[0].address,
          state: 'COMPLETED',
        },
        {
          itemName: 'Item A2',
          itemRef: 'A-002',
          amount: 1000,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[0].address,
          state: 'COMPLETED',
        },
        {
          itemName: 'Item A3',
          itemRef: 'A-003',
          amount: 1000,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[0].address,
          state: 'COMPLETED',
        },
      ],
    });

    // Vendor B: Medium volume, high count (10 escrows, 1000 total)
    for (let i = 1; i <= 10; i++) {
      await prisma.escrow.create({
        data: {
          itemName: `Item B${i}`,
          itemRef: `B-${String(i).padStart(3, '0')}`,
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[1].address,
          state: 'COMPLETED',
        },
      });
    }

    // Vendor C: Low volume, low count (2 escrows, 200 total)
    await prisma.escrow.createMany({
      data: [
        {
          itemName: 'Item C1',
          itemRef: 'C-001',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[2].address,
          state: 'COMPLETED',
        },
        {
          itemName: 'Item C2',
          itemRef: 'C-002',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: vendors[2].address,
          state: 'COMPLETED',
        },
      ],
    });

    // Mock admin token
    adminToken = 'mock-admin-token';
  });

  afterAll(async () => {
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await app.close();
  });

  describe('GET /admin/vendors/top', () => {
    it('should return top vendors sorted by volume (default)', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/vendors/top')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(Array.isArray(response.body)).toBe(true);
      expect(response.body.length).toBeGreaterThanOrEqual(3);

      // Check that first vendor has highest volume
      const topVendor = response.body[0];
      expect(topVendor).toMatchObject({
        address: vendors[0].address,
        businessName: vendors[0].name,
        totalVolume: 3000,
        escrowCount: 3,
      });

      // Verify descending order by volume
      for (let i = 1; i < response.body.length; i++) {
        expect(response.body[i - 1].totalVolume).toBeGreaterThanOrEqual(
          response.body[i].totalVolume,
        );
      }
    });

    it('should return top vendors sorted by count', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/vendors/top?sortBy=count')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(Array.isArray(response.body)).toBe(true);
      expect(response.body.length).toBeGreaterThanOrEqual(3);

      // Check that first vendor has highest count
      const topVendor = response.body[0];
      expect(topVendor).toMatchObject({
        address: vendors[1].address,
        businessName: vendors[1].name,
        escrowCount: 10,
      });

      // Verify descending order by count
      for (let i = 1; i < response.body.length; i++) {
        expect(response.body[i - 1].escrowCount).toBeGreaterThanOrEqual(
          response.body[i].escrowCount,
        );
      }
    });

    it('should respect limit parameter', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/vendors/top?limit=2')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(response.body.length).toBe(2);
    });

    it('should include calculated averageEscrowAmount', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/vendors/top')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      response.body.forEach((vendor: any) => {
        expect(vendor).toHaveProperty('averageEscrowAmount');
        const expectedAverage = vendor.totalVolume / vendor.escrowCount;
        expect(vendor.averageEscrowAmount).toBeCloseTo(expectedAverage, 2);
      });
    });

    it('should reject invalid sortBy value', async () => {
      await request(app.getHttpServer())
        .get('/admin/vendors/top?sortBy=invalid')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });

    it('should reject limit above maximum', async () => {
      await request(app.getHttpServer())
        .get('/admin/vendors/top?limit=101')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });

    it('should reject limit below minimum', async () => {
      await request(app.getHttpServer())
        .get('/admin/vendors/top?limit=0')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(400);
    });
  });
});
