import {
  IsNumber,
  IsPositive,
  Max,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  IsOptional,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsStellarAddress } from '../../common/validators/stellar-address.validator';
import { supportedCurrencies } from '../../config/supported-currencies';

@ValidatorConstraint({ name: 'supportedCurrency' })
class SupportedCurrencyConstraint implements ValidatorConstraintInterface {
  /**
   * Validates that the currency code is in the list of supported currencies.
   *
   * @param value Currency code string.
   * @returns True if supported.
   */
  validate(value: unknown): boolean {
    return typeof value === 'string' && supportedCurrencies().includes(value);
  }

  /**
   * Returns default validation error message for unsupported currencies.
   *
   * @returns Error message string.
   */
  defaultMessage(): string {
    return 'Currency is not supported by this platform';
  }
}
import { MaxDecimalPlaces } from '../../common/validators/max-decimal-places.validator';

/** Decimal places stored by `Escrow.amount` (`Decimal(18, 8)`). */
export const ESCROW_AMOUNT_DECIMAL_PLACES = 8;

/**
 * Largest whole amount that fits `Decimal(18, 8)`, which leaves 10 digits
 * before the decimal point. Anything at or above 1e10 overflows the column.
 */
export const ESCROW_AMOUNT_MAX = 9_999_999_999;

/**
 * Request body for creating a new escrow. The vendor supplies the item
 * details, amount, currency and the buyer's Stellar address. A new
 * escrow record is created in the CREATED state. A payment URL is returned
 * so the buyer can complete the Stellar transaction. The escrow transitions
 * to FUNDED state when the buyer funds it on-chain.
 */
export class CreateEscrowDto {
  @ApiProperty({
    description: 'Human-readable name of the item being escrowed.',
    minLength: 3,
    maxLength: 100,
    example: 'Sony A7 IV Mirrorless Camera',
  })
  @IsString()
  @MinLength(3, { message: 'Item name must be at least 3 characters long' })
  @MaxLength(100, { message: 'Item name must not exceed 100 characters' })
  @Transform(({ value }: { value: string }) => value?.trim())
  itemName!: string;

  @ApiProperty({
    description: 'Vendor-side reference or SKU that identifies the item.',
    minLength: 3,
    maxLength: 100,
    example: 'SKU-CAM-A7IV-001',
  })
  @IsString()
  @MinLength(3, { message: 'Item ref must be at least 3 characters long' })
  @MaxLength(100, { message: 'Item ref must not exceed 100 characters' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  itemRef!: string;

  @ApiPropertyOptional({
    description: 'Detailed description of the item being escrowed.',
    maxLength: 1000,
    example: 'Sony A7 IV with 24-105mm lens, black, in original packaging',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Item description must not exceed 1000 characters' })
  @Transform(({ value }: { value: string }) => value?.trim())
  itemDescription?: string;

  @ApiPropertyOptional({
    description: 'Quantity of items (1-1000, default 1).',
    minimum: 1,
    maximum: 1000,
    example: 1,
  })
  @IsOptional()
  @IsNumber()
  @IsPositive()
  @Max(1000, { message: 'Quantity must not exceed 1000' })
  quantity?: number;

  @ApiProperty({
    description:
      'Escrow amount in the given currency. Must be positive, with at most 8 decimal places.',
    maximum: ESCROW_AMOUNT_MAX,
    example: 2499.99,
  })
  @IsNumber()
  @IsPositive()
  @MaxDecimalPlaces(ESCROW_AMOUNT_DECIMAL_PLACES)
  @Max(ESCROW_AMOUNT_MAX, {
    message: `amount must not exceed ${ESCROW_AMOUNT_MAX}`,
  })
  amount!: number;

  @ApiProperty({
    description:
      'Asset code for the escrow amount. Uppercase letters and digits only.',
    minLength: 3,
    maxLength: 12,
    example: 'USDC',
  })
  @IsString()
  @MinLength(3, { message: 'Currency must be at least 3 characters long' })
  @MaxLength(12, { message: 'Currency must not exceed 12 characters' })
  @Matches(/^[A-Z0-9]+$/, {
    message: 'Currency must contain only uppercase letters and numbers',
  })
  @Validate(SupportedCurrencyConstraint)
  @Transform(({ value }: { value: string }) => value?.toUpperCase().trim())
  currency!: string;

  @ApiProperty({
    description: 'Stellar public key of the buyer funding the escrow.',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @IsString()
  @IsStellarAddress()
  @Transform(({ value }: { value: string }) => value?.trim())
  buyerAddress!: string;
}
