import { Injectable } from '@nestjs/common';
import { type Notification, NotificationStatus, Prisma } from '@prisma/client';
import { PrismaService, toEscrowRecord } from '../prisma/prisma.service';
import type { EscrowRecord } from '../prisma/prisma.service';
import {
  buildPaginatedEnvelope,
  type PaginatedEnvelope,
} from '../common/pagination/pagination.helper';
import { resolveDateRange } from '../common/date-range';

export type VendorNotificationHistoryItem = {
  id: string;
  createdAt: Date;
  escrowId: string;
  type: string;
  channel: string;
  status: NotificationStatus;
  sentAt: Date | null;
  failedAt: Date | null;
  attemptCount: number;
};

export type AdminNotificationItem = {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  escrowId: string;
  type: string;
  channel: string;
  status: NotificationStatus;
  retryCount: number;
  sentAt: Date | null;
  failedAt: Date | null;
  lastError: string | null;
  providerMessageId: string | null;
  attemptCount: number;
  lastResponseCode: number | null;
};

export type EscrowTimelineNotification = {
  id: string;
  type: string;
  channel: string;
  status: NotificationStatus;
  createdAt: Date;
};

export type RetryNotification = {
  id: string;
  status: NotificationStatus;
  type: string;
  channel: string;
  recipientAddress: string;
  message: string;
  escrow: EscrowRecord;
};

export interface CreateNotificationInput {
  escrowId: string;
  type: string;
  channel: 'EMAIL' | 'SMS';
  recipientAddress: string;
  message: string;
  providerMessageId?: string | null;
  attemptCount?: number;
  lastResponseCode?: number | null;
}

/**
 * Owns every `notification` query (R-DB-02, issue #845).
 *
 * Notification delivery records are written from two places — the dispatch
 * paths in `NotificationsService` and the retry workers in
 * `NotificationRetryQueueService` — and the retry workers additionally stamp
 * status transitions. Keeping those writes here means neither service has to
 * reach for `PrismaService`, and the "what counts as SENT / FAILED" rules live
 * in one file rather than being restated at six call sites.
 */
