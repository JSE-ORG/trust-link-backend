import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { DateRangeFilter } from '../../common/date-range';

/** One row of the `escrow.groupBy({ by: ['state'] })` result. */
export interface EscrowStateGroup {
  state: string;
  _count: number;
}

/** Bucket size for the admin stats chart. */
export type ChartInterval = 'day' | 'week' | 'month';

/** One row returned by the admin stats chart raw aggregation query. */
export interface DailyAdminStatsRow {
  date: Date | string;
  escrowsCreated: bigint | number | string;
  volume: number | string;
  completed: bigint | number | string;
  disputed: bigint | number | string;
}

/** Escrow volume for one currency. */
export interface CurrencyVolume {
  currency: string;
  total: number;
  count: number;
  average: number;
}

/** Raw aggregates behind the admin dashboard response. */
export interface AdminStatsTotals {
  totalVolume: number;
  volumeByCurrency: CurrencyVolume[];
  stateGroups: EscrowStateGroup[];
  uniqueVendors: number;
  uniqueBuyers: number;
}

/**
 * Aggregates the platform totals behind the admin dashboard
 * (R-DB-02, issue #846 — the queries moved here from the service).
 *
 * Keeping the aggregation in one repository is what lets the dashboard load
 * every number from a single round of parallel queries, and keeps the
 * "distinct participants" caveat documented next to the query that produced it.
 */
