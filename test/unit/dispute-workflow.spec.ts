import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { DisputeController } from '../../src/admin/dispute/dispute.controller';
import { DisputeService } from '../../src/admin/dispute/dispute.service';
import { AuditLogService } from '../../src/audit-log/audit-log.service';
import { encryptContact } from '../../src/common/sanitization/contact-encryption.util';
import { S3PresignService } from '../../src/common/services/s3-presign.service';
import { ConfigService } from '../../src/config/config.service';
import {
  DISPUTE_MESSAGE_NOTIFY_WINDOW_MS,
  DISPUTE_THREAD_MAX_MESSAGES,
  DisputeMessageService,
} from '../../src/dispute/dispute-message.service';
import { DisputeMessageRepository } from '../../src/dispute/dispute-message.repository';
import { DisputeRepository } from '../../src/dispute/dispute.repository';
import { BuyerDisputeService } from '../../src/escrow/buyer-dispute.service';
import { EscrowController } from '../../src/escrow/escrow.controller';
import { EscrowRepository } from '../../src/escrow/escrow.repository';
import { EscrowService } from '../../src/escrow/escrow.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import {
  DisputeMessageRecord,
  DisputeRecord,
  EscrowRecord,
} from '../../src/prisma/prisma.service';
import { ContractService } from '../../src/stellar/contract.service';
import { TracingService } from '../../src/tracing/tracing.service';
import { VendorProfileRepository } from '../../src/vendor/vendor-profile.repository';

// ── fixtures ────────────────────────────────────────────────────────────────

const BUYER = 'GBUYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const VENDOR = 'GVENDORAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ADMIN = 'GADMINAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const STRANGER = 'GSTRANGERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const RESPONSE = {
  description: 'The camera was tested and packed in foam before shipping.',
  evidenceUrls: ['https://evidence.example.test/packing.jpg'],
};

function makeEscrow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: 'escrow-1',
    contractEscrowId: 7n,
    itemName: 'Camera',
    itemRef: 'CAM-1',
    amount: 100,
    currency: 'USDC',
    buyerAddress: BUYER,
    vendorAddress: VENDOR,
    state: 'DISPUTED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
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

