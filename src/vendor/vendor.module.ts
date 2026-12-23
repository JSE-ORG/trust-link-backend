import { forwardRef, Module } from '@nestjs/common';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationRepository } from '../notifications/notification.repository';
import { VendorProfileController } from './vendor-profile.controller';
import { VendorNotificationsController } from './vendor-notifications.controller';
import { VendorProfileRepository } from './vendor-profile.repository';
import { VendorProfileService } from './vendor-profile.service';
import { VendorAccountDetailsController } from './vendor-account-details.controller';
import { VendorAccountDetailsRepository } from './vendor-account-details.repository';
import { VendorAccountDetailsService } from './vendor-account-details.service';
import { AnalyticsModule } from './analytics/analytics.module';
import { PublicVendorController } from './public-vendor.controller';
import { EscrowModule } from '../escrow/escrow.module';
import { CacheModule } from '../cache/cache.module';
import { CatalogueController } from './catalogue.controller';
import { CatalogueRepository } from './catalogue.repository';
import { CatalogueService } from './catalogue.service';
import { VendorExportController } from './vendor-export.controller';
import { VendorExportRepository } from './vendor-export.repository';

@Module({
  imports: [
    PrismaModule,
    AnalyticsModule,
    CacheModule,
    forwardRef(() => EscrowModule),
  ],
  controllers: [
    VendorProfileController,
    VendorNotificationsController,
    VendorAccountDetailsController,
    PublicVendorController,
    CatalogueController,
    VendorExportController,
  ],
  providers: [
    VendorProfileService,
    VendorProfileRepository,
    VendorAccountDetailsService,
    VendorAccountDetailsRepository,
    NotificationRepository,
    CatalogueService,
    CatalogueRepository,
    VendorExportRepository,
    JwtGuard,
  ],
  exports: [
    VendorProfileService,
    VendorProfileRepository,
    VendorAccountDetailsService,
    CatalogueService,
    CatalogueRepository,
  ],
})
export class VendorModule {}
