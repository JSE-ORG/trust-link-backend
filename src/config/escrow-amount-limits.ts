export interface EscrowAmountLimit {
  min: number;
  max: number;
}

export const ESCROW_AMOUNT_MAX = 9_999_999_999;
export const ESCROW_AMOUNT_LIMITS_ENV = 'ESCROW_AMOUNT_LIMITS';

export function parseEscrowAmountLimits(
  raw: string | undefined,
): Record<string, EscrowAmountLimit> {
  if (!raw?.trim()) return {};

  const limits: Record<string, EscrowAmountLimit> = {};
  for (const entry of raw.split(',')) {
    const parts = entry.trim().split(':');
    if (parts.length !== 3) {
      throw new Error(
        `${ESCROW_AMOUNT_LIMITS_ENV} entries must use CURRENCY:MIN:MAX`,
      );
    }
    const [currency, minRaw, maxRaw] = parts;
    const code = currency?.trim().toUpperCase();
    const min = Number(minRaw);
    const max = Number(maxRaw);
    if (
      !code ||
      !/^[A-Z0-9]{3,12}$/.test(code) ||
      !Number.isFinite(min) ||
      !Number.isFinite(max) ||
      min <= 0 ||
      max < min
    ) {
      throw new Error(
        `${ESCROW_AMOUNT_LIMITS_ENV} contains an invalid entry: ${entry}`,
      );
    }
    limits[code] = { min, max };
  }
  return limits;
}

export function escrowAmountLimit(
  currency: string | undefined,
): EscrowAmountLimit | undefined {
  if (!currency) return undefined;
  return parseEscrowAmountLimits(process.env[ESCROW_AMOUNT_LIMITS_ENV])[currency];
}
