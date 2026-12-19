import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

describe('Admin vendor details and CSV export', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminAuth: string;

  const VENDOR = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const OTHER_VENDOR =
    'GA2C5RFPE6GCKMY3US5PAB6UZLKIGAHWKXX2G6EXO2Z6K452Z25MQSPA';
  const UNKNOWN_VENDOR =
    'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS6XYKA';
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
        businessName: '=HYPERLINK("https://example.test")',
        email: 'vendor@example.test',
        phone: '+1234567890',
        description: 'Vendor profile',
      },
    });
    await prisma.vendorTrackingSettings.create({
      data: {
        vendorAddress: VENDOR,
        notifyOnDelivery: false,
        notificationChannels: ['SMS'],
        webhookSecret: 'must-not-be-returned',
        trackingApiKey: 'must-not-be-returned',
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

  it('requires an admin, validates the address, and returns 404 for an unknown vendor', async () => {
    await request(app.getHttpServer())
      .get(`/admin/vendors/${VENDOR}`)
      .expect(401);

    await request(app.getHttpServer())
      .get(`/admin/vendors/${VENDOR}`)
      .set('Authorization', bearer('GNONADMINVENDOR001'))
      .expect(403);

    await request(app.getHttpServer())
      .get('/admin/vendors/not-a-stellar-address')
      .set('Authorization', adminAuth)
      .expect(400);

    await request(app.getHttpServer())
      .get(`/admin/vendors/${UNKNOWN_VENDOR}`)
      .set('Authorization', adminAuth)
      .expect(404);
  });

  it('returns the profile, notification preferences, and list counts without account secrets', async () => {
    const response = await request(app.getHttpServer())
      .get(`/admin/vendors/${VENDOR}`)
      .set('Authorization', adminAuth)
      .expect(200);

    expect(response.body).toMatchObject({
      profile: {
        address: VENDOR,
        businessName: '=HYPERLINK("https://example.test")',
        email: 'vendor@example.test',
        phone: '+1234567890',
        description: 'Vendor profile',
      },
      notificationPreferences: {
        notifyOnDelivery: false,
        notificationChannels: ['SMS'],
      },
      escrowCount: 2,
      completedCount: 1,
      disputedCount: 1,
    });
    expect(response.body).not.toHaveProperty('bankAccountNumber');
    expect(response.body).not.toHaveProperty('accountDetails');
    expect(response.body.notificationPreferences).not.toHaveProperty(
      'webhookSecret',
    );
    expect(response.body.notificationPreferences).not.toHaveProperty(
      'trackingApiKey',
    );
  });

  it('exports the filtered vendor list as an escaped CSV attachment', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/vendors/export')
      .query({ search: 'HYPERLINK' })
      .set('Authorization', adminAuth)
      .expect(200);

    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain(
      'attachment; filename="vendors.csv"',
    );
    expect(response.text).toContain(
      'address,businessName,createdAt,escrowCount,completedCount,disputedCount',
    );
    expect(response.text).toContain('"\'=HYPERLINK(""https://example.test"")"');
    expect(response.text).toContain(VENDOR);
    expect(response.text).not.toContain(OTHER_VENDOR);
  });
});
