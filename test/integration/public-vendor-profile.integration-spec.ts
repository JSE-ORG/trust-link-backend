import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ensureVendors } from '../prisma-helpers';

describe('GET /vendors/:address public profile integration (#1324, #1350)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const vendor =
    'GB3LCRCZEETCBYV4PEIPV2PD2R3AJMC6S2OOBMV5MA6WCOKEMN3XA3K3';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, vendor);
    await prisma.vendorProfile.update({
      where: { address: vendor },
      data: { businessName: 'Cached Vendor', description: 'Public profile' },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns only the public projection and serves repeated reads successfully', async () => {
    const first = await request(app.getHttpServer())
      .get(`/vendors/${vendor}`)
      .expect(200);
    const second = await request(app.getHttpServer())
      .get(`/vendors/${vendor}`)
      .expect(200);

    expect(first.body).toEqual(second.body);
    expect(first.body).toEqual(
      expect.objectContaining({
        businessName: 'Cached Vendor',
        description: 'Public profile',
        completedEscrows: 0,
        disputeRate: 0,
      }),
    );
    expect(first.body).not.toHaveProperty('email');
    expect(first.body).not.toHaveProperty('phone');
  });
});
