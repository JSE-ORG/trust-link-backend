import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';
import { CreateVendorProfileDto } from './create-vendor-profile.dto';
import { VENDOR_HANDLE_PATTERN } from '../vendor-profile.constants';

/**
 * Request body for partially updating an existing vendor profile. All
 * fields are optional — only provided fields are updated. Used by
 * PATCH /vendor/profile.
 */
export class UpdateVendorProfileDto extends PartialType(
  CreateVendorProfileDto,
) {
  @ApiPropertyOptional({
    description:
      'Unique public handle for shareable profile links: 3 to 30 lowercase letters, digits or hyphens. Can be changed at most once every 30 days.',
    example: 'acme-supplies',
    minLength: 3,
    maxLength: 30,
  })
  @IsOptional()
  @IsString()
  @Matches(VENDOR_HANDLE_PATTERN, {
    message:
      'handle must be 3 to 30 lowercase letters, digits or hyphens',
  })
  handle?: string;
}
