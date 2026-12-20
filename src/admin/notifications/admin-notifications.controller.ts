import {
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { AuthUser } from '../../auth/auth-user';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { NotificationRetryQueueService } from '../../notifications/notification-retry-queue.service';
import type { NotificationType } from '../../prisma/prisma.service';
import { AdminGuard } from '../guards/admin.guard';
import { NotificationRepository } from '../../notifications/notification.repository';
import { AdminNotificationsQueryDto } from './dto/admin-notifications-query.dto';
import { AdminNotificationsPaginatedResponseDto } from './dto/admin-notification-response.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtGuard, AdminGuard)
export class AdminNotificationsController {
  constructor(
    private readonly notificationRepo: NotificationRepository,
    private readonly retryQueue: NotificationRetryQueueService,
    private readonly auditLog: AuditLogService,
  ) {}

  @ApiOperation({ summary: 'Retry a failed notification' })
  @ApiResponse({ status: 202, description: 'Notification queued for retry.' })
  @ApiResponse({ status: 404, description: 'Notification not found.' })
  @ApiResponse({
    status: 409,
    description: 'Only failed notifications can be retried.',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Post('notifications/:id/retry')
  async retryNotification(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<{ queued: true; id: string }> {
    const notification = await this.notificationRepo.findByIdForRetry(id);
    if (!notification) throw new NotFoundException('Notification not found');
    if (notification.status !== 'FAILED') {
      throw new ConflictException('Only failed notifications can be retried');
    }
    if (notification.channel !== 'EMAIL' && notification.channel !== 'SMS') {
      throw new ConflictException('Notification channel cannot be retried');
    }
    await this.retryQueue.enqueue({
      channel: notification.channel,
      type: notification.type as NotificationType,
      escrow: notification.escrow,
      recipientAddress: notification.recipientAddress,
      notificationId: notification.id,
    });
    await this.auditLog.append({
      action: 'notification.retry',
      adminAddress: user.address,
      entityType: 'notification',
      entityId: id,
      details: { channel: notification.channel, type: notification.type },
    });
    return { queued: true, id };
  }

  /**
   * Retrieves paginated notification records for admin inspection and auditing.
   *
   * @param query Admin notification query filters and pagination parameters.
   * @returns Paginated notification envelopes matching criteria.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'List notifications for admin inspection' })
  @ApiResponse({
    status: 200,
    description: 'Paginated notifications returned.',
    type: AdminNotificationsPaginatedResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('notifications')
  getNotifications(
    @Query() query: AdminNotificationsQueryDto,
  ): ReturnType<NotificationRepository['findAdminNotifications']> {
    return this.notificationRepo.findAdminNotifications(query);
  }
}
