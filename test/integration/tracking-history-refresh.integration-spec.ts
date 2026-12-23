import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { LogisticsProviderRegistry } from '../../src/logistics/logistics-provider.registry';
import { TrackingDetails } from '../../src/logistics/logistics.service';
import { ContractService } from '../../src/stellar/contract.service';
import { CacheService } from '../../src/cache/cache.service';
import { TRACKING_REFRESH_AUDIT_ACTION } from '../../src/admin/escrows/admin-escrow-tracking.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

type TestServer = Parameters<typeof request>[0];

/**
 * #1377 `GET /escrow/:id/tracking/history` and #1379
 * `POST /admin/escrows/:id/tracking/refresh`, against the real AppModule and
 * database. Only the carrier lookup and the on-chain call are stubbed.
 */

const VENDOR = 'GB3LCRCZEETCBYV4PEIPV2PD2R3AJMC6S2OOBMV5MA6WCOKEMN3XA3K3';
const BUYER = 'GDAMQCBXJI72A6R4QOTF6BJTXVLE5P7G2RT7ADADDB4UKMILJ3YF77F2';
const SHIPPED = '11111111-1111-4111-8111-111111111111';
const FUNDED = '22222222-2222-4222-8222-222222222222';
const NO_TRACKING = '33333333-3333-4333-8333-333333333333';
const MISSING = '99999999-9999-4999-8999-999999999999';

const delivered: TrackingDetails = {
  status: 'DELIVERED',
  carrier: 'GIGL',
  events: [
    {
      status: 'PICKED_UP',
      location: 'Lagos',
      description: 'Picked up',
      timestamp: new Date('2026-05-01T08:00:00Z'),
    },
    {
      status: 'IN_TRANSIT',
      description: 'Departed hub',
      timestamp: new Date('2026-05-02T08:00:00Z'),
    },
    {
      status: 'DELIVERED',
      location: 'Abuja',
      description: 'Delivered',
      timestamp: new Date('2026-05-03T08:00:00Z'),
    },
  ],
};

