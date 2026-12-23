import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DisputeService } from './dispute.service';
import { AdminDisputesQueryDto } from './dto/admin-disputes-query.dto';
import { EscrowRepository } from '../../escrow/escrow.repository';
import { ContractService } from '../../stellar/contract.service';
import { DisputeRepository } from '../../dispute/dispute.repository';
import { ConfigService } from '../../config/config.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { DisputeMessageService } from '../../dispute/dispute-message.service';
import type { DisputeRecord } from '../../prisma/prisma.service';

const VENDOR = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const BUYER = 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ';

function makeService() {
  const disputeRepository = {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    getStats: jest.fn(),
    findFirst: jest.fn(),
    update: jest.fn(),
  } as unknown as jest.Mocked<DisputeRepository>;

  const service = new DisputeService(
    {} as EscrowRepository,
    {} as ContractService,
    disputeRepository,
    {} as ConfigService,
    {} as NotificationsService,
    {} as DisputeMessageService,
  );
  return { service, disputeRepository };
}

describe('AdminDisputesQueryDto (issue #1295)', () => {
  it('accepts valid filter and sort parameters', async () => {
    const dto = plainToInstance(AdminDisputesQueryDto, {
      status: 'OPEN',
      vendorAddress: VENDOR,
      buyerAddress: BUYER,
      reason: 'ITEM_NOT_RECEIVED',
      from: '2026-05-01',
      to: '2026-05-31',
      sort: 'asc',
      page: 1,
      limit: 20,
    });
    const errors = await validate(dto);
    expect(errors).toHaveLength(0);
  });

  it('rejects invalid sort direction and invalid addresses', async () => {
    const dto = plainToInstance(AdminDisputesQueryDto, {
      vendorAddress: 'NOT_A_STELLAR_KEY',
      buyerAddress: 'ALSO_INVALID',
      sort: 'newest',
    });
    const errors = await validate(dto);
    const props = errors.map((e) => e.property);
    expect(props).toEqual(
      expect.arrayContaining(['vendorAddress', 'buyerAddress', 'sort']),
    );
  });
});

describe('DisputeService.getDisputes (issue #1295)', () => {
  it('defaults to createdAt desc with undefined where when no filters are passed', async () => {
    const { service, disputeRepository } = makeService();

    await service.getDisputes({});

    expect(disputeRepository.findMany).toHaveBeenCalledWith({
      where: undefined,
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 20,
    });
    expect(disputeRepository.count).toHaveBeenCalledWith(undefined);
  });

  it('passes vendorAddress, buyerAddress, reason, status, and sort asc to both findMany and count', async () => {
    const { service, disputeRepository } = makeService();
    disputeRepository.count.mockResolvedValue(3);

    const result = await service.getDisputes({
      status: 'OPEN',
      vendorAddress: VENDOR,
      buyerAddress: BUYER,
      reason: 'DAMAGED',
      sort: 'asc',
      page: 2,
      limit: 10,
    });

    const expectedWhere = {
      status: 'OPEN',
      reason: 'DAMAGED',
      escrow: { vendorAddress: VENDOR, buyerAddress: BUYER },
    };
    expect(disputeRepository.findMany).toHaveBeenCalledWith({
      where: expectedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 10,
      take: 10,
    });
    expect(disputeRepository.count).toHaveBeenCalledWith(expectedWhere);
    expect(result.total).toBe(3);
  });

  it('sorts by escrow amount, applies minAmount, and includes ageHours', async () => {
    const { service, disputeRepository } = makeService();
    const createdAt = new Date(Date.now() - 3.5 * 60 * 60 * 1000);
    disputeRepository.findMany.mockResolvedValue([
      { id: 'd1', createdAt } as DisputeRecord,
    ]);

    const result = await service.getDisputes({
      sort: 'amount',
      direction: 'asc',
      minAmount: 25,
    });

    expect(disputeRepository.findMany).toHaveBeenCalledWith({
      where: { escrow: { amount: { gte: 25 } } },
      orderBy: { escrow: { amount: 'asc' } },
      skip: 0,
      take: 20,
    });
    expect(result.data[0]?.ageHours).toBeCloseTo(3.5, 1);
  });

  it('keeps legacy sort direction values working', async () => {
    const { service, disputeRepository } = makeService();

    await service.getDisputes({ sort: 'asc' });

    expect(disputeRepository.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
    );
  });

  it('validates amount sorting and positive minimum amounts', async () => {
    const valid = plainToInstance(AdminDisputesQueryDto, {
      sort: 'amount',
      direction: 'asc',
      minAmount: '0.25',
    });
    expect(await validate(valid)).toHaveLength(0);

    const invalid = plainToInstance(AdminDisputesQueryDto, {
      sort: 'amount',
      minAmount: '0',
    });
    expect((await validate(invalid)).map((error) => error.property)).toContain(
      'minAmount',
    );
  });

  it('delegates statistics with validated date bounds', async () => {
    const { service, disputeRepository } = makeService();
    const stats = {
      countsByStatus: {
        OPEN: 0,
        UNDER_REVIEW: 0,
        RESOLVED: 0,
        CANCELLED: 0,
        ABANDONED: 0,
      },
      openDisputeAgeHours: { median: null, p90: null },
      medianResolutionHoursLast30Days: null,
      resolutionOutcomes: { release: 0, refund: 0 },
    };
    disputeRepository.getStats.mockResolvedValue(stats);

    await expect(
      service.getDisputeStats({ from: '2026-05-01', to: '2026-05-02' }),
    ).resolves.toBe(stats);
    expect(disputeRepository.getStats).toHaveBeenCalledWith(
      {
        gte: new Date('2026-05-01T00:00:00.000Z'),
        lt: new Date('2026-05-03T00:00:00.000Z'),
      },
      expect.any(Date),
    );
  });

  it('rejects reversed statistics date bounds before querying the repository', async () => {
    const { service, disputeRepository } = makeService();

    await expect(
      service.getDisputeStats({ from: '2026-05-10', to: '2026-05-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(disputeRepository.getStats).not.toHaveBeenCalled();
  });

  it('treats date-only `to` as inclusive of the entire UTC day', async () => {
    const { service, disputeRepository } = makeService();

    await service.getDisputes({ from: '2026-05-01', to: '2026-05-01' });

    expect(disputeRepository.findMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          gte: new Date('2026-05-01T00:00:00.000Z'),
          lt: new Date('2026-05-02T00:00:00.000Z'),
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 20,
    });
  });

  it('uses inclusive lte when `to` includes a time component', async () => {
    const { service, disputeRepository } = makeService();

    await service.getDisputes({
      from: '2026-05-01T08:00:00.000Z',
      to: '2026-05-01T18:00:00.000Z',
    });

    expect(disputeRepository.findMany).toHaveBeenCalledWith({
      where: {
        createdAt: {
          gte: new Date('2026-05-01T08:00:00.000Z'),
          lte: new Date('2026-05-01T18:00:00.000Z'),
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 20,
    });
  });

  it('rejects a reversed date range with BadRequestException (400)', async () => {
    const { service, disputeRepository } = makeService();

    await expect(
      service.getDisputes({ from: '2026-05-10', to: '2026-05-01' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(disputeRepository.findMany).not.toHaveBeenCalled();
  });
});
