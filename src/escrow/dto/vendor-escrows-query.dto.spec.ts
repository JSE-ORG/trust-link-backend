import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { VendorEscrowsQueryDto } from './vendor-escrows-query.dto';

function toDto(plain: Record<string, unknown>): VendorEscrowsQueryDto {
  return plainToInstance(VendorEscrowsQueryDto, plain);
}

async function errors(plain: Record<string, unknown>): Promise<string[]> {
  const dto = toDto(plain);
  const result = await validate(dto);
  return result.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('VendorEscrowsQueryDto pagination validation (#241)', () => {
  it('accepts valid page and limit', async () => {
    expect(await errors({ page: '1', limit: '20' })).toHaveLength(0);
  });

  it('uses defaults when page and limit are omitted', () => {
    const dto = toDto({});
    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(20);
  });

  it('rejects page=0', async () => {
    const errs = await errors({ page: '0' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /min/i.test(e) || /less than/i.test(e))).toBe(true);
  });

  it('rejects negative page', async () => {
    const errs = await errors({ page: '-1' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /min/i.test(e) || /less than/i.test(e))).toBe(true);
  });

  it('rejects limit=0', async () => {
    const errs = await errors({ limit: '0' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /min/i.test(e) || /less than/i.test(e))).toBe(true);
  });

  it('rejects limit > 100', async () => {
    const errs = await errors({ limit: '101' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /max/i.test(e) || /greater than/i.test(e))).toBe(
      true,
    );
  });

  it('accepts limit=100 (boundary)', async () => {
    expect(await errors({ limit: '100' })).toHaveLength(0);
  });

  it('rejects non-integer page', async () => {
    const errs = await errors({ page: '1.5' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /integer/i.test(e))).toBe(true);
  });

  it('rejects non-integer limit', async () => {
    const errs = await errors({ limit: '2.5' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /integer/i.test(e))).toBe(true);
  });
});

// Ported from test/unit/vendor-escrows-query.dto.spec.ts (issue #761) —
// pagination and state validation were tested in separate files.
describe('VendorEscrowsQueryDto state validation', () => {
  it.each([
    'CREATED',
    'FUNDED',
    'SHIPPED',
    'DELIVERED',
    'RELEASED',
    'COMPLETED',
    'DISPUTED',
    'REFUNDED',
    'CANCELLED',
  ])('accepts state "%s"', async (state) => {
    const errs = await validate(toDto({ state }));
    expect(errs).toHaveLength(0);
  });

  it('rejects an unrecognised state value', async () => {
    const errs = await validate(toDto({ state: 'PENDING' }));
    expect(errs.length).toBeGreaterThan(0);
    expect(errs[0].property).toBe('state');
  });

  it('is valid with no state supplied (optional field)', async () => {
    const errs = await validate(toDto({}));
    expect(errs).toHaveLength(0);
  });
});

describe('VendorEscrowsQueryDto state - multiple values', () => {
  it('accepts comma-separated state values', async () => {
    const dto = toDto({ state: 'FUNDED,SHIPPED' });
    expect(dto.state).toEqual(['FUNDED', 'SHIPPED']);
  });

  it('trims whitespace around comma-separated values', async () => {
    const dto = toDto({ state: 'FUNDED , SHIPPED' });
    expect(dto.state).toEqual(['FUNDED', 'SHIPPED']);
  });

  it('rejects invalid state in comma-separated list', async () => {
    const errs = await validate(toDto({ state: 'FUNDED,INVALID,SHIPPED' }));
    expect(errs.length).toBeGreaterThan(0);
  });
});

describe('VendorEscrowsQueryDto currency filter', () => {
  it('accepts a valid currency code', async () => {
    expect(await errors({ currency: 'USDC' })).toHaveLength(0);
  });

  it('is optional', async () => {
    expect(await errors({})).toHaveLength(0);
  });

  it('accepts empty currency (omitted)', async () => {
    expect(await errors({ currency: '' })).toHaveLength(0);
  });

  it('rejects currency longer than 12 chars', async () => {
    const errs = await errors({ currency: 'TOOLONGCURRENCY' });
    expect(errs.length).toBeGreaterThan(0);
  });
});

describe('VendorEscrowsQueryDto amount filters', () => {
  it('accepts valid minAmount and maxAmount', async () => {
    expect(
      await errors({ minAmount: '100.5', maxAmount: '1000.75' }),
    ).toHaveLength(0);
  });

  it('accepts minAmount without maxAmount', async () => {
    expect(await errors({ minAmount: '100.5' })).toHaveLength(0);
  });

  it('accepts maxAmount without minAmount', async () => {
    expect(await errors({ maxAmount: '1000.75' })).toHaveLength(0);
  });

  it('rejects minAmount > maxAmount', async () => {
    const errs = await errors({ minAmount: '1000', maxAmount: '100' });
    expect(errs.length).toBeGreaterThan(0);
    expect(
      errs.some((e) => /minAmount cannot be greater than maxAmount/i.test(e)),
    ).toBe(true);
  });

  it('allows minAmount = maxAmount', async () => {
    expect(await errors({ minAmount: '100', maxAmount: '100' })).toHaveLength(
      0,
    );
  });

  it('rejects invalid decimal format for minAmount', async () => {
    const errs = await errors({ minAmount: 'invalid' });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('rejects invalid decimal format for maxAmount', async () => {
    const errs = await errors({ maxAmount: 'invalid' });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('accepts amounts with up to 8 decimal places', async () => {
    expect(await errors({ minAmount: '100.12345678' })).toHaveLength(0);
  });
});

describe('VendorEscrowsQueryDto tags filter', () => {
  it('accepts comma-separated tags', async () => {
    const dto = toDto({ tags: 'wholesale,priority' });
    expect(dto.tags).toEqual(['wholesale', 'priority']);
  });

  it('trims whitespace around tags', async () => {
    const dto = toDto({ tags: ' wholesale , priority ' });
    expect(dto.tags).toEqual(['wholesale', 'priority']);
  });

  it('filters empty tags', async () => {
    const dto = toDto({ tags: 'wholesale,,priority' });
    expect(dto.tags).toEqual(['wholesale', 'priority']);
  });

  it('rejects tag with uppercase letters', async () => {
    const errs = await errors({ tags: 'WHOLESALE' });
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => /lowercase/i.test(e))).toBe(true);
  });

  it('rejects tag with special characters', async () => {
    const errs = await errors({ tags: 'whole@sale' });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('accepts tags with hyphens', async () => {
    expect(await errors({ tags: 'high-priority' })).toHaveLength(0);
  });

  it('accepts tags with digits', async () => {
    expect(await errors({ tags: 'tier1,v2' })).toHaveLength(0);
  });

  it('rejects tag longer than 30 chars', async () => {
    const errs = await errors({
      tags: 'this-is-a-very-long-tag-name-that-exceeds-thirty',
    });
    expect(errs.length).toBeGreaterThan(0);
  });

  it('is optional', async () => {
    expect(await errors({})).toHaveLength(0);
  });
});
