import { ApiProperty } from '@nestjs/swagger';

export const ESCROW_TIMELINE_KINDS = [
  'STATE_CHANGE',
  'NOTIFICATION',
  'DISPUTE_OPENED',
  'DISPUTE_RESOLVED',
  'AUDIT',
] as const;

export type EscrowTimelineKind = (typeof ESCROW_TIMELINE_KINDS)[number];

/**
 * Single chronological entry returned by GET /admin/escrows/:id/timeline.
 * Never includes buyer contact details, notification message bodies, or raw
 * audit payload objects.
 */
export class EscrowTimelineEntryDto {
  @ApiProperty({
    description: 'ISO-8601 timestamp when the timeline item occurred.',
    type: String,
    format: 'date-time',
    example: '2026-05-20T14:32:00.000Z',
  })
  at!: Date;

  @ApiProperty({
    description: 'Category of timeline entry.',
    enum: ESCROW_TIMELINE_KINDS,
    example: 'STATE_CHANGE',
  })
  kind!: EscrowTimelineKind;

  @ApiProperty({
    description: 'Short human-readable summary of the entry.',
    example: 'FUNDED -> SHIPPED by VENDOR',
  })
  summary!: string;
}
