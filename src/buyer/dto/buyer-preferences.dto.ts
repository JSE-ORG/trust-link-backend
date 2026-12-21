import { IsArray, IsIn, ArrayNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class BuyerPreferencesDto {
  @ApiProperty({
    example: ['EMAIL', 'SMS'],
    description: 'Notification channels (EMAIL, SMS)',
    type: [String],
  })
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(['EMAIL', 'SMS'], { each: true })
  channels: string[];

  @ApiProperty({
    example: ['SHIPPED', 'DELIVERED'],
    description: 'Muted notification types (dispute and refund notices cannot be muted)',
    type: [String],
    required: false,
  })
  @IsArray()
  mutedNotifications: string[];
}

export class BuyerPreferencesResponseDto {
  @ApiProperty({ example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' })
  buyerAddress: string;

  @ApiProperty({ example: ['EMAIL', 'SMS'], type: [String] })
  channels: string[];

  @ApiProperty({ example: ['SHIPPED'], type: [String] })
  mutedNotifications: string[];

  @ApiProperty({ example: '2024-01-15T10:30:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2024-01-15T10:30:00.000Z' })
  updatedAt: Date;
}
