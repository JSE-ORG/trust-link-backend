import { ApiProperty } from '@nestjs/swagger';

/**
 * Response shape for GET /vendor/profile/notifications containing the
 * vendor's current notification preferences including delivery channels,
 * webhook configuration, and tracking settings.
 */
export class NotificationPreferencesResponseDto {
  @ApiProperty({
    description: 'Whether to send notifications on delivery.',
    example: true,
  })
  notifyOnDelivery!: boolean;

  @ApiProperty({
    description: 'Whether to send notifications on delay.',
    example: true,
  })
  notifyOnDelay!: boolean;

  @ApiProperty({
    description: 'Whether to send notifications on exception.',
    example: true,
  })
  notifyOnException!: boolean;

  @ApiProperty({
    description: 'Whether to send cancellation notices to the vendor.',
    example: true,
  })
  notifyOnCancellation!: boolean;

  @ApiProperty({
    description: 'Whether the vendor is notified when funds are released.',
    example: true,
  })
  notifyOnRelease!: boolean;

  @ApiProperty({
    description: 'Whether the vendor is notified when a refund is issued.',
    example: true,
  })
  notifyOnRefund!: boolean;

  @ApiProperty({
    description: 'Whether to receive a weekly summary email.',
    example: false,
  })
  weeklySummary!: boolean;

  @ApiProperty({
    description: 'Preferred notification channels.',
    example: ['EMAIL', 'SMS'],
    type: [String],
  })
  notificationChannels!: string[];

  @ApiProperty({
    description: 'Webhook URL for delivery events, if configured.',
    nullable: true,
    example: 'https://example.com/webhook',
  })
  webhookUrl!: string | null;

  @ApiProperty({
    type: [String],
    description: 'Webhook event types; empty means all events.',
  })
  webhookEvents!: string[];

  @ApiProperty({
    description: 'Whether real-time tracking updates are enabled.',
    example: true,
  })
  enableTracking!: boolean;

  @ApiProperty({
    description:
      'Delay threshold in hours before triggering delay notifications.',
    example: 24,
  })
  delayThresholdHours!: number;

  @ApiProperty({
    description: 'Whether delivery confirmation is required.',
    example: true,
  })
  deliveryConfirmation!: boolean;

  @ApiProperty({
    description: 'Number of days to retain tracking history.',
    example: 90,
  })
  trackingHistoryRetentionDays!: number;
}
