import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';

export enum TopVendorsSortBy {
  VOLUME = 'volume',
  COUNT = 'count',
}

export class TopVendorsQueryDto {
  @ApiPropertyOptional({
    description: 'Sort by volume or count',
    enum: TopVendorsSortBy,
    default: TopVendorsSortBy.VOLUME,
  })
  @IsOptional()
  @IsEnum(TopVendorsSortBy)
  sortBy?: TopVendorsSortBy;

  @ApiPropertyOptional({
    description: 'Number of top vendors to return',
    minimum: 1,
    maximum: 100,
    default: 10,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
