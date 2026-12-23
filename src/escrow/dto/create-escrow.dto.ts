import {
  IsNumber,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
  IsOptional,
  ValidateIf,
  ValidationArguments,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsStellarAddress } from '../../common/validators/stellar-address.validator';
import { supportedCurrencies } from '../../config/supported-currencies';
import {
  escrowAmountLimit,
  ESCROW_AMOUNT_MAX,
} from '../../config/escrow-amount-limits';

@ValidatorConstraint({ name: 'escrowAmountRange', async: false })
class EscrowAmountRangeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    const object = args.object as { currency?: string };
    const configured = escrowAmountLimit(object.currency?.toUpperCase());
    const min = configured?.min ?? 0;
    const max = configured?.max ?? ESCROW_AMOUNT_MAX;
    return value > min ? value <= max : false;
  }

  defaultMessage(args: ValidationArguments): string {
    const object = args.object as { currency?: string };
    const configured = escrowAmountLimit(object.currency?.toUpperCase());
    const min = configured?.min ?? 0;
    const max = configured?.max ?? ESCROW_AMOUNT_MAX;
    return `amount must be within the allowed range ${min}-${max}`;
  }
}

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
export { ESCROW_AMOUNT_MAX } from '../../config/escrow-amount-limits';

/**
 * Request body for creating a new escrow. The vendor supplies either:
 * - catalogueItemId to use pre-configured item details, or
 * - itemName, amount, and currency directly.
 * itemRef is always required. A new escrow record is created in the CREATED state.
 * A payment URL is returned so the buyer can complete the Stellar transaction.
 * The escrow transitions to FUNDED state when the buyer funds it on-chain.
 */
export class CreateEscrowDto {
  @ApiPropertyOptional({
    description: 'ID of a catalogue item to create escrow from. If provided, itemName, amount and currency are taken from the catalogue item.',
    example: 'clm1234567890abcdefg',
  })
  @IsOptional()
  @IsString()
  catalogueItemId?: string;

  @ApiPropertyOptional({
    description: 'Human-readable name of the item being escrowed. Required if catalogueItemId is not provided.',
    minLength: 3,
    maxLength: 100,
    example: 'Sony A7 IV Mirrorless Camera',
  })
  @IsOptional()
  @ValidateIf((o) => !o.catalogueItemId)
  @IsString()
  @MinLength(3, { message: 'Item name must be at least 3 characters long' })
  @MaxLength(100, { message: 'Item name must not exceed 100 characters' })
  @Transform(({ value }: { value: string }) => value?.trim())
  itemName?: string;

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
    description:
      'Escrow amount in the given currency. Must be positive, with at most 8 decimal places. Required if catalogueItemId is not provided.',
    maximum: ESCROW_AMOUNT_MAX,
    example: 2499.99,
  })
  @IsOptional()
  @ValidateIf((o) => !o.catalogueItemId)
  @IsNumber()
  @MaxDecimalPlaces(ESCROW_AMOUNT_DECIMAL_PLACES)
  @Validate(EscrowAmountRangeConstraint)
  amount?: number;

  @ApiPropertyOptional({
    description:
      'Asset code for the escrow amount. Uppercase letters and digits only. Required if catalogueItemId is not provided.',
    minLength: 3,
    maxLength: 12,
    example: 'USDC',
  })
  @IsOptional()
  @ValidateIf((o) => !o.catalogueItemId)
  @IsString()
  @MinLength(3, { message: 'Currency must be at least 3 characters long' })
  @MaxLength(12, { message: 'Currency must not exceed 12 characters' })
  @Matches(/^[A-Z0-9]+$/, {
    message: 'Currency must contain only uppercase letters and numbers',
  })
  @Validate(SupportedCurrencyConstraint)
  @Transform(({ value }: { value: string }) => value?.toUpperCase().trim())
  currency?: string;

  @ApiProperty({
    description: 'Stellar public key of the buyer funding the escrow.',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @IsString()
  @IsStellarAddress()
  @Transform(({ value }: { value: string }) => value?.trim())
  buyerAddress!: string;
}
