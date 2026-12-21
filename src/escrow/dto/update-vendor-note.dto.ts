import { ApiProperty } from '@nestjs/swagger';
import {
  IsDefined,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class UpdateVendorNoteDto {
  @ApiProperty({
    description:
      'Private note visible only to the vendor. Send null or an empty string to clear it.',
    maxLength: 1000,
    nullable: true,
    example: 'Buyer asked for Friday delivery.',
  })
  @ValidateIf((_object, value: unknown) => value !== null)
  @IsDefined()
  @IsString()
  @MaxLength(1000)
  vendorNote!: string | null;
}
