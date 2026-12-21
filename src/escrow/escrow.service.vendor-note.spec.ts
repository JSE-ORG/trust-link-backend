import { ForbiddenException } from '@nestjs/common';
import { createTracingMock } from '../../test/unit/tracing-mock';
import type { EscrowRecord } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { S3PresignService } from '../common/services/s3-presign.service';
import { ContractService } from '../stellar/contract.service';
import { EscrowRepository } from './escrow.repository';
import { EscrowService } from './escrow.service';

const escrow = {
  id: 'escrow-id',
  vendorAddress: 'VENDOR',
  buyerAddress: 'BUYER',
  itemName: 'Item',
  itemRef: 'REF',
  amount: 10,
  currency: 'USDC',
  state: 'FUNDED',
  trackingId: null,
  carrier: null,
  deliveredAt: null,
  deliveryRecordedAt: null,
  autoReleaseSubmittedAt: null,
  autoReleaseTxHash: null,
  disputeId: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  vendorNote: null,
} as EscrowRecord;

describe('EscrowService vendor-private note', () => {
  const updateVendorNote = jest.fn();
  const findById = jest.fn().mockResolvedValue(escrow);
  const repository = {
    findById,
    updateVendorNote,
  } as unknown as EscrowRepository;
  const service = new EscrowService(
    createTracingMock().service,
    repository,
    {} as NotificationsService,
    {} as S3PresignService,
    {} as ContractService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    findById.mockResolvedValue(escrow);
  });

  it("sanitizes and stores the owning vendor's note", async () => {
    updateVendorNote.mockResolvedValue({
      ...escrow,
      vendorNote: 'Gift wrap',
    });

    await expect(
      service.updateVendorNote('escrow-id', 'VENDOR', ' <b>Gift wrap</b> '),
    ).resolves.toMatchObject({ vendorNote: 'Gift wrap' });
    expect(updateVendorNote).toHaveBeenCalledWith('escrow-id', 'Gift wrap');
  });

  it('clears blank or null notes', async () => {
    updateVendorNote.mockResolvedValue({ ...escrow, vendorNote: null });

    await service.updateVendorNote('escrow-id', 'VENDOR', '   ');
    await service.updateVendorNote('escrow-id', 'VENDOR', null);

    expect(updateVendorNote).toHaveBeenNthCalledWith(1, 'escrow-id', null);
    expect(updateVendorNote).toHaveBeenNthCalledWith(2, 'escrow-id', null);
  });

  it('rejects callers that do not own the escrow', async () => {
    await expect(
      service.updateVendorNote('escrow-id', 'BUYER', 'private'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(updateVendorNote).not.toHaveBeenCalled();
  });

  it('does not expose the vendor note in the public escrow projection', () => {
    expect(
      service.toPublicEscrow({ ...escrow, vendorNote: 'Private' }),
    ).not.toHaveProperty('vendorNote');
  });
});
