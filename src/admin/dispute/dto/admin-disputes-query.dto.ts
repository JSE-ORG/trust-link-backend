import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { DisputeStatusEnum } from '../../../common/enums/escrow-state.enum';
import { IsStellarAddress } from '../../../common/validators/stellar-address.validator';

export const ADMIN_DISPUTE_SORT_DIRECTIONS = ['asc', 'desc'] as const;
export type AdminDisputeSortDirection =
  (typeof ADMIN_DISPUTE_SORT_DIRECTIONS)[number];
export const ADMIN_DISPUTE_SORT_FIELDS = ['createdAt', 'amount'] as const;
export type AdminDisputeSortField = (typeof ADMIN_DISPUTE_SORT_FIELDS)[number];

export class AdminDisputesQueryDto {
  @ApiPropertyOptional({
    enum: DisputeStatusEnum,
    description: 'Filter disputes by current status.',
    example: 'UNDER_REVIEW',
  })
  @IsOptional()
  @IsEnum(DisputeStatusEnum)
  status?: DisputeStatusEnum;

  @ApiPropertyOptional({
    description: 'Filter disputes by vendor Stellar address.',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @IsOptional()
  @IsStellarAddress()
  vendorAddress?: string;

  @ApiPropertyOptional({
    description: 'Filter disputes by buyer Stellar address.',
    example: 'GCEZWKCA5VLDNRLN3RPRJMRZOX3Z6G5CHCGSNFHEYVXM3XOJMDS674JZ',
  })
  @IsOptional()
  @IsStellarAddress()
  buyerAddress?: string;

  @ApiPropertyOptional({
    description: 'Filter disputes by dispute reason.',
    example: 'ITEM_NOT_RECEIVED',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  reason?: string;

  @ApiPropertyOptional({
    description:
      'Filter disputes created on or after this ISO 8601 timestamp/date.',
    example: '2026-05-01',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    description:
      'Filter disputes created on or before this ISO 8601 timestamp/date. ' +
      'A date-only value (YYYY-MM-DD) includes the entire UTC day.',
    example: '2026-05-31',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({
    enum: [...ADMIN_DISPUTE_SORT_FIELDS, ...ADMIN_DISPUTE_SORT_DIRECTIONS],
    default: 'createdAt',
    description:
      'Sort field: createdAt (default) or escrow amount. Legacy asc/desc values continue to set the createdAt direction.',
    example: 'amount',
  })
  @IsOptional()
  @IsIn([...ADMIN_DISPUTE_SORT_FIELDS, ...ADMIN_DISPUTE_SORT_DIRECTIONS])
  sort?: AdminDisputeSortField | AdminDisputeSortDirection;

  @ApiPropertyOptional({
    enum: ADMIN_DISPUTE_SORT_DIRECTIONS,
    default: 'desc',
    description: 'Sort direction; defaults to desc.',
    example: 'desc',
  })
  @IsOptional()
  @IsIn(ADMIN_DISPUTE_SORT_DIRECTIONS)
  direction?: AdminDisputeSortDirection;

  @ApiPropertyOptional({
    minimum: 0.00000001,
    description:
      'Only include disputes whose escrow amount is at least this value.',
    example: 100,
  })
  @Type(() => Number)
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0.00000001)
  minAmount?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 1_000_000,
    default: 1,
    description: 'Page number to return.',
    example: 1,
  })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 20,
    description: 'Number of dispute records to return per page.',
    example: 20,
  })
  @Type(() => Number)
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
