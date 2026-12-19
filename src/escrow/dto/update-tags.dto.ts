import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, IsArray, ArrayMaxSize, ValidateNested } from 'class-validator';

/**
 * Request body for updating escrow tags. Tags are vendor-only metadata for
 * grouping and filtering orders. At most 10 tags, each 1-30 lowercase letters,
 * digits, or hyphens. Tags are never shown to the buyer.
 */
export class UpdateTagsDto {
  @ApiProperty({
    description: 'Array of tags (at most 10, each 1-30 lowercase letters, digits or hyphens).',
    example: ['wholesale', 'priority'],
    isArray: true,
  })
  @IsArray({ message: 'tags must be an array' })
  @ArrayMaxSize(10, { message: 'At most 10 tags allowed' })
  @IsString({ each: true, message: 'Each tag must be a string' })
  @Matches(/^[a-z0-9-]{1,30}$/, {
    each: true,
    message: 'Each tag must be 1-30 lowercase letters, digits, or hyphens',
  })
  tags: string[];
}
