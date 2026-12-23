import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class PublicVendorProfileDto {
  @ApiPropertyOptional({
    description: 'Public business name of the vendor.',
    example: 'Acme Supplies',
  })
  businessName!: string | null;

  @ApiPropertyOptional({
    description: 'Public HTTPS logo URL for the vendor.',
    nullable: true,
  })
  logoUrl!: string | null;

  @ApiPropertyOptional({
    description: 'Public HTTPS website URL.',
    nullable: true,
  })
  websiteUrl!: string | null;

  @ApiPropertyOptional({
    description: 'Public HTTPS social media links.',
    type: [String],
  })
  socialMediaLinks!: string[];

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

  @ApiPropertyOptional({
    description:
      'Timestamp until which the vendor is away and cannot accept new orders.',
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2026-12-25T10:00:00.000Z',
  })
  awayUntil!: Date | null;

  @ApiPropertyOptional({
    description: 'Message shown to buyers when the vendor is away.',
    nullable: true,
    example:
      'On holiday until December 25. Orders will be shipped upon return.',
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
