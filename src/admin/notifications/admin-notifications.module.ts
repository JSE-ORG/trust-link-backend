import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { NotificationRepository } from '../../notifications/notification.repository';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminGuard } from '../guards/admin.guard';

@Module({
  imports: [PrismaModule, NotificationsModule],
  controllers: [AdminNotificationsController],
  providers: [NotificationRepository, AdminGuard],
})
export class AdminNotificationsModule {}
