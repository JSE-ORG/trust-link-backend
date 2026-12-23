import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** Vendor default for `VendorTrackingSettings.trackingHistoryRetentionDays`. */
export const DEFAULT_TRACKING_HISTORY_RETENTION_DAYS = 90;

/** Upper bound on checkpoints returned for one escrow. */
export const TRACKING_HISTORY_MAX_EVENTS = 500;

/** One carrier checkpoint as reported by a logistics provider. */
export interface TrackingCheckpoint {
  status: string;
  location?: string | null;
  description: string;
  occurredAt: Date;
}

/** A stored checkpoint (#1377). */
export interface TrackingEventRecord {
  id: string;
  escrowId: string;
  status: string;
  location: string | null;
  description: string;
  occurredAt: Date;
  createdAt: Date;
}

/**
 * Stores and reads the carrier checkpoints the tracking poll sees (#1377).
 *
 * Rows are unique per (escrowId, status, occurredAt), so writing the same
 * carrier history again on the next poll inserts nothing.
 */
@Injectable()
export class TrackingEventRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Inserts the checkpoints that are not stored yet and returns how many were
   * new. Checkpoints without a valid timestamp or status are skipped: the
   * timestamp is part of the dedupe key, so they could never be deduplicated.
   */
  async recordCheckpoints(
    escrowId: string,
    checkpoints: TrackingCheckpoint[],
  ): Promise<number> {
    const seen = new Set<string>();
    const data: Array<{
      escrowId: string;
      status: string;
      location: string | null;
      description: string;
      occurredAt: Date;
    }> = [];

    for (const checkpoint of checkpoints) {
      const occurredAt = new Date(checkpoint.occurredAt);
      const status = checkpoint.status?.trim();
      if (!status || Number.isNaN(occurredAt.getTime())) {
        continue;
      }
      const key = `${status}|${occurredAt.getTime()}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      data.push({
        escrowId,
        status,
        location: checkpoint.location?.trim() || null,
        description: checkpoint.description ?? '',
        occurredAt,
      });
    }

    if (data.length === 0) {
      return 0;
    }
    const result = await this.prisma.trackingEvent.createMany({
      data,
      skipDuplicates: true,
    });
    return result.count;
  }

  /** Stored checkpoints for an escrow, oldest first. */
  findHistory(escrowId: string): Promise<TrackingEventRecord[]> {
    return this.prisma.trackingEvent.findMany({
      where: { escrowId },
      orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: TRACKING_HISTORY_MAX_EVENTS,
    });
  }

  /** Timestamp of the newest stored checkpoint, or null when there is none. */
  async findLatestOccurredAt(escrowId: string): Promise<Date | null> {
    const result = await this.prisma.trackingEvent.aggregate({
      where: { escrowId },
      _max: { occurredAt: true },
    });
    return result._max.occurredAt ?? null;
  }

  /**
   * Deletes checkpoints older than their vendor's
   * `trackingHistoryRetentionDays`. Vendors without a settings row use the
   * default of 90 days. Returns the number of rows deleted.
   *
   * `now` is passed as an ISO string and converted to UTC in SQL, because
   * Prisma stores DateTime as `timestamp without time zone` in UTC; binding a
   * JS Date would depend on the server's time zone.
   */
  deleteExpired(now: Date): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM "TrackingEvent" AS te
      USING "Escrow" AS e
      LEFT JOIN "VendorTrackingSettings" AS s
        ON s."vendorAddress" = e."vendorAddress"
      WHERE te."escrowId" = e."id"
        AND te."occurredAt" <
          ((${now.toISOString()})::timestamptz AT TIME ZONE 'UTC')
          - make_interval(days => GREATEST(
              COALESCE(s."trackingHistoryRetentionDays", ${DEFAULT_TRACKING_HISTORY_RETENTION_DAYS}),
              1
            ))
    `;
  }
}
