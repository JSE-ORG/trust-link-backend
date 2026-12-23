import { IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class HideReviewDto {
  @ApiProperty({
    example: 'Contains inappropriate content',
    description: 'Reason for hiding the review (required, max 500 characters)',
    minLength: 1,
    maxLength: 500,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  reason: string;
}
