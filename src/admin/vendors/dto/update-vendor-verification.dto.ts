import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

/**
 * Request body for an admin approving or rejecting a vendor's verification
 * (#1380). `VERIFIED` stamps verifiedAt/kycCompletedAt; `REJECTED` clears
 * them so the vendor can resubmit.
 */
export class UpdateVendorVerificationDto {
  @ApiProperty({
    description: 'Verification decision.',
    enum: ['VERIFIED', 'REJECTED'],
    example: 'VERIFIED',
  })
  @IsIn(['VERIFIED', 'REJECTED'])
  status!: 'VERIFIED' | 'REJECTED';
}
