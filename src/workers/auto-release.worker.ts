import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { TracingService } from '../tracing/tracing.service';
import { MetricsService } from '../tracing/metrics.service';
import { DisputeRepository } from '../dispute/dispute.repository';
import { EscrowRepository } from '../escrow/escrow.repository';
import { ContractService } from '../stellar/contract.service';
import { ConfigService } from '../config/config.service';
import { NotificationsService } from '../notifications/notifications.service';
import { WorkerStatusService } from './worker-status.service';
import { FIVE_MINUTES_MS } from '../common/constants/time.constants';

/**
 * States an escrow can no longer move out of. Mirrors the set in
 * `escrow.service.ts`, which gates the chain-event handlers.
 */
const TERMINAL_STATES = new Set<string>([
  'COMPLETED',
  'RELEASED',
  'REFUNDED',
  'CANCELLED',
]);

@Injectable()
export class AutoReleaseWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AutoReleaseWorker.name);
  private timer: NodeJS.Timeout | null = null;

  /**
   * #840 — True while a run is in progress.
   *
   * `setInterval` fires every 5 minutes regardless of whether the previous
   * run finished, and a run submits one on-chain transaction per eligible
   * escrow, so a run that takes longer than the interval overlaps the next
   * one. Overlapping runs both read the same eligible snapshot and both walk
   * it; `markAutoReleaseSubmitting` stops a double *submission* per escrow, but
   * the second run still issues every eligibility query and dispute lookup
   * against the database for a set of escrows the first run is already
   * handling, and its summary log then reports those escrows as its own work.
   *
   * The claim is what makes correctness safe; this flag stops the wasted
   * duplicate cycle. `SorobanPollerService.poll()` guards the same way.
   */
  private running = false;

  constructor(
    private readonly escrowRepository: EscrowRepository,
    private readonly disputeRepository: DisputeRepository,
    private readonly contractService: ContractService,
    private readonly configService: ConfigService,
    private readonly tracing: TracingService,
    @Optional()
    private readonly metrics?: MetricsService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
    @Optional()
    private readonly workerStatus?: WorkerStatusService,
  ) {}

  /**
   * Runs `fn` inside a worker span.
   *
   * One span covers a whole worker run and a child span covers each escrow
   * handled within it, so a cycle and its per-escrow work group together in a
   * single trace. The cycle is summarised with counts on the root span rather
   * than with a span per database row.
   */
  private traced<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    return this.tracing.withSpan(name, { attributes }, fn);
  }

  /**
   * Returns the configured auto-release signing address.
   *
   * Delegates to `ConfigService.requireAutoReleaseSourceAddress` (#672) — the
   * single copy of this check, shared with `dlq.controller.ts`. On the unset
   * path it throws `AutoReleaseSourceNotConfiguredError` (an `Error`
   * subclass), which this worker's own cycle handler catches and logs, then
   * clears the auto-release claim — same observable behaviour as before,
   * just a named error and a slightly different message.
   *
   * Resolved on use, not as a constructor dependency:
   * `AUTO_RELEASE_SOURCE_ADDRESS` is deliberately optional (#500), so a
   * constructor throw would block the whole application boot when it is
   * unset, not just the auto-release path.
   */
  private requireAutoReleaseSource(): string {
    return this.configService.requireAutoReleaseSourceAddress();
  }

  /**
   * Starts the periodic auto-release polling interval on module initialization.
   */
  onModuleInit(): void {
    if (this.configService.get('NODE_ENV') === 'test') {
      return;
    }

    this.timer = setInterval(() => {
      void this.run();
    }, FIVE_MINUTES_MS);
  }

  /**
   * Clears the interval timer during application shutdown.
   */
  onApplicationShutdown(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * True while a cycle started by {@link run} has not finished. Lets an admin
   * trigger refuse a second cycle with a 409 instead of skipping it silently
   * (#1424).
   */
  isRunning(): boolean {
    return this.running;
  }

  /**
   * Executes a single auto-release worker cycle, querying eligible escrows and submitting releases.
   *
   * @param referenceTime Timestamp used to evaluate release windows (defaults to now).
   */
  async run(referenceTime = new Date()): Promise<void> {
    // #840 — Skip a tick that arrives while the previous run is still going,
    // rather than starting a second overlapping cycle.
    if (this.running) {
      this.logger.warn(
        'AutoReleaseWorker: previous run is still in progress — skipping this tick',
      );
      return;
    }
    this.running = true;
    await this.workerStatus?.recordStart('auto-release');
    const startTime = Date.now();
    let outcome: 'success' | 'error' = 'success';

    try {
      await this.traced('worker.auto_release.run', {}, () =>
        this.runCycle(referenceTime),
      );
    } catch (err) {
      outcome = 'error';
      throw err;
    } finally {
      const durationMs = Date.now() - startTime;
      this.metrics?.recordWorkerCycle('auto-release', outcome, durationMs);
      // Cleared even when the cycle throws, or the worker would refuse every
      // subsequent tick and silently stop releasing escrows for the lifetime
      // of the process.
      this.running = false;
    }
  }

  private async runCycle(referenceTime: Date): Promise<void> {
    let eligible: Awaited<
      ReturnType<typeof this.escrowRepository.findAutoReleaseEligible>
    > = [];
    let successCount = 0;
    let failureCount = 0;
    const failures: { escrowId: string; error: string }[] = [];

    try {
      eligible =
        await this.escrowRepository.findAutoReleaseEligible(referenceTime);

      for (const escrow of eligible) {
        try {
          const released = await this.traced(
            'worker.auto_release.escrow',
            {
              'trustlink.escrow.id': escrow.id,
              'trustlink.escrow.state': escrow.state,
            },
            () => this.processEscrow(escrow),
          );
          if (released) {
            successCount++;
          }
        } catch (error) {
          failureCount++;
          failures.push({
            escrowId: escrow.id,
            error: error instanceof Error ? error.message : String(error),
          });
          this.logger.error(
            JSON.stringify({
              msg: 'auto_release.escrow_failed',
              escrowId: escrow.id,
              eventType: 'auto_release',
              error: error instanceof Error ? error.message : String(error),
            }),
            error instanceof Error ? error.stack : undefined,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          msg: 'auto_release.worker_failed',
          eventType: 'auto_release',
          error: error instanceof Error ? error.message : String(error),
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }

    await this.sendReminders(referenceTime);

    // Summary log for batch processing
    this.logger.log(
      `Batch complete: ${successCount} succeeded, ${failureCount} failed out of ${eligible.length} total`,
    );

    if (failures.length > 0) {
      this.logger.warn(
        `Failed escrows: ${failures.map((f) => `${f.escrowId} (${f.error})`).join(', ')}`,
      );
    }

    // Record completion status
    await this.workerStatus?.recordFinish(
      'auto-release',
      failureCount === 0 ? 'success' : 'error',
      successCount,
    );
  }

  /**
   * Sends the reminder notifications that ride on this worker's cycle
   * (#1389, #1390):
   *
   *  - `RELEASE_REMINDER` to the buyer of each DELIVERED escrow inside the
   *    final stretch of the auto-release window, so a buyer who never
   *    received the parcel learns they must dispute before funds release.
   *  - `SHIP_REMINDER` to the vendor of each FUNDED escrow still unshipped
   *    after `UNSHIPPED_FUNDED_REMINDER_HOURS`, so the buyer's locked money
   *    does not sit silent.
   *
   * Dedupe is handled by `NotificationsService.unnotifiedEscrowIds`, which
   * reads the Notification audit rows — each escrow is reminded at most
   * once even though this runs every 5 minutes. The whole pass is
   * best-effort: a reminder failure must never block auto-release, so it
   * is wrapped in its own try/catch and skipped entirely when the
   * notifications service or the new repository queries are unavailable
   * (e.g. older test doubles).
   */
  private async sendReminders(referenceTime: Date): Promise<void> {
    if (!this.notificationsService) {
      return;
    }

    try {
      const releaseCandidates =
        typeof this.escrowRepository.findAutoReleaseReminderEligible ===
        'function'
          ? await this.escrowRepository.findAutoReleaseReminderEligible(
              referenceTime,
            )
          : [];
      const unshippedCandidates =
        typeof this.escrowRepository.findUnshippedFundedEscrows === 'function'
          ? await this.escrowRepository.findUnshippedFundedEscrows(
              referenceTime,
            )
          : [];

      const [releaseIds, shipIds] = await Promise.all([
        this.notificationsService.unnotifiedEscrowIds(
          releaseCandidates.map((escrow) => escrow.id),
          'RELEASE_REMINDER',
        ),
        this.notificationsService.unnotifiedEscrowIds(
          unshippedCandidates.map((escrow) => escrow.id),
          'SHIP_REMINDER',
        ),
      ]);
      const releaseSet = new Set(releaseIds);
      const shipSet = new Set(shipIds);

      for (const escrow of releaseCandidates) {
        if (!releaseSet.has(escrow.id)) continue;
        await this.notificationsService
          .notifyReleaseReminder(escrow)
          .catch((err) =>
            this.logger.error(
              `notifyReleaseReminder failed for ${escrow.id}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      }

      for (const escrow of unshippedCandidates) {
        if (!shipSet.has(escrow.id)) continue;
        await this.notificationsService
          .notifyShipReminder(escrow)
          .catch((err) =>
            this.logger.error(
              `notifyShipReminder failed for ${escrow.id}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          msg: 'auto_release.reminders_failed',
          eventType: 'auto_release',
          error: error instanceof Error ? error.message : String(error),
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Attempts the auto-release contract call for a single escrow.
   *
   * Runs as a child of the cycle's root span. Each `continue` from the
   * original loop body is a `return` here, which skips this escrow and leaves
   * the caller's loop to move on to the next one.
   */
  private async processEscrow(escrow: {
    id: string;
    state: string;
    autoReleaseTxHash: string | null;
    contractEscrowId: bigint | null;
  }): Promise<boolean> {
    {
      const dispute = await this.disputeRepository.findByEscrow(escrow.id);
      if (dispute) {
        return false;
      }

      // Belt and braces against a stale snapshot: findAutoReleaseEligible
      // already excludes both of these, but two concurrent runs share one
      // snapshot, and the chain event may have finalised the escrow since.
      if (TERMINAL_STATES.has(escrow.state) || escrow.autoReleaseTxHash) {
        return false;
      }

      // `auto_release(env, escrow_id: u64)` addresses the escrow by the
      // contract's own id, not this row's UUID. Without the mapping there
      // is no call to make, and guessing would target another escrow.
      if (escrow.contractEscrowId === null) {
        this.logger.warn(
          JSON.stringify({
            msg: 'auto_release.unmapped_escrow',
            escrowId: escrow.id,
            eventType: 'auto_release',
          }),
        );
        return false;
      }

      // Atomically claim the escrow before any network call. This is the
      // guard against the race where two concurrent runs fetch the same
      // stale eligible snapshot — a stale in-memory check alone cannot
      // prevent both from submitting. Returns null if another run
      // already holds the claim.
      const claimed = await this.escrowRepository.markAutoReleaseSubmitting(
        escrow.id,
      );
      if (!claimed) {
        return false;
      }

      try {
        const txHash = await this.contractService.submitAutoRelease(
          escrow.contractEscrowId,
          this.requireAutoReleaseSource(),
        );
        // Record the submission only. The AutoReleased chain event
        // owns the terminal transition and the completion notification;
        // see EscrowRepository.recordAutoReleaseSubmission.
        await this.escrowRepository.recordAutoReleaseSubmission(
          escrow.id,
          txHash,
        );
        return true;
      } catch (error) {
        // Release the claim so the next poll cycle can retry.
        await this.escrowRepository.clearAutoReleaseSubmitting(escrow.id);
        throw error;
      }
    }
  }
}
