import { forwardRef, Module } from '@nestjs/common';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaModule } from '../prisma/prisma.module';
import { DisputeModule } from '../dispute/dispute.module';
import { StellarModule } from '../stellar/stellar.module';
import { S3PresignService } from '../common/services/s3-presign.service';
import { WebhooksService } from '../vendor-webhooks/webhooks.service';
import { EscrowController } from './escrow.controller';
import { VendorEscrowController } from './vendor-escrow.controller';
import { BuyerEscrowController } from './buyer-escrow.controller';
import { EscrowRepository } from './escrow.repository';
import { TrackingEventRepository } from './tracking-event.repository';
import { EscrowService } from './escrow.service';
import { BuyerDisputeService } from './buyer-dispute.service';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { CatalogueRepository } from '../vendor/catalogue.repository';

@Module({
  imports: [
    PrismaModule,
    NotificationsModule,
    DisputeModule,
    forwardRef(() => StellarModule),
  ],
  controllers: [
    EscrowController,
    VendorEscrowController,
    BuyerEscrowController,
  ],
  providers: [
    EscrowService,
    EscrowRepository,
    TrackingEventRepository,
    VendorProfileRepository,
    CatalogueRepository,
    BuyerDisputeService,
    S3PresignService,
    WebhooksService,
    JwtGuard,
  ],
  exports: [EscrowService, EscrowRepository, TrackingEventRepository],
})
export class EscrowModule {}
