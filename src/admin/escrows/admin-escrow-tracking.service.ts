import { Injectable } from '@nestjs/common';
import { AuditLogService } from '../../audit-log/audit-log.service';
import {
  TrackingPollWorker,
  TrackingRefreshResult,
} from '../../workers/tracking-poll.worker';

/** Audit action written for an on-demand tracking refresh (#1379). */
export const TRACKING_REFRESH_AUDIT_ACTION = 'escrow.tracking_refresh';

/**
 * #1379 — Lets support refresh one escrow's tracking instead of waiting up to
 * ten minutes for the next poll cycle.
 */
@Injectable()
export class AdminEscrowTrackingService {
  constructor(
    private readonly trackingPoll: TrackingPollWorker,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * Runs the poll's per-escrow processing for `escrowId` and records who did
   * it, with the carrier status and the state change, in the audit log.
   *
   * Errors from the worker (404, 409, 502) propagate unchanged and nothing is
   * audited, because nothing was processed.
   */
  async refresh(
    escrowId: string,
    adminAddress: string,
  ): Promise<TrackingRefreshResult> {
    const result = await this.trackingPoll.refreshEscrow(escrowId);
    await this.auditLog.append({
      action: TRACKING_REFRESH_AUDIT_ACTION,
      adminAddress,
      entityType: 'escrow',
      entityId: escrowId,
      details: {
        carrierStatus: result.carrierStatus,
        previousState: result.previousState,
        state: result.state,
      },
    });
    return result;
  }
}
