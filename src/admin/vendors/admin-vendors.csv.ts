import { csvCell } from '../../escrow/escrow-csv';
import type { AdminVendorListItem } from '../../vendor/vendor-profile.repository';

export const ADMIN_VENDOR_CSV_COLUMNS = [
  'address',
  'businessName',
  'createdAt',
  'escrowCount',
  'completedCount',
  'disputedCount',
] as const satisfies readonly (keyof AdminVendorListItem)[];

export function adminVendorsToCsv(vendors: AdminVendorListItem[]): string {
  const rows = vendors.map((vendor) =>
    ADMIN_VENDOR_CSV_COLUMNS.map((column) => csvCell(vendor[column])).join(','),
  );
  return [ADMIN_VENDOR_CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
