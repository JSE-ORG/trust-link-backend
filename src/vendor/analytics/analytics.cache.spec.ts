import { AnalyticsService } from './analytics.service';
import { AnalyticsRepository } from './analytics.repository';
import { CacheService } from '../../cache/cache.service';
import { ConfigService } from '../../config/config.service';

describe('AnalyticsService caching (issue #1294)', () => {
  let cache: CacheService;

  beforeEach(() => {
    // No REDIS_URL -> uses CacheService in-memory fallback.
    cache = new CacheService();
  });

  afterEach(async () => {
    await cache.onModuleDestroy();
  });

  function makeRepo(): jest.Mocked<AnalyticsRepository> {
    return {
      aggregateDailyVolume: jest.fn().mockResolvedValue([]),
      getEscrowStateGroups: jest.fn().mockResolvedValue([]),
      getAverageShippingAndDeliveryTimes: jest.fn().mockResolvedValue({
        averageHoursToShip: null,
        averageHoursToDeliver: null,
      }),
      findNotificationChannels: jest.fn().mockResolvedValue(['EMAIL']),
      getVolumeByCurrency: jest.fn().mockResolvedValue([]),
      getTopItems: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AnalyticsRepository>;
  }

  it('serves a second getTransactionStats call within TTL without querying the repository', async () => {
    const repo = makeRepo();
    const config = {
      get: jest.fn().mockReturnValue(60),
    } as unknown as ConfigService;
    const service = new AnalyticsService(repo, cache, config);

    const first = await service.getTransactionStats('VENDOR_A', {
      from: '2026-05-01',
      to: '2026-05-31',
    });
    const second = await service.getTransactionStats('VENDOR_A', {
      from: '2026-05-01',
      to: '2026-05-31',
    });

    expect(second).toEqual(first);
    expect(repo.getEscrowStateGroups).toHaveBeenCalledTimes(1);
    expect(repo.getAverageShippingAndDeliveryTimes).toHaveBeenCalledTimes(1);
    expect(repo.findNotificationChannels).toHaveBeenCalledTimes(1);
  });

  it('does not share getTransactionStats cache entries across different vendors or ranges', async () => {
    const repo = makeRepo();
    const service = new AnalyticsService(repo, cache);

    await service.getTransactionStats('VENDOR_A', { from: '2026-05-01' });
    await service.getTransactionStats('VENDOR_A', { from: '2026-06-01' });
    await service.getTransactionStats('VENDOR_B', { from: '2026-05-01' });

    expect(repo.getEscrowStateGroups).toHaveBeenCalledTimes(3);
  });

  it('serves a second getDailyVolumeChart call within TTL without querying the repository', async () => {
    const repo = makeRepo();
    const service = new AnalyticsService(repo, cache);

    const first = await service.getDailyVolumeChart(
      'VENDOR_A',
      30,
      'UTC',
      'day',
    );
    const second = await service.getDailyVolumeChart(
      'VENDOR_A',
      30,
      'UTC',
      'day',
    );

    expect(second).toEqual(first);
    expect(repo.aggregateDailyVolume).toHaveBeenCalledTimes(1);
  });

  it('does not share getDailyVolumeChart cache entries across different query parameters', async () => {
    const repo = makeRepo();
    const service = new AnalyticsService(repo, cache);

    await service.getDailyVolumeChart('VENDOR_A', 30, 'UTC', 'day');
    await service.getDailyVolumeChart('VENDOR_A', 7, 'UTC', 'day');
    await service.getDailyVolumeChart('VENDOR_A', 30, 'Africa/Lagos', 'day');
    await service.getDailyVolumeChart('VENDOR_A', 30, 'UTC', 'week');
    await service.getDailyVolumeChart('VENDOR_B', 30, 'UTC', 'day');

    expect(repo.aggregateDailyVolume).toHaveBeenCalledTimes(5);
  });
});
