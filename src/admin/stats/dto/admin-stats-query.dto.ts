import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

/** Optional createdAt bounds for GET /admin/stats. */
export class AdminStatsQueryDto {
  @ApiPropertyOptional({
    description: 'Inclusive createdAt lower bound (ISO 8601).',
    example: '2026-10-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive createdAt upper bound (ISO 8601). A date-only value includes the whole UTC day.',
    example: '2026-10-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
