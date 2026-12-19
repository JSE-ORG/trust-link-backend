import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { NotificationStatus } from '@prisma/client';
import {
  NOTIFICATION_TYPES,
  type NotificationType,
} from '../../../prisma/prisma.service';

const NOTIFICATION_CHANNELS = ['EMAIL', 'SMS'] as const;

@ValidatorConstraint({ name: 'adminNotificationDateRange' })
class AdminNotificationDateRangeConstraint implements ValidatorConstraintInterface {
  validate(to: unknown, args: ValidationArguments): boolean {
    const from = (args.object as AdminNotificationsQueryDto).from;
    if (typeof from !== 'string' || typeof to !== 'string') {
      return true;
    }

    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      return true;
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      toDate.setUTCDate(toDate.getUTCDate() + 1);
      return fromDate < toDate;
    }

    return fromDate <= toDate;
  }

  defaultMessage(): string {
    return '"from" must not be after "to".';
  }
}

export class AdminNotificationsQueryDto {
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

  @ApiPropertyOptional({ enum: NotificationStatus, example: 'FAILED' })
  @IsOptional()
  @IsEnum(NotificationStatus)
  status?: NotificationStatus;

  @ApiPropertyOptional({
    enum: NOTIFICATION_CHANNELS,
    description: 'Filter by channel (e.g. EMAIL, SMS)',
    example: 'EMAIL',
  })
  @IsOptional()
  @IsIn(NOTIFICATION_CHANNELS)
  channel?: (typeof NOTIFICATION_CHANNELS)[number];

  @ApiPropertyOptional({
    enum: NOTIFICATION_TYPES,
    description: 'Filter by notification type',
    example: 'DELIVERED',
  })
  @IsOptional()
  @IsIn(NOTIFICATION_TYPES)
  type?: NotificationType;

  @ApiPropertyOptional({
    description: 'Filter by date from (ISO 8601)',
    example: '2026-05-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Filter by date to (ISO 8601)',
    example: '2026-05-31T23:59:59.000Z',
  })
  @IsOptional()
  @IsDateString()
  @Validate(AdminNotificationDateRangeConstraint)
  to?: string;
}
