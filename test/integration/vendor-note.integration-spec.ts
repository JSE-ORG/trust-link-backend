import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

type TestServer = Parameters<typeof request>[0];

const ESCROW_ID = '123e4567-e89b-12d3-a456-426614174000';
const VENDOR =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const BUYER =
  'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

describe('vendor-private escrow notes (issue #1403)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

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
    await ensureVendors(prisma, VENDOR);
    await prisma.escrow.create({
      data: {
        id: ESCROW_ID,
        itemName: 'Camera',
        itemRef: 'CAM-1',
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: VENDOR,
        state: 'FUNDED',
        vendorNote: 'Gift wrap requested',
      },
    });
  });

  afterAll(async () => {
    await app?.close();
  });

  function server(): TestServer {
    return app.getHttpServer() as TestServer;
  }

  it('lets the owning vendor set and clear a sanitized note', async () => {
    await request(server())
      .patch(`/escrow/${ESCROW_ID}/note`)
      .set('Authorization', bearer(VENDOR))
      .send({})
      .expect(400);

    await request(server())
      .patch(`/escrow/${ESCROW_ID}/note`)
      .set('Authorization', bearer(VENDOR))
      .send({ vendorNote: 'x'.repeat(1001) })
      .expect(400);

    const set = await request(server())
      .patch(`/escrow/${ESCROW_ID}/note`)
      .set('Authorization', bearer(VENDOR))
      .send({ vendorNote: '  <b>Gift wrap</b> requested  ' })
      .expect(200);
    expect(set.body).toEqual({
      id: ESCROW_ID,
      vendorNote: 'Gift wrap requested',
    });

    const clear = await request(server())
      .patch(`/escrow/${ESCROW_ID}/note`)
      .set('Authorization', bearer(VENDOR))
      .send({ vendorNote: null })
      .expect(200);
    expect(clear.body).toEqual({ id: ESCROW_ID, vendorNote: null });
  });

  it('returns the note only to vendors and forbids buyer updates', async () => {
    const vendorRead = await request(server())
      .get('/vendor/escrows')
      .set('Authorization', bearer(VENDOR))
      .expect(200);
    expect(vendorRead.body.data[0]?.vendorNote).toBe('Gift wrap requested');

    const vendorExport = await request(server())
      .get('/vendor/escrows/export')
      .set('Authorization', bearer(VENDOR))
      .expect(200);
    expect(vendorExport.text.split('\r\n')[0]).toContain('vendorNote');
    expect(vendorExport.text).toContain('Gift wrap requested');

    const buyerRead = await request(server())
      .get('/buyer/escrows')
      .set('Authorization', bearer(BUYER))
      .expect(200);
    expect(buyerRead.body.data[0]).not.toHaveProperty('vendorNote');

    const buyerExport = await request(server())
      .get('/buyer/escrows/export')
      .set('Authorization', bearer(BUYER))
      .expect(200);
    expect(buyerExport.text).not.toContain('vendorNote');
    expect(buyerExport.text).not.toContain('Gift wrap requested');

    const publicRead = await request(server())
      .get(`/escrow/${ESCROW_ID}`)
      .expect(200);
    expect(publicRead.body).not.toHaveProperty('vendorNote');

    await request(server())
      .patch(`/escrow/${ESCROW_ID}/note`)
      .set('Authorization', bearer(BUYER))
      .send({ vendorNote: 'Buyer supplied note' })
      .expect(403);

    const saved = await prisma.escrow.findUnique({
      where: { id: ESCROW_ID },
      select: { vendorNote: true },
    });
    expect(saved?.vendorNote).toBe('Gift wrap requested');
  });
});
