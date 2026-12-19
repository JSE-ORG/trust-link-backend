import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Request body for posting to a dispute thread (#1395). */
export class PostDisputeMessageDto {
  @ApiProperty({
    description:
      'Message text, up to 2000 characters. HTML tags and control characters are stripped.',
    maxLength: 2000,
    example: 'Could you upload a photo of the packaging the item arrived in?',
  })
  @IsString()
  @IsNotEmpty({ message: 'Message body must not be empty' })
  @MaxLength(2000, { message: 'Message body must be at most 2000 characters' })
  body!: string;
}
