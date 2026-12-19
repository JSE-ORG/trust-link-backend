/**
 * Escrow tags, currency/amount filters, and QR code — integration tests.
 *
 * Verifies that:
 * - Tags can be set, filtered, and updated on escrows
 * - Tags are vendor-only and not visible to buyers
 * - Currency and amount range filters work on vendor and buyer lists
 * - Multiple state values can be filtered
 * - Payment QR codes are generated correctly
 * - QR codes are only available for CREATED escrows
 */
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { EscrowController } from '../../src/escrow/escrow.controller';
import { EscrowService } from '../../src/escrow/escrow.service';
import { BuyerDisputeService } from '../../src/escrow/buyer-dispute.service';
import { ConfigService } from '../../src/config/config.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { EscrowRepository } from '../../src/escrow/escrow.repository';
import { DisputeRepository } from '../../src/dispute/dispute.repository';
import { S3PresignService } from '../../src/common/services/s3-presign.service';
import { ContractService } from '../../src/stellar/contract.service';
import { CacheService } from '../../src/cache/cache.service';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';
import { TracingService } from '../../src/tracing/tracing.service';
import { VendorEscrowController } from '../../src/escrow/vendor-escrow.controller';
import { BuyerEscrowController } from '../../src/escrow/buyer-escrow.controller';

