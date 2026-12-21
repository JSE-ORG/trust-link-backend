import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AuditLogService } from '../audit-log/audit-log.service';
import { bearer } from '../../test/auth-helper';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { ConfigService } from '../config/config.service';
import { BuyerDisputeService } from './buyer-dispute.service';
import { EscrowController } from './escrow.controller';
import { EscrowService } from './escrow.service';

const ESCROW_ID = '123e4567-e89b-12d3-a456-426614174000';
const VENDOR_ADDRESS =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

describe('PATCH /escrow/:id/tracking (#1401)', () => {
  let app: INestApplication;
  let escrowService: jest.Mocked<EscrowService>;

  beforeEach(async () => {
    escrowService = {
      correctTrackingNumber: jest.fn(),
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

  it('validates input and passes the vendor identity to the service', async () => {
    escrowService.correctTrackingNumber.mockResolvedValue({
      id: ESCROW_ID,
      trackingId: 'NEW-123',
    } as never);

    await request(app.getHttpServer())
      .patch(`/escrow/${ESCROW_ID}/tracking`)
      .set('Authorization', bearer(VENDOR_ADDRESS))
      .send({ trackingId: 'NEW-123', carrier: 'GIGL' })
      .expect(200);

    expect(escrowService.correctTrackingNumber).toHaveBeenCalledWith(
      ESCROW_ID,
      VENDOR_ADDRESS,
      'NEW-123',
      false,
      'GIGL',
    );
  });

  it('requires authentication', async () => {
    await request(app.getHttpServer())
      .patch(`/escrow/${ESCROW_ID}/tracking`)
      .send({ trackingId: 'NEW-123' })
      .expect(401);
    expect(escrowService.correctTrackingNumber).not.toHaveBeenCalled();
  });

  it('uses the shipment DTO validation rules', async () => {
    await request(app.getHttpServer())
      .patch(`/escrow/${ESCROW_ID}/tracking`)
      .set('Authorization', bearer(VENDOR_ADDRESS))
      .send({ trackingId: 'not valid!' })
      .expect(400);
    expect(escrowService.correctTrackingNumber).not.toHaveBeenCalled();
  });
});
