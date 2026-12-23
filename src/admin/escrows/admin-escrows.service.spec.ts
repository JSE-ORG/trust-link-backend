import { NotFoundException } from '@nestjs/common';
import { AdminEscrowsService } from './admin-escrows.service';
import { AuditLogRepository } from '../../audit-log/audit-log.repository';
import { EscrowRepository } from '../../escrow/escrow.repository';
import { NotificationRepository } from '../../notifications/notification.repository';
import { ESCROW_EXPORT_MAX_ROWS } from '../../escrow/escrow.constants';
import { EscrowStateEnum } from '../../common/enums/escrow-state.enum';
import type { DisputeRecord, EscrowRecord } from '../../prisma/prisma.service';

function makeEscrow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: 'escrow-1',
    contractEscrowId: BigInt('9007199254740993'),
    itemName: 'Widget',
    itemRef: 'REF-1',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'GBUYER001',
    vendorAddress: 'GVENDOR001',
    state: 'FUNDED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    buyerContactEmail: 'enc:email:secret',
    buyerContactPhone: 'enc:phone:secret',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('AdminEscrowsService', () => {
  let repo: jest.Mocked<
    Pick<EscrowRepository, 'findEscrows' | 'findByIdWithDispute' | 'findEvents'>
  >;
  let notificationRepo: jest.Mocked<
    Pick<NotificationRepository, 'findByEscrowForTimeline'>
  >;
  let auditLogRepo: jest.Mocked<
    Pick<AuditLogRepository, 'findByEntityForTimeline'>
  >;
  let service: AdminEscrowsService;

  beforeEach(() => {
    repo = {
      findEscrows: jest.fn(),
      findByIdWithDispute: jest.fn(),
      findEvents: jest.fn(),
    };
    notificationRepo = {
      findByEscrowForTimeline: jest.fn(),
    };
    auditLogRepo = {
      findByEntityForTimeline: jest.fn(),
    };
    service = new AdminEscrowsService(
      repo as unknown as EscrowRepository,
      notificationRepo as unknown as NotificationRepository,
      auditLogRepo as unknown as AuditLogRepository,
    );
  });

  describe('list', () => {
    it('strips contacts and stringifies BigInt contractEscrowId', async () => {
      const withBigInt = makeEscrow({
        id: 'escrow-bigint',
        contractEscrowId: BigInt('9007199254740993'),
        buyerContactEmail: 'enc:buyer@example.com',
        buyerContactPhone: 'enc:+15551234567',
      });
      const withNull = makeEscrow({
        id: 'escrow-null',
        contractEscrowId: null,
        buyerContactEmail: 'enc:other@example.com',
        buyerContactPhone: 'enc:+15557654321',
      });

      repo.findEscrows.mockResolvedValue({
        data: [withBigInt, withNull],
        total: 2,
      });

      const result = await service.list({});

      expect(result.data).toHaveLength(2);
      expect(result.data[0].contractEscrowId).toBe('9007199254740993');
      expect(result.data[1].contractEscrowId).toBeNull();

      for (const row of result.data) {
        expect('buyerContactEmail' in row).toBe(false);
        expect('buyerContactPhone' in row).toBe(false);
      }
    });

    it('applies default paging and sort parameters when omitted', async () => {
      repo.findEscrows.mockResolvedValue({ data: [], total: 0 });

      const result = await service.list({});

      expect(repo.findEscrows).toHaveBeenCalledWith(
        {
          state: undefined,
          vendorAddress: undefined,
          buyerAddress: undefined,
          from: undefined,
          to: undefined,
          q: undefined,
        },
        'date',
        'desc',
        1,
        20,
      );
      expect(result).toMatchObject({
        total: 0,
        page: 1,
        limit: 20,
      });
    });

    it('forwards explicit filters, sort, order, page, and limit', async () => {
      const from = '2026-01-01T00:00:00.000Z';
      const to = '2026-02-01T00:00:00.000Z';
      repo.findEscrows.mockResolvedValue({ data: [], total: 0 });

      await service.list({
        state: EscrowStateEnum.FUNDED,
        vendorAddress: 'GVENDOR',
        buyerAddress: 'GBUYER',
        from,
        to,
        q: 'widget',
        sort: 'amount',
        order: 'asc',
        page: 3,
        limit: 50,
      });

      expect(repo.findEscrows).toHaveBeenCalledWith(
        {
          state: EscrowStateEnum.FUNDED,
          vendorAddress: 'GVENDOR',
          buyerAddress: 'GBUYER',
          from,
          to,
          q: 'widget',
        },
        'amount',
        'asc',
        3,
        50,
      );
    });
  });

  describe('exportCsv', () => {
    it('caps export at ESCROW_EXPORT_MAX_ROWS ignoring paging', async () => {
      const escrow = makeEscrow({ id: 'escrow-csv' });
      repo.findEscrows.mockResolvedValue({ data: [escrow], total: 1 });

      const csv = await service.exportCsv({ page: 5, limit: 10 });

      expect(repo.findEscrows).toHaveBeenCalledWith(
        {
          state: undefined,
          vendorAddress: undefined,
          buyerAddress: undefined,
          from: undefined,
          to: undefined,
          q: undefined,
        },
        'date',
        'desc',
        1,
        ESCROW_EXPORT_MAX_ROWS,
      );
      expect(csv).toContain('escrow-csv');
      expect(csv).not.toContain('enc:email:secret');
      expect(csv).not.toContain('enc:phone:secret');
    });
  });

  describe('get', () => {
    it('returns the sanitized admin view with dispute attached', async () => {
      const escrow = makeEscrow({
        id: 'escrow-42',
        contractEscrowId: BigInt(42),
      });
      const dispute: DisputeRecord = {
        id: 'dispute-1',
        escrowId: 'escrow-42',
        reason: 'Damaged item',
        description: 'Package arrived broken',
        evidenceUrls: [],
        status: 'OPEN',
        resolvedAt: null,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
        openedBy: null,
        openedByRole: null,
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
      };
      repo.findByIdWithDispute.mockResolvedValue({ escrow, dispute });

      const result = await service.get('escrow-42');

      expect(result.id).toBe('escrow-42');
      expect(result.contractEscrowId).toBe('42');
      expect(result.dispute).toEqual(dispute);
      expect('buyerContactEmail' in result).toBe(false);
      expect('buyerContactPhone' in result).toBe(false);
    });

    it('throws 404 when the escrow does not exist', async () => {
      repo.findByIdWithDispute.mockResolvedValue(null);

      await expect(service.get('missing-id')).rejects.toThrow(
        new NotFoundException('Escrow missing-id not found'),
      );
    });
  });

  describe('getTimeline', () => {
    it('merges every kind oldest first without buyer contact details', async () => {
      const escrow = makeEscrow({
        id: 'escrow-timeline',
        buyerContactEmail: 'enc:secret@example.com',
        buyerContactPhone: 'enc:+15550001111',
      });
      const dispute: DisputeRecord = {
        id: 'dispute-timeline',
        escrowId: 'escrow-timeline',
        reason: 'ITEM_NOT_RECEIVED',
        description: 'Call me at +15550001111',
        evidenceUrls: [],
        status: 'RESOLVED',
        resolvedAt: new Date('2026-01-05T00:00:00.000Z'),
        createdAt: new Date('2026-01-03T00:00:00.000Z'),
        updatedAt: new Date('2026-01-05T00:00:00.000Z'),
        openedBy: 'GBUYER001',
        openedByRole: 'BUYER',
        reviewedBy: 'GADMIN001',
        reviewStartedAt: new Date('2026-01-04T00:00:00.000Z'),
        resolution: 'REFUND',
        resolutionNote: 'Refund buyer secret@example.com',
        resolvedBy: 'GADMIN001',
        responseDescription: null,
        responseEvidenceUrls: [],
        respondedBy: null,
        respondedByRole: null,
        respondedAt: null,
        messagesNotifiedAt: null,
      };
      repo.findByIdWithDispute.mockResolvedValue({ escrow, dispute });
      repo.findEvents.mockResolvedValue([
        {
          event: 'FUNDED',
          occurredAt: new Date('2026-01-01T00:00:00.000Z'),
          fromState: 'CREATED',
          toState: 'FUNDED',
          actorType: 'CHAIN',
          actorAddress: null,
        },
        {
          event: 'REFUNDED',
          occurredAt: new Date('2026-01-06T00:00:00.000Z'),
          fromState: 'DISPUTED',
          toState: 'REFUNDED',
          actorType: 'ADMIN',
          actorAddress: 'GADMIN001',
        },
      ]);
      notificationRepo.findByEscrowForTimeline.mockResolvedValue([
        {
          id: 'notif-1',
          type: 'FUNDED',
          channel: 'EMAIL',
          status: 'SENT',
          createdAt: new Date('2026-01-02T00:00:00.000Z'),
        },
      ]);
      auditLogRepo.findByEntityForTimeline.mockResolvedValue([
        {
          id: 'audit-1',
          action: 'DISPUTE_UNDER_REVIEW',
          adminAddress: 'GADMIN001',
          entityType: 'dispute',
          entityId: 'dispute-timeline',
          details: { email: 'secret@example.com' },
          occurredAt: new Date('2026-01-04T00:00:00.000Z'),
        },
      ]);

      const timeline = await service.getTimeline('escrow-timeline');

      expect(auditLogRepo.findByEntityForTimeline).toHaveBeenCalledWith(
        'escrow-timeline',
        'dispute-timeline',
      );
      expect(timeline).toEqual([
        {
          at: new Date('2026-01-01T00:00:00.000Z'),
          kind: 'STATE_CHANGE',
          summary: 'CREATED -> FUNDED by CHAIN',
        },
        {
          at: new Date('2026-01-02T00:00:00.000Z'),
          kind: 'NOTIFICATION',
          summary: 'FUNDED via EMAIL (SENT)',
        },
        {
          at: new Date('2026-01-03T00:00:00.000Z'),
          kind: 'DISPUTE_OPENED',
          summary: 'Dispute opened by BUYER: ITEM_NOT_RECEIVED',
        },
        {
          at: new Date('2026-01-04T00:00:00.000Z'),
          kind: 'AUDIT',
          summary: 'DISPUTE_UNDER_REVIEW',
        },
        {
          at: new Date('2026-01-05T00:00:00.000Z'),
          kind: 'DISPUTE_RESOLVED',
          summary: 'Dispute resolved (REFUND)',
        },
        {
          at: new Date('2026-01-06T00:00:00.000Z'),
          kind: 'STATE_CHANGE',
          summary: 'DISPUTED -> REFUNDED by ADMIN',
        },
      ]);

      for (const item of timeline) {
        expect(Object.keys(item).sort()).toEqual(['at', 'kind', 'summary']);
      }
      const serialized = JSON.stringify(timeline);
      expect(serialized).not.toContain('secret@example.com');
      expect(serialized).not.toContain('+15550001111');
    });

    it('handles optional fields, unresolved disputes, and same-timestamp ties', async () => {
      const sameTime = new Date('2026-02-01T12:00:00.000Z');
      const escrow = makeEscrow({ id: 'escrow-ties' });
      const dispute: DisputeRecord = {
        id: 'dispute-open',
        escrowId: 'escrow-ties',
        reason: 'DAMAGED',
        description: '',
        evidenceUrls: [],
        status: 'OPEN',
        resolvedAt: null,
        createdAt: sameTime,
        updatedAt: sameTime,
        openedBy: null,
        openedByRole: null,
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
      };
      repo.findByIdWithDispute.mockResolvedValue({ escrow, dispute });
      repo.findEvents.mockResolvedValue([
        {
          event: 'CREATED',
          occurredAt: sameTime,
          fromState: null,
          toState: 'CREATED',
          actorType: null,
          actorAddress: null,
        },
      ]);
      notificationRepo.findByEscrowForTimeline.mockResolvedValue([
        {
          id: 'n-b',
          type: 'SHIPPED',
          channel: 'SMS',
          status: 'PENDING',
          createdAt: sameTime,
        },
        {
          id: 'n-a',
          type: 'FUNDED',
          channel: 'EMAIL',
          status: 'FAILED',
          createdAt: sameTime,
        },
      ]);
      auditLogRepo.findByEntityForTimeline.mockResolvedValue([
        {
          id: 'a-1',
          action: 'escrow.tracking_refresh',
          adminAddress: 'GADMIN001',
          entityType: 'escrow',
          entityId: 'escrow-ties',
          details: {},
          occurredAt: sameTime,
        },
      ]);

      const timeline = await service.getTimeline('escrow-ties');

      expect(timeline.map((item) => [item.kind, item.summary])).toEqual([
        ['STATE_CHANGE', 'CREATED'],
        ['DISPUTE_OPENED', 'Dispute opened: DAMAGED'],
        ['NOTIFICATION', 'FUNDED via EMAIL (FAILED)'],
        ['NOTIFICATION', 'SHIPPED via SMS (PENDING)'],
        ['AUDIT', 'escrow.tracking_refresh'],
      ]);
    });

    it('omits resolution label when a resolved dispute has no resolution', async () => {
      const escrow = makeEscrow({ id: 'escrow-no-res' });
      const dispute: DisputeRecord = {
        id: 'dispute-no-res',
        escrowId: 'escrow-no-res',
        reason: 'OTHER',
        description: '',
        evidenceUrls: [],
        status: 'RESOLVED',
        resolvedAt: new Date('2026-03-02T00:00:00.000Z'),
        createdAt: new Date('2026-03-01T00:00:00.000Z'),
        updatedAt: new Date('2026-03-02T00:00:00.000Z'),
        openedBy: null,
        openedByRole: null,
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
      };
      repo.findByIdWithDispute.mockResolvedValue({ escrow, dispute });
      repo.findEvents.mockResolvedValue([]);
      notificationRepo.findByEscrowForTimeline.mockResolvedValue([]);
      auditLogRepo.findByEntityForTimeline.mockResolvedValue([]);

      const timeline = await service.getTimeline('escrow-no-res');

      expect(timeline).toEqual([
        {
          at: new Date('2026-03-01T00:00:00.000Z'),
          kind: 'DISPUTE_OPENED',
          summary: 'Dispute opened: OTHER',
        },
        {
          at: new Date('2026-03-02T00:00:00.000Z'),
          kind: 'DISPUTE_RESOLVED',
          summary: 'Dispute resolved',
        },
      ]);
    });

    it('returns an empty list when an escrow has no activity', async () => {
      const escrow = makeEscrow({ id: 'escrow-empty' });
      repo.findByIdWithDispute.mockResolvedValue({ escrow, dispute: null });
      repo.findEvents.mockResolvedValue([]);
      notificationRepo.findByEscrowForTimeline.mockResolvedValue([]);
      auditLogRepo.findByEntityForTimeline.mockResolvedValue([]);

      const timeline = await service.getTimeline('escrow-empty');

      expect(auditLogRepo.findByEntityForTimeline).toHaveBeenCalledWith(
        'escrow-empty',
        undefined,
      );
      expect(timeline).toEqual([]);
    });

    it('throws 404 without reading child tables when escrow does not exist', async () => {
      repo.findByIdWithDispute.mockResolvedValue(null);

      await expect(service.getTimeline('missing-id')).rejects.toThrow(
        new NotFoundException('Escrow missing-id not found'),
      );
      expect(repo.findEvents).not.toHaveBeenCalled();
      expect(notificationRepo.findByEscrowForTimeline).not.toHaveBeenCalled();
      expect(auditLogRepo.findByEntityForTimeline).not.toHaveBeenCalled();
    });
  });
});
