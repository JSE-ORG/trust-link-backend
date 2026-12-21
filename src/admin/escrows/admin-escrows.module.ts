import { Module } from '@nestjs/common';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { EscrowModule } from '../../escrow/escrow.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { WorkersModule } from '../../workers/workers.module';
import { AdminGuard } from '../guards/admin.guard';
import { AdminEscrowsController } from './admin-escrows.controller';
import { AdminEscrowsService } from './admin-escrows.service';
import { AdminEscrowTrackingService } from './admin-escrow-tracking.service';

@Module({
  imports: [EscrowModule, NotificationsModule, WorkersModule],
  controllers: [AdminEscrowsController],
  providers: [
    AdminEscrowsService,
    AdminEscrowTrackingService,
    AdminGuard,
    JwtGuard,
  ],
})
export class AdminEscrowsModule {}
