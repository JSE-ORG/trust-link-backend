import { createHmac } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

type TestServer = Parameters<typeof request>[0];

/**
 * #1376 — `POST /vendor/webhooks/deliveries/:id/redeliver`.
 *
 * Runs against the real AppModule and database. Only the outbound HTTP call
 * (`fetch`) is replaced, so the test can read the body and signature that
 * would have reached the vendor's endpoint.
 */

const VENDOR_1 = 'GB3LCRCZEETCBYV4PEIPV2PD2R3AJMC6S2OOBMV5MA6WCOKEMN3XA3K3';
const VENDOR_2 = 'GCZHXL5F4MTPVHLKQ62S7GQLI6IMTMYXJQWA762E3ROJ5HKMMN576V5F';
const DELIVERY_1 = '11111111-1111-4111-8111-111111111111';
const DELIVERY_2 = '22222222-2222-4222-8222-222222222222';
const MISSING = '99999999-9999-4999-8999-999999999999';
const HOOK_URL = 'https://hooks.vendor-1.test/trustlink';
const SECRET = 'vendor-1-signing-secret';
const STORED_AT = '2026-01-01T00:00:00.000Z';

const storedPayload = (vendorAddress: string) => ({
  type: 'shipped',
  createdAt: STORED_AT,
  data: { escrowId: 'escrow-1', itemName: 'Widget', vendorAddress },
});

describe('POST /vendor/webhooks/deliveries/:id/redeliver (#1376)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: TestServer;
  let fetchSpy: jest.SpyInstance;

  const redeliver = (id: string, address = VENDOR_1) =>
    request(server)
      .post(`/vendor/webhooks/deliveries/${id}/redeliver`)
      .set('Authorization', bearer(address));

  const okResponse = () => Promise.resolve(new Response(null, { status: 200 }));

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    server = app.getHttpServer() as TestServer;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR_1, VENDOR_2);
    await prisma.vendorTrackingSettings.create({
      data: {
        vendorAddress: VENDOR_1,
        webhookUrl: HOOK_URL,
        webhookSecret: SECRET,
      },
    });
    // FAILED with no next attempt, so the background retry worker never
    // picks these rows up while a test is running.
    await prisma.vendorWebhookDelivery.createMany({
      data: [
        {
          id: DELIVERY_1,
          vendorAddress: VENDOR_1,
          eventType: 'shipped',
          payload: storedPayload(VENDOR_1),
          status: 'FAILED',
          attemptCount: 5,
          lastStatusCode: 500,
          lastError: 'HTTP 500',
          nextAttemptAt: null,
        },
        {
          id: DELIVERY_2,
          vendorAddress: VENDOR_2,
          eventType: 'shipped',
          payload: storedPayload(VENDOR_2),
          status: 'FAILED',
          attemptCount: 5,
          lastStatusCode: 500,
          lastError: 'HTTP 500',
          nextAttemptAt: null,
        },
      ],
    });
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(okResponse);
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('resends the stored payload with a fresh timestamp and signature, and records the attempt on the same delivery', async () => {
    const before = Date.now();

    const res = await redeliver(DELIVERY_1).expect(200);

    expect(res.body).toMatchObject({
      id: DELIVERY_1,
      status: 'SUCCEEDED',
      attemptCount: 6,
      lastStatusCode: 200,
      lastError: null,
      nextAttemptAt: null,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(HOOK_URL);
    const body = init.body as string;
    const sent = JSON.parse(body) as ReturnType<typeof storedPayload>;
    expect(sent.type).toBe('shipped');
    expect(sent.data).toEqual(storedPayload(VENDOR_1).data);
    expect(sent.createdAt).not.toBe(STORED_AT);
    expect(new Date(sent.createdAt).getTime()).toBeGreaterThanOrEqual(
      before - 1000,
    );
    const headers = init.headers as Record<string, string>;
    expect(headers['x-trustlink-webhook-signature']).toBe(
      createHmac('sha256', SECRET).update(body).digest('hex'),
    );
    expect(headers['x-trustlink-webhook-event']).toBe('shipped');

    // Same row, no new delivery created.
    expect(await prisma.vendorWebhookDelivery.count()).toBe(2);
    const row = await prisma.vendorWebhookDelivery.findUniqueOrThrow({
      where: { id: DELIVERY_1 },
    });
    expect(row).toMatchObject({ status: 'SUCCEEDED', attemptCount: 6 });
  });

  it('records a failed redelivery on the same delivery', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(new Response(null, { status: 503 })),
    );

    const res = await redeliver(DELIVERY_1).expect(200);

    expect(res.body).toMatchObject({
      id: DELIVERY_1,
      status: 'FAILED',
      attemptCount: 6,
      lastStatusCode: 503,
      lastError: 'HTTP 503',
    });
  });

  it("returns 404 for another vendor's delivery and leaves it untouched", async () => {
    await redeliver(DELIVERY_2).expect(404);

    expect(fetchSpy).not.toHaveBeenCalled();
    const row = await prisma.vendorWebhookDelivery.findUniqueOrThrow({
      where: { id: DELIVERY_2 },
    });
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 5 });
  });

  it('returns 404 for an unknown delivery id', async () => {
    await redeliver(MISSING).expect(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns 400 for a malformed delivery id', async () => {
    await redeliver('not-a-uuid').expect(400);
  });

  it('returns 400 when the vendor has no webhook URL configured', async () => {
    await prisma.vendorTrackingSettings.update({
      where: { vendorAddress: VENDOR_1 },
      data: { webhookUrl: null },
    });

    await redeliver(DELIVERY_1).expect(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    await request(server)
      .post(`/vendor/webhooks/deliveries/${DELIVERY_1}/redeliver`)
      .expect(401);
  });

  it('is throttled to 10 requests per minute', async () => {
    // A fresh app, so the requests above do not count against the budget.
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const throttled = moduleFixture.createNestApplication();
    throttled.useGlobalPipes(...createGlobalPipes());
    await throttled.init();
    try {
      const freshServer = throttled.getHttpServer() as TestServer;
      const statuses: number[] = [];
      for (let i = 0; i < 11; i++) {
        const res = await request(freshServer)
          .post(`/vendor/webhooks/deliveries/${DELIVERY_1}/redeliver`)
          .set('Authorization', bearer(VENDOR_1));
        statuses.push(res.status);
      }
      expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
      expect(statuses[10]).toBe(429);
    } finally {
      await throttled.close();
    }
  });
});
