import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** The item a receipt is for. */
export class EscrowReceiptItemDto {
  @ApiProperty({ description: 'Item name.', example: 'Sony A7 IV Camera' })
  name!: string;

  @ApiProperty({
    description: 'Vendor-side reference or SKU for the item.',
    example: 'SKU-CAM-A7IV-001',
  })
  reference!: string;
}

/**
 * Lifecycle timestamps on a receipt. Each is null when that step never
 * happened (for example `refundedAt` on a released escrow).
 */
export class EscrowReceiptTimestampsDto {
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  createdAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  fundedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  cancelledAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  shippedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  deliveredAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  disputedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  completedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  releasedAt!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  refundedAt!: string | null;
}

/**
 * Proof of a completed purchase for bookkeeping (#1405). Returned by
 * `GET /escrow/:id/receipt` for escrows in COMPLETED, RELEASED or REFUNDED.
 */
export class EscrowReceiptDto {
  @ApiProperty({
    description: 'Escrow identifier (UUID).',
    format: 'uuid',
    example: '6f9619ff-8b86-d011-b42d-00cf4fc964ff',
  })
  escrowId!: string;

  @ApiProperty({
    description: 'Terminal state the receipt reflects.',
    enum: ['COMPLETED', 'RELEASED', 'REFUNDED'],
    example: 'RELEASED',
  })
  state!: string;

  @ApiProperty({ type: () => EscrowReceiptItemDto })
  item!: EscrowReceiptItemDto;

  @ApiProperty({ description: 'Escrow amount.', example: 2499.99 })
  amount!: number;

  @ApiProperty({ description: 'Asset code for the amount.', example: 'USDC' })
  currency!: string;

  @ApiProperty({
    description: 'Stellar address of the buyer.',
    example: 'GADRXQS5ZCXLBX6U67CY2WBJNDUXCWGHSQKR76AOJDQECYX36W5S6IYK',
  })
  buyerAddress!: string;

  @ApiProperty({
    description: 'Stellar address of the vendor.',
    example: 'GA36PERSXWPBG7HYKNBVT5PFLTOFYO4Q3CWGJZTYH5GU5OLTKHW7SJHE',
  })
  vendorAddress!: string;

  @ApiProperty({
    description: "The vendor's business name, or an empty string if unset.",
    example: 'Acme Electronics',
  })
  vendorBusinessName!: string;

  @ApiProperty({ type: () => EscrowReceiptTimestampsDto })
  timestamps!: EscrowReceiptTimestampsDto;

  @ApiProperty({
    description:
      'Transaction hash of the on-chain release, or null when there is none.',
    nullable: true,
    example: null,
  })
  transactionHash!: string | null;

  @ApiPropertyOptional({
    description: 'When the receipt was generated.',
    type: String,
    format: 'date-time',
  })
  issuedAt?: string;
}
