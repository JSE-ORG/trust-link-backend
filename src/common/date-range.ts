import { BadRequestException } from '@nestjs/common';

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MILLISECONDS_PER_DAY = 86_400_000;

/** Prisma-compatible createdAt bounds resolved from `from`/`to` query params. */
export interface DateRangeFilter {
  gte?: Date;
  lte?: Date;
  lt?: Date;
}

function parseBound(value: string, name: 'from' | 'to'): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${name} must be a valid ISO 8601 date`);
  }
  return date;
}

/**
 * Resolves optional inclusive `from`/`to` query bounds into a Prisma
 * DateTime filter. A date-only `to` (YYYY-MM-DD) covers that whole UTC day,
 * represented as an exclusive bound at the next day's midnight. Throws a 400
 * when the range is reversed.
 */
export function resolveDateRange(
  from?: string,
  to?: string,
): DateRangeFilter | undefined {
  if (!from && !to) {
    return undefined;
  }

  const fromDate = from ? parseBound(from, 'from') : undefined;
  const toDate = to ? parseBound(to, 'to') : undefined;
  const toIsDateOnly = Boolean(to && DATE_ONLY_PATTERN.test(to));

  if (fromDate && toDate) {
    const upper = toIsDateOnly
      ? new Date(toDate.getTime() + MILLISECONDS_PER_DAY)
      : toDate;
    const reversed = toIsDateOnly
      ? fromDate.getTime() >= upper.getTime()
      : fromDate.getTime() > upper.getTime();
    if (reversed) {
      throw new BadRequestException('from must not be after to');
    }
  }

  const filter: DateRangeFilter = {};
  if (fromDate) {
    filter.gte = fromDate;
  }
  if (toDate) {
    if (toIsDateOnly) {
      filter.lt = new Date(toDate.getTime() + MILLISECONDS_PER_DAY);
    } else {
      filter.lte = toDate;
    }
  }
  return filter;
}
