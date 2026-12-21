/**
 * Route tests for GET /escrow/:id/receipt (#1405): authentication, the UUID
 * and format validation, JSON versus HTML output, and admin detection.
 */

import {
  ConflictException,
  ForbiddenException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AuditLogService } from '../audit-log/audit-log.service';
import { bearer } from '../../test/auth-helper';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { ConfigService } from '../config/config.service';
import { BuyerDisputeService } from './buyer-dispute.service';
import { EscrowController } from './escrow.controller';
import { EscrowService } from './escrow.service';
import { EscrowReceiptDto } from './dto/escrow-receipt.dto';

const VALID_UUID = '123e4567-e89b-12d3-a456-426614174000';
const BUYER_ADDRESS =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const ADMIN_ADDRESS =
  'GADMIN4QGRJJQ3BMZ2JPUNTG3RHBWFSBTZNIJW4BPPL5AIJQ7SFH7QWV';

const AUTH_BUYER = bearer(BUYER_ADDRESS);
const AUTH_ADMIN = bearer(ADMIN_ADDRESS, { role: 'admin' });

function makeReceipt(
  overrides: Partial<EscrowReceiptDto> = {},
): EscrowReceiptDto {
  return {
    escrowId: VALID_UUID,
    state: 'RELEASED',
    item: { name: 'Camera', reference: 'SKU-1' },
    amount: 100,
    currency: 'USDC',
    buyerAddress: BUYER_ADDRESS,
    vendorAddress: 'VENDOR',
    vendorBusinessName: 'Acme Electronics',
    timestamps: {
      createdAt: '2026-05-18T10:00:00.000Z',
      fundedAt: null,
      cancelledAt: null,
      shippedAt: null,
      deliveredAt: null,
      disputedAt: null,
      completedAt: null,
      releasedAt: '2026-05-24T10:00:00.000Z',
      refundedAt: null,
    },
    transactionHash: 'tx-123',
    issuedAt: '2026-06-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('GET /escrow/:id/receipt (#1405)', () => {
  let app: INestApplication;
  let escrowService: jest.Mocked<EscrowService>;

  beforeEach(async () => {
    escrowService = {
      getReceipt: jest.fn(),
    } as unknown as jest.Mocked<EscrowService>;

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EscrowController],
      providers: [
        JwtGuard,
        {
          provide: ConfigService,
          useValue: { get: jest.fn((key: string) => process.env[key]) },
        },
        { provide: EscrowService, useValue: escrowService },
        {
          provide: BuyerDisputeService,
          useValue: { openDispute: jest.fn(), getDispute: jest.fn() },
        },
        { provide: AuditLogService, useValue: { append: jest.fn() } },
      ],
    }).compile();

    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterEach(async () => {
    jest.clearAllMocks();
    await app.close();
  });

  it('returns 401 when the Authorization header is missing', async () => {
    await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt`)
      .expect(401);
    expect(escrowService.getReceipt).not.toHaveBeenCalled();
  });

  it('returns 400 when id is not a UUID', async () => {
    await request(app.getHttpServer())
      .get('/escrow/not-a-uuid/receipt')
      .set('Authorization', AUTH_BUYER)
      .expect(400);
  });

  it('returns 400 for an unknown format', async () => {
    await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt?format=pdf`)
      .set('Authorization', AUTH_BUYER)
      .expect(400);
    expect(escrowService.getReceipt).not.toHaveBeenCalled();
  });

  it('returns the receipt as JSON by default', async () => {
    escrowService.getReceipt.mockResolvedValue(makeReceipt());

    const res = await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt`)
      .set('Authorization', AUTH_BUYER)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toMatchObject({
      escrowId: VALID_UUID,
      vendorBusinessName: 'Acme Electronics',
      transactionHash: 'tx-123',
    });
    expect(escrowService.getReceipt).toHaveBeenCalledWith(
      VALID_UUID,
      BUYER_ADDRESS,
      false,
    );
  });

  it('returns a printable HTML page with format=html', async () => {
    escrowService.getReceipt.mockResolvedValue(
      makeReceipt({ vendorBusinessName: '<b>Acme</b>' }),
    );

    const res = await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt?format=html`)
      .set('Authorization', AUTH_BUYER)
      .expect(200);

    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.text.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(res.text).toContain('&lt;b&gt;Acme&lt;/b&gt;');
    expect(res.text).not.toContain('<b>Acme</b>');
  });

  it('passes the admin flag through so an admin can read any receipt', async () => {
    escrowService.getReceipt.mockResolvedValue(makeReceipt());

    await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt`)
      .set('Authorization', AUTH_ADMIN)
      .expect(200);

    expect(escrowService.getReceipt).toHaveBeenCalledWith(
      VALID_UUID,
      ADMIN_ADDRESS,
      true,
    );
  });

  it('returns 403 when the service refuses a non-party', async () => {
    escrowService.getReceipt.mockRejectedValue(
      new ForbiddenException(
        'Only the buyer, vendor, or admin can view this receipt',
      ),
    );
    await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt`)
      .set('Authorization', AUTH_BUYER)
      .expect(403);
  });

  it('returns 409 when no receipt exists yet', async () => {
    escrowService.getReceipt.mockRejectedValue(
      new ConflictException('No receipt yet: escrow is FUNDED.'),
    );
    await request(app.getHttpServer())
      .get(`/escrow/${VALID_UUID}/receipt`)
      .set('Authorization', AUTH_BUYER)
      .expect(409);
  });
});