function makeDispute(overrides: Partial<DisputeRecord> = {}): DisputeRecord {
  return {
    id: 'dispute-1',
    escrowId: 'escrow-1',
    reason: 'DAMAGED_ITEM',
    description: 'Cracked screen.',
    evidenceUrls: [],
    status: 'OPEN',
    resolvedAt: null,
    createdAt: new Date('2026-01-02T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    openedBy: BUYER,
    openedByRole: 'BUYER',
    reviewedBy: null,
    reviewStartedAt: null,
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    responseDescription: null,
    responseEvidenceUrls: [],
    respondedBy: null,
    respondedByRole: null,
    respondedAt: null,
    messagesNotifiedAt: null,
    ...overrides,
  };
}

function makeMessage(
  overrides: Partial<DisputeMessageRecord> = {},
): DisputeMessageRecord {
  return {
    id: 'msg-1',
    disputeId: 'dispute-1',
    authorAddress: BUYER,
    authorRole: 'BUYER',
    body: 'Hello',
    createdAt: new Date('2026-01-03T00:00:00.000Z'),
    ...overrides,
  };
}

const passthroughTracing = {
  withSpan: (_name: string, _opts: unknown, fn: () => unknown) =>
    Promise.resolve(fn()),
} as unknown as TracingService;

// ── DisputeMessageService (#1395) ─────────────────────────────────────────

describe('DisputeMessageService (#1395)', () => {
  let disputeRepository: jest.Mocked<
    Pick<DisputeRepository, 'claimMessageNotification'>
  >;
  let messageRepository: jest.Mocked<
    Pick<DisputeMessageRepository, 'create' | 'findByDispute'>
  >;
  let service: DisputeMessageService;

  beforeEach(() => {
    disputeRepository = {
      claimMessageNotification: jest.fn().mockResolvedValue(true),
    };
    messageRepository = {
      create: jest
        .fn()
        .mockImplementation((data) => Promise.resolve(makeMessage(data))),
      findByDispute: jest.fn().mockResolvedValue([makeMessage()]),
    };
    service = new DisputeMessageService(
      disputeRepository as unknown as DisputeRepository,
      messageRepository as unknown as DisputeMessageRepository,
    );
  });

  it.each(['OPEN', 'UNDER_REVIEW'] as const)(
    'stores a message on an %s dispute and notifies everyone but the author',
    async (status) => {
      const now = new Date('2026-02-01T00:00:00.000Z');
      const result = await service.post(
        makeDispute({ status }),
        { address: VENDOR, role: 'VENDOR' },
        '  Here is the receipt.  ',
        now,
      );

      expect(messageRepository.create).toHaveBeenCalledWith({
        disputeId: 'dispute-1',
        authorAddress: VENDOR,
        authorRole: 'VENDOR',
        body: 'Here is the receipt.',
      });
      expect(disputeRepository.claimMessageNotification).toHaveBeenCalledWith(
        'dispute-1',
        now,
        DISPUTE_MESSAGE_NOTIFY_WINDOW_MS,
      );
      expect(result.notify).toEqual(['BUYER', 'ADMIN']);
    },
  );

  it('notifies nobody while the thread is inside the throttle window', async () => {
    disputeRepository.claimMessageNotification.mockResolvedValue(false);
    const result = await service.post(
      makeDispute(),
      { address: ADMIN, role: 'ADMIN' },
      'Any update?',
    );
    expect(result.notify).toEqual([]);
    expect(messageRepository.create).toHaveBeenCalled();
  });

  it.each(['RESOLVED', 'CANCELLED', 'ABANDONED'] as const)(
    'rejects posting to a %s dispute with 409',
    async (status) => {
      await expect(
        service.post(
          makeDispute({ status }),
          { address: BUYER, role: 'BUYER' },
          'Too late',
        ),
      ).rejects.toThrow(ConflictException);
      expect(messageRepository.create).not.toHaveBeenCalled();
    },
  );

  it('sanitises the body and rejects one that is empty afterwards', async () => {
    const result = await service.post(
      makeDispute(),
      { address: BUYER, role: 'BUYER' },
      '<b>bold</b> claim',
    );
    expect(result.message.body).toBe('bold claim');

    await expect(
      service.post(
        makeDispute(),
        { address: BUYER, role: 'BUYER' },
        '<script></script>   ',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('lists the thread with the message cap', async () => {
    await expect(service.list('dispute-1')).resolves.toHaveLength(1);
    expect(messageRepository.findByDispute).toHaveBeenCalledWith(
      'dispute-1',
      DISPUTE_THREAD_MAX_MESSAGES,
    );
  });
});

// ── BuyerDisputeService (#1393 view, #1394, #1395) ────────────────────────

describe('BuyerDisputeService dispute workflow', () => {
  let escrowRepository: { findById: jest.Mock; updateState: jest.Mock };
  let disputeRepository: {
    findByEscrow: jest.Mock;
    findById: jest.Mock;
    recordResponse: jest.Mock;
  };
  let notifications: {
    notifyDisputeResponseAdmin: jest.Mock;
    notifyDisputeMessage: jest.Mock;
  };
  let messageService: { post: jest.Mock; list: jest.Mock };
  let service: BuyerDisputeService;

  beforeEach(() => {
    escrowRepository = {
      findById: jest.fn().mockResolvedValue(makeEscrow()),
      updateState: jest.fn(),
    };
    disputeRepository = {
      findByEscrow: jest.fn().mockResolvedValue(makeDispute()),
      findById: jest.fn(),
      recordResponse: jest.fn().mockResolvedValue(true),
    };
    notifications = {
      notifyDisputeResponseAdmin: jest.fn().mockResolvedValue(undefined),
      notifyDisputeMessage: jest.fn().mockResolvedValue(undefined),
    };
    messageService = {
      post: jest.fn(),
      list: jest.fn().mockResolvedValue([makeMessage()]),
    };
    service = new BuyerDisputeService(
      escrowRepository as unknown as EscrowRepository,
      disputeRepository as unknown as DisputeRepository,
      notifications as unknown as NotificationsService,
      { presignAll: (urls: string[]) => urls } as unknown as S3PresignService,
      { get: () => ADMIN } as unknown as ConfigService,
      passthroughTracing,
      messageService as unknown as DisputeMessageService,
    );
  });

  describe('getDispute view (#1393)', () => {
    it('returns resolution and note but never resolvedBy or reviewedBy', async () => {
      disputeRepository.findByEscrow.mockResolvedValue(
        makeDispute({
          status: 'RESOLVED',
          resolution: 'REFUND',
          resolutionNote: 'Damage confirmed.',
          resolvedBy: ADMIN,
          reviewedBy: ADMIN,
        }),
      );

      const view = await service.getDispute('escrow-1', BUYER);

      expect(view).toMatchObject({
        resolution: 'REFUND',
        resolutionNote: 'Damage confirmed.',
        openedByRole: 'BUYER',
        response: null,
      });
      expect(view).not.toHaveProperty('resolvedBy');
      expect(view).not.toHaveProperty('reviewedBy');
      expect(JSON.stringify(view)).not.toContain(ADMIN);
    });

    it('maps legacy rows with no opener or response to nulls', async () => {
      disputeRepository.findByEscrow.mockResolvedValue(
        makeDispute({ openedBy: null, openedByRole: null }),
      );
      const view = await service.getDispute('escrow-1', VENDOR);
      expect(view).toMatchObject({
        openedByRole: null,
        resolution: null,
        resolutionNote: null,
        response: null,
      });
    });
  });

  describe('respondToDispute (#1394)', () => {
    it('saves the response, notifies the admin and returns it', async () => {
      const respondedAt = new Date('2026-01-05T00:00:00.000Z');
      disputeRepository.findById.mockResolvedValue(
        makeDispute({
          responseDescription: RESPONSE.description,
          responseEvidenceUrls: RESPONSE.evidenceUrls,
          respondedBy: VENDOR,
          respondedByRole: 'VENDOR',
          respondedAt,
        }),
      );

      const view = await service.respondToDispute('escrow-1', VENDOR, RESPONSE);

      expect(disputeRepository.recordResponse).toHaveBeenCalledWith(
        'dispute-1',
        {
          responseDescription: RESPONSE.description,
          responseEvidenceUrls: RESPONSE.evidenceUrls,
          respondedBy: VENDOR,
          respondedByRole: 'VENDOR',
          respondedAt: expect.any(Date),
        },
      );
      expect(notifications.notifyDisputeResponseAdmin).toHaveBeenCalledWith(
        makeEscrow(),
      );
      expect(view.response).toEqual({
        description: RESPONSE.description,
        evidenceUrls: RESPONSE.evidenceUrls,
        respondedByRole: 'VENDOR',
        respondedAt,
      });
    });

    it('defaults evidence URLs to an empty list', async () => {
      disputeRepository.findById.mockResolvedValue(null);
      const view = await service.respondToDispute('escrow-1', VENDOR, {
        description: RESPONSE.description,
      });
      expect(disputeRepository.recordResponse).toHaveBeenCalledWith(
        'dispute-1',
        expect.objectContaining({ responseEvidenceUrls: [] }),
      );
      // Falls back to the pre-update row if the reload finds nothing.
      expect(view.id).toBe('dispute-1');
    });

    it('rejects the opener with 403', async () => {
      await expect(
        service.respondToDispute('escrow-1', BUYER, RESPONSE),
      ).rejects.toThrow(ForbiddenException);
      expect(disputeRepository.recordResponse).not.toHaveBeenCalled();
    });

    it('rejects outsiders and the admin with 403', async () => {
      for (const caller of [STRANGER, ADMIN]) {
        await expect(
          service.respondToDispute('escrow-1', caller, RESPONSE),
        ).rejects.toThrow(ForbiddenException);
      }
      expect(disputeRepository.findByEscrow).not.toHaveBeenCalled();
    });

    it('lets either party respond when the opener is unknown or the admin', async () => {
      for (const opener of [
        { openedBy: null, openedByRole: null },
        { openedBy: ADMIN, openedByRole: 'ADMIN' },
      ]) {
        disputeRepository.findByEscrow.mockResolvedValue(makeDispute(opener));
        await expect(
          service.respondToDispute('escrow-1', BUYER, RESPONSE),
        ).resolves.toBeDefined();
      }
    });

    it('returns 409 for a second response', async () => {
      disputeRepository.findByEscrow.mockResolvedValue(
        makeDispute({ respondedAt: new Date(), respondedBy: VENDOR }),
      );
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).rejects.toThrow(ConflictException);
    });

    it('returns 409 for a resolved dispute', async () => {
      disputeRepository.findByEscrow.mockResolvedValue(
        makeDispute({ status: 'RESOLVED' }),
      );
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).rejects.toThrow(ConflictException);
    });

    it('returns 409 when a concurrent write wins', async () => {
      disputeRepository.recordResponse.mockResolvedValue(false);
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).rejects.toThrow(ConflictException);
      expect(notifications.notifyDisputeResponseAdmin).not.toHaveBeenCalled();
    });

    it('returns 404 for a missing escrow or dispute', async () => {
      escrowRepository.findById.mockResolvedValueOnce(null);
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).rejects.toThrow(NotFoundException);

      disputeRepository.findByEscrow.mockResolvedValueOnce(null);
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).rejects.toThrow(NotFoundException);
    });

    it('does not fail the request when the admin notification fails', async () => {
      notifications.notifyDisputeResponseAdmin.mockRejectedValue(
        new Error('smtp down'),
      );
      disputeRepository.findById.mockResolvedValue(makeDispute());
      await expect(
        service.respondToDispute('escrow-1', VENDOR, RESPONSE),
      ).resolves.toBeDefined();
    });
  });

  describe('dispute messages (#1395)', () => {
    it('lets the buyer and the vendor read the thread', async () => {
      for (const caller of [BUYER, VENDOR]) {
        await expect(
          service.getDisputeMessages('escrow-1', caller),
        ).resolves.toHaveLength(1);
      }
      expect(messageService.list).toHaveBeenCalledWith('dispute-1');
    });

    it('posts as the caller and notifies the participants it is told to', async () => {
      messageService.post.mockResolvedValue({
        message: makeMessage({ authorAddress: VENDOR, authorRole: 'VENDOR' }),
        notify: ['BUYER', 'ADMIN'],
      });

      const message = await service.postDisputeMessage(
        'escrow-1',
        VENDOR,
        'Receipt attached.',
      );

      expect(messageService.post).toHaveBeenCalledWith(
        makeDispute(),
        { address: VENDOR, role: 'VENDOR' },
        'Receipt attached.',
      );
      expect(notifications.notifyDisputeMessage).toHaveBeenCalledWith(
        makeEscrow(),
        ['BUYER', 'ADMIN'],
      );
      expect(message.authorRole).toBe('VENDOR');
    });

    it('skips the notification when the thread is throttled', async () => {
      messageService.post.mockResolvedValue({
        message: makeMessage(),
        notify: [],
      });
      await service.postDisputeMessage('escrow-1', BUYER, 'Again.');
      expect(notifications.notifyDisputeMessage).not.toHaveBeenCalled();
    });

    it('swallows notification failures', async () => {
      messageService.post.mockResolvedValue({
        message: makeMessage(),
        notify: ['VENDOR', 'ADMIN'],
      });
      notifications.notifyDisputeMessage.mockRejectedValue(new Error('down'));
      await expect(
        service.postDisputeMessage('escrow-1', BUYER, 'Hello'),
      ).resolves.toBeDefined();
    });

    it('returns 403 to outsiders', async () => {
      await expect(
        service.getDisputeMessages('escrow-1', STRANGER),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.postDisputeMessage('escrow-1', STRANGER, 'Hi'),
      ).rejects.toThrow(ForbiddenException);
      expect(messageService.post).not.toHaveBeenCalled();
    });
  });
});

