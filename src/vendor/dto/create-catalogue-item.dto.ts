import {
  IsString,
  IsNumber,
  IsPositive,
  IsOptional,
  MinLength,
  MaxLength,
  Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateCatalogueItemDto {
  @ApiProperty({
    description: 'Product name',
    minLength: 2,
    maxLength: 200,
    example: 'Wireless Mouse',
  })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @ApiProperty({
    description: 'Stock keeping unit (SKU) unique per vendor',
    minLength: 1,
    maxLength: 100,
    example: 'MOUSE-BT-001',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9\-_.]+$/, {
    message: 'SKU can only contain alphanumeric characters, hyphens, underscores and dots',
  })
  sku!: string;

  @ApiProperty({
    description: 'Product price',
    example: 25.5,
  })
  @IsNumber({ maxDecimalPlaces: 8 })
  @IsPositive()
  price!: number;

  @ApiProperty({
    description: 'Currency code (e.g. USD, EUR)',
    example: 'USD',
    minLength: 3,
    maxLength: 3,
  })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'Currency must be a 3-letter ISO code' })
  currency!: string;

  @ApiPropertyOptional({
    description: 'Product description',
    maxLength: 1000,
    example: 'Ergonomic Bluetooth wireless mouse with 1000 DPI sensitivity',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;
}
