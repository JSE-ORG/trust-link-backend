import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AppModule } from '../../src/app.module';
import { bearer } from '../auth-helper';

describe('Vendor Reply to Reviews (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const VENDOR_ADDRESS = 'GBVENDOR1234567890ABCDEFGHIJKLMNOPQRSTUV';
  const OTHER_VENDOR = 'GBOTHERVENDOR1234567890ABCDEFGHIJKLMNOPQ';
  const BUYER_ADDRESS = 'GBBUYER12345678901234567890ABCDEFGHIJKLMNOPQ';

  let escrowId: string;
  let reviewId: string;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = moduleFixture.get<PrismaService>(PrismaService);

    // Create vendor profiles
    await prisma.vendorProfile.upsert({
      where: { address: VENDOR_ADDRESS },
      update: {},
      create: {
        address: VENDOR_ADDRESS,
        businessName: 'Test Vendor',
      },
    });

    await prisma.vendorProfile.upsert({
      where: { address: OTHER_VENDOR },
      update: {},
      create: {
        address: OTHER_VENDOR,
        businessName: 'Other Vendor',
      },
    });

    // Create a completed escrow and review
    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'Test Item',
        itemRef: 'TEST-REPLY-001',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED',
        completedAt: new Date(),
      },
    });
    escrowId = escrow.id;

    const review = await prisma.vendorReview.create({
      data: {
        escrowId,
        vendorAddress: VENDOR_ADDRESS,
        rating: 4,
        comment: 'Good product',
      },
    });
    reviewId = review.id;
  });

  afterAll(async () => {
    await prisma.vendorReview.deleteMany();
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await prisma.$disconnect();
    await app.close();
  });

  describe('PUT /vendor/reviews/:id/reply', () => {
    it('should allow vendor to reply to their review', async () => {
      const response = await request(app.getHttpServer())
        .put(`/vendor/reviews/${reviewId}/reply`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          reply: 'Thank you for your feedback!',
        })
        .expect(200);

      expect(response.body).toMatchObject({
        id: reviewId,
        vendorReply: 'Thank you for your feedback!',
      });
      expect(response.body.vendorRepliedAt).toBeDefined();
    });

    it('should allow editing reply within 7 days', async () => {
      const response = await request(app.getHttpServer())
        .put(`/vendor/reviews/${reviewId}/reply`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          reply: 'Updated reply - thank you!',
        })
        .expect(200);

      expect(response.body.vendorReply).toBe('Updated reply - thank you!');
    });

    it('should return 404 when other vendor tries to reply', async () => {
      await request(app.getHttpServer())
        .put(`/vendor/reviews/${reviewId}/reply`)
        .set('Authorization', bearer(OTHER_VENDOR))
        .send({
          reply: 'Not my review',
        })
        .expect(404);
    });

    it('should return 404 for non-existent review', async () => {
      const fakeId = 'clxxxxxxxxxxxxxxxxxxxxxxxx';
      await request(app.getHttpServer())
        .put(`/vendor/reviews/${fakeId}/reply`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          reply: 'Reply to nothing',
        })
        .expect(404);
    });

    it('should return 400 for invalid reply (too short)', async () => {
      await request(app.getHttpServer())
        .put(`/vendor/reviews/${reviewId}/reply`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          reply: '',
        })
        .expect(400);
    });

    it('should return 401 without authentication', async () => {
      await request(app.getHttpServer())
        .put(`/vendor/reviews/${reviewId}/reply`)
        .send({
          reply: 'Unauthenticated reply',
        })
        .expect(401);
    });

    it('should return 403 after 7-day edit window expires', async () => {
      // Create an old review with reply from 8 days ago
      const oldEscrow = await prisma.escrow.create({
        data: {
          itemName: 'Old Item',
          itemRef: 'TEST-OLD-REPLY',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      const oldReview = await prisma.vendorReview.create({
        data: {
          escrowId: oldEscrow.id,
          vendorAddress: VENDOR_ADDRESS,
          rating: 5,
          comment: 'Old review',
          vendorReply: 'Old reply',
          vendorRepliedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000), // 8 days ago
        },
      });

      await request(app.getHttpServer())
        .put(`/vendor/reviews/${oldReview.id}/reply`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          reply: 'Trying to edit old reply',
        })
        .expect(403);

      // Cleanup
      await prisma.vendorReview.delete({ where: { id: oldReview.id } });
      await prisma.escrow.delete({ where: { id: oldEscrow.id } });
    });
  });
});
