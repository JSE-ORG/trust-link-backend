import { ApiProperty } from '@nestjs/swagger';

export class ReviewResponseDto {
  @ApiProperty({ example: 'clxyz123' })
  id: string;

  @ApiProperty({ example: 'abc-def-ghi-jkl' })
  escrowId: string;

  @ApiProperty({ example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' })
  vendorAddress: string;

  @ApiProperty({ example: 5, minimum: 1, maximum: 5 })
  rating: number;

  @ApiProperty({ example: 'Great product!', nullable: true })
  comment: string | null;

  @ApiProperty({ example: '2024-01-15T10:30:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: 'Thank you!', nullable: true })
  vendorReply: string | null;

  @ApiProperty({ example: '2024-01-16T12:00:00.000Z', nullable: true })
  vendorRepliedAt: Date | null;
}
