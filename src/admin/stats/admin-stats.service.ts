import { Injectable, Optional } from '@nestjs/common';
import { CacheService } from '../../cache/cache.service';
import { ConfigService } from '../../config/config.service';
import { DisputeStatusEnum } from '../../common/enums/escrow-state.enum';
import { resolveDateRange } from '../../common/date-range';
import { AdminStatsRepository, ChartInterval } from './admin-stats.repository';
import { AdminStatsDto } from './dto/admin-stats.dto';
import { AdminStatsChartBucketDto } from './dto/admin-stats-chart-bucket.dto';

/** Dispute statuses an admin still has to act on. */
const OPEN_DISPUTE_STATUSES: readonly string[] = [
  DisputeStatusEnum.OPEN,
  DisputeStatusEnum.UNDER_REVIEW,
];

@Injectable()
export class AdminStatsService {
  constructor(
    private readonly stats: AdminStatsRepository,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private get cacheTtlSeconds(): number {
    return this.config?.get<number>('ANALYTICS_CACHE_TTL_SECONDS') ?? 60;
  }

  /**
   * Aggregates escrow, volume, participant, and dispute totals for admins.
   *
   * The queries live in {@link AdminStatsRepository} (R-DB-02, issue #846);
   * this composes them into the dashboard's response shape.
   */
  async getStats(range?: {
    from?: string;
    to?: string;
  }): Promise<AdminStatsDto> {
    const createdAtFilter = resolveDateRange(range?.from, range?.to);
    const cacheKey = createdAtFilter
      ? `admin:stats:${range?.from ?? ''}:${range?.to ?? ''}`
      : 'admin:stats';
    const cached = await this.cache?.get<AdminStatsDto>(cacheKey);
    if (cached) {
      return cached;
    }

    const [totals, totalDisputes, openDisputes, fulfilmentSpeed, deliverySpeed] =
      await Promise.all([
        this.stats.collectTotals(createdAtFilter),
        this.stats.countDisputes(),
        this.stats.countOpenDisputes(OPEN_DISPUTE_STATUSES),
        this.stats.getFulfilmentSpeedStats(createdAtFilter),
        this.stats.getDeliverySpeedStats(createdAtFilter),
      ]);

    const totalEscrows = totals.stateGroups.reduce(
      (sum, group) => sum + group._count,
      0,
    );
    const totalVolume = totals.totalVolume;
    const averageEscrowAmount =
      totalEscrows > 0 ? totalVolume / totalEscrows : 0;

    const escrowsByState: Record<string, number> = {};
    for (const group of totals.stateGroups) {
      escrowsByState[group.state] = group._count;
    }

    const result: AdminStatsDto = {
      totalEscrows,
      totalVolume,
      volumeByCurrency: totals.volumeByCurrency,
      escrowsByState,
      uniqueVendors: totals.uniqueVendors,
      uniqueBuyers: totals.uniqueBuyers,
      totalDisputes,
      openDisputes,
      averageEscrowAmount,
      medianFulfilmentHours: fulfilmentSpeed.median,
      p90FulfilmentHours: fulfilmentSpeed.p90,
      medianDeliveryHours: deliverySpeed.median,
      p90DeliveryHours: deliverySpeed.p90,
    };
    await this.cache?.set(cacheKey, result, this.cacheTtlSeconds);
    return result;
  }

  /**
   * Retrieves platform statistics (escrows created, volume, completed,
   * disputed) for the last `days` days (1-365, default 30), bucketed by
   * `interval` in the IANA `timezone`. Buckets and zero-filling happen in SQL.
   */
  async getChart(
    days: number = 30,
    interval: ChartInterval = 'day',
    timezone: string = 'UTC',
  ): Promise<AdminStatsChartBucketDto[]> {
    const clampedDays = Math.min(365, Math.max(1, Math.floor(days || 30)));
    const cacheKey = `admin:stats:chart:${clampedDays}:${interval}:${timezone}`;
    const cached = await this.cache?.get<AdminStatsChartBucketDto[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const rows = await this.stats.aggregateChartStats(
      clampedDays,
      interval,
      timezone,
    );
    const buckets: AdminStatsChartBucketDto[] = rows.map((row) => ({
      date: this.toDateKey(row.date),
      escrowsCreated: Number(row.escrowsCreated),
      volume: Number(row.volume),
      completed: Number(row.completed),
      disputed: Number(row.disputed),
    }));

    await this.cache?.set(cacheKey, buckets, this.cacheTtlSeconds);
    return buckets;
  }

  private toDateKey(value: string | Date): string {
    if (value instanceof Date) {
      return value.toISOString().slice(0, 10);
    }
    return String(value).slice(0, 10);
  }
}
