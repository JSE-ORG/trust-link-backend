import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Request body for resolving a dispute. The admin selects either
 * RELEASE to release funds to the vendor or REFUND to return them
 * to the buyer, and may explain the decision in a note.
 */
export class ResolveDisputeDto {
  @ApiProperty({
    description:
      'Resolution outcome: RELEASE funds to the vendor, or REFUND them to the buyer.',
    enum: ['RELEASE', 'REFUND'],
    example: 'RELEASE',
  })
  @IsString()
  @IsIn(['RELEASE', 'REFUND'])
  resolution!: 'RELEASE' | 'REFUND';

  @ApiPropertyOptional({
    description:
      'Optional explanation of the decision (max 2000 characters). Stored on the dispute and shown to the buyer and vendor.',
    maxLength: 2000,
    example: 'Photos confirm the screen was cracked on arrival.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000, { message: 'Note must be at most 2000 characters' })
  note?: string;
}
