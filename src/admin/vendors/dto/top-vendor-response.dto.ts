import { ApiProperty } from '@nestjs/swagger';

export class TopVendorResponseDto {
  @ApiProperty({ example: 'GVENDOR...' })
  address: string;

  @ApiProperty({ example: 'Acme Corp' })
  businessName: string;

  @ApiProperty({ example: 15420.5 })
  totalVolume: number;

  @ApiProperty({ example: 42 })
  escrowCount: number;

  @ApiProperty({ example: 367.15 })
  averageEscrowAmount: number;
}
