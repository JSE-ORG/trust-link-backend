import { Module } from '@nestjs/common';
import { DisputeModule } from '../dispute/dispute.module';
import { EscrowModule } from '../escrow/escrow.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StellarModule } from '../stellar/stellar.module';
import { VendorModule } from '../vendor/vendor.module';
import { AutoReleaseWorker } from './auto-release.worker';
import { TrackingPollWorker } from './tracking-poll.worker';
import { TrackingHistoryRetentionService } from './tracking-history-retention.service';
import { DisputeEscalationWorker } from './dispute-escalation.worker';

@Module({
  imports: [
    EscrowModule,
    DisputeModule,
    StellarModule,
    NotificationsModule,
    VendorModule,
  ],
  providers: [
    AutoReleaseWorker,
    TrackingPollWorker,
    TrackingHistoryRetentionService,
    DisputeEscalationWorker,
  ],
  exports: [AutoReleaseWorker, TrackingPollWorker],
})
export class WorkersModule {}
