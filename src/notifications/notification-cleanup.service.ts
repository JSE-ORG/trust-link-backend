import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from './notification.repository';
import { MILLISECONDS_PER_DAY } from '../common/constants/time.constants';

/**
 * Daily job that prunes finished notification records (issue #1296).
 *
 * Runs at midnight UTC (`0 0 * * *`). Deletes SENT and FAILED `Notification`
 * rows created more than `NOTIFICATION_RETENTION_DAYS` ago (default 180).
 * PENDING rows are never deleted, so the retry queue keeps its work.
 */
@Injectable()
export class NotificationCleanupService {
  private readonly logger = new Logger(NotificationCleanupService.name);

  constructor(
    private readonly notifications: NotificationRepository,
    private readonly configService: ConfigService,
  ) {}

  @Cron('0 0 * * *')
  async pruneFinishedNotifications(): Promise<void> {
    const retentionDays = this.configService.get<number>(
      'NOTIFICATION_RETENTION_DAYS',
    );
    const cutoff = new Date(Date.now() - retentionDays * MILLISECONDS_PER_DAY);

    this.logger.log('Starting notification prune');
    const result = await this.notifications.pruneFinishedOlderThan(cutoff);
    this.logger.log(
      `Notification prune completed: ${result.count} SENT/FAILED notifications deleted (older than ${retentionDays} days)`,
    );
  }
}
