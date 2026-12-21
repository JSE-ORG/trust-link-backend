import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '../config/config.service';
import { DisputeRepository } from '../dispute/dispute.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { MILLISECONDS_PER_HOUR } from '../common/constants/time.constants';

@Injectable()
export class DisputeEscalationWorker {
  private readonly logger = new Logger(DisputeEscalationWorker.name);

  constructor(
    private readonly disputes: DisputeRepository,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  /** Runs once daily at midnight using the configured open-dispute age limit. */
  @Cron('0 0 * * *')
  async run(now = new Date()): Promise<number> {
    const adminEmail = this.config.get<string>('ADMIN_NOTIFICATION_EMAIL');
    if (!adminEmail?.trim()) {
      this.logger.warn(
        'ADMIN_NOTIFICATION_EMAIL is not configured — skipping stale dispute escalation',
      );
      return 0;
    }

    const hours =
      this.config.get<number>('DISPUTE_ESCALATION_HOURS') ?? 72;
    const cutoff = new Date(now.getTime() - hours * MILLISECONDS_PER_HOUR);
    const staleDisputes = await this.disputes.findStaleOpen(cutoff);
    if (staleDisputes.length === 0) {
      return 0;
    }

    await this.notifications.notifyStaleDisputesAdmin(staleDisputes, now);
    return staleDisputes.length;
  }
}
