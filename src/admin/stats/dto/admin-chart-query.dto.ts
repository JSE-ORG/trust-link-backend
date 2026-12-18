import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsTimeZone,
  Max,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import type { ChartInterval } from '../admin-stats.repository';

/**
 * Query parameters for GET /admin/stats/chart.
 * Validates days (integer 1-365, default 30), interval (day|week|month,
 * default day) and timezone (IANA name, default UTC) like the vendor chart.
 */
export class AdminChartQueryDto {
  @ApiPropertyOptional({
    description: 'Number of days of data to retrieve (1-365).',
    minimum: 1,
    maximum: 365,
    default: 30,
    example: 30,
  })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  days: number = 30;

  @ApiPropertyOptional({
    description: 'Aggregation interval for grouping: day, week, or month.',
    enum: ['day', 'week', 'month'],
    default: 'day',
    example: 'day',
  })
  @IsOptional()
  @IsIn(['day', 'week', 'month'])
  interval: ChartInterval = 'day';

  @ApiPropertyOptional({
    description: 'IANA timezone for date grouping.',
    default: 'UTC',
    example: 'Africa/Lagos',
  })
  @IsOptional()
  @IsString()
  @IsTimeZone()
  timezone: string = 'UTC';
}
