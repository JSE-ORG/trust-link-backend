import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Admin Notes (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let escrowId: string;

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

    // Create an escrow
    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'Test Item',
        itemRef: 'TEST-REF-001',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER_ADDRESS,
        vendorAddress: VENDOR_ADDRESS,
        state: 'FUNDED',
      },
    });
    escrowId = escrow.id;

    // Mock admin token
    adminToken = 'mock-admin-token';
  });

  afterAll(async () => {
    await prisma.adminNote.deleteMany();
    await prisma.escrow.deleteMany();
    await prisma.vendorProfile.deleteMany();
    await app.close();
  });

  describe('POST /admin/escrows/:id/notes', () => {
    it('should create an admin note', async () => {
      const response = await request(app.getHttpServer())
        .post(`/admin/escrows/${escrowId}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: 'Customer requested expedited shipping' })
        .expect(201);

      expect(response.body).toMatchObject({
        escrowId,
        adminAddress: ADMIN_ADDRESS,
        note: 'Customer requested expedited shipping',
      });
      expect(response.body.id).toBeDefined();
      expect(response.body.createdAt).toBeDefined();
    });

    it('should reject note with invalid escrowId', async () => {
      await request(app.getHttpServer())
        .post('/admin/escrows/invalid-uuid/notes')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: 'Test note' })
        .expect(400);
    });

    it('should reject note exceeding max length', async () => {
      const longNote = 'a'.repeat(2001);
      await request(app.getHttpServer())
        .post(`/admin/escrows/${escrowId}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: longNote })
        .expect(400);
    });

    it('should reject empty note', async () => {
      await request(app.getHttpServer())
        .post(`/admin/escrows/${escrowId}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ note: '' })
        .expect(400);
    });
  });

  describe('GET /admin/escrows/:id/notes', () => {
    beforeAll(async () => {
      // Create multiple notes
      await prisma.adminNote.createMany({
        data: [
          {
            escrowId,
            adminAddress: ADMIN_ADDRESS,
            note: 'First note',
          },
          {
            escrowId,
            adminAddress: ADMIN_ADDRESS,
            note: 'Second note',
          },
        ],
      });
    });

    it('should retrieve all notes for an escrow', async () => {
      const response = await request(app.getHttpServer())
        .get(`/admin/escrows/${escrowId}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(Array.isArray(response.body)).toBe(true);
      expect(response.body.length).toBeGreaterThanOrEqual(2);
      expect(response.body[0]).toMatchObject({
        escrowId,
        adminAddress: ADMIN_ADDRESS,
      });
    });

    it('should return notes in descending order by createdAt', async () => {
      const response = await request(app.getHttpServer())
        .get(`/admin/escrows/${escrowId}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      const dates = response.body.map((note: any) =>
        new Date(note.createdAt).getTime(),
      );
      for (let i = 1; i < dates.length; i++) {
        expect(dates[i - 1]).toBeGreaterThanOrEqual(dates[i]);
      }
    });

    it('should return empty array for escrow with no notes', async () => {
      const emptyEscrow = await prisma.escrow.create({
        data: {
          itemName: 'Empty Item',
          itemRef: 'EMPTY-001',
          amount: 50,
          currency: 'USDC',
          buyerAddress: BUYER_ADDRESS,
          vendorAddress: VENDOR_ADDRESS,
          state: 'CREATED',
        },
      });

      const response = await request(app.getHttpServer())
        .get(`/admin/escrows/${emptyEscrow.id}/notes`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(response.body).toEqual([]);

      await prisma.escrow.delete({ where: { id: emptyEscrow.id } });
    });
  });
});
