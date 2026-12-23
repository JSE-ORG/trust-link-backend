/**
 * Tests for AnalyticsService branches (issue #1127).
 *
 * Covers: toDateKey (Date vs string), getTransactionStats zero groups,
 * getTransactionStats null channels → DEFAULT_NOTIFICATION_CHANNELS,
 * rate calculation when totalTransactions > 0.
 */

import { Prisma } from '@prisma/client';
import { AnalyticsService } from './analytics.service';
import { AnalyticsRepository } from './analytics.repository';
import { DEFAULT_NOTIFICATION_CHANNELS } from '../vendor.constants';

type Priv = Record<string, (...args: unknown[]) => unknown>;

function makeService(
  repo: Partial<jest.Mocked<AnalyticsRepository>>,
): AnalyticsService {
  return new AnalyticsService(repo as unknown as AnalyticsRepository);
}

describe('AnalyticsService.toDateKey', () => {
  let svc: AnalyticsService;
  beforeEach(() => {
    svc = makeService({
      aggregateDailyVolume: jest.fn().mockResolvedValue([]),
    });
  });

  it('slices ISO string from a Date instance', () => {
    const d = new Date('2024-03-15T12:00:00.000Z');
    expect((svc as unknown as Priv)['toDateKey'](d)).toBe('2024-03-15');
  });

  it('slices first 10 chars from a plain string', () => {
    expect((svc as unknown as Priv)['toDateKey']('2024-03-15T00:00:00')).toBe(
      '2024-03-15',
    );
  });
});

