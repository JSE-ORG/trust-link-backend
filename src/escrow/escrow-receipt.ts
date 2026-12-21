import type { EscrowRecord } from '../prisma/prisma.service';
import type { EscrowReceiptDto } from './dto/escrow-receipt.dto';

/**
 * Escrow states a receipt can be issued for (#1405). Any other state is a
 * 409: the sale is not settled yet, so there is nothing to file.
 */
export const RECEIPT_STATES: ReadonlySet<string> = new Set([
  'COMPLETED',
  'RELEASED',
  'REFUNDED',
]);

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

/**
 * Builds the receipt from an escrow record and the vendor's business name.
 * Pure: the caller supplies `issuedAt` so the output is deterministic in tests.
 */
export function buildEscrowReceipt(
  escrow: EscrowRecord,
  vendorBusinessName: string,
  issuedAt: Date = new Date(),
): EscrowReceiptDto {
  return {
    escrowId: escrow.id,
    state: escrow.state,
    item: {
      name: escrow.itemName,
      reference: escrow.itemRef ?? '',
    },
    amount: escrow.amount,
    currency: escrow.currency,
    buyerAddress: escrow.buyerAddress,
    vendorAddress: escrow.vendorAddress,
    vendorBusinessName,
    timestamps: {
      createdAt: iso(escrow.createdAt),
      fundedAt: iso(escrow.fundedAt),
      cancelledAt: iso(escrow.cancelledAt),
      shippedAt: iso(escrow.shippedAt),
      deliveredAt: iso(escrow.deliveredAt),
      disputedAt: iso(escrow.disputedAt),
      completedAt: iso(escrow.completedAt),
      releasedAt: iso(escrow.releasedAt),
      refundedAt: iso(escrow.refundedAt),
    },
    transactionHash: escrow.autoReleaseTxHash ?? null,
    issuedAt: issuedAt.toISOString(),
  };
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes the five characters that can change HTML structure. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

const MISSING = '—';

function cell(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return MISSING;
  }
  return escapeHtml(String(value));
}

function row(label: string, value: string | number | null | undefined): string {
  return `<tr><th scope="row">${escapeHtml(label)}</th><td>${cell(value)}</td></tr>`;
}

const TIMESTAMP_LABELS: ReadonlyArray<
  [keyof EscrowReceiptDto['timestamps'], string]
> = [
  ['createdAt', 'Created'],
  ['fundedAt', 'Funded'],
  ['cancelledAt', 'Cancelled'],
  ['shippedAt', 'Shipped'],
  ['deliveredAt', 'Delivered'],
  ['disputedAt', 'Disputed'],
  ['completedAt', 'Completed'],
  ['releasedAt', 'Released to vendor'],
  ['refundedAt', 'Refunded to buyer'],
];

/**
 * Renders the receipt as a simple printable HTML page (#1405). Every value
 * is HTML-escaped, so an item name or business name cannot inject markup.
 */
export function renderEscrowReceiptHtml(receipt: EscrowReceiptDto): string {
  const timestampRows = TIMESTAMP_LABELS.map(([key, label]) =>
    row(label, receipt.timestamps[key]),
  ).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Escrow receipt ${cell(receipt.escrowId)}</title>
<style>
  body { font-family: system-ui, sans-serif; color: #111; max-width: 720px; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin-bottom: 1rem; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 0.45rem 0.5rem; border-bottom: 1px solid #ddd; vertical-align: top; }
  th { width: 40%; font-weight: 600; }
  td { word-break: break-all; }
  @media print { body { margin: 0; } }
</style>
</head>
<body>
<h1>Escrow receipt</h1>
<table>
${row('Escrow ID', receipt.escrowId)}
${row('Status', receipt.state)}
${row('Item', receipt.item.name)}
${row('Item reference', receipt.item.reference)}
${row('Amount', `${receipt.amount} ${receipt.currency}`)}
${row('Vendor', receipt.vendorBusinessName)}
${row('Vendor address', receipt.vendorAddress)}
${row('Buyer address', receipt.buyerAddress)}
${row('Transaction hash', receipt.transactionHash)}
${timestampRows}
${row('Issued', receipt.issuedAt)}
</table>
</body>
</html>
`;
}
