import { AdminStatsService } from './admin-stats.service';
import { AdminStatsRepository } from './admin-stats.repository';
import { CacheService } from '../../cache/cache.service';
import { ConfigService } from '../../config/config.service';

describe('AdminStatsService caching (issue #1294)', () => {
  let cache: CacheService;

  beforeEach(() => {
    // No REDIS_URL -> uses CacheService in-memory fallback.
    cache = new CacheService();
  });

  afterEach(async () => {
    await cache.onModuleDestroy();
  });

  function makeRepo(): jest.Mocked<AdminStatsRepository> {
    return {
      collectTotals: jest.fn().mockResolvedValue({
        stateGroups: [{ state: 'COMPLETED', _count: 5 }],
        totalVolume: 500,
        volumeByCurrency: { USDC: 500 },
        uniqueVendors: 2,
        uniqueBuyers: 3,
      }),
      countDisputes: jest.fn().mockResolvedValue(1),
      countOpenDisputes: jest.fn().mockResolvedValue(1),
      aggregateChartStats: jest.fn().mockResolvedValue([]),
    } as unknown as jest.Mocked<AdminStatsRepository>;
  }

  it('serves a second getStats call within TTL without running repository queries', async () => {
    const repo = makeRepo();
    const config = {
      get: jest.fn().mockReturnValue(60),
    } as unknown as ConfigService;
    const service = new AdminStatsService(repo, cache, config);

    const first = await service.getStats();
    const second = await service.getStats();

    expect(second).toEqual(first);
    expect(repo.collectTotals).toHaveBeenCalledTimes(1);
    expect(repo.countDisputes).toHaveBeenCalledTimes(1);
    expect(repo.countOpenDisputes).toHaveBeenCalledTimes(1);
  });

  it('serves a second getChart call within TTL without querying and isolates different params', async () => {
    const repo = makeRepo();
    const service = new AdminStatsService(repo, cache);

    const first30 = await service.getChart(30);
    const second30 = await service.getChart(30);
    await service.getChart(7);
    await service.getChart(30, 'week');
    await service.getChart(30, 'day', 'Africa/Lagos');

    expect(second30).toEqual(first30);
    expect(repo.aggregateChartStats).toHaveBeenCalledTimes(4);
  });
});