describe('AnalyticsService.getTransactionStats', () => {
  it('returns all-zero stats when there are no escrow groups', async () => {
    const repo = {
      getEscrowStateGroups: jest.fn().mockResolvedValue([]),
      findNotificationChannels: jest.fn().mockResolvedValue(['EMAIL']),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const result = await svc.getTransactionStats('VENDOR');
    expect(result.stats.totalTransactions).toBe(0);
    expect(result.stats.completionRate).toBe(0);
  });

  it('uses DEFAULT_NOTIFICATION_CHANNELS when findNotificationChannels returns null', async () => {
    const repo = {
      getEscrowStateGroups: jest.fn().mockResolvedValue([]),
      findNotificationChannels: jest.fn().mockResolvedValue(null),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const result = await svc.getTransactionStats('VENDOR');
    const emailEnabled = result.channels.email.notificationsEnabled;
    expect(emailEnabled).toBe(DEFAULT_NOTIFICATION_CHANNELS.includes('EMAIL'));
  });

  it('calculates rates when there are transactions', async () => {
    const groups = [
      {
        state: 'COMPLETED',
        _count: 3,
        _sum: { amount: new Prisma.Decimal(300) },
      },
      {
        state: 'DISPUTED',
        _count: 1,
        _sum: { amount: new Prisma.Decimal(100) },
      },
    ];
    const repo = {
      getEscrowStateGroups: jest.fn().mockResolvedValue(groups),
      findNotificationChannels: jest.fn().mockResolvedValue(null),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const result = await svc.getTransactionStats('VENDOR');
    expect(result.stats.completionRate).toBeGreaterThan(0);
    expect(result.stats.averageTransactionValue).toBeGreaterThan(0);
  });
  it('includes speed metrics from getAverageShippingAndDeliveryTimes (issue #1154)', async () => {
    const repo = {
      getEscrowStateGroups: jest.fn().mockResolvedValue([]),
      findNotificationChannels: jest.fn().mockResolvedValue(null),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: 4.5,
        averageHoursToDeliver: 12.3,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const result = await svc.getTransactionStats('VENDOR');
    expect(result.stats.averageHoursToShip).toBe(4.5);
    expect(result.stats.averageHoursToDeliver).toBe(12.3);
  });

  it('treats null _sum.amount as zero via decimalAdd null branch', async () => {
    const groups = [
      {
        state: 'CREATED',
        _count: 2,
        _sum: { amount: null },
      },
      {
        state: 'COMPLETED',
        _count: 1,
        _sum: { amount: new Prisma.Decimal(150) },
      },
    ];
    const repo = {
      getEscrowStateGroups: jest.fn().mockResolvedValue(groups),
      findNotificationChannels: jest.fn().mockResolvedValue(null),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const result = await svc.getTransactionStats('VENDOR');
    expect(result.stats.totalVolume).toBe(150);
    expect(result.stats.activeVolume).toBe(0);
    expect(result.stats.totalTransactions).toBe(3);
  });
});

describe('AnalyticsService.getDailyVolumeChart interval bucketing', () => {
  it('fills week gaps starting on the Monday on or before the window start', async () => {
    // 2024-03-06 is a Wednesday -> Monday is 2024-03-04
    // 2024-03-24 is a Sunday -> Monday is 2024-03-18 (exercises dayOfWeek === 0 branch)
    const repo = {
      aggregateDailyVolume: jest.fn().mockResolvedValue([
        {
          date: '2024-03-11',
          totalVolume: 250,
          transactionCount: 2,
          completedCount: 1,
          disputedCount: 0,
        },
      ]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const res = await svc.getDailyVolumeChart('VENDOR', 30, 'UTC', 'week', {
      from: '2024-03-06',
      to: '2024-03-24',
    });

    expect(res.data.map((d) => d.date)).toEqual([
      '2024-03-04',
      '2024-03-11',
      '2024-03-18',
    ]);
    expect(res.data[0].totalVolume).toBe(0);
    expect(res.data[1].totalVolume).toBe(250);
    expect(res.data[2].totalVolume).toBe(0);
  });

  it('fills week gaps when window starts on Sunday', async () => {
    // 2024-03-10 is a Sunday -> Monday is 2024-03-04 (exercises start dayOfWeek === 0 branch)
    const repo = {
      aggregateDailyVolume: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const res = await svc.getDailyVolumeChart('VENDOR', 30, 'UTC', 'week', {
      from: '2024-03-10',
      to: '2024-03-12',
    });

    expect(res.data.map((d) => d.date)).toEqual(['2024-03-04', '2024-03-11']);
  });

  it('fills month gaps stepping cleanly across a year end', async () => {
    const repo = {
      aggregateDailyVolume: jest.fn().mockResolvedValue([
        {
          date: new Date('2024-12-01T00:00:00.000Z'),
          totalVolume: 500,
          transactionCount: 5,
          completedCount: 5,
          disputedCount: 0,
        },
      ]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
    const svc = makeService(repo);

    const res = await svc.getDailyVolumeChart('VENDOR', 90, 'UTC', 'month', {
      from: '2024-11-15',
      to: '2025-02-10',
    });

    expect(res.data.map((d) => d.date)).toEqual([
      '2024-11-01',
      '2024-12-01',
      '2025-01-01',
      '2025-02-01',
    ]);
    expect(res.data[1].totalVolume).toBe(500);
    expect(res.data[2].totalVolume).toBe(0);
  });
});

describe('AnalyticsService.getTransactionStats topItems (issue #1431)', () => {
  function topItemRow(
    itemRef: string,
    itemName: string,
    itemCompletedCount: number,
    currency: string,
    currencyCount: number,
    currencyTotal: string,
  ) {
    return {
      itemRef,
      itemName,
      itemCompletedCount,
      currency,
      currencyCount,
      currencyTotal,
    };
  }

  function repoWithTopItems(
    rows: ReturnType<typeof topItemRow>[],
  ): jest.Mocked<AnalyticsRepository> {
    return {
      getEscrowStateGroups: jest.fn().mockResolvedValue([]),
      findNotificationChannels: jest.fn().mockResolvedValue(null),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue(rows),
    } as unknown as jest.Mocked<AnalyticsRepository>;
  }

  it('returns an empty list when the vendor has no completed escrows', async () => {
    const svc = makeService(repoWithTopItems([]));

    const { stats } = await svc.getTransactionStats('VENDOR');
    expect(stats.topItems).toEqual([]);
  });

  it('keeps currencies apart within one item and never sums them together', async () => {
    const svc = makeService(
      repoWithTopItems([
        topItemRow('SKU-1', 'Jacket', 3, 'USDC', 2, '150.5'),
        topItemRow('SKU-1', 'Jacket', 3, 'EURC', 1, '40'),
      ]),
    );

    const { stats } = await svc.getTransactionStats('VENDOR');
    expect(stats.topItems).toEqual([
      {
        itemRef: 'SKU-1',
        itemName: 'Jacket',
        completedCount: 3,
        volumeByCurrency: [
          { currency: 'USDC', count: 2, total: 150.5 },
          { currency: 'EURC', count: 1, total: 40 },
        ],
      },
    ]);
  });

  it('keeps the repository ranking order and does not re-sort items', async () => {
    const svc = makeService(
      repoWithTopItems([
        topItemRow('SKU-B', 'Mug', 5, 'USD', 5, '50'),
        topItemRow('SKU-A', 'Lamp', 2, 'USD', 2, '400'),
      ]),
    );

    const { stats } = await svc.getTransactionStats('VENDOR');
    expect(stats.topItems.map((item) => item.itemRef)).toEqual([
      'SKU-B',
      'SKU-A',
    ]);
  });

  it('uses the item name from the repository row and converts totals exactly', async () => {
    const svc = makeService(
      repoWithTopItems([
        topItemRow('SKU-9', 'Latest Name', 2, 'USDC', 2, '0.1'),
        topItemRow('SKU-9', 'Latest Name', 2, 'USDC', 2, '0.1'),
      ]),
    );

    const { stats } = await svc.getTransactionStats('VENDOR');
    expect(stats.topItems[0].itemName).toBe('Latest Name');
    // Two rows for the same item and currency are kept as given, each exact.
    expect(stats.topItems[0].volumeByCurrency).toHaveLength(2);
    expect(stats.topItems[0].volumeByCurrency[0].total).toBe(0.1);
  });

  it('lists at most 10 items even if the repository returns more', async () => {
    const rows = Array.from({ length: 12 }, (_, i) =>
      topItemRow(`SKU-${i}`, `Item ${i}`, 12 - i, 'USD', 1, '10'),
    );
    const svc = makeService(repoWithTopItems(rows));

    const { stats } = await svc.getTransactionStats('VENDOR');
    expect(stats.topItems).toHaveLength(10);
    expect(stats.topItems[9].itemRef).toBe('SKU-9');
  });

  it('passes the requested range and the 10-item limit to the repository', async () => {
    const repo = repoWithTopItems([]);
    const svc = makeService(repo);

    await svc.getTransactionStats('VENDOR', {
      from: '2026-05-01',
      to: '2026-05-31',
    });

    expect(repo.getTopItems).toHaveBeenCalledWith(
      'VENDOR',
      {
        gte: new Date('2026-05-01'),
        lt: new Date('2026-06-01T00:00:00.000Z'),
      },
      10,
    );
  });
});
