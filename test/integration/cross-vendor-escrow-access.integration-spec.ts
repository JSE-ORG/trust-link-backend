/**
 * Cross-vendor escrow access — integration test.
 *
 * Verifies that:
 * - Vendors cannot access escrows belonging to other vendors
 * - Non-owner requests return 403 Forbidden
 * - Admin users can bypass ownership checks
 */
import crypto from 'node:crypto';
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
import { ensureVendors } from '../prisma-helpers';
import { TracingService } from '../../src/tracing/tracing.service';
import { DisputeMessageService } from '../../src/dispute/dispute-message.service';

describe('Cross-vendor escrow access (issue #272)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  const VENDOR_A = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const VENDOR_B = 'GCCR1DHTVH6M4YJ3KJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5QJ5Q';
  const ADMIN_ADDRESS = 'GADMIN1234567890123456789012345678901234567890123456';

  beforeAll(async () => {
    const mockConfigService = {
      get: jest.fn((key: string) => {
        switch (key) {
          case 'STELLAR_NETWORK':
            return 'TESTNET';
          case 'ADMIN_ADDRESS':
            return ADMIN_ADDRESS;
          case 'SEP10_JWT_SECRET':
            return 'integration-test-secret-key-for-jwt-32chars';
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

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [EscrowController],
      providers: [
        TracingService,
        EscrowService,
        BuyerDisputeService,
        EscrowRepository,
        DisputeRepository,
        { provide: DisputeMessageService, useValue: {} },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationsService, useValue: mockNotificationsService },
        { provide: S3PresignService, useValue: mockS3PresignService },
        { provide: ContractService, useValue: mockContractService },
        { provide: CacheService, useValue: mockCacheService },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
  });

  afterAll(async () => {
    await prisma.reset();
    await app.close();
  });

  beforeEach(async () => {
    await prisma.reset();
    // Escrow.vendorAddress is a foreign key onto VendorProfile.address, so the
    // parent rows must exist before any escrow referencing them (#475).
    await ensureVendors(prisma, VENDOR_A, VENDOR_B);
  });

  describe('vendor ownership check', () => {
    it('returns 403 when vendor A tries to ship vendor B escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000001',
          itemName: 'Test Item',
          itemRef: 'ref-1',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_B,
          state: 'FUNDED',
        },
      });

      const jwtToken = createJwtToken(VENDOR_A);

      await request(app.getHttpServer())
        .patch(`/escrow/${escrow.id}/ship`)
        .set('Authorization', `Bearer ${jwtToken}`)
        .send({ trackingId: 'TRACK123' })
        .expect(403);
    });

    it('returns 403 when vendor A tries to cancel vendor B escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000002',
          itemName: 'Test Item',
          itemRef: 'ref-2',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_B,
          state: 'FUNDED',
        },
      });

      const jwtToken = createJwtToken(VENDOR_A);

      await request(app.getHttpServer())
        .patch(`/escrow/${escrow.id}/cancel`)
        .set('Authorization', `Bearer ${jwtToken}`)
        .expect(403);
    });

    it('returns 403 when vendor A tries to delete vendor B escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000003',
          itemName: 'Test Item',
          itemRef: 'ref-3',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_B,
          state: 'CREATED',
        },
      });

      const jwtToken = createJwtToken(VENDOR_A);

      await request(app.getHttpServer())
        .delete(`/escrow/${escrow.id}`)
        .set('Authorization', `Bearer ${jwtToken}`)
        .expect(403);
    });
  });

  describe('admin bypass', () => {
    it('allows admin to ship any escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000004',
          itemName: 'Test Item',
          itemRef: 'ref-4',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_A,
          state: 'FUNDED',
        },
      });

      const adminToken = createJwtToken(ADMIN_ADDRESS, 'admin');

      await request(app.getHttpServer())
        .patch(`/escrow/${escrow.id}/ship`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ trackingId: 'TRACK456' })
        .expect(200);
    });

    it('allows admin to cancel any escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000005',
          itemName: 'Test Item',
          itemRef: 'ref-5',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_A,
          state: 'FUNDED',
        },
      });

      const adminToken = createJwtToken(ADMIN_ADDRESS, 'admin');

      await request(app.getHttpServer())
        .patch(`/escrow/${escrow.id}/cancel`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });

    it('allows admin to delete any escrow', async () => {
      const escrow = await prisma.escrow.create({
        data: {
          id: '10000000-0000-4000-8000-000000000006',
          itemName: 'Test Item',
          itemRef: 'ref-6',
          amount: 100,
          currency: 'USDC',
          buyerAddress: 'buyer-address',
          vendorAddress: VENDOR_A,
          state: 'CREATED',
        },
      });

      const adminToken = createJwtToken(ADMIN_ADDRESS, 'admin');

      await request(app.getHttpServer())
        .delete(`/escrow/${escrow.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
    });
  });
});

function createJwtToken(address: string, role?: string): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
  ).toString('base64url');

  const payload: Record<string, unknown> = {
    sub: address,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  if (role) {
    payload.role = role;
  }

  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const secret = 'integration-test-secret-key-for-jwt-32chars';
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');

  return `${header}.${body}.${sig}`;
}
