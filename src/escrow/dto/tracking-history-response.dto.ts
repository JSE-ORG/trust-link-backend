import { ApiProperty } from '@nestjs/swagger';

/** One stored carrier checkpoint (#1377). */
export class TrackingCheckpointDto {
  @ApiProperty({
    description: 'Carrier-supplied status code for this checkpoint.',
    example: 'IN_TRANSIT',
  })
  status!: string;

  @ApiProperty({
    description: 'Location reported by the carrier, or null if none.',
    nullable: true,
    type: String,
    example: 'Lagos Hub',
  })
  location!: string | null;

  @ApiProperty({
    description: 'Human-readable description of the checkpoint.',
    example: 'Package arrived at sorting facility.',
  })
  description!: string;

  @ApiProperty({
    description: 'When the carrier says the checkpoint happened.',
    type: String,
    format: 'date-time',
    example: '2026-05-22T10:45:00.000Z',
  })
  occurredAt!: Date;
}

/**
 * Response for GET /escrow/:id/tracking/history: every carrier checkpoint the
 * tracking poll has stored for the escrow, oldest first. Served from the
 * database, so it works while the carrier API is slow or down.
 */
export class TrackingHistoryResponseDto {
  @ApiProperty({ description: 'Escrow id.', format: 'uuid' })
  escrowId!: string;

  @ApiProperty({
    description: 'Carrier tracking id of the shipment.',
    example: 'SH-123456789',
  })
  trackingId!: string;

  @ApiProperty({
    description: 'Carrier of the shipment, or null for the default carrier.',
    nullable: true,
    type: String,
    example: 'GIGL',
  })
  carrier!: string | null;

  @ApiProperty({
    description: 'Stored checkpoints, oldest first.',
    type: [TrackingCheckpointDto],
  })
  events!: TrackingCheckpointDto[];
}
