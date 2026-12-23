import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  NotEquals,
  IsISO8601,
  IsUrl,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION } from '../vendor-profile.constants';

/**
 * Request body for creating or upserting a vendor profile. Contains the
 * business name and optional contact details. Used by both POST /vendor/profile
 * and PUT /vendor/profile endpoints.
 */
export class CreateVendorProfileDto {
  @ApiProperty({
    description: 'Registered business or trading name of the vendor.',
    minLength: 2,
    maxLength: 100,
    example: 'Acme Electronics Ltd',
  })
  @IsString()
  @MinLength(2, { message: 'Business name must be at least 2 characters long' })
  @MaxLength(100, { message: 'Business name must not exceed 100 characters' })
  @Transform(({ value }: { value: string }) => value?.trim())
  businessName!: string;

  @ApiPropertyOptional({
    description: 'Contact email address for the vendor.',
    format: 'email',
    example: 'sales@acme-electronics.com',
  })
  @IsOptional()
  @IsEmail({}, { message: 'Must be a valid email address' })
  email?: string;

  @ApiPropertyOptional({
    description: 'Contact phone number for the vendor in E.164 format.',
    maxLength: 20,
    example: '+14155550142',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\+[1-9]\d{6,14}$/, {
    message: 'phone must be a valid E.164 number (e.g. +2348012345678)',
  })
  @MaxLength(20, { message: 'Phone must not exceed 20 characters' })
  phone?: string;

  @ApiPropertyOptional({
    description: 'Short description of the vendor and what they sell.',
    maxLength: 500,
    example:
      'Authorized reseller of consumer electronics and camera equipment.',
  })
  @IsOptional()
  @IsString()
  @NotEquals(VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION, {
    message: 'Description is reserved',
  })
  @MaxLength(500, { message: 'Description must not exceed 500 characters' })
  description?: string;

  @ApiPropertyOptional({
    description: 'HTTPS URL of the vendor logo from the evidence upload bucket.',
    example: 'https://storage.trustlink.io/evidence/vendor/logo.png',
  })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  logoUrl?: string;

  @ApiPropertyOptional({
    description:
      'Timestamp until which the vendor is away and cannot accept new orders. ISO 8601 format.',
    format: 'date-time',
    example: '2026-12-25T10:00:00Z',
  })
  @IsOptional()
  @IsISO8601()
  awayUntil?: string;

  @ApiPropertyOptional({
    description:
      'Message to show to buyers when the vendor is away (max 500 characters).',
    maxLength: 500,
    example:
      'On holiday until December 25. Orders will be shipped upon return.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Away message must not exceed 500 characters' })
  awayMessage?: string;
}
