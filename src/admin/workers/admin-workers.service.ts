import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AutoReleaseWorker } from '../../workers/auto-release.worker';
import { TrackingPollWorker } from '../../workers/tracking-poll.worker';
import { WorkerRunResponseDto } from './dto/worker-run-response.dto';

/** Audit action written when an admin starts a worker cycle by hand (#1424). */
export const WORKER_RUN_AUDIT_ACTION = 'worker.run';

/**
 * #1424 — Lets an admin run one worker cycle now, for example to clear a
 * backlog after a carrier outage, instead of waiting for the next timer tick.
 */
@Injectable()
export class AdminWorkersService {
  private readonly logger = new Logger(AdminWorkersService.name);
  private readonly workers: ReadonlyMap<
    string,
    AutoReleaseWorker | TrackingPollWorker
  >;

  constructor(
    autoRelease: AutoReleaseWorker,
    trackingPoll: TrackingPollWorker,
    private readonly auditLog: AuditLogService,
  ) {
    this.workers = new Map<string, AutoReleaseWorker | TrackingPollWorker>([
      ['auto-release', autoRelease],
      ['tracking-poll', trackingPoll],
    ]);
  }

  /**
   * Starts one cycle of the named worker and returns without waiting for it.
   *
   * The cycle can take minutes, so the caller gets 202 at once. `run()` sets
   * its running flag before its first await, so the flag is already set when
   * this method returns. A second request that arrives mid-cycle therefore
   * gets a 409 rather than a silent no-op.
   *
   * @throws NotFoundException if `name` is not a runnable worker.
   * @throws ConflictException if that worker is already running a cycle.
   */
  async runCycle(
    name: string,
    adminAddress: string,
  ): Promise<WorkerRunResponseDto> {
    const worker = this.workers.get(name);
    if (!worker) {
      throw new NotFoundException(`Unknown worker: ${name}`);
    }
    if (worker.isRunning()) {
      throw new ConflictException(`Worker ${name} is already running a cycle`);
    }

    void worker.run().catch((err: unknown) => {
      this.logger.error(
        `Manual ${name} cycle failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    await this.auditLog.append({
      action: WORKER_RUN_AUDIT_ACTION,
      adminAddress,
      entityType: 'worker',
      entityId: name,
      details: {},
    });

    return { worker: name, status: 'STARTED' };
  }
}
