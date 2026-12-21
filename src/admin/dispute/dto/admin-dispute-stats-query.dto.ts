import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional } from 'class-validator';

export class AdminDisputeStatsQueryDto {
  @ApiPropertyOptional({
    description: 'Include disputes created on or after this ISO 8601 date.',
    example: '2026-05-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description: 'Include disputes created on or before this ISO 8601 date.',
    example: '2026-05-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
