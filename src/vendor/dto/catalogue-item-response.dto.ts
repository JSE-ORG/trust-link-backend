import { ApiProperty } from '@nestjs/swagger';

export class CatalogueItemResponseDto {
  @ApiProperty({
    description: 'Catalogue item ID',
    example: 'clm1234567890abcdefg',
  })
  id!: string;

  @ApiProperty({
    description: 'Product name',
    example: 'Wireless Mouse',
  })
  name!: string;

  @ApiProperty({
    description: 'Stock keeping unit',
    example: 'MOUSE-BT-001',
  })
  sku!: string;

  @ApiProperty({
    description: 'Product price',
    example: '25.50000000',
    type: String,
  })
  price!: string;

  @ApiProperty({
    description: 'Currency code',
    example: 'USD',
  })
  currency!: string;

  @ApiProperty({
    description: 'Product description',
    nullable: true,
    example: 'Ergonomic Bluetooth wireless mouse',
  })
  description!: string | null;

  @ApiProperty({
    description: 'Whether the item is currently available',
    example: true,
  })
  active!: boolean;

  @ApiProperty({
    description: 'When the item was created',
    type: String,
    format: 'date-time',
    example: '2026-12-20T10:00:00.000Z',
  })
  createdAt!: Date;

  @ApiProperty({
    description: 'When the item was last updated',
    type: String,
    format: 'date-time',
    example: '2026-12-20T10:00:00.000Z',
  })
  updatedAt!: Date;
}
