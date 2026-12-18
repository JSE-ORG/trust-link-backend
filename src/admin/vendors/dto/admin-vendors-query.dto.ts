import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import type { AdminVendorSort } from '../../../vendor/vendor-profile.repository';

export class AdminVendorsQueryDto {
  @ApiPropertyOptional({
    description: 'Optional search filter on businessName or address.',
    example: 'Acme',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 1_000_000,
    default: 1,
    example: 1,
  })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20, example: 20 })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description: 'Sort column. Defaults to createdAt.',
    enum: ['createdAt', 'escrowCount', 'disputedCount'],
    default: 'createdAt',
  })
  @IsOptional()
  @IsIn(['createdAt', 'escrowCount', 'disputedCount'])
  sort?: AdminVendorSort;

  @ApiPropertyOptional({
    description: 'Sort direction.',
    enum: ['asc', 'desc'],
    default: 'desc',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @ApiPropertyOptional({
    description:
      'Inclusive lower bound on the vendor profile createdAt (ISO 8601).',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Inclusive upper bound on the vendor profile createdAt (ISO 8601). A date-only value includes the whole UTC day.',
    example: '2026-01-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}
