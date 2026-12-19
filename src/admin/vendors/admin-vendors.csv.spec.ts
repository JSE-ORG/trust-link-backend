import {
  ADMIN_VENDOR_CSV_COLUMNS,
  adminVendorsToCsv,
} from './admin-vendors.csv';

describe('adminVendorsToCsv', () => {
  it('writes list columns and escapes formula-triggering cells', () => {
    const csv = adminVendorsToCsv([
      {
        address: 'GADDRESS',
        businessName: '=HYPERLINK("https://example.test")',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        escrowCount: 2,
        completedCount: 1,
        disputedCount: 0,
      },
    ]);

    expect(csv).toBe(
      `${ADMIN_VENDOR_CSV_COLUMNS.join(',')}\r\n` +
        'GADDRESS,"\'=HYPERLINK(""https://example.test"")",2026-01-01T00:00:00.000Z,2,1,0\r\n',
    );
  });
});