@Injectable()
export class AdminStatsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs the dashboard's aggregate queries in parallel and returns raw
   * shapes; the service composes them into the response DTO.
   */
  async collectTotals(range?: DateRangeFilter): Promise<AdminStatsTotals> {
    type CountRow = [{ count: bigint }];
    const where = range ? { createdAt: range } : undefined;

    const [aggregation, stateGroups, vendorCountRows, buyerCountRows] =
      await Promise.all([
        this.prisma.escrow.aggregate({
          _sum: { amount: true },
          where,
        }),
        this.prisma.escrow.groupBy({
          by: ['state'],
          _count: true,
          where,
        }),
        // COUNT(DISTINCT ...) in SQL — avoids transferring one row per escrow
        // just to count distinct addresses (issue #1055).
        this.prisma.$queryRaw<CountRow>`
          SELECT COUNT(DISTINCT "vendorAddress")::bigint AS count FROM "Escrow"
          WHERE TRUE
            ${range?.gte ? Prisma.sql`AND "createdAt" >= ${range.gte}` : Prisma.empty}
            ${range?.lte ? Prisma.sql`AND "createdAt" <= ${range.lte}` : Prisma.empty}
            ${range?.lt ? Prisma.sql`AND "createdAt" < ${range.lt}` : Prisma.empty}
        `,
        this.prisma.$queryRaw<CountRow>`
          SELECT COUNT(DISTINCT "buyerAddress")::bigint AS count FROM "Escrow"
          WHERE TRUE
            ${range?.gte ? Prisma.sql`AND "createdAt" >= ${range.gte}` : Prisma.empty}
            ${range?.lte ? Prisma.sql`AND "createdAt" <= ${range.lte}` : Prisma.empty}
            ${range?.lt ? Prisma.sql`AND "createdAt" < ${range.lt}` : Prisma.empty}
        `,
      ]);

    const byCurrency = await this.prisma.escrow.groupBy({
      by: ['currency'],
      where,
      _sum: { amount: true },
      _count: true,
    });

    return {
      totalVolume: Number(aggregation._sum?.amount ?? 0),
      volumeByCurrency: byCurrency.map((row) => ({
        currency: row.currency,
        total: Number(row._sum?.amount ?? 0),
        count: row._count,
        average:
          row._count > 0 ? Number(row._sum?.amount ?? 0) / row._count : 0,
      })),
      stateGroups: stateGroups,
      uniqueVendors: Number(vendorCountRows[0]?.count ?? 0),
      uniqueBuyers: Number(buyerCountRows[0]?.count ?? 0),
    };
  }

  /** Counts every dispute on the platform. */
  countDisputes(): Promise<number> {
    return this.prisma.dispute.count();
  }

  /**
   * Counts disputes still awaiting resolution — `OPEN` or `UNDER_REVIEW`,
   * the two statuses an admin has to act on.
   */
  countOpenDisputes(openStatuses: readonly string[]): Promise<number> {
    return this.prisma.dispute.count({
      where: {
        status: { in: [...openStatuses] },
      },
    });
  }

  /**
   * Aggregates platform stats (escrows created, volume, completed, disputed)
   * into `interval` buckets in `timezone`, covering the last `days` local days
   * up to today. `generate_series` emits every bucket, so empty ones come back
   * as zero rows instead of being filled in application code (#1314).
   */
  async aggregateChartStats(
    days: number,
    interval: ChartInterval,
    timezone: string,
  ): Promise<DailyAdminStatsRow[]> {
    return this.prisma.$queryRaw<DailyAdminStatsRow[]>`
      WITH window_start AS (
        SELECT ((now() AT TIME ZONE ${timezone})::date - (${days}::int - 1))::timestamp AS local_start
      ),
      buckets AS (
        SELECT generate_series(
          DATE_TRUNC(${interval}::text, (SELECT local_start FROM window_start)),
          DATE_TRUNC(${interval}::text, (now() AT TIME ZONE ${timezone})),
          ('1 ' || ${interval}::text)::interval
        )::date AS date
      ),
      totals AS (
        SELECT
          DATE_TRUNC(${interval}::text, ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date AS date,
          COUNT(*)::bigint AS "escrowsCreated",
          COALESCE(SUM("amount"), 0)::float AS volume,
          SUM(CASE WHEN "state" IN ('COMPLETED', 'RELEASED') THEN 1 ELSE 0 END)::bigint AS completed,
          SUM(CASE WHEN "state" = 'DISPUTED' OR "disputeId" IS NOT NULL THEN 1 ELSE 0 END)::bigint AS disputed
        FROM "Escrow"
        WHERE "createdAt" >= ((SELECT local_start FROM window_start) AT TIME ZONE ${timezone}) AT TIME ZONE 'UTC'
        GROUP BY 1
      )
      SELECT
        b.date,
        COALESCE(t."escrowsCreated", 0)::bigint AS "escrowsCreated",
        COALESCE(t.volume, 0)::float AS volume,
        COALESCE(t.completed, 0)::bigint AS completed,
        COALESCE(t.disputed, 0)::bigint AS disputed
      FROM buckets b
      LEFT JOIN totals t ON t.date = b.date
      ORDER BY b.date ASC
    `;
  }

  /**
   * Issue #1420 — Calculates median and p90 hours from fundedAt to shippedAt
   * for escrows that have both timestamps.
   */
  async getFulfilmentSpeedStats(
    range?: DateRangeFilter,
  ): Promise<{ median: number | null; p90: number | null }> {
    type PercentileRow = [{ median: number | null; p90: number | null }];
    const where = range ? { createdAt: range } : undefined;

    const rows = await this.prisma.$queryRaw<PercentileRow>`
      SELECT
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("shippedAt" - "fundedAt")) / 3600)::float AS median,
        PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("shippedAt" - "fundedAt")) / 3600)::float AS p90
      FROM "Escrow"
      WHERE "fundedAt" IS NOT NULL
        AND "shippedAt" IS NOT NULL
        ${range?.gte ? Prisma.sql`AND "createdAt" >= ${range.gte}` : Prisma.empty}
        ${range?.lte ? Prisma.sql`AND "createdAt" <= ${range.lte}` : Prisma.empty}
        ${range?.lt ? Prisma.sql`AND "createdAt" < ${range.lt}` : Prisma.empty}
    `;

    const row = rows[0];
    return {
      median: row?.median ?? null,
      p90: row?.p90 ?? null,
    };
  }

  /**
   * Issue #1420 — Calculates median and p90 hours from shippedAt to deliveredAt
   * for escrows that have both timestamps.
   */
  async getDeliverySpeedStats(
    range?: DateRangeFilter,
  ): Promise<{ median: number | null; p90: number | null }> {
    type PercentileRow = [{ median: number | null; p90: number | null }];
    const where = range ? { createdAt: range } : undefined;

    const rows = await this.prisma.$queryRaw<PercentileRow>`
      SELECT
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("deliveredAt" - "shippedAt")) / 3600)::float AS median,
        PERCENTILE_CONT(0.9) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM ("deliveredAt" - "shippedAt")) / 3600)::float AS p90
      FROM "Escrow"
      WHERE "shippedAt" IS NOT NULL
        AND "deliveredAt" IS NOT NULL
        ${range?.gte ? Prisma.sql`AND "createdAt" >= ${range.gte}` : Prisma.empty}
        ${range?.lte ? Prisma.sql`AND "createdAt" <= ${range.lte}` : Prisma.empty}
        ${range?.lt ? Prisma.sql`AND "createdAt" < ${range.lt}` : Prisma.empty}
    `;

    const row = rows[0];
    return {
      median: row?.median ?? null,
      p90: row?.p90 ?? null,
    };
  }
}
