import { Module } from '@nestjs/common';
import { DisputeModule } from '../dispute/dispute.module';
import { EscrowModule } from '../escrow/escrow.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StellarModule } from '../stellar/stellar.module';
import { VendorModule } from '../vendor/vendor.module';
import { RedisModule } from '../redis/redis.module';
import { AutoReleaseWorker } from './auto-release.worker';
import { TrackingPollWorker } from './tracking-poll.worker';
import { TrackingHistoryRetentionService } from './tracking-history-retention.service';
import { WorkerStatusService } from './worker-status.service';

@Module({
  imports: [
    EscrowModule,
    DisputeModule,
    StellarModule,
    NotificationsModule,
    VendorModule,
    RedisModule,
  ],
  providers: [
    AutoReleaseWorker,
    TrackingPollWorker,
    TrackingHistoryRetentionService,
    WorkerStatusService,
  ],
  exports: [AutoReleaseWorker, TrackingPollWorker, WorkerStatusService],
})
export class WorkersModule {}
