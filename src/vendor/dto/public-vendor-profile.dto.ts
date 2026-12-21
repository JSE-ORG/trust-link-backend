import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class PublicVendorProfileDto {
  @ApiPropertyOptional({
    description: 'Public business name of the vendor.',
    example: 'Acme Supplies',
  })
  businessName!: string | null;

  @ApiPropertyOptional({
    description: 'Public business description.',
    example: 'Wholesale electronics and gadgets.',
  })
  description!: string | null;

  @ApiProperty({
    description: 'Timestamp when vendor registered (member since).',
    example: '2026-01-01T00:00:00.000Z',
  })
  memberSince!: Date;

  @ApiProperty({
    description: 'Total number of completed/released escrows.',
    example: 42,
  })
  completedEscrows!: number;

  @ApiProperty({
    description: 'Percentage of total escrows disputed (0-100).',
    example: 2.5,
  })
  disputeRate!: number;

  @ApiProperty({
    description: 'Whether TrustLink has verified the vendor business.',
    example: true,
  })
  verified!: boolean;

  @ApiProperty({
    description: 'Average rating from buyer reviews (0-5).',
    example: 4.8,
  })
  averageRating!: number;

  @ApiProperty({
    description: 'Total number of reviews.',
    example: 15,
  })
  reviewCount!: number;

  @ApiProperty({
    description:
      'Median hours from escrow funding to shipment over the last 90 days. Null when the vendor has fewer than 5 measurable shipments in that window (#1427).',
    example: 36.5,
    nullable: true,
    type: Number,
  })
  medianShipHours!: number | null;
}
