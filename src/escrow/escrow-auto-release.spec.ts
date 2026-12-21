import { computeAutoReleaseAt } from './escrow-auto-release';
import { AUTO_RELEASE_WINDOW_HOURS } from './escrow.constants';

const DELIVERED_AT = new Date('2026-05-20T14:32:00.000Z');

describe('computeAutoReleaseAt (#1408)', () => {
  it('is deliveredAt plus the auto-release window for a DELIVERED escrow', () => {
    const result = computeAutoReleaseAt({
      state: 'DELIVERED',
      deliveredAt: DELIVERED_AT,
    });

    expect(result).toEqual(
      new Date(
        DELIVERED_AT.getTime() + AUTO_RELEASE_WINDOW_HOURS * 60 * 60 * 1000,
      ),
    );
  });

  it('uses the 48 hour window the worker applies', () => {
    expect(AUTO_RELEASE_WINDOW_HOURS).toBe(48);
    expect(
      computeAutoReleaseAt({
        state: 'DELIVERED',
        deliveredAt: DELIVERED_AT,
      })?.toISOString(),
    ).toBe('2026-05-22T14:32:00.000Z');
  });

  it('does not mutate the deliveredAt it was given', () => {
    const deliveredAt = new Date(DELIVERED_AT.getTime());
    computeAutoReleaseAt({ state: 'DELIVERED', deliveredAt });
    expect(deliveredAt.getTime()).toBe(DELIVERED_AT.getTime());
  });

  it.each(['CREATED', 'FUNDED', 'SHIPPED', 'DISPUTED', 'COMPLETED'])(
    'is null in the %s state, even with a deliveredAt set',
    (state) => {
      expect(computeAutoReleaseAt({ state, deliveredAt: DELIVERED_AT })).toBe(
        null,
      );
    },
  );

  it.each(['RELEASED', 'REFUNDED', 'CANCELLED'])(
    'is null once the escrow is terminal (%s)',
    (state) => {
      expect(computeAutoReleaseAt({ state, deliveredAt: DELIVERED_AT })).toBe(
        null,
      );
    },
  );

  it('is null for a DELIVERED escrow with no deliveredAt (legacy row)', () => {
    expect(
      computeAutoReleaseAt({ state: 'DELIVERED', deliveredAt: null }),
    ).toBeNull();
    expect(computeAutoReleaseAt({ state: 'DELIVERED' })).toBeNull();
  });
});
