/**
 * Vendor-module constants. Centralises defaults and magic values shared
 * across vendor repositories and services.
 */

/**
 * Platform default notification channels for vendors when no
 * VendorTrackingSettings row exists (issue #943).
 */
export const DEFAULT_NOTIFICATION_CHANNELS: readonly string[] = ['EMAIL'];

/**
 * Default `VendorTrackingSettings.delayThresholdHours`: hours a SHIPPED parcel
 * may sit at one carrier checkpoint before the vendor gets a STALLED alert
 * (#1378). Matches the schema default.
 */
export const DEFAULT_DELAY_THRESHOLD_HOURS = 24;
