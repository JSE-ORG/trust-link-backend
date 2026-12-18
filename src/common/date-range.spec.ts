import { BadRequestException } from '@nestjs/common';
import { resolveDateRange } from './date-range';

describe('resolveDateRange', () => {
  it('returns undefined when neither bound is given', () => {
    expect(resolveDateRange()).toBeUndefined();
    expect(resolveDateRange(undefined, undefined)).toBeUndefined();
  });

  it('parses an inclusive from and timestamp to', () => {
    expect(resolveDateRange('2026-10-01', '2026-10-31T12:00:00.000Z')).toEqual({
      gte: new Date('2026-10-01T00:00:00.000Z'),
      lte: new Date('2026-10-31T12:00:00.000Z'),
    });
  });

  it('turns a date-only to into an exclusive next-day bound', () => {
    expect(resolveDateRange('2026-10-01', '2026-10-31')).toEqual({
      gte: new Date('2026-10-01T00:00:00.000Z'),
      lt: new Date('2026-11-01T00:00:00.000Z'),
    });
  });

  it('supports a single from or to bound', () => {
    expect(resolveDateRange('2026-10-01')).toEqual({
      gte: new Date('2026-10-01T00:00:00.000Z'),
    });
    expect(resolveDateRange(undefined, '2026-10-31')).toEqual({
      lt: new Date('2026-11-01T00:00:00.000Z'),
    });
  });

  it('allows from on the same day as a date-only to', () => {
    expect(resolveDateRange('2026-10-31T18:00:00.000Z', '2026-10-31')).toEqual({
      gte: new Date('2026-10-31T18:00:00.000Z'),
      lt: new Date('2026-11-01T00:00:00.000Z'),
    });
  });

  it('rejects a reversed range with 400', () => {
    expect(() => resolveDateRange('2026-11-01', '2026-10-31')).toThrow(
      BadRequestException,
    );
    expect(() =>
      resolveDateRange('2026-11-01T00:00:00.000Z', '2026-10-31T23:59:59.000Z'),
    ).toThrow('from must not be after to');
  });

  it('rejects an unparseable bound with 400', () => {
    expect(() => resolveDateRange('not-a-date')).toThrow(BadRequestException);
  });
});
