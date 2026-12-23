import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class CreateAdminNoteDto {
  @ApiProperty({
    description: 'Internal note content',
    example: 'Customer requested expedited shipping',
    maxLength: 2000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  note: string;
}
