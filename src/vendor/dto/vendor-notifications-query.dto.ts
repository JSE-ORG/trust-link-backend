import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { NotificationStatus } from '@prisma/client';

/** Delivery channels a notification can be sent through. */
export enum NotificationChannelEnum {
  EMAIL = 'EMAIL',
  SMS = 'SMS',
}

/** Escrow event types a notification can describe. */
export enum NotificationTypeEnum {
  FUNDED = 'FUNDED',
  SHIPPED = 'SHIPPED',
  DELIVERED = 'DELIVERED',
  DISPUTED = 'DISPUTED',
  COMPLETED = 'COMPLETED',
  REFUNDED = 'REFUNDED',
  CANCELLED = 'CANCELLED',
  DELAYED = 'DELAYED',
  EXCEPTION = 'EXCEPTION',
  DISPUTE_RESPONSE = 'DISPUTE_RESPONSE',
  DISPUTE_MESSAGE = 'DISPUTE_MESSAGE',
  STALLED = 'STALLED',
}

export class VendorNotificationsQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1, example: 1 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20, example: 20 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: NotificationStatus, example: 'SENT' })
  @IsOptional()
  @IsEnum(NotificationStatus)
  status?: NotificationStatus;

  @ApiPropertyOptional({
    description: 'Filter by escrow UUID',
    example: '6f9619ff-8b86-d011-b42d-00cf4fc964ff',
  })
  @IsOptional()
  @IsUUID()
  escrowId?: string;

  @ApiPropertyOptional({
    description: 'Filter by notification type',
    enum: NotificationTypeEnum,
    example: 'DELIVERED',
  })
  @IsOptional()
  @IsEnum(NotificationTypeEnum)
  type?: NotificationTypeEnum;

  @ApiPropertyOptional({
    description: 'Filter by delivery channel',
    enum: NotificationChannelEnum,
    example: 'EMAIL',
  })
  @IsOptional()
  @IsEnum(NotificationChannelEnum)
  channel?: NotificationChannelEnum;

  @ApiPropertyOptional({
    description: 'Inclusive createdAt lower bound (ISO 8601).',
    example: '2026-10-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive createdAt upper bound (ISO 8601). A date-only value includes the whole day.',
    example: '2026-10-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
