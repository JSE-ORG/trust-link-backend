import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TrackingEventRepository } from '../escrow/tracking-event.repository';

/**
 * Daily cleanup of stored carrier checkpoints (#1377).
 *
 * Deletes checkpoints older than the owning vendor's
 * `VendorTrackingSettings.trackingHistoryRetentionDays` (90 days when the
 * vendor has no settings row). The comparison runs in one SQL statement, so
 * each vendor's own retention applies without loading vendors first.
 */
@Injectable()
export class TrackingHistoryRetentionService {
  private readonly logger = new Logger(TrackingHistoryRetentionService.name);

  constructor(private readonly trackingEvents: TrackingEventRepository) {}

  /** Runs daily at 03:15 server time; returns the number of rows deleted. */
  @Cron('15 3 * * *')
  async pruneExpiredCheckpoints(now: Date = new Date()): Promise<number> {
    try {
      const deleted = await this.trackingEvents.deleteExpired(now);
      this.logger.log(
        `Tracking history prune completed: ${deleted} checkpoints past their vendor's retention deleted`,
      );
      return deleted;
    } catch (error) {
      this.logger.error(
        `Tracking history prune failed: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      return 0;
    }
  }
}
