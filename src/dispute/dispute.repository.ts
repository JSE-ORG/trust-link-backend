import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DisputeParticipantRole,
  DisputeRecord,
  DisputeState,
  PrismaService,
  toDisputeRecord,
} from '../prisma/prisma.service';
import type { DateRangeFilter } from '../common/date-range';

export interface StaleOpenDispute {
  id: string;
  escrowId: string;
  reason: string;
  createdAt: Date;
  amount: number;
  currency: string;
}

export interface DisputeStats {
  countsByStatus: Record<
    'OPEN' | 'UNDER_REVIEW' | 'RESOLVED' | 'CANCELLED' | 'ABANDONED',
    number
  >;
  openDisputeAgeHours: { median: number | null; p90: number | null };
  medianResolutionHoursLast30Days: number | null;
  resolutionOutcomes: { release: number; refund: number };
}

@Injectable()
export class DisputeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates a new dispute record linked to the given escrow. */
  create(data: {
    id?: string;
    escrowId: string;
    reason: string;
    description?: string;
    evidenceUrls?: string[];
    status?: DisputeState;
    openedBy?: string;
    openedByRole?: DisputeParticipantRole;
  }): Promise<DisputeRecord> {
    return this.prisma.dispute.create({ data }).then(toDisputeRecord);
  }

  /** Returns a dispute by its primary key, or null if not found. */
  findById(id: string): Promise<DisputeRecord | null> {
    return this.prisma.dispute
      .findUnique({ where: { id } })
      .then((row) => (row ? toDisputeRecord(row) : null));
  }

  /** Returns the first dispute linked to the given escrow, or null if none exists. */
  findByEscrow(escrowId: string): Promise<DisputeRecord | null> {
    return this.prisma.dispute
      .findFirst({ where: { escrowId } })
      .then((row) => (row ? toDisputeRecord(row) : null));
  }

  /**
   * Returns multiple dispute records matching the given criteria.
   *
   * @param params Query filtering, sorting, and pagination parameters.
   * @returns Array of dispute records.
   */
  findMany(params?: {
    where?: Prisma.DisputeWhereInput;
    orderBy?: Prisma.DisputeOrderByWithRelationInput;
    skip?: number;
    take?: number;
  }): Promise<DisputeRecord[]> {
    return this.prisma.dispute
      .findMany(params)
      .then((rows) => rows.map(toDisputeRecord));
  }

  /**
   * Counts the number of dispute records matching the given filter.
   *
   * @param where Filter criteria.
   * @returns Total count of matching disputes.
   */
  count(where?: Prisma.DisputeWhereInput): Promise<number> {
    return this.prisma.dispute.count({ where });
  }

  /** Finds overdue open disputes with only the fields needed for escalation. */
  async findStaleOpen(before: Date): Promise<StaleOpenDispute[]> {
    const rows = await this.prisma.dispute.findMany({
      where: { status: 'OPEN', createdAt: { lte: before } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        escrowId: true,
        reason: true,
        createdAt: true,
        escrow: { select: { amount: true, currency: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      escrowId: row.escrowId,
      reason: row.reason,
      createdAt: row.createdAt,
      amount: Number(row.escrow.amount),
      currency: row.escrow.currency,
    }));
  }

  /**
   * Computes dispute dashboard metrics in PostgreSQL so rows are never
   * transferred to the application for aggregation.
   */
  async getStats(
    range: DateRangeFilter | undefined,
    now: Date,
  ): Promise<DisputeStats> {
    type StatsRow = {
      openCount: bigint | number;
      underReviewCount: bigint | number;
      resolvedCount: bigint | number;
      cancelledCount: bigint | number;
      abandonedCount: bigint | number;
      medianOpenAgeHours: number | null;
      p90OpenAgeHours: number | null;
      medianResolutionHoursLast30Days: number | null;
      releaseCount: bigint | number;
      refundCount: bigint | number;
    };

    const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const [row] = await this.prisma.$queryRaw<StatsRow[]>`
      SELECT
        COUNT(*) FILTER (WHERE d."status" = 'OPEN') AS "openCount",
        COUNT(*) FILTER (WHERE d."status" = 'UNDER_REVIEW') AS "underReviewCount",
        COUNT(*) FILTER (WHERE d."status" = 'RESOLVED') AS "resolvedCount",
        COUNT(*) FILTER (WHERE d."status" = 'CANCELLED') AS "cancelledCount",
        COUNT(*) FILTER (WHERE d."status" = 'ABANDONED') AS "abandonedCount",
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY GREATEST(EXTRACT(EPOCH FROM (${now}::timestamptz - d."createdAt")) / 3600, 0)
        ) FILTER (WHERE d."status" = 'OPEN') AS "medianOpenAgeHours",
        percentile_cont(0.9) WITHIN GROUP (
          ORDER BY GREATEST(EXTRACT(EPOCH FROM (${now}::timestamptz - d."createdAt")) / 3600, 0)
        ) FILTER (WHERE d."status" = 'OPEN') AS "p90OpenAgeHours",
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY GREATEST(EXTRACT(EPOCH FROM (d."resolvedAt" - d."createdAt")) / 3600, 0)
        ) FILTER (
          WHERE d."status" = 'RESOLVED'
            AND d."resolvedAt" >= ${cutoff}
            AND d."resolvedAt" <= ${now}
        ) AS "medianResolutionHoursLast30Days",
        COUNT(*) FILTER (
          WHERE d."status" = 'RESOLVED' AND d."resolution" = 'RELEASE'
        ) AS "releaseCount",
        COUNT(*) FILTER (
          WHERE d."status" = 'RESOLVED' AND d."resolution" = 'REFUND'
        ) AS "refundCount"
      FROM "Dispute" d
      WHERE TRUE
        ${range?.gte ? Prisma.sql`AND d."createdAt" >= ${range.gte}` : Prisma.empty}
        ${range?.lte ? Prisma.sql`AND d."createdAt" <= ${range.lte}` : Prisma.empty}
        ${range?.lt ? Prisma.sql`AND d."createdAt" < ${range.lt}` : Prisma.empty}
    `;

    return {
      countsByStatus: {
        OPEN: Number(row?.openCount ?? 0),
        UNDER_REVIEW: Number(row?.underReviewCount ?? 0),
        RESOLVED: Number(row?.resolvedCount ?? 0),
        CANCELLED: Number(row?.cancelledCount ?? 0),
        ABANDONED: Number(row?.abandonedCount ?? 0),
      },
      openDisputeAgeHours: {
        median: row?.medianOpenAgeHours ?? null,
        p90: row?.p90OpenAgeHours ?? null,
      },
      medianResolutionHoursLast30Days:
        row?.medianResolutionHoursLast30Days ?? null,
      resolutionOutcomes: {
        release: Number(row?.releaseCount ?? 0),
        refund: Number(row?.refundCount ?? 0),
      },
    };
  }

  /**
   * Finds the first dispute record matching the criteria, or null if none found.
   *
   * @param params Filter criteria.
   * @returns Dispute record or null.
   */
  findFirst(params: {
    where?: Prisma.DisputeWhereInput;
  }): Promise<DisputeRecord | null> {
    return this.prisma.dispute
      .findFirst(params)
      .then((row) => (row ? toDisputeRecord(row) : null));
  }

  /**
   * Updates an existing dispute record.
   *
   * @param params Target dispute selector and update data.
   * @returns Updated dispute record.
   */
  update(params: {
    where: Prisma.DisputeWhereUniqueInput;
    data: Prisma.DisputeUpdateInput;
  }): Promise<DisputeRecord> {
    return this.prisma.dispute
      .update(params)
      .then((row) => toDisputeRecord(row));
  }

  /**
   * Updates a dispute only while its status is one of `from`.
   *
   * The status check and the write are one statement, so two admins acting on
   * the same dispute cannot both succeed. Returns false when the dispute no
   * longer has one of the expected statuses (or does not exist).
   */
  async updateIfStatus(
    id: string,
    from: DisputeState[],
    data: Prisma.DisputeUpdateManyMutationInput,
  ): Promise<boolean> {
    const { count } = await this.prisma.dispute.updateMany({
      where: { id, status: { in: from } },
      data,
    });
    return count === 1;
  }

  /**
   * Stores the other party's response (#1394), but only if none has been
   * recorded yet and the dispute is still `OPEN` or `UNDER_REVIEW`. Returns
   * false otherwise, so a concurrent second response cannot overwrite the
   * first.
   */
  async recordResponse(
    id: string,
    data: {
      responseDescription: string;
      responseEvidenceUrls: string[];
      respondedBy: string;
      respondedByRole: DisputeParticipantRole;
      respondedAt: Date;
    },
  ): Promise<boolean> {
    const { count } = await this.prisma.dispute.updateMany({
      where: {
        id,
        respondedAt: null,
        status: { in: ['OPEN', 'UNDER_REVIEW'] as DisputeState[] },
      },
      data,
    });
    return count === 1;
  }

  /**
   * Claims the message-notification slot for a dispute thread (#1395).
   *
   * Succeeds, and stamps `messagesNotifiedAt = now`, only if no notification
   * went out for this thread in the last `windowMs`. The check and the stamp
   * are a single conditional update, so concurrent messages produce at most
   * one notification per window.
   */
  async claimMessageNotification(
    id: string,
    now: Date,
    windowMs: number,
  ): Promise<boolean> {
    const { count } = await this.prisma.dispute.updateMany({
      where: {
        id,
        OR: [
          { messagesNotifiedAt: null },
          { messagesNotifiedAt: { lte: new Date(now.getTime() - windowMs) } },
        ],
      },
      data: { messagesNotifiedAt: now },
    });
    return count === 1;
  }

  /**
   * Issue #1418 — Searches disputes by escrow id.
   * Returns up to 10 matches. % and _ are matched literally.
   *
   * @param query Search term (3 to 100 characters)
   * @returns Up to 10 matching disputes with id and escrowId
   */
  async searchDisputes(
    query: string,
  ): Promise<Array<{ id: string; escrowId: string }>> {
    const results = await this.prisma.dispute.findMany({
      where: {
        escrowId: { contains: query, mode: 'insensitive' },
      },
      select: {
        id: true,
        escrowId: true,
      },
      take: 10,
    });
    return results;
  }
}
