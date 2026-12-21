/**
 * Escrow-module constants (issue #238). Centralises magic numbers previously
 * inlined in `escrow.repository.ts`.
 */

/**
 * Default and maximum cache TTL for a single escrow record, in seconds.
 * `ESCROW_CACHE_TTL_SECONDS` in the environment can lower it.
 */
export const ESCROW_CACHE_TTL_SECONDS = 60;

/**
 * Hours after delivery before an escrow qualifies for auto-release.
 * `EscrowRepository.findAutoReleaseEligible` computes the cutoff as
 * `referenceTime - AUTO_RELEASE_WINDOW_HOURS`.
 */
export const AUTO_RELEASE_WINDOW_HOURS = 48;

/**
 * Hours before the auto-release deadline at which the buyer is reminded
 * that funds will be released unless they dispute (#1389). The reminder
 * window is the last `AUTO_RELEASE_REMINDER_LEAD_HOURS` of the
 * `AUTO_RELEASE_WINDOW_HOURS` delivery window.
 */
export const AUTO_RELEASE_REMINDER_LEAD_HOURS = 24;

/**
 * Hours a FUNDED escrow may remain unshipped before the vendor is reminded
 * to ship (#1390).
 */
export const UNSHIPPED_FUNDED_REMINDER_HOURS = 24;

/** Maximum rows returned by `GET /vendor/escrows/export`. */
export const ESCROW_EXPORT_MAX_ROWS = 10_000;

/** Maximum times a vendor may correct a shipment tracking number (#1401). */
export const MAX_TRACKING_CORRECTIONS = 3;
