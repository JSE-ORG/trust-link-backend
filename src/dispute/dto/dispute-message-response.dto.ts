import { ApiProperty } from '@nestjs/swagger';
import type { DisputeParticipantRole } from '../../prisma/prisma.service';

/** One message in a dispute thread (#1395). */
export class DisputeMessageResponseDto {
  @ApiProperty({ example: 'clx3b8k2p0000abcd1234efgh' })
  id!: string;

  @ApiProperty({ example: 'clx3b8k2p0000abcd1234wxyz' })
  disputeId!: string;

  @ApiProperty({
    description: 'Stellar address of the author.',
    example: 'GDAMQCBXJI72A6R4QOTF6BJTXVLE5P7G2RT7ADADDB4UKMILJ3YF77F2',
  })
  authorAddress!: string;

  @ApiProperty({ enum: ['BUYER', 'VENDOR', 'ADMIN'], example: 'ADMIN' })
  authorRole!: DisputeParticipantRole;

  @ApiProperty({
    example: 'Could you upload a photo of the packaging the item arrived in?',
  })
  body!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}
