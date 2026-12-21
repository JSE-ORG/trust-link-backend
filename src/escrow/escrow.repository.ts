import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CacheService } from '../cache/cache.service';
import { ConfigService } from '../config/config.service';
import {
  EscrowRecord,
  EscrowState,
  PrismaService,
  toDisputeRecord,
  toEscrowRecord,
} from '../prisma/prisma.service';
import { MILLISECONDS_PER_HOUR } from '../common/constants/time.constants';
import { CreateEscrowDto } from './dto/create-escrow.dto';
import {
  AUTO_RELEASE_REMINDER_LEAD_HOURS,
  AUTO_RELEASE_WINDOW_HOURS,
  ESCROW_CACHE_TTL_SECONDS,
  MAX_TRACKING_CORRECTIONS,
  UNSHIPPED_FUNDED_REMINDER_HOURS,
} from './escrow.constants';
import {
  AutoReleaseEligibleResult,
  EscrowActor,
  EscrowListFilter,
  EscrowWithDispute,
  EventsResult,
  VendorEscrowsResult,
} from './escrow.types';

/** Escrow fields stored as `DateTime` that a JSON round trip turns into strings. */
const ESCROW_DATE_FIELDS = [
  'shippedAt',
  'trackingCheckedAt',
  'deliveredAt',
  'deliveryRecordedAt',
  'autoReleaseSubmittedAt',
  'cancelledAt',
  'fundedAt',
  'disputedAt',
  'completedAt',
  'refundedAt',
  'releasedAt',
  'createdAt',
  'updatedAt',
] as const;

/**
 * Restores the types a Redis round trip strips from a cached escrow (#1003).
 *
 * `CacheService` stores Redis values with `JSON.stringify`, so Date fields come
 * back from `JSON.parse` as ISO strings and `contractEscrowId` comes back as a
 * decimal string (see the BigInt.prototype.toJSON patch in
 * `common/bigint-json.ts`). The in-memory fallback keeps the original objects,
 * so on that path every field already has the right type and is left alone.
 */
export function reviveCachedEscrow(cached: EscrowRecord): EscrowRecord {
  const record: EscrowRecord = { ...cached };
  for (const field of ESCROW_DATE_FIELDS) {
    const value = record[field] as unknown;
    if (typeof value === 'string') {
      record[field] = new Date(value);
    }
  }
  const contractEscrowId = record.contractEscrowId as unknown;
  if (typeof contractEscrowId === 'string') {
    record.contractEscrowId = BigInt(contractEscrowId);
  }
  return record;
}

/** A date-only `to` (YYYY-MM-DD) includes that whole day. */
function endOfRange(to: string): { lt: Date } | { lte: Date } {
  const date = new Date(to);
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    date.setUTCDate(date.getUTCDate() + 1);
    return { lt: date };
  }
  return { lte: date };
}

function buildEscrowWhere(filter: EscrowListFilter): Prisma.EscrowWhereInput {
  const where: Prisma.EscrowWhereInput = {};
  if (filter.vendorAddress) where.vendorAddress = filter.vendorAddress;
  if (filter.buyerAddress) where.buyerAddress = filter.buyerAddress;
  if (filter.state) {
    where.state = Array.isArray(filter.state)
      ? { in: filter.state as EscrowState[] }
      : (filter.state as EscrowState);
  }
  if (filter.from || filter.to) {
    where.createdAt = {
      ...(filter.from ? { gte: new Date(filter.from) } : {}),
      ...(filter.to ? endOfRange(filter.to) : {}),
    };
  }
  if (filter.q) {
    where.OR = [
      { itemName: { contains: filter.q, mode: 'insensitive' } },
      { itemRef: { contains: filter.q, mode: 'insensitive' } },
    ];
  }
  if (filter.currency) {
    where.currency = filter.currency;
  }
  if (filter.minAmount || filter.maxAmount) {
    where.amount = {
      ...(filter.minAmount ? { gte: filter.minAmount } : {}),
      ...(filter.maxAmount ? { lte: filter.maxAmount } : {}),
    };
  }
  if (filter.tags && filter.tags.length > 0) {
    where.tags = { hasSome: filter.tags };
  }
  return where;
}

