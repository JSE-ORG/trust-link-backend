import { Module } from '@nestjs/common';
import { DisputeModule } from '../dispute/dispute.module';
import { EscrowModule } from '../escrow/escrow.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StellarModule } from '../stellar/stellar.module';
import { AdminStatsModule } from '../admin/stats/admin-stats.module';
import { DlqModule } from '../dlq/dlq.module';
import { AnalyticsModule } from '../vendor/analytics/analytics.module';
import { VendorModule } from '../vendor/vendor.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ConfigModule } from '../config/config.module';
import { RedisModule } from '../redis/redis.module';
import { AutoReleaseWorker } from './auto-release.worker';
import { TrackingPollWorker } from './tracking-poll.worker';
import { TrackingHistoryRetentionService } from './tracking-history-retention.service';
import { WorkerStatusService } from './worker-status.service';
import { AdminDailySummaryWorker } from './admin-daily-summary.worker';
import { VendorWeeklySummaryWorker } from './vendor-weekly-summary.worker';
import { ScheduledJobRunRepository } from './scheduled-job-run.repository';

@Module({
  imports: [
    EscrowModule,
    DisputeModule,
    StellarModule,
    NotificationsModule,
    AdminStatsModule,
    DlqModule,
    AnalyticsModule,
    VendorModule,
    PrismaModule,
    ConfigModule,
    RedisModule,
  ],
  providers: [
    AutoReleaseWorker,
    TrackingPollWorker,
    TrackingHistoryRetentionService,
    WorkerStatusService,
    AdminDailySummaryWorker,
    VendorWeeklySummaryWorker,
    ScheduledJobRunRepository,
  ],
  exports: [AutoReleaseWorker, TrackingPollWorker, WorkerStatusService],
})
export class WorkersModule {}
