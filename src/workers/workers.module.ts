import { Module } from '@nestjs/common';
import { DisputeModule } from '../dispute/dispute.module';
import { EscrowModule } from '../escrow/escrow.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StellarModule } from '../stellar/stellar.module';
import { VendorModule } from '../vendor/vendor.module';
import { VendorWebhooksModule } from '../vendor-webhooks/vendor-webhook.module';
import { AutoReleaseWorker } from './auto-release.worker';
import { TrackingPollWorker } from './tracking-poll.worker';
import { TrackingHistoryRetentionService } from './tracking-history-retention.service';
import { UnfundedEscrowExpirationWorker } from './unfunded-escrow-expiration.worker';

@Module({
  imports: [
    EscrowModule,
    DisputeModule,
    StellarModule,
    NotificationsModule,
    VendorModule,
    VendorWebhooksModule,
  ],
  providers: [
    AutoReleaseWorker,
    TrackingPollWorker,
    TrackingHistoryRetentionService,
    UnfundedEscrowExpirationWorker,
  ],
  exports: [AutoReleaseWorker, TrackingPollWorker, UnfundedEscrowExpirationWorker],
})
export class WorkersModule {}
