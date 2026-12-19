import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminStatsService } from '../admin/stats/admin-stats.service';
import { DlqService } from '../dlq/dlq.service';
import { PrismaService } from '../prisma/prisma.service';
import { ScheduledJobRunRepository } from './scheduled-job-run.repository';
import { MILLISECONDS_PER_HOUR } from '../common/constants/time.constants';

@Injectable()
export class AdminDailySummaryWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AdminDailySummaryWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
    private readonly adminStats: AdminStatsService,
    private readonly dlq: DlqService,
    private readonly prisma: PrismaService,
    private readonly runs: ScheduledJobRunRepository,
  ) {}

  onModuleInit(): void {
    if (this.config.get('NODE_ENV') === 'test') return;
    const hour = this.config.get<number | undefined>('ADMIN_DAILY_SUMMARY_HOUR');
    if (hour === undefined || hour === null) return;
    this.timer = setInterval(() => {
      void this.run();
    }, MILLISECONDS_PER_HOUR);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(now = new Date()): Promise<void> {
    const configuredHour = this.config.get<number | undefined>('ADMIN_DAILY_SUMMARY_HOUR');
    if (configuredHour === undefined || configuredHour === null) return;
    const adminEmail = this.config.get<string>('ADMIN_NOTIFICATION_EMAIL');
    if (!adminEmail) return;
    if (this.running) return;
    if (now.getUTCHours() !== Number(configuredHour)) return;

    const periodKey = this.yesterdayUtcKey(now);
    const acquired = await this.runs.tryAcquire('admin-daily-summary', periodKey);
    if (!acquired) return;

    this.running = true;
    try {
      const { start, end } = this.yesterdayUtcRange(now);
      const [stats, dlq, failedNotifications] = await Promise.all([
        this.adminStats.getStats({ from: start.toISOString(), to: end.toISOString() }),
        this.dlq.summary(),
        this.prisma.notification.count({
          where: { status: 'FAILED', failedAt: { gte: start, lt: end } },
        }),
      ]);
      const createdYesterday = await this.prisma.escrow.count({
        where: { createdAt: { gte: start, lt: end } },
      });
      const completedYesterday = await this.prisma.escrow.count({
        where: {
          state: { in: ['COMPLETED', 'RELEASED'] },
          updatedAt: { gte: start, lt: end },
        },
      });

      await this.notifications.sendAdminDailySummary(adminEmail, {
        periodStart: start.toISOString(),
        periodEnd: end.toISOString(),
        escrowsCreated: createdYesterday,
        escrowsCompleted: completedYesterday,
        volumeByCurrency: stats.volumeByCurrency,
        openDisputes: stats.openDisputes,
        dlqSize: dlq.total - dlq.replayed - dlq.abandoned, // actionable
        failedNotificationsLast24h: failedNotifications,
      });
    } catch (error) {
      this.logger.error(
        `Admin daily summary failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private yesterdayUtcRange(now: Date): { start: Date; end: Date } {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 1);
    return { start, end };
  }

  private yesterdayUtcKey(now: Date): string {
    return this.yesterdayUtcRange(now).start.toISOString().slice(0, 10);
  }
}
