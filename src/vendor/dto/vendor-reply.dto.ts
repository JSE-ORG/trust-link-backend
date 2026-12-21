import { IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class VendorReplyDto {
  @ApiProperty({
    example: 'Thank you for your feedback! We appreciate your business.',
    description: 'Vendor reply to the review (max 500 characters)',
    maxLength: 500,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reply: string;
}