describe('Tracking history and admin tracking refresh (#1377, #1379)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let server: TestServer;
  let adminAuth: string;
  let adminAddress: string;
  const getStatus = jest.fn<
    Promise<TrackingDetails>,
    [string | null, string]
  >();
  const recordDelivery = jest.fn<Promise<string>, [bigint, string]>();

  const buildApp = async (): Promise<INestApplication> => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(LogisticsProviderRegistry)
      .useValue({ getStatus, getTrackingDetails: getStatus })
      .overrideProvider(ContractService)
      .useValue({ recordDelivery })
      // The escrow read cache would outlive `prisma.reset()` between tests
      // and serve the previous test's escrow state.
      .overrideProvider(CacheService)
      .useValue({
        get: () => Promise.resolve(null),
        set: () => Promise.resolve(),
        del: () => Promise.resolve(),
        ping: () => Promise.resolve('disabled'),
      })
      .compile();
    const instance = moduleFixture.createNestApplication();
    instance.useGlobalPipes(...createGlobalPipes());
    await instance.init();
    return instance;
  };

  const refresh = (id: string, target: TestServer = server) =>
    request(target)
      .post(`/admin/escrows/${id}/tracking/refresh`)
      .set('Authorization', adminAuth);

  beforeAll(async () => {
    app = await buildApp();
    prisma = app.get(PrismaService);
    server = app.getHttpServer() as TestServer;
    adminAddress = app.get(ConfigService).get<string>('ADMIN_ADDRESS');
    adminAuth = bearer(adminAddress, { role: 'admin' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    getStatus.mockReset().mockResolvedValue(delivered);
    recordDelivery.mockReset().mockResolvedValue('tx-hash');
    await prisma.reset();
    await ensureVendors(prisma, VENDOR);
    const base = {
      itemName: 'Widget',
      amount: 100,
      currency: 'USDC',
      buyerAddress: BUYER,
      vendorAddress: VENDOR,
    };
    await prisma.escrow.create({
      data: {
        ...base,
        id: SHIPPED,
        itemRef: 'R1',
        state: 'SHIPPED',
        trackingId: 'TRACK-1',
        contractEscrowId: 7n,
        shippedAt: new Date('2026-05-01T00:00:00Z'),
      },
    });
    await prisma.escrow.create({
      data: { ...base, id: FUNDED, itemRef: 'R2', state: 'FUNDED' },
    });
    await prisma.escrow.create({
      data: {
        ...base,
        id: NO_TRACKING,
        itemRef: 'R3',
        state: 'SHIPPED',
        contractEscrowId: 8n,
      },
    });
  });

  describe('POST /admin/escrows/:id/tracking/refresh', () => {
    it('records a DELIVERED status, stores the checkpoints and returns the carrier status', async () => {
      const res = await refresh(SHIPPED).expect(200);

      expect(res.body).toMatchObject({
        escrowId: SHIPPED,
        carrierStatus: 'DELIVERED',
        carrier: 'GIGL',
        previousState: 'SHIPPED',
        state: 'DELIVERED',
      });
      expect(recordDelivery).toHaveBeenCalledWith(7n, adminAddress);
      const escrow = await prisma.escrow.findUniqueOrThrow({
        where: { id: SHIPPED },
      });
      expect(escrow.state).toBe('DELIVERED');
      expect(escrow.deliveredAt).toBeInstanceOf(Date);
      expect(await prisma.trackingEvent.count()).toBe(3);
    });

    it('writes an audit log entry for the refresh', async () => {
      await refresh(SHIPPED).expect(200);

      const entries = await prisma.auditLog.findMany({
        where: { action: TRACKING_REFRESH_AUDIT_ACTION },
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        adminAddress,
        entityType: 'escrow',
        entityId: SHIPPED,
        details: {
          carrierStatus: 'DELIVERED',
          previousState: 'SHIPPED',
          state: 'DELIVERED',
        },
      });
    });

    it.each([
      ['not SHIPPED', FUNDED],
      ['without a tracking id', NO_TRACKING],
    ])('returns 409 for an escrow %s and calls no carrier', async (_l, id) => {
      await refresh(id).expect(409);

      expect(getStatus).not.toHaveBeenCalled();
      expect(
        await prisma.auditLog.count({
          where: { action: TRACKING_REFRESH_AUDIT_ACTION },
        }),
      ).toBe(0);
    });

    it('returns 404 for an unknown escrow', async () => {
      await refresh(MISSING).expect(404);
    });

    it('returns 502 when the carrier lookup fails', async () => {
      getStatus.mockRejectedValue(new Error('carrier timeout'));

      await refresh(SHIPPED).expect(502);
      const escrow = await prisma.escrow.findUniqueOrThrow({
        where: { id: SHIPPED },
      });
      expect(escrow.state).toBe('SHIPPED');
    });

    it('rejects a non-admin caller', async () => {
      await request(server)
        .post(`/admin/escrows/${SHIPPED}/tracking/refresh`)
        .set('Authorization', bearer(VENDOR))
        .expect(403);
    });

    it('is throttled to 10 requests per minute', async () => {
      // A fresh app, so the requests above do not count against the budget.
      const throttled = await buildApp();
      try {
        const target = throttled.getHttpServer() as TestServer;
        const statuses: number[] = [];
        for (let i = 0; i < 11; i++) {
          statuses.push((await refresh(FUNDED, target)).status);
        }
        expect(statuses.slice(0, 10)).toEqual(Array(10).fill(409));
        expect(statuses[10]).toBe(429);
      } finally {
        await throttled.close();
      }
    });
  });

  describe('GET /escrow/:id/tracking/history', () => {
    it('returns the stored checkpoints oldest first, without asking the carrier', async () => {
      // Store the history through a refresh, then answer from the database.
      getStatus.mockResolvedValue({ ...delivered, status: 'IN_TRANSIT' });
      await refresh(SHIPPED).expect(200);
      await refresh(SHIPPED).expect(200); // same history again: deduped
      getStatus.mockClear();

      const res = await request(server)
        .get(`/escrow/${SHIPPED}/tracking/history`)
        .expect(200);

      expect(getStatus).not.toHaveBeenCalled();
      expect(res.body).toEqual({
        escrowId: SHIPPED,
        trackingId: 'TRACK-1',
        carrier: null,
        events: [
          {
            status: 'PICKED_UP',
            location: 'Lagos',
            description: 'Picked up',
            occurredAt: '2026-05-01T08:00:00.000Z',
          },
          {
            status: 'IN_TRANSIT',
            location: null,
            description: 'Departed hub',
            occurredAt: '2026-05-02T08:00:00.000Z',
          },
          {
            status: 'DELIVERED',
            location: 'Abuja',
            description: 'Delivered',
            occurredAt: '2026-05-03T08:00:00.000Z',
          },
        ],
      });
    });

    it('returns an empty list for a shipped escrow with no stored checkpoints yet', async () => {
      const res = await request(server)
        .get(`/escrow/${SHIPPED}/tracking/history`)
        .expect(200);

      expect(res.body.events).toEqual([]);
    });

    it('returns 404 like GET /escrow/:id/tracking when there is no tracking id', async () => {
      await request(server)
        .get(`/escrow/${FUNDED}/tracking/history`)
        .expect(404);
      await request(server)
        .get(`/escrow/${MISSING}/tracking/history`)
        .expect(404);
    });
  });
});
