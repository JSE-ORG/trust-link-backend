import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  FailedTransactionRecord,
  PrismaService,
  toFailedTransactionRecord,
} from '../prisma/prisma.service';

export interface CreateFailedTransactionInput {
  operation: string;
  escrowId?: string | null;
  errorMessage: string;
  /**
   * Stored as JSON. `null`/omitted becomes SQL NULL rather than the JSON
   * literal `null` — `Prisma.DbNull` is what expresses that in a create.
   */
  ledgerFeedback?: Record<string, unknown> | null;
  attempts?: number;
}

/** Filter accepted by {@link FailedTransactionRepository.findMany} / `count`. */
export type FailedTransactionFilter = Prisma.FailedTransactionWhereInput;

/**
 * Owns every `failedTransaction` query (R-DB-02, issue #844).
 *
 * The DLQ service keeps the state machine — which status transitions are
 * legal, what a replay failure does, what gets logged — while all persistence
 * lives here, so the controller and service never touch `PrismaService`
 * directly.
 */
@Injectable()
export class FailedTransactionRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Records a failed submission as a new `PENDING_REVIEW` row. */
  async create(
    input: CreateFailedTransactionInput,
  ): Promise<FailedTransactionRecord> {
    const row = await this.prisma.failedTransaction.create({
      data: {
        operation: input.operation,
        escrowId: input.escrowId ?? null,
        errorMessage: input.errorMessage,
        ledgerFeedback:
          input.ledgerFeedback == null
            ? Prisma.DbNull
            : (input.ledgerFeedback as Prisma.InputJsonValue),
        attempts: input.attempts ?? 1,
        status: 'PENDING_REVIEW',
      },
    });
    return toFailedTransactionRecord(row);
  }

  /** Returns dead-letter rows matching `where`, newest first by default. */
  async findMany(options: {
    where?: FailedTransactionFilter;
    skip?: number;
    take?: number;
  }): Promise<FailedTransactionRecord[]> {
    const rows = await this.prisma.failedTransaction.findMany({
      where: options.where,
      orderBy: { createdAt: 'desc' },
      skip: options.skip,
      take: options.take,
    });
    return rows.map(toFailedTransactionRecord);
  }

  /** Counts dead-letter rows matching the same filter a page was taken from. */
  count(where?: FailedTransactionFilter): Promise<number> {
    return this.prisma.failedTransaction.count({ where });
  }

  async summary(): Promise<{
    PENDING_REVIEW: number;
    REPLAYING: number;
    REPLAYED: number;
    ABANDONED: number;
  }> {
    const counts = await this.prisma.failedTransaction.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const result = {
      PENDING_REVIEW: 0,
      REPLAYING: 0,
      REPLAYED: 0,
      ABANDONED: 0,
    };
    for (const row of counts) {
      if (row.status in result) {
        result[row.status as keyof typeof result] = row._count._all;
      }
    }
    return result;
  }

  /** Deletes only resolved DLQ records last updated before the retention cutoff. */
  pruneResolvedOlderThan(before: Date): Promise<Prisma.BatchPayload> {
    return this.prisma.failedTransaction.deleteMany({
      where: {
        status: { in: ['REPLAYED', 'ABANDONED'] },
        updatedAt: { lt: before },
      },
    });
  }

  /** Returns one dead-letter row, or null when the id is unknown. */
  async findById(id: string): Promise<FailedTransactionRecord | null> {
    const row = await this.prisma.failedTransaction.findUnique({
      where: { id },
    });
    return row ? toFailedTransactionRecord(row) : null;
  }

  /**
   * Bumps the attempts counter and records why the last attempt failed,
   * leaving the status untouched so the row stays available for review.
   */
  async incrementAttempts(
    id: string,
    errorMessage: string,
  ): Promise<FailedTransactionRecord> {
    const row = await this.prisma.failedTransaction.update({
      where: { id },
      data: {
        attempts: { increment: 1 },
        errorMessage,
      },
    });
    return toFailedTransactionRecord(row);
  }

  /**
   * Atomically claims a record for replay by updating its status conditionally.
   * Succeeds if the record is in `PENDING_REVIEW` or stuck in `REPLAYING` past `staleBefore`.
   * Returns null if the record was already claimed or replayed.
   */
  async claimForReplay(
    id: string,
    staleBefore?: Date,
  ): Promise<FailedTransactionRecord | null> {
    const where: Prisma.FailedTransactionWhereInput = {
      id,
      OR: [
        { status: 'PENDING_REVIEW' },
        ...(staleBefore
          ? [{ status: 'REPLAYING', updatedAt: { lte: staleBefore } }]
          : []),
      ],
    };

    const result = await this.prisma.failedTransaction.updateMany({
      where,
      data: {
        status: 'REPLAYING',
      },
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(id);
  }

  /**
   * Releases a claim by returning the record to PENDING_REVIEW after a failed replay.
   */
  async releaseClaim(id: string): Promise<FailedTransactionRecord> {
    const row = await this.prisma.failedTransaction.update({
      where: { id },
      data: {
        status: 'PENDING_REVIEW',
      },
    });
    return toFailedTransactionRecord(row);
  }

  /** Marks a row `REPLAYED` with the transaction hash the replay produced. */
  async markReplayed(
    id: string,
    txHash: string,
  ): Promise<FailedTransactionRecord> {
    const row = await this.prisma.failedTransaction.update({
      where: { id },
      data: {
        status: 'REPLAYED',
        replayedAt: new Date(),
        lastReplayTxHash: txHash,
      },
    });
    return toFailedTransactionRecord(row);
  }

  /**
   * Marks a row `ABANDONED` conditionally on PENDING_REVIEW (or stale REPLAYING)
   * and stamps when an operator reviewed it.
   */
  async markAbandoned(
    id: string,
    staleBefore?: Date,
  ): Promise<FailedTransactionRecord | null> {
    const where: Prisma.FailedTransactionWhereInput = {
      id,
      OR: [
        { status: 'PENDING_REVIEW' },
        ...(staleBefore
          ? [{ status: 'REPLAYING', updatedAt: { lte: staleBefore } }]
          : []),
      ],
    };

    const result = await this.prisma.failedTransaction.updateMany({
      where,
      data: {
        status: 'ABANDONED',
        reviewedAt: new Date(),
      },
    });

    if (result.count === 0) {
      return null;
    }

    return this.findById(id);
  }

  /** Stamps `reviewedAt` without changing the status. */
  async markReviewed(id: string): Promise<FailedTransactionRecord> {
    const row = await this.prisma.failedTransaction.update({
      where: { id },
      data: {
        reviewedAt: new Date(),
      },
    });
    return toFailedTransactionRecord(row);
  }
}