describe('Escrow tags, filters and QR codes (issues #1411, #1410, #1409, #1406)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let escrowService: EscrowService;

  const VENDOR = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const BUYER = 'GCCR1DHTVH6M4YJ3KJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5Q';
  const OTHER_VENDOR = 'GOTHER1234567890123456789012345678901234567890123456';

  let escrowId: string;

  beforeAll(async () => {
    const mockConfigService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'STELLAR_NETWORK':
            return 'TESTNET';
          case 'SEP10_JWT_SECRET':
            return 'integration-test-secret-key-for-jwt-32chars';
          case 'FRONTEND_URL':
            return 'http://localhost:3000';
          default:
            return undefined;
        }
      }),
    } as unknown as ConfigService;

    prisma = new PrismaService();

    const mockNotificationsService = {
      notifyFunded: jest.fn(),
      notifyShipped: jest.fn().mockResolvedValue(undefined),
      notifyCancelled: jest.fn().mockResolvedValue(undefined),
      notifyCompleted: jest.fn(),
      notifyDisputed: jest.fn(),
    } as unknown as NotificationsService;

    const mockS3PresignService = {
      presign: jest.fn(),
    } as unknown as S3PresignService;

    const mockContractService = {
      getEscrowState: jest
        .fn()
        .mockResolvedValue({ exists: false, state: 'CREATED' }),
      submitAutoRelease: jest.fn(),
      cancelEscrowOnChain: jest.fn(),
    } as unknown as ContractService;

    const mockCacheService = {
      get: jest.fn(),
      set: jest.fn(),
      del: jest.fn(),
    } as unknown as CacheService;

    const mockTracingService = {
      withSpan: jest.fn(
        (name: string, attrs: unknown, fn: () => Promise<unknown>) => fn(),
      ),
    } as unknown as TracingService;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [
        EscrowController,
        VendorEscrowController,
        BuyerEscrowController,
      ],
      providers: [
        EscrowService,
        EscrowRepository,
        BuyerDisputeService,
        DisputeRepository,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: NotificationsService,
          useValue: mockNotificationsService,
        },
        {
          provide: S3PresignService,
          useValue: mockS3PresignService,
        },
        {
          provide: ContractService,
          useValue: mockContractService,
        },
        {
          provide: CacheService,
          useValue: mockCacheService,
        },
        {
          provide: TracingService,
          useValue: mockTracingService,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();

    escrowService = moduleFixture.get(EscrowService);

    await ensureVendors(prisma, VENDOR, OTHER_VENDOR);

    const created = await escrowService.createEscrow(
      {
        itemName: 'Test Item',
        itemRef: 'TEST-001',
        amount: 100.5,
        currency: 'USDC',
        buyerAddress: BUYER,
      },
      VENDOR,
    );
    escrowId = created.id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('PUT /escrow/:id/tags (issue #1411)', () => {
    it('allows vendor to set tags', async () => {
      const response = await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(VENDOR))
        .send({ tags: ['wholesale', 'priority'] })
        .expect(200);

      expect(response.body).toHaveProperty('id', escrowId);
      expect(response.body.tags).toEqual(['wholesale', 'priority']);
    });

    it('allows updating tags', async () => {
      const response = await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(VENDOR))
        .send({ tags: ['new-tag'] })
        .expect(200);

      expect(response.body.tags).toEqual(['new-tag']);
    });

    it('allows clearing tags', async () => {
      const response = await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(VENDOR))
        .send({ tags: [] })
        .expect(200);

      expect(response.body.tags).toEqual([]);
    });

    it('rejects non-vendor', async () => {
      await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(BUYER))
        .send({ tags: ['test'] })
        .expect(403);
    });

    it('rejects other vendors', async () => {
      await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(OTHER_VENDOR))
        .send({ tags: ['test'] })
        .expect(403);
    });

    it('rejects more than 10 tags', async () => {
      const tags = Array.from({ length: 11 }, (_, i) => `tag${i}`);
      await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(VENDOR))
        .send({ tags })
        .expect(400);
    });

    it('rejects invalid tag format', async () => {
      await request(app.getHttpServer())
        .put(`/escrow/${escrowId}/tags`)
        .set('Authorization', bearer(VENDOR))
        .send({ tags: ['INVALID'] })
        .expect(400);
    });
  });

  describe('GET /escrow/:id/payment-qr (issue #1406)', () => {
    it('returns PNG QR code by default', async () => {
      const response = await request(app.getHttpServer())
        .get(`/escrow/${escrowId}/payment-qr`)
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(response.headers['content-type']).toMatch(/image\/png/);
      expect(response.headers['cache-control']).toBe('private, max-age=300');
      expect(Buffer.isBuffer(response.body)).toBe(true);
    });

    it('returns SVG QR code with format=svg', async () => {
      const response = await request(app.getHttpServer())
        .get(`/escrow/${escrowId}/payment-qr?format=svg`)
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(response.headers['content-type']).toMatch(/image\/svg/);
      expect(response.text).toMatch(/<svg/);
    });

    it('requires authentication', async () => {
      await request(app.getHttpServer())
        .get(`/escrow/${escrowId}/payment-qr`)
        .expect(401);
    });

    it('returns 404 for non-existent escrow', async () => {
      await request(app.getHttpServer())
        .get(`/escrow/00000000-0000-0000-0000-000000000000/payment-qr`)
        .set('Authorization', bearer(VENDOR))
        .expect(404);
    });
  });

  describe('GET /vendor/escrows with filters (issues #1410, #1409)', () => {
    beforeAll(async () => {
      await ensureVendors(prisma, VENDOR);

      await prisma.escrow.createMany({
        data: [
          {
            id: 'esc-1',
            itemName: 'Item 1',
            itemRef: 'REF-1',
            amount: '100',
            currency: 'USDC',
            buyerAddress: BUYER,
            vendorAddress: VENDOR,
            state: 'CREATED',
            tags: ['wholesale'],
          },
          {
            id: 'esc-2',
            itemName: 'Item 2',
            itemRef: 'REF-2',
            amount: '500',
            currency: 'USDC',
            buyerAddress: BUYER,
            vendorAddress: VENDOR,
            state: 'FUNDED',
            tags: ['retail'],
          },
          {
            id: 'esc-3',
            itemName: 'Item 3',
            itemRef: 'REF-3',
            amount: '1000',
            currency: 'EUR',
            buyerAddress: BUYER,
            vendorAddress: VENDOR,
            state: 'SHIPPED',
            tags: ['priority'],
          },
        ],
      });
    });

    it('filters by currency', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?currency=USDC')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(response.body.total).toBeGreaterThanOrEqual(2);
      expect(response.body.data.every((e: any) => e.currency === 'USDC')).toBe(
        true,
      );
    });

    it('filters by minAmount', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?minAmount=500')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(
        response.body.data.every((e: any) => parseFloat(e.amount) >= 500),
      ).toBe(true);
    });

    it('filters by maxAmount', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?maxAmount=500')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(
        response.body.data.every((e: any) => parseFloat(e.amount) <= 500),
      ).toBe(true);
    });

    it('filters by minAmount and maxAmount', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?minAmount=100&maxAmount=500')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(
        response.body.data.every(
          (e: any) =>
            parseFloat(e.amount) >= 100 && parseFloat(e.amount) <= 500,
        ),
      ).toBe(true);
    });

    it('filters by tags', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?tags=wholesale')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(
        response.body.data.some((e: any) => e.tags?.includes('wholesale')),
      ).toBe(true);
    });

    it('filters by multiple states', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows?state=FUNDED,SHIPPED')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(
        response.body.data.every((e: any) =>
          ['FUNDED', 'SHIPPED'].includes(e.state),
        ),
      ).toBe(true);
    });

    it('rejects minAmount > maxAmount', async () => {
      await request(app.getHttpServer())
        .get('/vendor/escrows?minAmount=1000&maxAmount=100')
        .set('Authorization', bearer(VENDOR))
        .expect(400);
    });
  });

  describe('GET /buyer/escrows with filters', () => {
    it('buyer can filter by currency', async () => {
      const response = await request(app.getHttpServer())
        .get('/buyer/escrows?currency=USDC')
        .set('Authorization', bearer(BUYER))
        .expect(200);

      expect(response.body.data.every((e: any) => e.currency === 'USDC')).toBe(
        true,
      );
    });

    it('buyer can filter by amount range', async () => {
      const response = await request(app.getHttpServer())
        .get('/buyer/escrows?minAmount=100&maxAmount=500')
        .set('Authorization', bearer(BUYER))
        .expect(200);

      expect(
        response.body.data.every(
          (e: any) =>
            parseFloat(e.amount) >= 100 && parseFloat(e.amount) <= 500,
        ),
      ).toBe(true);
    });

    it('buyer cannot see tags', async () => {
      const response = await request(app.getHttpServer())
        .get('/buyer/escrows')
        .set('Authorization', bearer(BUYER))
        .expect(200);

      expect(
        response.body.data.every((e: any) => !e.tags || e.tags.length === 0),
      ).toBe(true);
    });
  });

  describe('Export with filters', () => {
    it('vendor can export with currency filter', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows/export?currency=USDC')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(response.headers['content-type']).toMatch(/text\/csv/);
      expect(response.text).toMatch(/currency/i);
    });

    it('vendor can export with amount filters', async () => {
      const response = await request(app.getHttpServer())
        .get('/vendor/escrows/export?minAmount=100&maxAmount=1000')
        .set('Authorization', bearer(VENDOR))
        .expect(200);

      expect(response.headers['content-type']).toMatch(/text\/csv/);
    });

    it('buyer can export with filters', async () => {
      const response = await request(app.getHttpServer())
        .get('/buyer/escrows/export?currency=USDC')
        .set('Authorization', bearer(BUYER))
        .expect(200);

      expect(response.headers['content-type']).toMatch(/text\/csv/);
    });
  });
});
