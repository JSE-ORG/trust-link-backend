import { csvCell } from '../escrow/escrow-csv';
import type { FailedTransactionRecord } from './dlq.types';

export const FAILED_TRANSACTION_CSV_COLUMNS = [
  'id',
  'operation',
  'escrowId',
  'status',
  'attempts',
  'errorMessage',
  'createdAt',
  'updatedAt',
  'reviewedAt',
  'replayedAt',
] as const satisfies readonly (keyof FailedTransactionRecord)[];

export function failedTransactionsToCsv(
  records: FailedTransactionRecord[],
): string {
  const rows = records.map((record) =>
    FAILED_TRANSACTION_CSV_COLUMNS.map((column) =>
      csvCell(record[column]),
    ).join(','),
  );
  return (
    [FAILED_TRANSACTION_CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n'
  );
}
