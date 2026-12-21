import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Maintenance Mode (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let vendorToken: string;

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

    // Mock tokens
    adminToken = 'mock-admin-token';
    vendorToken = 'mock-vendor-token';
  });

  afterAll(async () => {
    await prisma.vendorProfile.deleteMany();
    await app.close();
  });

  beforeEach(async () => {
    // Ensure maintenance mode is disabled before each test
    await request(app.getHttpServer())
      .put('/admin/maintenance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ enabled: false });
  });

  describe('GET /admin/maintenance', () => {
    it('should return current maintenance status', async () => {
      const response = await request(app.getHttpServer())
        .get('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(response.body).toHaveProperty('enabled');
      expect(response.body).toHaveProperty('message');
      expect(typeof response.body.enabled).toBe('boolean');
    });

    it('should require admin authentication', async () => {
      await request(app.getHttpServer())
        .get('/admin/maintenance')
        .expect(401);
    });
  });

  describe('PUT /admin/maintenance', () => {
    it('should enable maintenance mode', async () => {
      const response = await request(app.getHttpServer())
        .put('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: true })
        .expect(200);

      expect(response.body).toMatchObject({
        enabled: true,
        message: 'Maintenance mode enabled',
      });

      // Verify status
      const statusResponse = await request(app.getHttpServer())
        .get('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(statusResponse.body.enabled).toBe(true);
    });

    it('should disable maintenance mode', async () => {
      // First enable it
      await request(app.getHttpServer())
        .put('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: true });

      // Then disable it
      const response = await request(app.getHttpServer())
        .put('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: false })
        .expect(200);

      expect(response.body).toMatchObject({
        enabled: false,
        message: 'Maintenance mode disabled',
      });
    });

    it('should require admin authentication', async () => {
      await request(app.getHttpServer())
        .put('/admin/maintenance')
        .send({ enabled: true })
        .expect(401);
    });

    it('should validate enabled field', async () => {
      await request(app.getHttpServer())
        .put('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: 'not-a-boolean' })
        .expect(400);
    });
  });

  describe('Maintenance Mode Effect', () => {
    beforeEach(async () => {
      // Enable maintenance mode
      await request(app.getHttpServer())
        .put('/admin/maintenance')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: true });
    });

    it('should allow GET requests during maintenance', async () => {
      await request(app.getHttpServer())
        .get('/vendors')
        .expect(200);
    });

    it('should block POST requests during maintenance (non-admin routes)', async () => {
      await request(app.getHttpServer())
        .post('/escrows')
        .set('Authorization', `Bearer ${vendorToken}`)
        .send({
          itemName: 'Test Item',
          itemRef: 'TEST-001',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
        })
        .expect(503);
    });

    it('should block PUT requests during maintenance (non-admin routes)', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          itemName: 'Test Item',
          itemRef: 'TEST-MAINT-001',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'FUNDED',
        },
      });

      await request(app.getHttpServer())
        .put(`/vendor/escrows/${escrow.id}/mark-shipped`)
        .set('Authorization', `Bearer ${vendorToken}`)
        .send({ trackingId: 'TRACK123' })
        .expect(503);

      await prisma.escrow.delete({ where: { id: escrow.id } });
    });

    it('should block DELETE requests during maintenance (non-admin routes)', async () => {
      await request(app.getHttpServer())
        .delete('/some-resource/123')
        .set('Authorization', `Bearer ${vendorToken}`)
        .expect(503);
    });

    it('should allow admin POST requests during maintenance', async () => {
      // Admin endpoints should still work
      const escrow = await prisma.escrow.create({
        data: {
          itemName: 'Admin Test',
          itemRef: 'ADMIN-001',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'FUNDED',
        },
      });

      await request(app.getHttpServer())
        .post(`/admin/escrows/${escrow.id}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: 'Test note during maintenance' })
        .expect(201);

      await prisma.adminNote.deleteMany({ where: { escrowId: escrow.id } });
      await prisma.escrow.delete({ where: { id: escrow.id } });
    });

    it('should include appropriate error message', async () => {
      const response = await request(app.getHttpServer())
        .post('/escrows')
        .set('Authorization', `Bearer ${vendorToken}`)
        .send({
          itemName: 'Test',
          itemRef: 'TEST-002',
          amount: 100,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
        })
        .expect(503);

      expect(response.body.message).toContain('maintenance');
    });
  });
});
