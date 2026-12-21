import { MILLISECONDS_PER_HOUR } from '../common/constants/time.constants';
import { AUTO_RELEASE_WINDOW_HOURS } from './escrow.constants';

/**
 * The instant a DELIVERED escrow auto-releases to the vendor (#1408): its
 * `deliveredAt` plus `AUTO_RELEASE_WINDOW_HOURS`. That is the same cutoff
 * `EscrowRepository.findAutoReleaseEligible` applies, so the time shown to the
 * buyer is the time the worker acts on.
 *
 * Returns null in every other state, and for a DELIVERED row that has no
 * `deliveredAt` (legacy data).
 */
export function computeAutoReleaseAt(escrow: {
  state: string;
  deliveredAt?: Date | null;
}): Date | null {
  if (escrow.state !== 'DELIVERED' || !escrow.deliveredAt) {
    return null;
  }
  return new Date(
    escrow.deliveredAt.getTime() +
      AUTO_RELEASE_WINDOW_HOURS * MILLISECONDS_PER_HOUR,
  );
}
