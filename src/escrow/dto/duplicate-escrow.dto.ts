import { IsString, MinLength, IsOptional } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class DuplicateEscrowDto {
  @ApiProperty({
    example: 'ORDER-2024-002',
    description: 'New unique item reference for the duplicated escrow',
  })
  @IsString()
  @MinLength(1)
  itemRef: string;

  @ApiProperty({
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    description: 'Optional buyer Stellar address for the new escrow',
    required: false,
  })
  @IsOptional()
  @IsString()
  buyerAddress?: string;
}
