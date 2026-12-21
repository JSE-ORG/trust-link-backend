/**
 * Sentinel description used to reliably identify placeholder vendor profiles
 * created by EscrowService.ensureVendorProfile (issue #937).
 *
 * When a vendor creates an escrow before registering a profile, a minimal placeholder
 * row is created so the foreign key constraint holds. The sentinel description marks
 * placeholders, including legacy rows backfilled by migration. It must not be accepted
 * as a vendor-supplied description.
 */
export const VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION = '[placeholder]';

/**
 * Public vendor handles, used in shareable profile links (#1425).
 *
 * A handle is 3 to 30 lowercase letters, digits or hyphens. A value that
 * matches this pattern is never a Stellar address, because an address is 56
 * characters and starts with G, so the public route can tell the two apart.
 */
export const VENDOR_HANDLE_PATTERN = /^[a-z0-9-]{3,30}$/;

/** Handles no vendor may take, so they cannot impersonate platform paths. */
export const RESERVED_VENDOR_HANDLES: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'api',
  'auth',
  'about',
  'billing',
  'buyer',
  'buyers',
  'contact',
  'dashboard',
  'docs',
  'escrow',
  'escrows',
  'help',
  'health',
  'login',
  'logout',
  'null',
  'official',
  'privacy',
  'root',
  'security',
  'settings',
  'signup',
  'status',
  'support',
  'system',
  'terms',
  'trustlink',
  'undefined',
  'vendor',
  'vendors',
  'www',
]);

/** A vendor may change their handle at most once in this window (#1425). */
export const VENDOR_HANDLE_CHANGE_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

/** True when `value` has the shape of a vendor handle. Reservation is separate. */
export function isValidVendorHandle(value: string): boolean {
  return VENDOR_HANDLE_PATTERN.test(value);
}
