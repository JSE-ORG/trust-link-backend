import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { buildPaginatedEnvelope } from '../common/pagination/pagination.helper';
import { MetricsService } from '../tracing/metrics.service';
import {
  FailedTransactionFilter,
  FailedTransactionRepository,
} from './failed-transaction.repository';
import {
  EnqueueFailedTransactionInput,
  FailedTransactionRecord,
  ListFailedTransactionsQuery,
  PaginatedFailedTransactions,
  DlqSummary,
  ReplayFn,
  REPLAYING_STALE_THRESHOLD_MS,
} from './dlq.types';
import { failedTransactionsToCsv } from './dlq-csv';

/** A date-only `to` (YYYY-MM-DD) includes that whole day. */
function endOfRange(to: string): { lt: Date } | { lte: Date } {
  const date = new Date(to);
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    date.setUTCDate(date.getUTCDate() + 1);
    return { lt: date };
  }
  return { lte: date };
}

/**
 * Issue #303 – Persistent dead-letter queue backed by Prisma.
 * Issue #844 – all `failedTransaction` queries moved into
 * FailedTransactionRepository, so this service holds only the state machine
 * and no longer references `PrismaService` (R-DB-02).
 *
 * The API surface is unchanged — existing callers see no difference.
 */
@Injectable()
export class DlqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DlqService.name);

  private stopDlqSizeMetric?: () => void;

  constructor(
    private readonly failedTransactions: FailedTransactionRepository,
    @Optional()
    private readonly metrics?: MetricsService,
  ) {}

  /** Issue #1293: `dlq_size` is read from the database on each collection. */
  onModuleInit(): void {
    this.stopDlqSizeMetric = this.metrics?.observeDlqSize(() =>
      this.failedTransactions.summary(),
    );
  }

  onModuleDestroy(): void {
    this.stopDlqSizeMetric?.();
    this.stopDlqSizeMetric = undefined;
  }

  /**
   * Records a failed Stellar contract submission as a new
   * `PENDING_REVIEW` dead-letter row for an operator to triage.
   *
   * Always inserts — there is no dedup on `escrowId` + `operation`, so a
   * caller that retries its own submission and fails again should enqueue
   * once, not per attempt (carry the running count in `input.attempts`).
   * `ledgerFeedback` is stored as JSON; pass `null`/omit it to store SQL
   * NULL rather than the JSON literal `null`.
   */
  async enqueue(
    input: EnqueueFailedTransactionInput,
  ): Promise<FailedTransactionRecord> {
    const record = await this.failedTransactions.create({
      operation: input.operation,
      escrowId: input.escrowId,
      errorMessage: input.errorMessage,
      ledgerFeedback: input.ledgerFeedback,
      attempts: input.attempts,
    });
    return record;
  }

  /**
   * Returns a page of dead-letter rows, newest first, with optional
   * `status` / `operation` / `escrowId` / `from` / `to` filters.
   *
   * Pagination is clamped, not validated: `page` floors to 1 and `limit` is
   * forced into `[1, 100]` (default 20), so an out-of-range query returns a
   * best-effort page instead of a 400. `total` is the count for the same
   * filter, so `Math.ceil(total / limit)` gives the page count.
   *
   * @param query Optional filtering and pagination criteria.
   * @returns Paginated envelope with matched dead-letter records.
   * @throws BadRequestException if `from` is after `to`.
   */
  async list(
    query: ListFailedTransactionsQuery = {},
  ): Promise<PaginatedFailedTransactions> {
    const page = Math.max(1, Number(query.page) || 1);
    const rawLimit = Number(query.limit) || 20;
    const limit = Math.min(100, Math.max(1, rawLimit));
    const skip = (page - 1) * limit;

    const where = this.buildFilter(query);

    const [records, total] = await Promise.all([
      this.failedTransactions.findMany({ where, skip, take: limit }),
      this.failedTransactions.count(where),
    ]);

    return buildPaginatedEnvelope(records, total, page, limit);
  }

  /** Exports all DLQ records matching the list filters, without pagination. */
  async exportCsv(query: ListFailedTransactionsQuery = {}): Promise<string> {
    const records = await this.failedTransactions.findMany({
      where: this.buildFilter(query),
    });
    return failedTransactionsToCsv(records);
  }

  async summary(): Promise<DlqSummary> {
    const counts = await this.failedTransactions.summary();
    return {
      pendingReview: counts.PENDING_REVIEW,
      replaying: counts.REPLAYING,
      replayed: counts.REPLAYED,
      abandoned: counts.ABANDONED,
      total:
        counts.PENDING_REVIEW +
        counts.REPLAYING +
        counts.REPLAYED +
        counts.ABANDONED,
    };
  }

  /**
   * Returns one dead-letter row by id, or throws `NotFoundException`.
   *
   * There is no nullable variant — every internal state-changing method
   * (`replay`, `abandon`, `markReviewed`) funnels its existence check
   * through here, so a missing id is always a 404, never a silent no-op.
   */
  async get(id: string): Promise<FailedTransactionRecord> {
    const record = await this.failedTransactions.findById(id);
    if (!record) {
      throw new NotFoundException(`Failed transaction ${id} not found`);
    }
    return record;
  }

  /**
   * Re-execute the original operation via `replay`. On success the record is
   * marked `REPLAYED` and the new tx hash is stored; on failure the attempts
   * counter is bumped and the record stays `PENDING_REVIEW` for further review.
   *
   * Issue #952 / #1050: Claims the record atomically before replay to prevent concurrent
   * submissions to the chain. Returns 409 if another request claimed it first.
   */
  async replay(id: string, replay: ReplayFn): Promise<FailedTransactionRecord> {
    const record = await this.requireRecord(id);
    const staleThreshold = new Date(Date.now() - REPLAYING_STALE_THRESHOLD_MS);
    const isStaleReplaying =
      record.status === 'REPLAYING' &&
      new Date(record.updatedAt).getTime() <= staleThreshold.getTime();

    if (record.status !== 'PENDING_REVIEW' && !isStaleReplaying) {
      throw new ConflictException(
        `Failed transaction ${id} is not pending review (status: ${record.status})`,
      );
    }

    // Issue #952 / #1050: Atomically claim the record before replaying
    const claimed = await this.failedTransactions.claimForReplay(
      id,
      staleThreshold,
    );
    if (!claimed) {
      throw new ConflictException(
        `Failed transaction ${id} is already being replayed or was replayed`,
      );
    }

    let txHash: string;
    try {
      txHash = await replay(claimed);
    } catch (err: unknown) {
      // Release the claim and increment attempts on failure
      await this.failedTransactions.releaseClaim(id);
      await this.failedTransactions.incrementAttempts(
        id,
        err instanceof Error ? err.message : String(err),
      );
      this.logger.warn(
        JSON.stringify({
          msg: 'dlq.replay.failed',
          failedTransactionId: id,
          operation: record.operation,
          attempts: record.attempts + 1,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      throw err;
    }

    const replayed = await this.failedTransactions.markReplayed(id, txHash);
    return replayed;
  }

  /**
   * Marks a dead-letter row `ABANDONED` — an operator has decided the
   * failed operation will not be retried — and stamps `reviewedAt`.
   *
   * Only records in `PENDING_REVIEW` status (or stuck in `REPLAYING` past the
   * timeout) can be abandoned (issue #951, #1050); attempting to abandon a
   * record that is already `REPLAYED` or `ABANDONED` throws `ConflictException`
   * (HTTP 409). Throws `NotFoundException` for an unknown id.
   */
  async abandon(id: string): Promise<FailedTransactionRecord> {
    const record = await this.requireRecord(id);
    const staleThreshold = new Date(Date.now() - REPLAYING_STALE_THRESHOLD_MS);
    const isStaleReplaying =
      record.status === 'REPLAYING' &&
      new Date(record.updatedAt).getTime() <= staleThreshold.getTime();

    if (record.status !== 'PENDING_REVIEW' && !isStaleReplaying) {
      throw new ConflictException(
        `Failed transaction ${id} cannot be abandoned (status: ${record.status})`,
      );
    }

    const abandoned = await this.failedTransactions.markAbandoned(
      id,
      staleThreshold,
    );
    if (!abandoned) {
      throw new ConflictException(
        `Failed transaction ${id} cannot be abandoned (status: ${record.status})`,
      );
    }
    return abandoned;
  }

  /**
   * Stamps `reviewedAt` without changing `status` — an operator has looked
   * at the row but is neither replaying nor abandoning it yet.
   *
   * Idempotent in effect (re-marking just moves the timestamp forward) and
   * leaves the row eligible for a later `replay`. Throws `NotFoundException`
   * for an unknown id.
   */
  async markReviewed(id: string): Promise<FailedTransactionRecord> {
    await this.requireRecord(id);
    return this.failedTransactions.markReviewed(id);
  }

  private async requireRecord(id: string): Promise<FailedTransactionRecord> {
    return this.get(id);
  }

  private buildFilter(
    query: ListFailedTransactionsQuery,
  ): FailedTransactionFilter {
    if (query.from && query.to) {
      const fromTime = new Date(query.from).getTime();
      const toDate = new Date(query.to);
      const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(query.to);
      const toTime = isDateOnly
        ? toDate.getTime() + 86_400_000
        : toDate.getTime();
      if (isDateOnly ? fromTime >= toTime : fromTime > toTime) {
        throw new BadRequestException('from must not be after to');
      }
    }

    const where: FailedTransactionFilter = {};
    if (query.status) where.status = query.status;
    if (query.operation) where.operation = query.operation;
    if (query.escrowId) where.escrowId = query.escrowId;
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? endOfRange(query.to) : {}),
      };
    }
    return where;
  }
}