@Injectable()
export class EscrowRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly cache?: CacheService,
    @Optional()
    private readonly config?: ConfigService,
  ) {}

  /** `ESCROW_CACHE_TTL_SECONDS`, defaulting to and capped at 60 (R-CA-03). */
  private cacheTtlSeconds(): number {
    const configured = this.config?.get<number>('ESCROW_CACHE_TTL_SECONDS');
    return Math.min(
      configured ?? ESCROW_CACHE_TTL_SECONDS,
      ESCROW_CACHE_TTL_SECONDS,
    );
  }

  private cacheKey(id: string): string {
    return `escrow:${id}`;
  }

  private async invalidate(id: string): Promise<void> {
    await this.cache?.del(this.cacheKey(id));
  }

  /**
   * Invalidates the cached escrow for callers that mutate escrow state as a
   * side effect of another write (e.g. creating a dispute transitions the
   * linked escrow to DISPUTED) without going through this repository.
   */
  async invalidateCache(id: string): Promise<void> {
    await this.invalidate(id);
  }

  /**
   * Appends a row to the EscrowEvent audit table, recording who caused the
   * transition (#1460). `actor` is optional so legacy call sites keep working,
   * but every transition path passes one.
   */
  private async writeEvent(
    escrowId: string,
    fromState: string | null,
    toState: string,
    actor?: EscrowActor,
  ): Promise<void> {
    await this.prisma.escrowEvent.create({
      data: {
        escrowId,
        fromState,
        toState,
        actorType: actor?.type ?? null,
        actorAddress: actor?.address ?? null,
      },
    });
  }

  /** Persists a new escrow record with the given DTO fields and vendor address. */
  async create(
    dto: CreateEscrowDto,
    vendorAddress: string,
    actor?: EscrowActor,
  ): Promise<EscrowRecord> {
    const created = await this.prisma.escrow.create({
      data: {
        id: randomUUID(),
        ...dto,
        vendorAddress,
        state: 'CREATED',
      },
    });
    await this.writeEvent(created.id, null, 'CREATED', actor);
    return toEscrowRecord(created);
  }

  /**
   * Finds the first escrow matching both vendorAddress and itemRef,
   * used to detect duplicate submissions for the same item reference.
   * Uses findFirst (LIMIT 1) rather than findMany so only one row is
   * loaded; orderBy makes the result deterministic when duplicates exist.
   */
  findByVendorAndItem(
    vendorAddress: string,
    itemRef: string,
  ): Promise<EscrowRecord | null> {
    return this.prisma.escrow
      .findFirst({
        where: { vendorAddress, itemRef },
        orderBy: { createdAt: 'asc' },
      })
      .then((row) => (row ? toEscrowRecord(row) : null));
  }

  /**
   * Returns a cached escrow by ID (TTL from `ESCROW_CACHE_TTL_SECONDS`, at
   * most 60 seconds) or falls through
   * to the database on a cache miss. Cached records are revived so callers
   * get the same field types on a hit as on a miss.
   */
  async findById(id: string): Promise<EscrowRecord | null> {
    const cached = await this.cache?.get<EscrowRecord>(this.cacheKey(id));
    if (cached) return reviveCachedEscrow(cached);
    const row = await this.prisma.escrow.findUnique({ where: { id } });
    if (!row) return null;
    const record = toEscrowRecord(row);
    await this.cache?.set(this.cacheKey(id), record, this.cacheTtlSeconds());
    return record;
  }

  /**
   * Returns a cursor-paginated slice of escrows for the given vendor,
   * ordered newest-first. Pass `cursor` (an escrow ID) to get the page
   * after that record; omit it for the first page.
   */
  findByVendor(
    vendorAddress: string,
    cursor?: string,
    take = 20,
  ): Promise<EscrowRecord[]> {
    return this.prisma.escrow
      .findMany({
        where: { vendorAddress },
        orderBy: { createdAt: 'desc' },
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      })
      .then((rows) => rows.map(toEscrowRecord));
  }

  /**
   * Returns a cursor-paginated slice of escrows for the given buyer,
   * ordered newest-first. Pass `cursor` (an escrow ID) to get the page
   * after that record; omit it for the first page.
   */
  findByBuyer(
    buyerAddress: string,
    cursor?: string,
    take = 20,
  ): Promise<EscrowRecord[]> {
    return this.prisma.escrow
      .findMany({
        where: { buyerAddress },
        orderBy: { createdAt: 'desc' },
        take,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      })
      .then((rows) => rows.map(toEscrowRecord));
  }

  /**
   * Aggregates the buyer's escrow counts and amounts in SQL.
   * The caller address is always supplied by the authenticated request.
   */
  async getBuyerSummary(
    buyerAddress: string,
  ): Promise<
    Array<{ state: string; currency: string; count: number; total: number }>
  > {
    const rows = await this.prisma.escrow.groupBy({
      by: ['state', 'currency'],
      where: { buyerAddress },
      _count: { _all: true },
      _sum: { amount: true },
    });
    return rows.map((row) => ({
      state: String(row.state),
      currency: row.currency,
      count: row._count._all,
      total: Number(row._sum.amount ?? 0),
    }));
  }

  /** Updates the escrow state and invalidates its cache entry. */
  async updateState(
    id: string,
    state: EscrowState,
    actor?: EscrowActor,
  ): Promise<EscrowRecord> {
    const existing = await this.findById(id);
    const data: Prisma.EscrowUpdateInput = { state };
    if (state === 'FUNDED' && !existing?.fundedAt) {
      data.fundedAt = new Date();
    } else if (state === 'DISPUTED' && !existing?.disputedAt) {
      data.disputedAt = new Date();
    } else if (state === 'COMPLETED' && !existing?.completedAt) {
      data.completedAt = new Date();
    }
    const result = await this.prisma.escrow.update({
      where: { id },
      data,
    });
    await this.writeEvent(id, existing?.state ?? null, state, actor);
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /** Attaches a tracking ID to the escrow and invalidates its cache entry. */
  async updateTracking(id: string, trackingId: string): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { trackingId },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /** Updates tags on the escrow and invalidates its cache entry. */
  async updateTags(id: string, tags: string[]): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { tags },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /** Stores a vendor-only note and invalidates the cached escrow record. */
  async updateVendorNote(
    id: string,
    vendorNote: string | null,
  ): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { vendorNote },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Returns a paginated, sorted slice of escrows for the given vendor.
   * Sorts by date or amount; returns the total count before slicing.
   *
   * @returns a {@link VendorEscrowsResult} with the page data and total count.
   */
  async findVendorEscrows(
    vendorAddress: string,
    state: string | string[] | undefined,
    sort: 'date' | 'amount',
    order: 'asc' | 'desc',
    page: number,
    limit: number,
    filters: Omit<EscrowListFilter, 'vendorAddress' | 'state'> = {},
  ): Promise<VendorEscrowsResult> {
    return this.findEscrows(
      { ...filters, vendorAddress, state },
      sort,
      order,
      page,
      limit,
    );
  }

  /**
   * Returns a paginated, sorted slice of escrows matching every set field of
   * `filter`. `total` is the count of all matching rows, ignoring paging.
   */
  async findEscrows(
    filter: EscrowListFilter,
    sort: 'date' | 'amount',
    order: 'asc' | 'desc',
    page: number,
    limit: number,
  ): Promise<VendorEscrowsResult> {
    const where = buildEscrowWhere(filter);
    const orderBy =
      sort === 'amount' ? { amount: order } : { createdAt: order };
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.prisma.escrow.findMany({
        where,
        orderBy,
        skip,
        take: limit,
      }),
      this.prisma.escrow.count({ where }),
    ]);

    return { data: data.map(toEscrowRecord), total };
  }

  /** Returns the escrow with its dispute, or null when the id is unknown. */
  async findByIdWithDispute(id: string): Promise<EscrowWithDispute | null> {
    const row = await this.prisma.escrow.findUnique({
      where: { id },
      include: { disputes: true },
    });
    if (!row) return null;
    const { disputes, ...escrow } = row;
    return {
      escrow: toEscrowRecord(escrow),
      dispute: disputes[0] ? toDisputeRecord(disputes[0]) : null,
    };
  }

  /**
   * Transitions the escrow to SHIPPED, records the tracking ID, optional
   * carrier, and ship timestamp, then invalidates the cache.
   */
  async markShipped(
    id: string,
    trackingId: string,
    carrier: string | null = null,
    proofUrls: string[] = [],
  ): Promise<{ changed: boolean; record?: EscrowRecord }> {
    const result = await this.prisma.escrow.updateMany({
      where: { id, state: 'FUNDED' },
      data: { state: 'SHIPPED', trackingId, carrier, shippedAt: new Date(), proofUrls },
    });
    await this.writeEvent(id, existing?.state ?? null, 'SHIPPED', actor);
    await this.invalidate(id);

    if (result.count === 0) {
      const current = await this.findById(id);
      return { changed: false, record: current };
    }

    const updated = await this.findById(id);
    return { changed: true, record: updated };
  }

  /**
   * Replaces the tracking details for a shipped escrow and records the
   * previous and new values in the same transaction. The conditional update
   * enforces the correction limit even when concurrent requests race.
   */
  async correctTrackingNumber(
    id: string,
    trackingId: string,
    carrier: string | null,
    actor: EscrowActor,
  ): Promise<EscrowRecord> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.escrow.findUnique({ where: { id } });
      if (!existing) {
        throw new NotFoundException(`Escrow ${id} not found`);
      }
      if (existing.state !== 'SHIPPED') {
        throw new ConflictException(
          `Cannot correct tracking details for an escrow in ${existing.state} state. Escrow must be in SHIPPED state.`,
        );
      }

      const claimed = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE "Escrow"
        SET "trackingId" = ${trackingId},
            "carrier" = ${carrier},
            "trackingCheckedAt" = NULL,
            "lastNotifiedTrackingStatus" = NULL,
            "stallNotifiedCheckpointAt" = NULL,
            "trackingCorrectionCount" = "trackingCorrectionCount" + 1,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${id}
          AND "state" = 'SHIPPED'
          AND "trackingId" IS NOT DISTINCT FROM ${existing.trackingId}
          AND "trackingCorrectionCount" < ${MAX_TRACKING_CORRECTIONS}
        RETURNING "id"
      `;

      if (claimed.length === 0) {
        throw new ConflictException(
          `Tracking details for escrow ${id} changed concurrently or have already been corrected ${MAX_TRACKING_CORRECTIONS} times.`,
        );
      }

      await tx.$executeRaw`
        INSERT INTO "EscrowTrackingCorrection" (
          "id",
          "escrowId",
          "previousTrackingId",
          "trackingId",
          "previousCarrier",
          "carrier",
          "actorType",
          "actorAddress"
        )
        VALUES (
          ${randomUUID()},
          ${id},
          ${existing.trackingId},
          ${trackingId},
          ${existing.carrier},
          ${carrier},
          ${actor.type},
          ${actor.address ?? null}
        )
      `;

      const record = await tx.escrow.findUnique({ where: { id } });
      if (!record) {
        throw new NotFoundException(`Escrow ${id} not found`);
      }
      return toEscrowRecord(record);
    });

    await this.invalidate(id);
    return updated;
  }

  /** Records when the tracking carrier was last checked for an escrow. */
  async markTrackingChecked(
    id: string,
    checkedAt = new Date(),
  ): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { trackingCheckedAt: checkedAt },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Persists the last delay/exception tracking status for which the vendor was
   * notified, or clears it to null when the shipment leaves those states
   * (issue #1292).
   */
  /**
   * Claims the STALLED alert for one carrier checkpoint (#1378).
   *
   * Sets `stallNotifiedCheckpointAt` to `checkpointAt` only if the escrow is
   * still SHIPPED and no alert was sent for that checkpoint yet, and returns
   * whether this call made the change. A conditional update rather than a read
   * then write, so a poll cycle and an admin refresh running together cannot
   * both send the alert. A later checkpoint no longer matches the stored
   * value, which re-arms the alert.
   */
  async claimStallNotification(
    id: string,
    checkpointAt: Date,
  ): Promise<boolean> {
    const result = await this.prisma.escrow.updateMany({
      where: {
        id,
        state: 'SHIPPED',
        OR: [
          { stallNotifiedCheckpointAt: null },
          { stallNotifiedCheckpointAt: { not: checkpointAt } },
        ],
      },
      data: { stallNotifiedCheckpointAt: checkpointAt },
    });
    if (result.count > 0) {
      await this.invalidate(id);
    }
    return result.count > 0;
  }

  async updateLastNotifiedTrackingStatus(
    id: string,
    status: string | null,
  ): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { lastNotifiedTrackingStatus: status },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Resolves a Soroban contract escrow id (`u64`) to the backend escrow's UUID.
   *
   * The contract mints its own identifier from an on-chain counter and the
   * backend mints a UUID, so inbound chain events carry an id this side cannot
   * use directly. `contractEscrowId` is the only join between them, and it is
   * unique, so at most one row can match. Returns null when the on-chain escrow
   * has not been mapped to a backend row yet.
   */
  /**
   * Returns the on-chain `contractEscrowId` for a backend escrow, or null
   * when the row does not exist or was never submitted on-chain.
   *
   * Callers that need to invoke the contract (e.g. the DLQ replay path,
   * issue #844) only ever want the u64 the contract minted — not the whole
   * row — so the lookup selects just that column.
   */
  async findContractEscrowId(id: string): Promise<bigint | null> {
    const row = await this.prisma.escrow.findUnique({
      where: { id },
      select: { contractEscrowId: true },
    });
    return row?.contractEscrowId ?? null;
  }

  /**
   * Looks up the backend UUID of an escrow by its on-chain contractEscrowId.
   *
   * @param contractEscrowId On-chain contract escrow ID (bigint).
   * @returns Backend UUID string or null if not found.
   */
  async findIdByContractEscrowId(
    contractEscrowId: bigint,
  ): Promise<string | null> {
    const row = await this.prisma.escrow.findUnique({
      where: { contractEscrowId },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** Transitions the escrow to COMPLETED and invalidates the cache. */
  async markCompleted(id: string, actor?: EscrowActor): Promise<EscrowRecord> {
    const existing = await this.findById(id);
    const data: Prisma.EscrowUpdateInput = { state: 'COMPLETED' };
    if (!existing?.completedAt) {
      data.completedAt = new Date();
    }
    const result = await this.prisma.escrow.update({
      where: { id },
      data,
    });
    await this.writeEvent(id, existing?.state ?? null, 'COMPLETED', actor);
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Transitions the escrow to REFUNDED, records `refundedAt` in the same write
   * (#1402), and invalidates the cache.
   */
  async markRefunded(id: string, actor?: EscrowActor): Promise<EscrowRecord> {
    const existing = await this.findById(id);
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { state: 'REFUNDED', refundedAt: new Date() },
    });
    await this.writeEvent(id, existing?.state ?? null, 'REFUNDED', actor);
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Transitions the escrow to DELIVERED, records both delivery timestamps,
   * and invalidates the cache.
   */
  async markDelivered(
    id: string,
    deliveredAt = new Date(),
    actor?: EscrowActor,
  ): Promise<EscrowRecord> {
    const existing = await this.findById(id);
    const result = await this.prisma.escrow.update({
      where: { id },
      data: {
        state: 'DELIVERED',
        deliveredAt,
        deliveryRecordedAt: deliveredAt,
      },
    });
    await this.writeEvent(id, existing?.state ?? null, 'DELIVERED', actor);
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Records a submitted auto-release transaction without changing `state`.
   *
   * Submission is not confirmation. The worker knows only that the network
   * accepted the transaction; whether it lands is decided on chain, and the
   * `AutoReleased` event is what says so. Marking a terminal state here would
   * make an escrow terminal on the strength of a transaction that may still
   * fail, and would then cause `syncStateFromChain` to skip the real event as
   * `terminal_state` — taking the completion notification with it.
   *
   * `autoReleaseTxHash` alone is enough to keep the escrow out of
   * {@link findAutoReleaseEligible}, so no resubmission can follow.
   */
  async recordAutoReleaseSubmission(
    id: string,
    txHash: string,
    submittedAt = new Date(),
  ): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: {
        autoReleaseSubmittedAt: submittedAt,
        autoReleaseTxHash: txHash,
      },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Transitions the escrow to CANCELLED, records the cancellation timestamp,
   * and invalidates the cache.
   */
  async markCancelled(
    id: string,
    expectedState: string = 'FUNDED',
  ): Promise<{ changed: boolean; record?: EscrowRecord }> {
    const result = await this.prisma.escrow.updateMany({
      where: { id, state: expectedState },
      data: {
        state: 'CANCELLED',
        cancelledAt: new Date(),
      },
    });
    await this.writeEvent(id, existing?.state ?? null, 'CANCELLED', actor);
    await this.invalidate(id);

    if (result.count === 0) {
      const current = await this.findById(id);
      return { changed: false, record: current };
    }

    const updated = await this.findById(id);
    return { changed: true, record: updated };
  }

  /**
   * Returns a capped page of SHIPPED escrows that have a non-null trackingId
   * and a mapped `contractEscrowId`, belonging to vendors with tracking
   * enabled (or with no settings row, defaulting to true). Unmapped escrows
   * (no `contractEscrowId`) are excluded in-query so the tracking poll never
   * wastes a carrier call on them (#960).
   *
   * Results prioritize escrows that have never been checked, then the oldest
   * check timestamp, so a capped batch rotates across all eligible rows.
   */
  findShippedWithTracking(limit = 50): Promise<EscrowRecord[]> {
    // `contractEscrowId: { not: null }` excludes unmapped escrows before any
    // carrier call, so a slow or missing contract mapping never costs a
    // logistics request. `take` caps the batch per cycle. Both predicates are
    // in the `where` so Postgres can use `@@index([state, trackingId])`.
    return this.prisma.escrow
      .findMany({
        where: {
          state: 'SHIPPED',
          trackingId: { not: null },
          contractEscrowId: { not: null },
          vendor: {
            NOT: {
              trackingSettings: {
                enableTracking: false,
              },
            },
          },
        },
        orderBy: [
          { trackingCheckedAt: { sort: 'asc', nulls: 'first' } },
          { createdAt: 'asc' },
        ],
        take: limit,
      })
      .then((escrows) => escrows.map(toEscrowRecord));
  }

  /**
   * Returns DELIVERED escrows whose deliveredAt is at or before
   * `referenceTime - AUTO_RELEASE_WINDOW_HOURS`, with no open dispute and no
   * existing or in-flight auto-release transaction. Callers pass the reference
   * time (normally now); this method derives the cutoff from it.
   *
   * The state predicate must stay in step with {@link markDelivered}, which is
   * the only writer of `deliveredAt` and sets `state: 'DELIVERED'` in the same
   * update. Querying any other state alongside a non-null `deliveredAt` asks
   * for a combination the application cannot produce, so the query matches
   * nothing and auto-release silently never fires (issue #395).
   *
   * At most `limit` oldest-delivered records are returned, so a backlog cannot
   * grow each worker cycle's load.
   *
   * @returns an {@link AutoReleaseEligibleResult} of eligible escrow records.
   */
  findAutoReleaseEligible(
    referenceTime = new Date(),
    limit = 50,
  ): Promise<AutoReleaseEligibleResult> {
    const cutoff = new Date(
      referenceTime.getTime() -
        AUTO_RELEASE_WINDOW_HOURS * MILLISECONDS_PER_HOUR,
    );
    return this.prisma.escrow
      .findMany({
        where: {
          state: 'DELIVERED',
          deliveredAt: { lte: cutoff },
          disputeId: null,
          autoReleaseTxHash: null,
          autoReleaseSubmittedAt: null,
        },
        // Oldest delivery first, with id as a tie-break. Without an explicit
        // order Postgres may return these rows in any sequence, which makes
        // batch processing non-deterministic: which escrow is attempted first
        // (and therefore which is retried after a partial failure) would vary
        // between runs.
        orderBy: [{ deliveredAt: 'asc' }, { id: 'asc' }],
        take: limit,
      })
      .then((rows) => rows.map(toEscrowRecord));
  }

  /**
   * Returns DELIVERED escrows inside the final
   * `AUTO_RELEASE_REMINDER_LEAD_HOURS` of the auto-release window — delivered
   * more than `AUTO_RELEASE_WINDOW_HOURS - lead` ago but not yet past the
   * full window — with no open dispute and no auto-release in flight.
   *
   * These are the escrows the buyer should be warned about before funds
   * release automatically (#1389). Escrows already past the window are
   * excluded: {@link findAutoReleaseEligible} owns those, and reminding a
   * buyer whose release is imminent (or already submitted) is noise.
   */
  findAutoReleaseReminderEligible(
    referenceTime = new Date(),
    limit = 50,
  ): Promise<AutoReleaseEligibleResult> {
    const now = referenceTime.getTime();
    return this.prisma.escrow
      .findMany({
        where: {
          state: 'DELIVERED',
          deliveredAt: {
            gt: new Date(
              now - AUTO_RELEASE_WINDOW_HOURS * MILLISECONDS_PER_HOUR,
            ),
            lte: new Date(
              now -
                (AUTO_RELEASE_WINDOW_HOURS - AUTO_RELEASE_REMINDER_LEAD_HOURS) *
                  MILLISECONDS_PER_HOUR,
            ),
          },
          disputeId: null,
          autoReleaseTxHash: null,
          autoReleaseSubmittedAt: null,
        },
        orderBy: [{ deliveredAt: 'asc' }, { id: 'asc' }],
        take: limit,
      })
      .then((rows) => rows.map(toEscrowRecord));
  }

  /**
   * Returns FUNDED escrows whose `fundedAt` is at least
   * `UNSHIPPED_FUNDED_REMINDER_HOURS` old — money locked with the vendor but
   * nothing shipped (#1390). `fundedAt` is stamped by `updateState` on the
   * transition to FUNDED, so rows missing it (legacy data) simply never
   * match and are never reminded.
   */
  findUnshippedFundedEscrows(
    referenceTime = new Date(),
    limit = 50,
  ): Promise<EscrowRecord[]> {
    const cutoff = new Date(
      referenceTime.getTime() -
        UNSHIPPED_FUNDED_REMINDER_HOURS * MILLISECONDS_PER_HOUR,
    );
    return this.prisma.escrow
      .findMany({
        where: {
          state: 'FUNDED',
          fundedAt: { lte: cutoff },
        },
        orderBy: [{ fundedAt: 'asc' }, { id: 'asc' }],
        take: limit,
      })
      .then((rows) => rows.map(toEscrowRecord));
  }

  /**
   * Atomically claims an escrow for auto-release by setting autoReleaseSubmittedAt.
   */
  async markAutoReleaseSubmitting(id: string): Promise<EscrowRecord | null> {
    const { count } = await this.prisma.escrow.updateMany({
      where: { id, autoReleaseSubmittedAt: null },
      data: { autoReleaseSubmittedAt: new Date() },
    });
    if (count === 0) {
      return null;
    }
    const result = await this.findById(id);
    await this.invalidate(id);
    return result;
  }

  /**
   * Clears the auto-release lock by nulling autoReleaseSubmittedAt,
   * allowing a retry on the next poll cycle.
   */
  async clearAutoReleaseSubmitting(id: string): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { autoReleaseSubmittedAt: null },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Finalises an auto-release by transitioning to RELEASED, recording the
   * on-chain transaction hash and `releasedAt` in the same write (#1402), then
   * invalidates the cache.
   */
  async markAutoReleased(
    id: string,
    txHash: string,
    actor?: EscrowActor,
  ): Promise<EscrowRecord> {
    const existing = await this.findById(id);
    const result = await this.prisma.escrow.update({
      where: { id },
      data: {
        state: 'RELEASED',
        autoReleaseTxHash: txHash,
        releasedAt: new Date(),
      },
    });
    await this.writeEvent(id, existing?.state ?? null, 'RELEASED', actor);
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Atomically claims an escrow for delivery recording by setting
   * deliveryRecordedAt. Returns null if the escrow is not in SHIPPED
   * state or has already been claimed, preventing concurrent delivery
   * recordings across worker instances.
   */
  async claimDelivery(id: string): Promise<EscrowRecord | null> {
    const escrow = await this.prisma.escrow.findUnique({ where: { id } });
    if (
      !escrow ||
      escrow.state !== 'SHIPPED' ||
      escrow.deliveryRecordedAt !== null
    ) {
      return null;
    }
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { deliveryRecordedAt: new Date() },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Clears the delivery-recording claim by nulling deliveryRecordedAt,
   * allowing a retry on the next poll cycle when the contract call fails.
   */
  async clearDeliveryClaim(id: string): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: { deliveryRecordedAt: null },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Returns the chronological event history for the given escrow from the
   * EscrowEvent audit table. Returns an empty array if no events exist.
   *
   * @returns an {@link EventsResult} ordered oldest-first.
   */
  async findEvents(escrowId: string): Promise<EventsResult> {
    const rawEvents = await this.prisma.escrowEvent.findMany({
      where: { escrowId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    return rawEvents.map((e) => ({
      event: e.toState,
      occurredAt: e.createdAt,
      fromState: e.fromState,
      toState: e.toState,
      actorType: e.actorType,
      actorAddress: e.actorAddress,
    }));
  }

  /**
   * Issue #1418 — Searches escrows by id, tracking id or item ref.
   * Returns up to 10 matches. % and _ are matched literally.
   *
   * @param query Search term (3 to 100 characters)
   * @returns Up to 10 matching escrows with id, itemRef and itemName
   */
  async searchEscrows(
    query: string,
  ): Promise<Array<{ id: string; itemRef: string; itemName: string }>> {
    const escaped = query.replace(/[%_]/g, '\\$&');
    const results = await this.prisma.escrow.findMany({
      where: {
        OR: [
          { id: { contains: query, mode: 'insensitive' } },
          { trackingId: { contains: escaped, mode: 'insensitive' } },
          { itemRef: { contains: escaped, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        itemRef: true,
        itemName: true,
      },
      take: 10,
    });
    return results;
  }

  // ── Issue #28 ─────────────────────────────────────────────────────────────

  /**
   * Persists encrypted buyer contact info on the escrow record.
   * Both values arrive pre-encrypted from EscrowService — the repository
   * treats them as opaque strings and never decrypts them.
   * Invalidates the cache so the next read reflects the update.
   */
  async saveBuyerContact(
    id: string,
    encryptedEmail: string | null,
    encryptedPhone: string | null,
  ): Promise<EscrowRecord> {
    const result = await this.prisma.escrow.update({
      where: { id },
      data: {
        buyerContactEmail: encryptedEmail,
        buyerContactPhone: encryptedPhone,
      },
    });
    await this.invalidate(id);
    return toEscrowRecord(result);
  }

  /**
   * Returns completed escrow count and dispute rate percentage (0-100) for public vendor profile (#1153).
   */
  async getVendorPublicStats(
    vendorAddress: string,
  ): Promise<{ completedEscrows: number; disputeRate: number }> {
    const groups = await this.prisma.escrow.groupBy({
      by: ['state'],
      where: { vendorAddress },
      _count: { _all: true },
    });

    let total = 0;
    let completed = 0;
    let disputed = 0;

    for (const g of groups) {
      const count = g._count._all;
      total += count;
      if (g.state === 'COMPLETED' || g.state === 'RELEASED') {
        completed += count;
      }
      if (g.state === 'DISPUTED') {
        disputed += count;
      }
    }

    const disputeRate = total > 0 ? (disputed / total) * 100 : 0;
    return { completedEscrows: completed, disputeRate };
  }

  /**
   * Median hours from funding to shipment for the vendor's shipments in the
   * last `windowDays` days, computed in SQL (#1427).
   *
   * A shipment is measurable when it has both `fundedAt` and `shippedAt`. The
   * window is applied to `shippedAt`. Returns null when there are fewer than
   * `minShipments` measurable shipments, so one fast shipment cannot be
   * presented as the vendor's typical speed.
   */
  async getMedianShipHours(
    vendorAddress: string,
    now: Date = new Date(),
    windowDays: number = 90,
    minShipments: number = 5,
  ): Promise<number | null> {
    const since = new Date(now.getTime() - windowDays * 86_400_000);
    const rows = await this.prisma.$queryRaw<
      Array<{
        shipmentCount: number | bigint;
        medianHours: number | string | null;
      }>
    >`
      SELECT
        COUNT(*) AS "shipmentCount",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY s."hours") AS "medianHours"
      FROM (
        SELECT (EXTRACT(EPOCH FROM ("shippedAt" - "fundedAt")) / 3600.0)::float8 AS "hours"
        FROM "Escrow"
        WHERE "vendorAddress" = ${vendorAddress}
          AND "fundedAt" IS NOT NULL
          AND "shippedAt" IS NOT NULL
          AND "shippedAt" >= "fundedAt"
          AND "shippedAt" >= ${since}
      ) s
    `;

    const row = rows[0];
    if (
      !row ||
      Number(row.shipmentCount) < minShipments ||
      row.medianHours === null
    ) {
      return null;
    }
    return Number(row.medianHours);
  }
}
