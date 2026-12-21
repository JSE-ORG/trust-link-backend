import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** One row returned by the volume raw aggregation query. */
export interface DailyVolumeAggRow {
  date: string | Date;
  totalVolume: number | string;
  transactionCount: number | string;
  completedCount: number | string;
  disputedCount: number | string;
}

/** One row of the `escrow.groupBy({ by: ['state'] })` aggregation result. */
export interface AnalyticsEscrowStateGroup {
  state: string;
  _count?: number | { _all?: number };
  _sum?: { amount?: Prisma.Decimal | null } | null;
}

/** Result of SQL aggregation for shipping and delivery times (issue #1154). */
export interface ShippingAndDeliveryTimes {
  averageHoursToShip: number | null;
  averageHoursToDeliver: number | null;
}

/** One (item, currency) row from {@link AnalyticsRepository.getTopItems}. */
export interface TopItemRow {
  itemRef: string;
  itemName: string;
  itemCompletedCount: number | string | bigint;
  currency: string;
  currencyCount: number | string | bigint;
  currencyTotal: Prisma.Decimal | number | string;
}

/** Escrow volume for one currency, matching the admin stats shape. */
export interface VendorCurrencyVolume {
  currency: string;
  total: number;
  count: number;
  average: number;
}

/**
 * Repository owning all analytics database operations (R-DB-02, issue #942).
 *
 * Services must not call Prisma directly. Moving raw SQL aggregates and group-by
 * queries here decouples business analytics calculations from database access.
 */
