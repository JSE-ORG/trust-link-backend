import { ApiProperty } from '@nestjs/swagger';

export class AdminDisputeStatsResponseDto {
  @ApiProperty({
    description: 'Number of disputes in each lifecycle status.',
    example: {
      OPEN: 4,
      UNDER_REVIEW: 2,
      RESOLVED: 12,
      CANCELLED: 1,
      ABANDONED: 0,
    },
  })
  countsByStatus!: Record<string, number>;

  @ApiProperty({
    description:
      'Median and 90th-percentile age in hours of currently open disputes. Values are null when there are no open disputes.',
    example: { median: 24, p90: 48 },
  })
  openDisputeAgeHours!: { median: number | null; p90: number | null };

  @ApiProperty({
    description:
      'Median hours to resolve disputes resolved during the last 30 days; null when none qualify.',
    nullable: true,
    example: 18.5,
  })
  medianResolutionHoursLast30Days!: number | null;

  @ApiProperty({
    description:
      'Resolved dispute outcomes within the selected creation date range.',
    example: { release: 7, refund: 5 },
  })
  resolutionOutcomes!: { release: number; refund: number };
}
