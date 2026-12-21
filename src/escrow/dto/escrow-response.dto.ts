import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { EscrowState } from '../../prisma/prisma.service';
import { PublicVendorProfileDto } from '../../vendor/dto/public-vendor-profile.dto';

/**
 * Public projection of an escrow record returned by GET /escrow/:id.
 * Sensitive fields (buyerAddress, vendorAddress, buyerContactEmail,
 * buyerContactPhone) are deliberately excluded to prevent data leakage.
 */
export class EscrowResponseDto {
  @ApiProperty({
    description: 'Unique escrow identifier (UUID).',
    format: 'uuid',
    example: '6f9619ff-8b86-d011-b42d-00cf4fc964ff',
  })
  id!: string;

  @ApiProperty({
    description: 'Human-readable name of the escrowed item.',
    example: 'Sony A7 IV Mirrorless Camera',
  })
  itemName!: string;

  @ApiProperty({
    description: 'Vendor-side reference or SKU for the item.',
    example: 'SKU-CAM-A7IV-001',
  })
  itemRef!: string;

  @ApiPropertyOptional({
    description: 'Detailed description of the item being escrowed.',
    nullable: true,
    example: 'Sony A7 IV with 24-105mm lens, black, in original packaging',
  })
  itemDescription?: string | null;

  @ApiProperty({
    description: 'Quantity of items.',
    example: 1,
  })
  quantity!: number;

  @ApiProperty({
    description: 'Escrow amount in the given currency.',
    example: 2499.99,
  })
  amount!: number;

  @ApiProperty({
    description: 'Asset code for the escrow amount.',
    example: 'USDC',
  })
  currency!: string;

  @ApiProperty({
    description: 'Current lifecycle state of the escrow.',
    enum: [
      'FUNDED',
      'SHIPPED',
      'DELIVERED',
      'RELEASED',
      'COMPLETED',
      'REFUNDED',
      'CANCELLED',
    ],
    example: 'FUNDED',
  })
  state!: EscrowState;

  @ApiProperty({
    description: 'Carrier tracking ID, or null until the item is shipped.',
    nullable: true,
    example: 'TRK-1Z999AA10123456784',
  })
  trackingId!: string | null;

  @ApiPropertyOptional({
    description:
      'Array of proof of shipment URLs from the evidence bucket. Maximum 3 URLs.',
    type: [String],
    example: ['https://storage.example.com/proof-1.jpg'],
  })
  proofUrls?: string[];

  @ApiProperty({
    description:
      'Timestamp the item was marked shipped, or null if not yet shipped.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-20T14:32:00.000Z',
  })
  shippedAt!: Date | null;

  @ApiPropertyOptional({
    description:
      'Timestamp the escrow was funded on-chain, or null if not yet funded.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-19T10:00:00.000Z',
  })
  fundedAt?: Date | null;

  @ApiPropertyOptional({
    description:
      'Timestamp the escrow entered dispute, or null if never disputed.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-21T11:00:00.000Z',
  })
  disputedAt?: Date | null;

  @ApiPropertyOptional({
    description:
      'Timestamp the escrow was completed, or null if not yet completed.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-22T12:00:00.000Z',
  })
  completedAt?: Date | null;

  @ApiPropertyOptional({
    description:
      'Timestamp the escrow was released to the vendor, or null if not released (#1402).',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-22T14:32:00.000Z',
  })
  releasedAt?: Date | null;

  @ApiPropertyOptional({
    description:
      'Timestamp the escrow was refunded to the buyer, or null if not refunded (#1402).',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-23T09:00:00.000Z',
  })
  refundedAt?: Date | null;

  @ApiPropertyOptional({
    description:
      'When a DELIVERED escrow auto-releases to the vendor unless disputed: deliveredAt plus the auto-release window (48 hours). Null in every other state.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-05-22T14:32:00.000Z',
  })
  autoReleaseAt?: Date | null;

  @ApiProperty({
    description: 'Timestamp the escrow was created.',
    type: String,
    format: 'date-time',
    example: '2026-05-18T09:15:00.000Z',
  })
  createdAt!: Date;

  @ApiProperty({
    description: 'Timestamp the escrow was last updated.',
    type: String,
    format: 'date-time',
    example: '2026-05-20T14:32:00.000Z',
  })
  updatedAt!: Date;

  @ApiPropertyOptional({
    description: 'Vendor public profile (included when ?include=vendor is specified).',
    type: PublicVendorProfileDto,
    nullable: true,
  })
  vendor?: PublicVendorProfileDto | null;
}