@Injectable()
export class AnalyticsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Retrieves transaction volume aggregations for a vendor within the given date window, timezone, and interval.
   * Uses raw SQL with DATE_TRUNC for database-level aggregation with proper timezone handling (issue #1155).
   */
  async aggregateDailyVolume(
    vendorAddress: string,
    startDate: Date,
    endDate: Date,
    timezone: string = 'UTC',
    interval: 'day' | 'week' | 'month' = 'day',
  ): Promise<DailyVolumeAggRow[]> {
    if (interval === 'week') {
      return this.prisma.$queryRaw<DailyVolumeAggRow[]>`
        SELECT 
          DATE_TRUNC('week', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date as date,
          COALESCE(SUM("amount"), 0) as "totalVolume",
          COUNT(*) as "transactionCount",
          SUM(CASE WHEN "state" IN ('COMPLETED', 'RELEASED') THEN 1 ELSE 0 END) as "completedCount",
          SUM(CASE WHEN "state" = 'DISPUTED' THEN 1 ELSE 0 END) as "disputedCount"
        FROM "Escrow"
        WHERE 
          "vendorAddress" = ${vendorAddress}
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `;
    }
    if (interval === 'month') {
      return this.prisma.$queryRaw<DailyVolumeAggRow[]>`
        SELECT 
          DATE_TRUNC('month', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date as date,
          COALESCE(SUM("amount"), 0) as "totalVolume",
          COUNT(*) as "transactionCount",
          SUM(CASE WHEN "state" IN ('COMPLETED', 'RELEASED') THEN 1 ELSE 0 END) as "completedCount",
          SUM(CASE WHEN "state" = 'DISPUTED' THEN 1 ELSE 0 END) as "disputedCount"
        FROM "Escrow"
        WHERE 
          "vendorAddress" = ${vendorAddress}
          AND "createdAt" >= ${startDate}
          AND "createdAt" <= ${endDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `;
    }
    return this.prisma.$queryRaw<DailyVolumeAggRow[]>`
      SELECT 
        DATE_TRUNC('day', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date as date,
        COALESCE(SUM("amount"), 0) as "totalVolume",
        COUNT(*) as "transactionCount",
        SUM(CASE WHEN "state" IN ('COMPLETED', 'RELEASED') THEN 1 ELSE 0 END) as "completedCount",
        SUM(CASE WHEN "state" = 'DISPUTED' THEN 1 ELSE 0 END) as "disputedCount"
      FROM "Escrow"
      WHERE 
        "vendorAddress" = ${vendorAddress}
        AND "createdAt" >= ${startDate}
        AND "createdAt" <= ${endDate}
      GROUP BY 1
      ORDER BY 1 ASC
    `;
  }

  /**
   * Computes the average hours to ship and deliver for the vendor in SQL (issue #1154).
   * - Time to ship: from createdAt to shippedAt
   * - Time to deliver: from shippedAt to deliveredAt
   */
  async getAverageShippingAndDeliveryTimes(
    vendorAddress: string,
    createdAt?: { gte?: Date; lte?: Date; lt?: Date },
  ): Promise<ShippingAndDeliveryTimes> {
    const result = await this.prisma.$queryRaw<
      Array<{
        averageHoursToShip: number | string | null;
        averageHoursToDeliver: number | string | null;
      }>
    >`
      SELECT 
        AVG(CASE WHEN "shippedAt" IS NOT NULL AND "shippedAt" >= "createdAt" 
            THEN EXTRACT(EPOCH FROM ("shippedAt" - "createdAt")) / 3600.0 
            ELSE NULL END) as "averageHoursToShip",
        AVG(CASE WHEN "deliveredAt" IS NOT NULL AND "shippedAt" IS NOT NULL AND "deliveredAt" >= "shippedAt" 
            THEN EXTRACT(EPOCH FROM ("deliveredAt" - "shippedAt")) / 3600.0 
            ELSE NULL END) as "averageHoursToDeliver"
      FROM "Escrow"
      WHERE "vendorAddress" = ${vendorAddress}
        ${createdAt?.gte ? Prisma.sql`AND "createdAt" >= ${createdAt.gte}` : Prisma.empty}
        ${createdAt?.lte ? Prisma.sql`AND "createdAt" <= ${createdAt.lte}` : Prisma.empty}
        ${createdAt?.lt ? Prisma.sql`AND "createdAt" < ${createdAt.lt}` : Prisma.empty}
    `;

    const row = result[0];
    return {
      averageHoursToShip:
        row?.averageHoursToShip !== null &&
        row?.averageHoursToShip !== undefined
          ? Number(row.averageHoursToShip)
          : null,
      averageHoursToDeliver:
        row?.averageHoursToDeliver !== null &&
        row?.averageHoursToDeliver !== undefined
          ? Number(row.averageHoursToDeliver)
          : null,
    };
  }

  /**
   * Aggregates a vendor's escrows grouped by state with count and exact Decimal sum.
   */
  async getEscrowStateGroups(
    vendorAddress: string,
    createdAt?: { gte?: Date; lte?: Date; lt?: Date },
  ): Promise<AnalyticsEscrowStateGroup[]> {
    const groups = await this.prisma.escrow.groupBy({
      by: ['state'],
      where: { vendorAddress, ...(createdAt ? { createdAt } : {}) },
      _count: true,
      _sum: { amount: true },
    });
    return groups;
  }

  /**
   * Aggregates a vendor's escrow volume per currency in SQL, returning the
   * exact decimal sum, count and average for each currency (issue #1307).
   */
  async getVolumeByCurrency(
    vendorAddress: string,
    createdAt?: { gte?: Date; lte?: Date; lt?: Date },
  ): Promise<VendorCurrencyVolume[]> {
    const groups = await this.prisma.escrow.groupBy({
      by: ['currency'],
      where: { vendorAddress, ...(createdAt ? { createdAt } : {}) },
      _count: true,
      _sum: { amount: true },
    });

    return groups.map((row) => {
      const count = Number(row._count);
      const total = row._sum?.amount ?? new Prisma.Decimal(0);
      return {
        currency: row.currency,
        total: total.toNumber(),
        count,
        average: count > 0 ? total.div(count).toNumber() : 0,
      };
    });
  }

  /**
   * Best-selling items for the vendor (#1431), computed in SQL.
   *
   * Only COMPLETED and RELEASED escrows count. The top `limit` items are
   * ranked by completed escrow count (ties broken by itemRef), and every row
   * returned is one (item, currency) pair, so currencies are never summed
   * together. The item name is taken from the most recently created escrow
   * with that itemRef. Rows come back in ranking order.
   */
  async getTopItems(
    vendorAddress: string,
    createdAt?: { gte?: Date; lte?: Date; lt?: Date },
    limit: number = 10,
  ): Promise<TopItemRow[]> {
    return this.prisma.$queryRaw<TopItemRow[]>`
      WITH completed AS (
        SELECT "itemRef", "itemName", "currency", "amount", "createdAt"
        FROM "Escrow"
        WHERE "vendorAddress" = ${vendorAddress}
          AND "state" IN ('COMPLETED', 'RELEASED')
          ${createdAt?.gte ? Prisma.sql`AND "createdAt" >= ${createdAt.gte}` : Prisma.empty}
          ${createdAt?.lte ? Prisma.sql`AND "createdAt" <= ${createdAt.lte}` : Prisma.empty}
          ${createdAt?.lt ? Prisma.sql`AND "createdAt" < ${createdAt.lt}` : Prisma.empty}
      ),
      ranked AS (
        SELECT "itemRef", COUNT(*) AS "itemCompletedCount"
        FROM completed
        GROUP BY "itemRef"
        ORDER BY COUNT(*) DESC, "itemRef" ASC
        LIMIT ${limit}
      ),
      latest AS (
        SELECT DISTINCT ON ("itemRef") "itemRef", "itemName"
        FROM completed
        ORDER BY "itemRef", "createdAt" DESC
      )
      SELECT
        r."itemRef",
        l."itemName",
        r."itemCompletedCount",
        c."currency",
        COUNT(*) AS "currencyCount",
        COALESCE(SUM(c."amount"), 0) AS "currencyTotal"
      FROM ranked r
      JOIN latest l ON l."itemRef" = r."itemRef"
      JOIN completed c ON c."itemRef" = r."itemRef"
      GROUP BY r."itemRef", l."itemName", r."itemCompletedCount", c."currency"
      ORDER BY r."itemCompletedCount" DESC, r."itemRef" ASC, c."currency" ASC
    `;
  }

  /**
   * Retrieves the vendor's configured tracking notification channels, or null if no settings row exists.
   */
  async findNotificationChannels(
    vendorAddress: string,
  ): Promise<string[] | null> {
    const trackingSettings =
      await this.prisma.vendorTrackingSettings.findUnique({
        where: { vendorAddress },
        select: {
          notificationChannels: true,
        },
      });

    return trackingSettings?.notificationChannels ?? null;
  }

  /**
   * Retrieves funnel data showing count of escrows at each lifecycle stage.
   * Uses createdAt, fundedAt, shippedAt, deliveredAt, completedAt for the funnel calculation.
   */
  async getFunnelCounts(
    vendorAddress: string,
    createdAtRange?: { gte?: Date; lte?: Date; lt?: Date },
  ): Promise<{
    created: number;
    funded: number;
    shipped: number;
    delivered: number;
    completed: number;
    cancelled: number;
    disputed: number;
  }> {
    const whereClause: Prisma.EscrowWhereInput = {
      vendorAddress,
      ...(createdAtRange ? { createdAt: createdAtRange } : {}),
    };

    const [created, funded, shipped, delivered, completed, cancelled, disputed] =
      await Promise.all([
        this.prisma.escrow.count({ where: whereClause }),
        this.prisma.escrow.count({
          where: { ...whereClause, fundedAt: { not: null } },
        }),
        this.prisma.escrow.count({
          where: { ...whereClause, shippedAt: { not: null } },
        }),
        this.prisma.escrow.count({
          where: { ...whereClause, deliveredAt: { not: null } },
        }),
        this.prisma.escrow.count({
          where: {
            ...whereClause,
            state: { in: ['COMPLETED', 'RELEASED'] },
          },
        }),
        this.prisma.escrow.count({
          where: { ...whereClause, state: 'CANCELLED' },
        }),
        this.prisma.escrow.count({
          where: { ...whereClause, state: 'DISPUTED' },
        }),
      ]);

    return {
      created,
      funded,
      shipped,
      delivered,
      completed,
      cancelled,
      disputed,
    };
  }
}
