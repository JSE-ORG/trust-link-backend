import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

describe('GET /admin/vendors', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;

  const VENDOR = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const OTHER_VENDOR =
    'GA2C5RFPE6GCKMY3US5PAB6UZLKIGAHWKXX2G6EXO2Z6K452Z25MQSPA';
  const BUYER = 'GBUYERADMINVENDOR001';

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
    await ensureVendors(prisma, VENDOR, OTHER_VENDOR, BUYER);
    await prisma.vendorProfile.update({
      where: { address: VENDOR },
      data: {
        businessName: 'Test Vendor',
        email: 'vendor@example.test',
        phone: '+1234567890',
        description: 'Vendor profile',
      },
    });
    await prisma.vendorTrackingSettings.create({
      data: {
        vendorAddress: VENDOR,
        notifyOnDelivery: true,
        notificationChannels: ['EMAIL'],
        webhookSecret: 'test-secret',
        trackingApiKey: 'test-key',
      },
    });
    await prisma.vendorAccountDetails.create({
      data: {
        vendorAddress: VENDOR,
        bankAccountNumber: '1234567890123456',
      },
    });
    await prisma.escrow.createMany({
      data: [
        {
          vendorAddress: VENDOR,
          buyerAddress: BUYER,
          itemName: 'Completed item',
          itemRef: 'admin-vendor-completed',
          amount: 10,
          currency: 'USDC',
          state: 'COMPLETED',
        },
        {
          vendorAddress: VENDOR,
          buyerAddress: BUYER,
          itemName: 'Disputed item',
          itemRef: 'admin-vendor-disputed',
          amount: 20,
          currency: 'USDC',
          state: 'DISPUTED',
        },
      ],
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .get('/admin/vendors')
      .expect(401);
  });

  it('forbids non-admin', async () => {
    await request(app.getHttpServer())
      .get('/admin/vendors')
      .set('Authorization', bearer('GNONADMINVENDOR001'))
      .expect(403);
  });

  it('validates invalid stellar address', async () => {
    await request(app.getHttpServer())
      .get('/admin/vendors/not-a-stellar-address')
      .set('Authorization', adminAuth)
      .expect(400);
  });

  it('returns 404 for unknown vendor', async () => {
    await request(app.getHttpServer())
      .get(`/admin/vendors/${OTHER_VENDOR}`)
      .set('Authorization', adminAuth)
      .expect(404);
  });

  it('returns paginated vendor list with escrow counts', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/vendors')
      .set('Authorization', adminAuth)
      .expect(200);

    expect(response.body).toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({
          address: VENDOR,
          escrowCount: 2,
          completedCount: 1,
          disputedCount: 1,
        }),
      ]),
      total: 2,
    });
  });
});
