import { ApiProperty } from '@nestjs/swagger';

/** Escrow volume for one currency (same shape as admin stats). */
export class VendorCurrencyVolumeDto {
  @ApiProperty({ example: 'USDC' })
  currency!: string;

  @ApiProperty({ example: 2450.5 })
  total!: number;

  @ApiProperty({ example: 12 })
  count!: number;

  @ApiProperty({ example: 204.21 })
  average!: number;
}

/** Completed escrow count and volume for one item in one currency. */
export class TopItemCurrencyVolumeDto {
  @ApiProperty({ example: 'USDC' })
  currency!: string;

  @ApiProperty({
    description: 'Completed escrows for this item in this currency.',
    example: 7,
  })
  count!: number;

  @ApiProperty({
    description: 'Exact sum of completed escrow amounts for this item in this currency.',
    example: 1402.5,
  })
  total!: number;
}

/** One of the vendor's best-selling items over the requested range (#1431). */
export class TopItemDto {
  @ApiProperty({
    description: 'Item reference the vendor assigned to the escrow.',
    example: 'SKU-1042',
  })
  itemRef!: string;

  @ApiProperty({
    description:
      'Item name from the most recently created escrow with this itemRef.',
    example: 'Vintage Nike Jacket – Size M',
  })
  itemName!: string;

  @ApiProperty({
    description:
      'Completed or released escrows for this item across all currencies.',
    example: 9,
  })
  completedCount!: number;

  @ApiProperty({
    description:
      'Completed escrow count and volume per currency. Currencies are never added together.',
    type: [TopItemCurrencyVolumeDto],
  })
  volumeByCurrency!: TopItemCurrencyVolumeDto[];
}

/**
 * Aggregate transaction statistics for the authenticated vendor,
 * including volume, counts, rates, and averages.
 */
export class TransactionStatsDto {
  @ApiProperty({
    description:
      'Total transaction amount in the base currency across all escrows ever created by this vendor.',
    example: 1248950.5,
  })
  totalVolume!: number;

  @ApiProperty({
    description:
      'Sum of amounts currently held in active (non-terminal) escrows.',
    example: 87300.25,
  })
  activeVolume!: number;

  @ApiProperty({
    description: 'Total number of escrows ever created by this vendor.',
    example: 487,
  })
  totalTransactions!: number;

  @ApiProperty({
    description:
      'Total, count and average volume per currency. totalVolume and averageTransactionValue still sum across currencies.',
    type: [VendorCurrencyVolumeDto],
    example: [{ currency: 'USDC', total: 2450.5, count: 12, average: 204.21 }],
  })
  volumeByCurrency!: VendorCurrencyVolumeDto[];

  @ApiProperty({
    description:
      'Up to 10 best-selling items by completed escrow count, for the requested range. Only COMPLETED and RELEASED escrows count.',
    type: [TopItemDto],
  })
  topItems!: TopItemDto[];

  @ApiProperty({
    description:
      'Count of escrows currently in a non-terminal state (FUNDED, SHIPPED, DELIVERED, DISPUTED).',
    example: 32,
  })
  activeTransactions!: number;

  @ApiProperty({
    description: 'Count of escrows that reached COMPLETED or RELEASED.',
    example: 435,
  })
  completedTransactions!: number;

  @ApiProperty({
    description: 'Percentage of total escrows that completed (0-100).',
    example: 89.32,
  })
  completionRate!: number;

  @ApiProperty({
    description: 'Count of escrows that ever entered the DISPUTED state.',
    example: 11,
  })
  disputedTransactions!: number;

  @ApiProperty({
    description: 'Percentage of total escrows disputed (0-100).',
    example: 2.26,
  })
  disputeRate!: number;

  @ApiProperty({
    description: 'Average escrow amount — totalVolume / totalTransactions.',
    example: 2564.58,
  })
  averageTransactionValue!: number;

  @ApiProperty({
    description:
      'Count of escrows cancelled before funding or at the buyer/vendor request.',
    example: 9,
  })
  cancelledTransactions!: number;

  @ApiProperty({
    description:
      'Average hours taken from escrow creation to shipment (createdAt to shippedAt), null when no shipped escrows exist.',
    example: 24.5,
    nullable: true,
    type: Number,
  })
  averageHoursToShip!: number | null;

  @ApiProperty({
    description:
      'Average hours taken from shipment to delivery (shippedAt to deliveredAt), null when no delivered escrows exist.',
    example: 48.2,
    nullable: true,
    type: Number,
  })
  averageHoursToDeliver!: number | null;
}

/**
 * Per-channel notification metrics returned alongside transaction
 * stats so a vendor UI can show which notification avenues are live.
 */
export class ChannelMetricsDto {
  @ApiProperty({
    description: 'Email channel metrics.',
    type: 'object',
    properties: {
      notificationsEnabled: {
        type: 'boolean',
        description: 'True if the vendor has opted in to email notifications.',
        example: true,
      },
    },
  })
  email!: {
    notificationsEnabled: boolean;
  };

  @ApiProperty({
    description: 'SMS channel metrics.',
    type: 'object',
    properties: {
      notificationsEnabled: {
        type: 'boolean',
        description: 'True if the vendor has opted in to SMS notifications.',
        example: false,
      },
    },
  })
  sms!: {
    notificationsEnabled: boolean;
  };
}

/**
 * Funnel step showing count and conversion rate to next step.
 */
export class FunnelStepDto {
  @ApiProperty({
    description: 'Number of escrows at this step in the lifecycle.',
    example: 487,
  })
  count!: number;

  @ApiProperty({
    description: 'Percentage of escrows that advance to the next step (0-100). Null for the last step.',
    nullable: true,
    type: Number,
    example: 92.3,
  })
  conversionRate!: number | null;
}

/**
 * Sales funnel showing escrow progression through lifecycle stages
 * and conversion rates between stages.
 */
export class SalesFunnelDto {
  @ApiProperty({
    description: 'Escrows that have been created, with rate progressing to funded.',
  })
  created!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been funded on-chain, with rate progressing to shipped.',
  })
  funded!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been shipped, with rate progressing to delivered.',
  })
  shipped!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been delivered, with rate progressing to completed.',
  })
  delivered!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been completed/released.',
  })
  completed!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been cancelled.',
  })
  cancelled!: FunnelStepDto;

  @ApiProperty({
    description: 'Escrows that have been disputed.',
  })
  disputed!: FunnelStepDto;
}

/**
 * Response shape for GET /vendor/analytics containing overall
 * transaction statistics and notification channel metrics.
 */
export class AnalyticsStatsResponse {
  @ApiProperty({
    description:
      'Rolled-up transaction statistics for the authenticated vendor.',
  })
  stats!: TransactionStatsDto;

  @ApiProperty({
    description: 'Sales funnel showing escrow progression and conversion rates.',
  })
  funnel!: SalesFunnelDto;

  @ApiProperty({
    description: 'Notification channel availability and configuration.',
  })
  channels!: ChannelMetricsDto;

  @ApiProperty({
    description:
      'ISO-8601 timestamp the stats were last refreshed. The analytics service caches aggregations and this field tells a client how stale they are.',
    example: '2026-05-28T10:17:42.000Z',
  })
  lastUpdated!: string;
}
