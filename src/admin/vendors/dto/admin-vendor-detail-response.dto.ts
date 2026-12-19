import { ApiProperty } from '@nestjs/swagger';
import { NotificationPreferencesResponseDto } from '../../../vendor/dto/notification-preferences-response.dto';
import { VendorProfileResponseDto } from '../../../vendor/dto/vendor-profile-response.dto';

export class AdminVendorDetailResponseDto {
  @ApiProperty({ type: VendorProfileResponseDto })
  profile!: VendorProfileResponseDto;

  @ApiProperty({ type: NotificationPreferencesResponseDto })
  notificationPreferences!: NotificationPreferencesResponseDto;

  @ApiProperty({ description: 'Total number of vendor escrows.', example: 10 })
  escrowCount!: number;

  @ApiProperty({
    description: 'Number of completed or released vendor escrows.',
    example: 8,
  })
  completedCount!: number;

  @ApiProperty({
    description: 'Number of disputed vendor escrows.',
    example: 1,
  })
  disputedCount!: number;
}