@Injectable()
export class NotificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records the outcome of a delivery attempt once the provider call has run
   * (successfully or not). `providerMessageId` / `lastResponseCode` are the
   * provider's own identifiers, nullable when the call never got that far.
   */
  create(input: CreateNotificationInput): Promise<Notification> {
    return this.prisma.notification.create({
      data: {
        escrowId: input.escrowId,
        type: input.type,
        channel: input.channel,
        recipientAddress: input.recipientAddress,
        message: input.message,
        providerMessageId: input.providerMessageId ?? null,
        attemptCount: input.attemptCount ?? 0,
        lastResponseCode: input.lastResponseCode ?? null,
      },
    });
  }

  /**
   * Marks a notification delivered, stamping `sentAt` and recording how many
   * retries it took (0 when the first attempt succeeded).
   */
  markSent(id: string, retryCount: number): Promise<Notification> {
    return this.prisma.notification.update({
      where: { id },
      data: {
        status: 'SENT',
        sentAt: new Date(),
        retryCount,
      },
    });
  }

  /**
   * Records a failed attempt without ending the notification: the row keeps
   * whatever status it had so the retry queue can pick it back up, and
   * `retryCount` / `lastError` explain what happened.
   */
  markAttemptFailed(
    id: string,
    retryCount: number,
    lastError: string,
  ): Promise<Notification> {
    return this.prisma.notification.update({
      where: { id },
      data: {
        retryCount,
        failedAt: new Date(),
        lastError,
      },
    });
  }

  /**
   * Marks a notification terminally `FAILED` �?" the retry budget is spent.
   */
  markFailed(id: string): Promise<Notification> {
    return this.prisma.notification.update({
      where: { id },
      data: {
        status: 'FAILED',
      },
    });
  }

  async findLatestByProviderMessageId(
    providerMessageId: string,
  ): Promise<Notification | null> {
    return this.prisma.notification.findFirst({
      where: { providerMessageId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async markDelivered(id: string, deliveredAt = new Date()): Promise<Notification> {
    return this.prisma.notification.update({
      where: { id },
      data: { deliveredAt },
    });
  }

  async markBounced(id: string, bouncedAt = new Date()): Promise<Notification> {
    return this.prisma.notification.update({
      where: { id },
      data: { bouncedAt, status: 'FAILED', failedAt: bouncedAt },
    });
  }

  /**
   * Deletes finished (SENT or FAILED) notifications created before `before`
   * (issue #1296). PENDING rows are never touched: the retry queue still owns them.
   */
  pruneFinishedOlderThan(before: Date): Promise<Prisma.BatchPayload> {
    return this.prisma.notification.deleteMany({
      where: {
        status: { in: ['SENT', 'FAILED'] },
        createdAt: { lt: before },
      },
    });
  }

  /**
   * Returns the subset of `escrowIds` that already have at least one
   * notification row of `type`. Reminder jobs use this as a dedupe ledger
   * (#1389, #1390): a notification row is written for every dispatch
   * attempt, successful or not, so an escrow is reminded at most once.
   */
  async findEscrowIdsWithType(
    type: string,
    escrowIds: string[],
  ): Promise<Set<string>> {
    if (escrowIds.length === 0) {
      return new Set();
    }
    const rows = await this.prisma.notification.findMany({
      where: { type, escrowId: { in: escrowIds } },
      select: { escrowId: true },
      distinct: ['escrowId'],
    });
    return new Set(rows.map((row) => row.escrowId));
  }

  /**
   * Returns a paginated list of notification history for a vendor's escrows.
   * Deliberately excludes recipientAddress, message, and lastError to protect privacy.
   */
  async findVendorHistory(
    vendorAddress: string,
    query?: {
      page?: number;
      limit?: number;
      status?: NotificationStatus;
      escrowId?: string;
      type?: string;
      channel?: string;
      from?: string;
      to?: string;
    },
  ): Promise<PaginatedEnvelope<VendorNotificationHistoryItem>> {
    const rawPage = query?.page;
    const rawLimit = query?.limit;

    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.floor(rawPage))
        : 1;

    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
        : 20;

    const skip = (page - 1) * limit;

    const where: Prisma.NotificationWhereInput = {
      escrow: {
        vendorAddress,
      },
    };

    if (query?.status) {
      where.status = query.status;
    }
    if (query?.escrowId) {
      where.escrowId = query.escrowId;
    }
    if (query?.type) {
      where.type = query.type;
    }
    if (query?.channel) {
      where.channel = query.channel;
    }
    const dateFilter = resolveDateRange(query?.from, query?.to);
    if (dateFilter) {
      where.createdAt = dateFilter;
    }

    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          escrowId: true,
          type: true,
          channel: true,
          status: true,
          attemptCount: true,
          sentAt: true,
          failedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.notification.count({ where }),
    ]);

    return buildPaginatedEnvelope(rows, total, page, limit);
  }

  /** Loads a failed notification and its escrow for an admin retry. */
  async findByIdForRetry(id: string): Promise<RetryNotification | null> {
    const row = await this.prisma.notification.findUnique({
      where: { id },
      include: { escrow: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      status: row.status,
      type: row.type,
      channel: row.channel,
      recipientAddress: row.recipientAddress,
      message: row.message,
      escrow: toEscrowRecord(row.escrow),
    };
  }

  /**
   * Returns notification metadata for one escrow's timeline, oldest first.
   * Deliberately excludes recipientAddress, message, and lastError.
   */
  findByEscrowForTimeline(
    escrowId: string,
  ): Promise<EscrowTimelineNotification[]> {
    return this.prisma.notification.findMany({
      where: { escrowId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        type: true,
        channel: true,
        status: true,
        createdAt: true,
      },
    });
  }

  /**
   * Returns a paginated list of notifications for administrators.
   * Returns lastError and lastResponseCode, but never recipientAddress or message.
   */
  async findAdminNotifications(query?: {
    page?: number;
    limit?: number;
    status?: NotificationStatus;
    channel?: string;
    type?: string;
    from?: string;
    to?: string;
  }): Promise<PaginatedEnvelope<AdminNotificationItem>> {
    const rawPage = query?.page;
    const rawLimit = query?.limit;

    const page =
      typeof rawPage === 'number' && Number.isFinite(rawPage)
        ? Math.max(1, Math.floor(rawPage))
        : 1;

    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
        : 20;

    const skip = (page - 1) * limit;

    const where: Prisma.NotificationWhereInput = {};

    if (query?.status) {
      where.status = query.status;
    }
    if (query?.channel) {
      where.channel = query.channel;
    }
    if (query?.type) {
      where.type = query.type;
    }

    const dateFilter: Prisma.DateTimeFilter = {};
    if (query?.from) {
      dateFilter.gte = new Date(query.from);
    }
    if (query?.to) {
      const to = new Date(query.to);
      if (/^\d{4}-\d{2}-\d{2}$/.test(query.to)) {
        to.setUTCDate(to.getUTCDate() + 1);
        dateFilter.lt = to;
      } else {
        dateFilter.lte = to;
      }
    }
    if (Object.keys(dateFilter).length > 0) {
      where.createdAt = dateFilter;
    }

    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          escrowId: true,
          type: true,
          channel: true,
          status: true,
          retryCount: true,
          attemptCount: true,
          lastError: true,
          lastResponseCode: true,
          providerMessageId: true,
          sentAt: true,
          failedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.notification.count({ where }),
    ]);

    return buildPaginatedEnvelope(rows, total, page, limit);
  }
}