// ── Admin DisputeService (#1392, #1393, #1395) ────────────────────────────

describe('Admin DisputeService dispute workflow', () => {
  let escrowRepository: {
    findById: jest.Mock;
    markCompleted: jest.Mock;
    markRefunded: jest.Mock;
  };
  let disputeRepository: {
    findById: jest.Mock;
    findFirst: jest.Mock;
    update: jest.Mock;
    updateIfStatus: jest.Mock;
  };
  let notifications: {
    notifyCompleted: jest.Mock;
    notifyRefunded: jest.Mock;
    notifyDisputeMessage: jest.Mock;
  };
  let messageService: { post: jest.Mock; list: jest.Mock };
  let contractService: { resolveDispute: jest.Mock };
  let service: DisputeService;

  beforeEach(() => {
    escrowRepository = {
      findById: jest.fn().mockResolvedValue(makeEscrow()),
      markCompleted: jest
        .fn()
        .mockResolvedValue(makeEscrow({ state: 'COMPLETED' })),
      markRefunded: jest
        .fn()
        .mockResolvedValue(makeEscrow({ state: 'REFUNDED' })),
    };
    disputeRepository = {
      findById: jest.fn().mockResolvedValue(makeDispute()),
      findFirst: jest.fn().mockResolvedValue(makeDispute()),
      update: jest.fn(),
      updateIfStatus: jest.fn().mockResolvedValue(true),
    };
    notifications = {
      notifyCompleted: jest.fn().mockResolvedValue(undefined),
      notifyRefunded: jest.fn().mockResolvedValue(undefined),
      notifyDisputeMessage: jest.fn().mockResolvedValue(undefined),
    };
    messageService = {
      post: jest.fn(),
      list: jest.fn().mockResolvedValue([makeMessage()]),
    };
    contractService = { resolveDispute: jest.fn().mockResolvedValue('tx') };
    service = new DisputeService(
      escrowRepository as unknown as EscrowRepository,
      contractService as unknown as ContractService,
      disputeRepository as unknown as DisputeRepository,
      { get: () => ADMIN } as unknown as ConfigService,
      notifications as unknown as NotificationsService,
      messageService as unknown as DisputeMessageService,
    );
  });

  describe('markUnderReview (#1392)', () => {
    it('moves an OPEN dispute to UNDER_REVIEW and records the admin', async () => {
      disputeRepository.findById
        .mockResolvedValueOnce(makeDispute())
        .mockResolvedValueOnce(
          makeDispute({ status: 'UNDER_REVIEW', reviewedBy: ADMIN }),
        );

      const result = await service.markUnderReview('dispute-1', ADMIN);

      expect(disputeRepository.updateIfStatus).toHaveBeenCalledWith(
        'dispute-1',
        ['OPEN'],
        {
          status: 'UNDER_REVIEW',
          reviewedBy: ADMIN,
          reviewStartedAt: expect.any(Date),
        },
      );
      expect(result.status).toBe('UNDER_REVIEW');
    });

    it.each(['UNDER_REVIEW', 'RESOLVED', 'CANCELLED', 'ABANDONED'] as const)(
      'returns 409 for a %s dispute',
      async (status) => {
        disputeRepository.findById.mockResolvedValue(makeDispute({ status }));
        await expect(
          service.markUnderReview('dispute-1', ADMIN),
        ).rejects.toThrow(ConflictException);
        expect(disputeRepository.updateIfStatus).not.toHaveBeenCalled();
      },
    );

    it('returns 404 for an unknown id', async () => {
      disputeRepository.findById.mockResolvedValue(null);
      await expect(service.markUnderReview('nope', ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('returns 409 when another admin got there first', async () => {
      disputeRepository.updateIfStatus.mockResolvedValue(false);
      await expect(service.markUnderReview('dispute-1', ADMIN)).rejects.toThrow(
        ConflictException,
      );
    });

    it('returns 404 if the dispute disappears after the update', async () => {
      disputeRepository.findById
        .mockResolvedValueOnce(makeDispute())
        .mockResolvedValueOnce(null);
      await expect(service.markUnderReview('dispute-1', ADMIN)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('resolve records the outcome (#1393)', () => {
    it.each(['RELEASE', 'REFUND'] as const)(
      '%s writes resolution, trimmed note and resolvedBy with RESOLVED',
      async (resolution) => {
        await service.resolve('escrow-1', resolution, ADMIN, '  Checked.  ');

        expect(disputeRepository.update).toHaveBeenCalledWith({
          where: { id: 'dispute-1' },
          data: {
            status: 'RESOLVED',
            resolvedAt: expect.any(Date),
            resolution,
            resolutionNote: 'Checked.',
            resolvedBy: ADMIN,
          },
        });
        // The contract call is unchanged.
        expect(contractService.resolveDispute).toHaveBeenCalledWith(
          7n,
          resolution,
          ADMIN,
        );
      },
    );

    it('stores a null note when none or a blank one is given', async () => {
      for (const note of [undefined, '   ']) {
        disputeRepository.update.mockClear();
        await service.resolve('escrow-1', 'REFUND', ADMIN, note);
        expect(disputeRepository.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ resolutionNote: null }),
          }),
        );
      }
    });
  });

  describe('messages (#1395)', () => {
    it('lists the thread for an existing dispute', async () => {
      await expect(service.getMessages('dispute-1')).resolves.toHaveLength(1);
      expect(messageService.list).toHaveBeenCalledWith('dispute-1');
    });

    it('returns 404 when listing an unknown dispute', async () => {
      disputeRepository.findById.mockResolvedValue(null);
      await expect(service.getMessages('nope')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('posts as ADMIN and notifies the buyer and vendor', async () => {
      messageService.post.mockResolvedValue({
        message: makeMessage({ authorAddress: ADMIN, authorRole: 'ADMIN' }),
        notify: ['BUYER', 'VENDOR'],
      });

      const message = await service.postMessage('dispute-1', ADMIN, 'Receipt?');

      expect(messageService.post).toHaveBeenCalledWith(
        makeDispute(),
        { address: ADMIN, role: 'ADMIN' },
        'Receipt?',
      );
      expect(notifications.notifyDisputeMessage).toHaveBeenCalledWith(
        makeEscrow(),
        ['BUYER', 'VENDOR'],
      );
      expect(message.authorRole).toBe('ADMIN');
    });

    it('does not notify inside the throttle window, and survives a failed send', async () => {
      messageService.post.mockResolvedValueOnce({
        message: makeMessage(),
        notify: [],
      });
      await service.postMessage('dispute-1', ADMIN, 'One');
      expect(notifications.notifyDisputeMessage).not.toHaveBeenCalled();

      messageService.post.mockResolvedValueOnce({
        message: makeMessage(),
        notify: ['BUYER'],
      });
      notifications.notifyDisputeMessage.mockRejectedValue(new Error('down'));
      await expect(
        service.postMessage('dispute-1', ADMIN, 'Two'),
      ).resolves.toBeDefined();
    });

    it('returns 404 for an unknown dispute or a missing escrow', async () => {
      disputeRepository.findById.mockResolvedValueOnce(null);
      await expect(service.postMessage('nope', ADMIN, 'Hi')).rejects.toThrow(
        NotFoundException,
      );

      escrowRepository.findById.mockResolvedValueOnce(null);
      await expect(
        service.postMessage('dispute-1', ADMIN, 'Hi'),
      ).rejects.toThrow(NotFoundException);
      expect(messageService.post).not.toHaveBeenCalled();
    });
  });
});

// ── Controllers ───────────────────────────────────────────────────────────

describe('Admin DisputeController dispute workflow routes', () => {
  const admin = { address: ADMIN, role: 'admin' as const };
  let disputeService: {
    markUnderReview: jest.Mock;
    getMessages: jest.Mock;
    postMessage: jest.Mock;
  };
  let auditLog: { append: jest.Mock };
  let controller: DisputeController;

  beforeEach(() => {
    disputeService = {
      markUnderReview: jest
        .fn()
        .mockResolvedValue(makeDispute({ status: 'UNDER_REVIEW' })),
      getMessages: jest.fn().mockResolvedValue([makeMessage()]),
      postMessage: jest.fn().mockResolvedValue(makeMessage()),
    };
    auditLog = { append: jest.fn().mockResolvedValue({ id: 'a1' }) };
    controller = new DisputeController(
      disputeService as unknown as DisputeService,
      auditLog as unknown as AuditLogService,
    );
  });

  it('review writes an audit entry with the admin address (#1392)', async () => {
    const result = await controller.markUnderReview('dispute-1', admin);

    expect(disputeService.markUnderReview).toHaveBeenCalledWith(
      'dispute-1',
      ADMIN,
    );
    expect(auditLog.append).toHaveBeenCalledWith({
      action: 'DISPUTE_UNDER_REVIEW',
      adminAddress: ADMIN,
      entityType: 'dispute',
      entityId: 'dispute-1',
      details: { escrowId: 'escrow-1', previousStatus: 'OPEN' },
    });
    expect(result.status).toBe('UNDER_REVIEW');
  });

  it('review writes no audit entry when the transition fails', async () => {
    disputeService.markUnderReview.mockRejectedValue(new ConflictException());
    await expect(
      controller.markUnderReview('dispute-1', admin),
    ).rejects.toThrow(ConflictException);
    expect(auditLog.append).not.toHaveBeenCalled();
  });

  it('message routes delegate to the service (#1395)', async () => {
    await controller.getDisputeMessages('dispute-1');
    expect(disputeService.getMessages).toHaveBeenCalledWith('dispute-1');

    await controller.postDisputeMessage('dispute-1', { body: 'Hi' }, admin);
    expect(disputeService.postMessage).toHaveBeenCalledWith(
      'dispute-1',
      ADMIN,
      'Hi',
    );
  });

  it('resolve passes the admin and note through and records the note flag (#1393)', async () => {
    const resolve = jest.fn().mockResolvedValue(makeEscrow());
    (disputeService as unknown as { resolve: jest.Mock }).resolve = resolve;

    await controller.resolve(
      'escrow-1',
      { resolution: 'REFUND', note: 'Damage confirmed.' },
      admin,
    );

    expect(resolve).toHaveBeenCalledWith(
      'escrow-1',
      'REFUND',
      ADMIN,
      'Damage confirmed.',
    );
    expect(auditLog.append).toHaveBeenCalledWith(
      expect.objectContaining({
        details: { resolution: 'REFUND', noteProvided: true },
      }),
    );
  });
});

describe('EscrowController dispute workflow routes', () => {
  const user = { address: VENDOR, role: 'user' as const };
  let buyerDisputeService: {
    respondToDispute: jest.Mock;
    getDisputeMessages: jest.Mock;
    postDisputeMessage: jest.Mock;
  };
  let controller: EscrowController;

  beforeEach(() => {
    buyerDisputeService = {
      respondToDispute: jest.fn().mockResolvedValue({ id: 'dispute-1' }),
      getDisputeMessages: jest.fn().mockResolvedValue([]),
      postDisputeMessage: jest.fn().mockResolvedValue(makeMessage()),
    };
    controller = new EscrowController(
      {} as EscrowService,
      buyerDisputeService as unknown as BuyerDisputeService,
      {} as AuditLogService,
    );
  });

  it('delegates response and message calls with the caller address', async () => {
    await controller.respondToDispute('escrow-1', RESPONSE, user);
    expect(buyerDisputeService.respondToDispute).toHaveBeenCalledWith(
      'escrow-1',
      VENDOR,
      RESPONSE,
    );

    await controller.getDisputeMessages('escrow-1', user);
    expect(buyerDisputeService.getDisputeMessages).toHaveBeenCalledWith(
      'escrow-1',
      VENDOR,
    );

    await controller.postDisputeMessage('escrow-1', { body: 'Hi' }, user);
    expect(buyerDisputeService.postDisputeMessage).toHaveBeenCalledWith(
      'escrow-1',
      VENDOR,
      'Hi',
    );
  });
});

// ── NotificationsService (#1394, #1395) ───────────────────────────────────

describe('NotificationsService dispute notifications', () => {
  const ADMIN_EMAIL = 'ops@example.test';
  const BUYER_EMAIL = 'buyer@example.test';
  const VENDOR_EMAIL = 'vendor@example.test';

  function build(options: {
    adminEmail?: string;
    vendorChannels?: Array<'EMAIL' | 'SMS'> | null;
    vendorEmail?: string | null;
    withVendorProfiles?: boolean;
  }) {
    const sendGrid = { send: jest.fn().mockResolvedValue([{ headers: {} }]) };
    const twilio = { messages: { create: jest.fn() } };
    const writer = { create: jest.fn().mockResolvedValue(undefined) };
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'ADMIN_NOTIFICATION_EMAIL') return options.adminEmail;
        if (key === 'SENDGRID_FROM_EMAIL') return 'noreply@example.test';
        if (key.startsWith('SENDGRID_TEMPLATE_'))
          return 'd-0123456789abcdef0123456789abcdef';
        return undefined;
      }),
    } as unknown as ConfigService;
    const vendorProfiles = {
      findByAddress: jest.fn().mockResolvedValue({
        email:
          options.vendorEmail === undefined
            ? VENDOR_EMAIL
            : options.vendorEmail,
      }),
      findNotificationPreferences: jest
        .fn()
        .mockResolvedValue(
          options.vendorChannels === null
            ? null
            : { notificationChannels: options.vendorChannels ?? ['EMAIL'] },
        ),
    } as unknown as VendorProfileRepository;
    const service = new NotificationsService(
      writer as never,
      sendGrid,
      twilio,
      config,
      options.withVendorProfiles === false ? undefined : vendorProfiles,
    );
    return { service, sendGrid, twilio, vendorProfiles };
  }

  const escrowWithBuyerEmail = (): EscrowRecord => ({
    ...makeEscrow(),
    buyerContactEmail: encryptContact(BUYER_EMAIL),
  });

  it('emails the admin about a dispute response, or skips when unconfigured', async () => {
    const configured = build({ adminEmail: ADMIN_EMAIL });
    await configured.service.notifyDisputeResponseAdmin(makeEscrow());
    expect(configured.sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: ADMIN_EMAIL }),
    );

    const unconfigured = build({});
    await unconfigured.service.notifyDisputeResponseAdmin(makeEscrow());
    expect(unconfigured.sendGrid.send).not.toHaveBeenCalled();
  });

  it('emails each requested participant and never sends SMS', async () => {
    const { service, sendGrid, twilio } = build({
      adminEmail: ADMIN_EMAIL,
      vendorChannels: ['EMAIL', 'SMS'],
    });

    await service.notifyDisputeMessage(escrowWithBuyerEmail(), [
      'BUYER',
      'VENDOR',
      'ADMIN',
    ]);

    const recipients = sendGrid.send.mock.calls.map(
      ([message]: [{ to: string }]) => message.to,
    );
    expect(recipients).toEqual([BUYER_EMAIL, VENDOR_EMAIL, ADMIN_EMAIL]);
    expect(twilio.messages.create).not.toHaveBeenCalled();
  });

  it('skips participants without a usable email', async () => {
    const optedOut = build({ vendorChannels: ['SMS'] });
    await optedOut.service.notifyDisputeMessage(makeEscrow(), [
      'BUYER',
      'VENDOR',
      'ADMIN',
    ]);
    expect(optedOut.sendGrid.send).not.toHaveBeenCalled();

    const noProfiles = build({ withVendorProfiles: false });
    await noProfiles.service.notifyDisputeMessage(makeEscrow(), ['VENDOR']);
    expect(noProfiles.sendGrid.send).not.toHaveBeenCalled();
  });

  it('defaults vendor channels when preferences are missing', async () => {
    const { service, sendGrid } = build({ vendorChannels: null });
    await service.notifyDisputeMessage(makeEscrow(), ['VENDOR']);
    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: VENDOR_EMAIL }),
    );
  });

  it('falls back to email when vendor preferences cannot be loaded', async () => {
    const { service, sendGrid, vendorProfiles } = build({});
    (vendorProfiles.findNotificationPreferences as jest.Mock).mockRejectedValue(
      new Error('db down'),
    );

    await service.notifyDisputeMessage(makeEscrow(), ['VENDOR']);

    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: VENDOR_EMAIL }),
    );
  });

  it('keeps going when one recipient fails', async () => {
    const { service, sendGrid } = build({ adminEmail: ADMIN_EMAIL });
    const dispatch = jest
      .spyOn(
        service as unknown as { dispatchEmail: () => Promise<void> },
        'dispatchEmail',
      )
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);

    await expect(
      service.notifyDisputeMessage(escrowWithBuyerEmail(), ['BUYER', 'ADMIN']),
    ).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(sendGrid.send).not.toHaveBeenCalled();
  });
});
