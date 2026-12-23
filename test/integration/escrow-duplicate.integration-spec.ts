import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AppModule } from '../../src/app.module';
import { bearer } from '../auth-helper';
import { v4 as uuidv4 } from 'uuid';

describe('Escrow Duplication (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const VENDOR_ADDRESS = 'GBVENDOR1234567890ABCDEFGHIJKLMNOPQRSTUV';
  const OTHER_VENDOR = 'GBOTHERVENDOR1234567890ABCDEFGHIJKLMNOPQ';
  const BUYER_ADDRESS = 'GBBUYER12345678901234567890ABCDEFGHIJKLMNOPQ';

  let sourceEscrowId: string;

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

    // Create source escrow
    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'Original Item',
        itemRef: 'ORIGINAL-001',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'COMPLETED',
        tags: ['electronics', 'gadgets'],
      },
    });
    sourceEscrowId = escrow.id;
  });

  afterAll(async () => {
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await prisma.$disconnect();
    await app.close();
  });

  describe('POST /escrow/:id/duplicate', () => {
    it('should duplicate an escrow with new itemRef', async () => {
      const idempotencyKey = uuidv4();
      const response = await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'DUPLICATE-001',
          buyerAddress: BUYER_ADDRESS,
        })
        .expect(201);

      expect(response.body).toMatchObject({
        itemName: 'Original Item',
        amount: '100',
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'CREATED',
      });
      expect(response.body.id).not.toBe(sourceEscrowId);
      expect(response.body.itemRef).toBe('DUPLICATE-001');
      expect(response.body.paymentUrl).toBeDefined();
    });

    it('should return 409 when duplicating with existing itemRef', async () => {
      const idempotencyKey = uuidv4();
      await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'ORIGINAL-001', // Already exists
        })
        .expect(409);
    });

    it('should return 404 when other vendor tries to duplicate', async () => {
      const idempotencyKey = uuidv4();
      await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(OTHER_VENDOR))
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'OTHER-DUPLICATE',
        })
        .expect(404);
    });

    it('should return 404 for non-existent source escrow', async () => {
      const fakeId = uuidv4();
      const idempotencyKey = uuidv4();
      await request(app.getHttpServer())
        .post(`/escrow/${fakeId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'FAKE-DUPLICATE',
        })
        .expect(404);
    });

    it('should return 400 without idempotency key', async () => {
      await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .send({
          itemRef: 'NO-KEY-DUPLICATE',
        })
        .expect(400);
    });

    it('should return 400 with invalid idempotency key', async () => {
      await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .set('Idempotency-Key', 'not-a-uuid')
        .send({
          itemRef: 'BAD-KEY-DUPLICATE',
        })
        .expect(400);
    });

    it('should return 401 without authentication', async () => {
      const idempotencyKey = uuidv4();
      await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'UNAUTH-DUPLICATE',
        })
        .expect(401);
    });

    it('should use optional new buyerAddress', async () => {
      const NEW_BUYER = 'GBNEWBUYER1234567890ABCDEFGHIJKLMNOPQRSTUV';
      const idempotencyKey = uuidv4();
      const response = await request(app.getHttpServer())
        .post(`/escrow/${sourceEscrowId}/duplicate`)
        .set('Authorization', bearer(VENDOR_ADDRESS))
        .set('Idempotency-Key', idempotencyKey)
        .send({
          itemRef: 'NEW-BUYER-DUPLICATE',
          buyerAddress: NEW_BUYER,
        })
        .expect(201);

      expect(response.body.buyerAddress).toBe(NEW_BUYER);
      expect(response.body.itemName).toBe('Original Item');
    });
  });
});
