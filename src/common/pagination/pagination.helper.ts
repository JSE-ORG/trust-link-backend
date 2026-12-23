/**
 * Shared envelope for paginated responses (issue #1157).
 */
export interface PaginatedEnvelope<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNextPage: boolean;
}

export interface EscrowCursorPayload {
  sort: 'date' | 'amount';
  order: 'asc' | 'desc';
  sortValue: string;
  id: string;
}

export function encodeEscrowCursor(payload: EscrowCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeEscrowCursor(cursor: string): EscrowCursorPayload {
  try {
    const payload = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    ) as Partial<EscrowCursorPayload>;
    if (
      (payload.sort !== 'date' && payload.sort !== 'amount') ||
      (payload.order !== 'asc' && payload.order !== 'desc') ||
      typeof payload.sortValue !== 'string' ||
      typeof payload.id !== 'string'
    ) {
      throw new Error('invalid cursor');
    }
    return payload as EscrowCursorPayload;
  } catch {
    throw new Error('invalid cursor');
  }
}

/**
 * Builds a standardized paginated envelope including totalPages and hasNextPage.
 *
 * @param data - Array of records for the current page
 * @param total - Total count of records matching query filters
 * @param page - 1-based page number
 * @param limit - Page size limit
 */
export function buildPaginatedEnvelope<T>(
  data: T[],
  total: number,
  page: number,
  limit: number,
): PaginatedEnvelope<T> {
  const safeLimit = Math.max(1, limit);
  const totalPages = Math.ceil(Math.max(0, total) / safeLimit);
  const hasNextPage = page < totalPages;

  return {
    data,
    total,
    page,
    limit,
    totalPages,
    hasNextPage,
  };
}
