export const VENDOR_WEBHOOK_EVENTS = [
  'FUNDED',
  'SHIPPED',
  'DELIVERED',
  'DISPUTED',
  'COMPLETED',
  'REFUNDED',
  'CANCELLED',
  'DELAYED',
  'EXCEPTION',
  'STALLED',
] as const;

export type VendorWebhookEvent = (typeof VENDOR_WEBHOOK_EVENTS)[number];

export const WEBHOOK_RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  6 * 60 * 60_000,
] as const;
