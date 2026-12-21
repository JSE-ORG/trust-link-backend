import { ConflictException, ForbiddenException } from '@nestjs/common';
import { createTracingMock } from '../../test/unit/tracing-mock';
import { ContractService } from '../stellar/contract.service';
import { NotificationsService } from '../notifications/notifications.service';
import { S3PresignService } from '../common/services/s3-presign.service';
import { EscrowRecord } from '../prisma/prisma.service';
import { EscrowRepository } from './escrow.repository';
import { EscrowService } from './escrow.service';

function makeEscrow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: 'escrow-1',
    contractEscrowId: null,
    itemName: 'Widget',
    itemRef: 'REF-1',
    amount: 10,
    currency: 'USDC',
    buyerAddress: 'BUYER',
    vendorAddress: 'VENDOR',
    state: 'SHIPPED',
    trackingId: 'OLD-123',
    carrier: 'GIGL',
    shippedAt: new Date('2026-01-01T00:00:00.000Z'),
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('EscrowService.correctTrackingNumber', () => {
  const cache = {
    get: jest.fn(),
    set: jest.fn(),
    del: jest.fn().mockResolvedValue(undefined),
  };

  function makeService(
    repo: Partial<jest.Mocked<EscrowRepository>>,
    notifications: Partial<jest.Mocked<NotificationsService>> = {},
  ): EscrowService {
    return new EscrowService(
      createTracingMock().service,
      repo as jest.Mocked<EscrowRepository>,
      {
        notifyTrackingCorrection: jest.fn().mockResolvedValue(undefined),
        ...notifications,
      } as jest.Mocked<NotificationsService>,
      {} as S3PresignService,
      {} as ContractService,
      { detectCarrier: jest.fn().mockReturnValue(null) } as never,
      cache as never,
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('updates the shipment, clears tracking caches, and notifies the buyer', async () => {
    const current = makeEscrow();
    const corrected = makeEscrow({ trackingId: 'NEW-123' });
    const repo = {
      findById: jest.fn().mockResolvedValue(current),
      correctTrackingNumber: jest.fn().mockResolvedValue(corrected),
    };
    const notifyTrackingCorrection = jest.fn().mockResolvedValue(undefined);
    const service = makeService(repo, { notifyTrackingCorrection });

    await expect(
      service.correctTrackingNumber('escrow-1', 'VENDOR', ' NEW-123 '),
    ).resolves.toEqual(corrected);

    expect(repo.correctTrackingNumber).toHaveBeenCalledWith(
      'escrow-1',
      'NEW-123',
      'GIGL',
      { type: 'VENDOR', address: 'VENDOR' },
    );
    expect(cache.del).toHaveBeenCalledWith('tracking:OLD-123');
    expect(cache.del).toHaveBeenCalledWith('tracking:NEW-123');
    expect(notifyTrackingCorrection).toHaveBeenCalledWith(corrected);
  });

  it('allows an admin to correct tracking for a shipped escrow', async () => {
    const repo = {
      findById: jest.fn().mockResolvedValue(makeEscrow()),
      correctTrackingNumber: jest.fn().mockResolvedValue(makeEscrow()),
    };
    const service = makeService(repo);

    await service.correctTrackingNumber('escrow-1', 'ADMIN', 'NEW-123', true);

    expect(repo.correctTrackingNumber).toHaveBeenCalledWith(
      'escrow-1',
      'NEW-123',
      'GIGL',
      { type: 'ADMIN', address: 'ADMIN' },
    );
  });

  it('rejects callers other than the vendor or admin', async () => {
    const repo = {
      findById: jest.fn().mockResolvedValue(makeEscrow()),
      correctTrackingNumber: jest.fn(),
    };
    const service = makeService(repo);

    await expect(
      service.correctTrackingNumber('escrow-1', 'STRANGER', 'NEW-123'),
    ).rejects.toThrow(ForbiddenException);
    expect(repo.correctTrackingNumber).not.toHaveBeenCalled();
  });

  it('rejects corrections unless the escrow is shipped', async () => {
    const repo = {
      findById: jest.fn().mockResolvedValue(makeEscrow({ state: 'DELIVERED' })),
      correctTrackingNumber: jest.fn(),
    };
    const service = makeService(repo);

    await expect(
      service.correctTrackingNumber('escrow-1', 'VENDOR', 'NEW-123'),
    ).rejects.toThrow(ConflictException);
    expect(repo.correctTrackingNumber).not.toHaveBeenCalled();
  });

  it('does not consume a correction when the tracking details are unchanged', async () => {
    const current = makeEscrow();
    const repo = {
      findById: jest.fn().mockResolvedValue(current),
      correctTrackingNumber: jest.fn(),
    };
    const notifyTrackingCorrection = jest.fn();
    const service = makeService(repo, { notifyTrackingCorrection });

    await expect(
      service.correctTrackingNumber('escrow-1', 'VENDOR', 'OLD-123'),
    ).resolves.toEqual(current);

    expect(repo.correctTrackingNumber).not.toHaveBeenCalled();
    expect(notifyTrackingCorrection).not.toHaveBeenCalled();
  });

  it('propagates the repository correction limit conflict without notifying', async () => {
    const repo = {
      findById: jest.fn().mockResolvedValue(makeEscrow()),
      correctTrackingNumber: jest
        .fn()
        .mockRejectedValue(new ConflictException('Correction limit reached')),
    };
    const notifyTrackingCorrection = jest.fn();
    const service = makeService(repo, { notifyTrackingCorrection });

    await expect(
      service.correctTrackingNumber('escrow-1', 'VENDOR', 'NEW-123'),
    ).rejects.toThrow(ConflictException);
    expect(notifyTrackingCorrection).not.toHaveBeenCalled();
  });
});
