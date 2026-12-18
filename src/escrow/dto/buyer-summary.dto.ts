import { ApiProperty } from '@nestjs/swagger';

export class BuyerSummaryDto {
  @ApiProperty({
    description: 'Number of the buyer\'s escrows grouped by lifecycle state.',
    additionalProperties: { type: 'number' },
    example: { FUNDED: 2, COMPLETED: 1 },
  })
  countsByState!: Record<string, number>;

  @ApiProperty({
    description: 'Total escrow amount grouped by currency.',
    additionalProperties: { type: 'number' },
    example: { USDC: 1250.5 },
  })
  totalsByCurrency!: Record<string, number>;
}
