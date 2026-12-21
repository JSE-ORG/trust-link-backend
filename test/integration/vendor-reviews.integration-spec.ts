import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AppModule } from '../../src/app.module';
import { bearer } from '../auth-helper';

describe('Vendor Reviews (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const VENDOR_ADDRESS = 'GBVENDOR1234567890ABCDEFGHIJKLMNOPQRSTUV';
  const BUYER_ADDRESS = 'GBBUYER12345678901234567890ABCDEFGHIJKLMNOPQ';
  const OTHER_BUYER = 'GBOTHER12345678901234567890ABCDEFGHIJKLMNOPQ';

  let escrowId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = moduleFixture.get<PrismaService>(PrismaService);

    // Create vendor profile
    await prisma.vendorProfile.upsert({
      where: { address: VENDOR_ADDRESS },
      update: {},
      create: {
        address: VENDOR_ADDRESS,
        businessName: 'Test Vendor',
      },
    });

    // Create a completed escrow
    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'Test Item',
        itemRef: 'TEST-001',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED',
        completedAt: new Date(),
      },
    });
    escrowId = escrow.id;
  });

  afterAll(async () => {
    // Cleanup
    await prisma.vendorReview.deleteMany();
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await prisma.$disconnect();
    await app.close();
  });

  describe('POST /escrow/:id/review', () => {
    it('should create a review for a completed escrow', async () => {
      const response = await request(app.getHttpServer())
        .post(`/escrow/${escrowId}/review`)
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          rating: 5,
          comment: 'Great product!',
        })
        .expect(201);

      expect(response.body).toMatchObject({
        escrowId,
        vendorAddress: VENDOR_ADDRESS,
        rating: 5,
        comment: 'Great product!',
      });
      expect(response.body.id).toBeDefined();
      expect(response.body.createdAt).toBeDefined();
    });

    it('should return 409 when creating a second review', async () => {
      await request(app.getHttpServer())
        .post(`/escrow/${escrowId}/review`)
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          rating: 4,
          comment: 'Second review',
        })
        .expect(409);
    });

    it('should return 403 when non-buyer tries to review', async () => {
      // Create another escrow
      const escrow2 = await prisma.escrow.create({
        data: {
          itemName: 'Test Item 2',
          itemRef: 'TEST-002',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      await request(app.getHttpServer())
        .post(`/escrow/${escrow2.id}/review`)
        .set('Authorization', bearer(OTHER_BUYER))
        .send({
          rating: 5,
          comment: 'Not my escrow',
        })
        .expect(403);

      await prisma.escrow.delete({ where: { id: escrow2.id } });
    });

    it('should return 400 for escrow not in COMPLETED or RELEASED state', async () => {
      const fundedEscrow = await prisma.escrow.create({
        data: {
          itemName: 'Test Item 3',
          itemRef: 'TEST-003',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'FUNDED',
        },
      });

      await request(app.getHttpServer())
        .post(`/escrow/${fundedEscrow.id}/review`)
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          rating: 5,
          comment: 'Too early',
        })
        .expect(400);

      await prisma.escrow.delete({ where: { id: fundedEscrow.id } });
    });

    it('should return 400 for review outside 30-day window', async () => {
      const oldEscrow = await prisma.escrow.create({
        data: {
          itemName: 'Old Item',
          itemRef: 'TEST-OLD',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'COMPLETED',
          completedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 days ago
        },
      });

      await request(app.getHttpServer())
        .post(`/escrow/${oldEscrow.id}/review`)
        .set('Authorization', bearer(BUYER_ADDRESS))
        .send({
          rating: 5,
          comment: 'Too late',
        })
        .expect(400);

      await prisma.escrow.delete({ where: { id: oldEscrow.id } });
    });
  });

  describe('GET /vendors/:address/reviews', () => {
    it('should return all reviews for a vendor', async () => {
      const response = await request(app.getHttpServer())
        .get(`/vendors/${VENDOR_ADDRESS}/reviews`)
        .expect(200);

      expect(Array.isArray(response.body)).toBe(true);
      expect(response.body.length).toBeGreaterThan(0);
      expect(response.body[0]).toHaveProperty('rating');
      expect(response.body[0]).toHaveProperty('comment');
      expect(response.body[0]).toHaveProperty('createdAt');
      // Buyer address should NOT be in response
      expect(response.body[0]).not.toHaveProperty('buyerAddress');
    });

    it('should return 404 for non-existent vendor', async () => {
      await request(app.getHttpServer())
        .get('/vendors/GBNONEXISTENT1234567890ABCDEFGHIJKLMNOPQ/reviews')
        .expect(404);
    });
  });

  describe('GET /vendors/:address (public profile with ratings)', () => {
    it('should include average rating and review count', async () => {
      const response = await request(app.getHttpServer())
        .get(`/vendors/${VENDOR_ADDRESS}`)
        .expect(200);

      expect(response.body).toHaveProperty('averageRating');
      expect(response.body).toHaveProperty('reviewCount');
      expect(response.body.averageRating).toBeGreaterThan(0);
      expect(response.body.reviewCount).toBeGreaterThan(0);
    });
  });
});
