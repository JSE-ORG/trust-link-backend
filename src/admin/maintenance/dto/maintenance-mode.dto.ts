import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class MaintenanceModeDto {
  @ApiProperty({
    description: 'Enable or disable maintenance mode',
    example: true,
  })
  @IsBoolean()
  enabled: boolean;
}

export class MaintenanceModeResponseDto {
  @ApiProperty({ example: true })
  enabled: boolean;

  @ApiProperty({ example: 'Maintenance mode enabled' })
  message: string;
}
