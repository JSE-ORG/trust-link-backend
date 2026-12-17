/**
 * Integration tests for GET /escrow/:id/events on an unknown escrow (issue #1306).
 *
 * `getEventsInternal` checks that the escrow exists before reading its events,
 * so an unknown id is a 404 rather than `200 []`. These tests pin that through
 * the real route and database so a refactor cannot bring back the old answer.
 */
import crypto from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ensureVendors } from '../prisma-helpers';

const VENDOR = 'GA36PERSXWPBG7HYKNBVT5PFLTOFYO4Q3CWGJZTYH5GU5OLTKHW7SJHE';
const BUYER = 'GADRXQS5ZCXLBX6U67CY2WBJNDUXCWGHSQKR76AOJDQECYX36W5S6IYK';

describe('GET /escrow/:id/events for an unknown escrow (issue #1306)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.reset();
    await ensureVendors(prisma, VENDOR);
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 404 for a valid UUID that matches no escrow', async () => {
    const unknownId = crypto.randomUUID();

    const res = await request(app.getHttpServer())
      .get(`/escrow/${unknownId}/events`)
      .expect(404);

    expect(res.body.statusCode).toBe(404);
    expect(Array.isArray(res.body)).toBe(false);
  });

  it('still returns 200 with an empty list for a known escrow with no events', async () => {
    const escrow = await prisma.escrow.create({
      data: {
        itemName: 'Events test item',
        itemRef: 'events-001',
        amount: 10,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: VENDOR,
      },
    });

    const res = await request(app.getHttpServer())
      .get(`/escrow/${escrow.id}/events`)
      .expect(200);

    expect(res.body).toEqual([]);
  });
});
