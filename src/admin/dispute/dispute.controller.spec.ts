import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '../../config/config.service';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { DisputeController } from './dispute.controller';
import { DisputeService } from './dispute.service';
import { AdminDisputesQueryDto } from './dto/admin-disputes-query.dto';
import { AdminAuditLogQueryDto } from './dto/admin-audit-log-query.dto';
import { AdminDisputeStatsQueryDto } from './dto/admin-dispute-stats-query.dto';

describe('DisputeController', () => {
  let controller: DisputeController;
  let disputeService: jest.Mocked<
    Pick<DisputeService, 'getDisputes' | 'getDisputeStats' | 'resolve'>
  >;
  let auditLogService: jest.Mocked<
    Pick<AuditLogService, 'findAll' | 'append' | 'exportCsv'>
  >;

  beforeEach(async () => {
    disputeService = {
      getDisputes: jest.fn(),
      getDisputeStats: jest.fn(),
      resolve: jest.fn(),
    };

    auditLogService = {
      findAll: jest.fn(),
      append: jest.fn(),
      exportCsv: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [DisputeController],
      providers: [
        {
          provide: ConfigService,
          useValue: { get: jest.fn(() => 'GADMIN123') },
        },
        { provide: DisputeService, useValue: disputeService },
        { provide: AuditLogService, useValue: auditLogService },
      ],
    }).compile();

    controller = module.get(DisputeController);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getDisputes', () => {
    it('delegates with undefined pagination when no query params are provided', async () => {
      const expected = {
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
        hasNextPage: false,
      };
      disputeService.getDisputes.mockResolvedValue(expected);

      const query = new AdminDisputesQueryDto();
      const result = await controller.getDisputes(query);

      expect(disputeService.getDisputes).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });

    it('delegates with the supplied status, page, and limit', async () => {
      const expected = {
        data: [],
        total: 1,
        page: 2,
        limit: 25,
        totalPages: 1,
        hasNextPage: false,
      };
      disputeService.getDisputes.mockResolvedValue(expected);

      const query = Object.assign(new AdminDisputesQueryDto(), {
        status: 'OPEN',
        page: 2,
        limit: 25,
      });
      const result = await controller.getDisputes(query);

      expect(disputeService.getDisputes).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });

    it('passes status, page, and limit through unchanged', async () => {
      const expected = {
        data: [],
        total: 1,
        page: 2,
        limit: 25,
        totalPages: 1,
        hasNextPage: false,
      };
      const query = Object.assign(new AdminDisputesQueryDto(), {
        status: 'OPEN',
        page: 2,
        limit: 25,
      });
      disputeService.getDisputes.mockResolvedValue(expected);

      const result = await controller.getDisputes(query);

      expect(disputeService.getDisputes).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });
  });

  describe('getDisputeStats', () => {
    it('delegates the optional date range to the service', async () => {
      const expected = {
        countsByStatus: {},
        openDisputeAgeHours: { median: null, p90: null },
        medianResolutionHoursLast30Days: null,
        resolutionOutcomes: { release: 0, refund: 0 },
      };
      disputeService.getDisputeStats.mockResolvedValue(expected as never);
      const query = Object.assign(new AdminDisputeStatsQueryDto(), {
        from: '2026-05-01',
      });

      await expect(controller.getDisputeStats(query)).resolves.toBe(expected);
      expect(disputeService.getDisputeStats).toHaveBeenCalledWith(query);
    });
  });

  describe('resolve', () => {
    it('resolves the dispute and records the audit log', async () => {
      const expected = { id: 'escrow-123', state: 'COMPLETED' };
      disputeService.resolve.mockResolvedValue(expected as never);

      const admin = { address: 'GADMIN123', role: 'admin' };
      const result = await controller.resolve(
        'escrow-123',
        { resolution: 'RELEASE' },
        admin,
      );

      expect(disputeService.resolve).toHaveBeenCalledWith(
        'escrow-123',
        'RELEASE',
        'GADMIN123',
        undefined,
      );
      expect(auditLogService.append).toHaveBeenCalledWith({
        action: 'DISPUTE_RESOLVED',
        adminAddress: 'GADMIN123',
        entityType: 'escrow',
        entityId: 'escrow-123',
        details: { resolution: 'RELEASE', noteProvided: false },
      });
      expect(result).toBe(expected);
    });
  });

  describe('getAuditLog', () => {
    it('delegates with undefined pagination when no query params are provided', async () => {
      const expected = {
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
        hasNextPage: false,
      };
      auditLogService.findAll.mockResolvedValue(expected);

      const query = new AdminAuditLogQueryDto();
      const result = await controller.getAuditLog(query);

      expect(auditLogService.findAll).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });

    it('delegates with the supplied page and limit', async () => {
      const expected = {
        data: [{ id: '1', action: 'DISPUTE_RESOLVED' }],
        total: 1,
        page: 2,
        limit: 25,
      };
      auditLogService.findAll.mockResolvedValue(expected as never);

      const query = Object.assign(new AdminAuditLogQueryDto(), {
        page: 2,
        limit: 25,
      });
      const result = await controller.getAuditLog(query);

      expect(auditLogService.findAll).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });

    it('delegates with page only when limit is omitted', async () => {
      const expected = {
        data: [],
        total: 0,
        page: 3,
        limit: 20,
        totalPages: 0,
        hasNextPage: false,
      };
      auditLogService.findAll.mockResolvedValue(expected);

      const query = Object.assign(new AdminAuditLogQueryDto(), { page: 3 });
      const result = await controller.getAuditLog(query);

      expect(auditLogService.findAll).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });

    it('delegates with limit only when page is omitted', async () => {
      const expected = {
        data: [],
        total: 0,
        page: 1,
        limit: 15,
        totalPages: 0,
        hasNextPage: false,
      };
      auditLogService.findAll.mockResolvedValue(expected);

      const query = Object.assign(new AdminAuditLogQueryDto(), { limit: 15 });
      const result = await controller.getAuditLog(query);

      expect(auditLogService.findAll).toHaveBeenCalledWith(query);
      expect(result).toBe(expected);
    });
  });

  describe('exportAuditLog', () => {
    it('sets response headers and returns CSV content', async () => {
      const csvData =
        'id,action,adminAddress,entityType,entityId,details,occurredAt\n1,TEST,G1,escrow,e1,{},2026-01-01T00:00:00.000Z';
      auditLogService.exportCsv.mockResolvedValue(csvData);

      const query = new AdminAuditLogQueryDto();
      const setHeader = jest.fn();
      const mockRes = { setHeader } as unknown as import('express').Response;

      const result = await controller.exportAuditLog(query, mockRes);

      expect(auditLogService.exportCsv).toHaveBeenCalledWith(query);
      expect(setHeader).toHaveBeenCalledWith(
        'Content-Type',
        'text/csv; charset=utf-8',
      );
      expect(setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        'attachment; filename="audit-log.csv"',
      );
      expect(result).toBe(csvData);
    });
  });
});
