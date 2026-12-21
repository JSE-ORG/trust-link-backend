import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { TracingService } from '../tracing/tracing.service';
import { MetricsService } from '../tracing/metrics.service';
import { EscrowRepository } from '../escrow/escrow.repository';
import { LogisticsProviderRegistry } from '../logistics/logistics-provider.registry';
import { ContractService } from '../stellar/contract.service';
import { ConfigService } from '../config/config.service';
import { TEN_MINUTES_MS } from '../common/constants/time.constants';
import { NotificationsService } from '../notifications/notifications.service';
import { TrackingEventRepository } from '../escrow/tracking-event.repository';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { DEFAULT_DELAY_THRESHOLD_HOURS } from '../vendor/vendor.constants';
import { WorkerStatusService } from './worker-status.service';
import type {
  TrackingDetails,
  TrackingEvent,
} from '../logistics/logistics.service';
import type { EscrowState } from '../prisma/prisma.service';

/** Max escrows the tracking poll evaluates in a single cycle. */
const TRACKING_POLL_BATCH_SIZE = 50;
/** Max concurrent carrier calls within a single tracking poll cycle. */
const TRACKING_POLL_CONCURRENCY = 5;

const HOUR_MS = 60 * 60 * 1000;

/** The escrow fields the per-shipment processing reads. */
interface ShipmentRow {
  id: string;
  trackingId: string | null;
  carrier: string | null;
  contractEscrowId: bigint | null;
  vendorAddress: string;
  lastNotifiedTrackingStatus?: string | null;
  stallNotifiedCheckpointAt?: Date | null;
}

/** Result of `POST /admin/escrows/:id/tracking/refresh` (#1379). */
export interface TrackingRefreshResult {
  escrowId: string;
  /** Status the carrier reported, e.g. IN_TRANSIT or DELIVERED. */
  carrierStatus: string;
  carrier: string | null;
  estimatedDelivery: Date | null;
  events: TrackingEvent[];
  previousState: EscrowState;
  /** Escrow state after processing; DELIVERED once delivery was recorded. */
  state: EscrowState;
  refreshedAt: Date;
}

@Injectable()
export class TrackingPollWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(TrackingPollWorker.name);
  private timer: NodeJS.Timeout | null = null;

  /**
   * #840 — True while a run is in progress.
   *
   * This is the worker most likely to overrun its interval: the loop calls the
   * logistics API once per shipped escrow, one after another, with a 10s
   * timeout each. A provider that is slow or timing out pushes a run well past
   * the 10-minute tick, and `setInterval` starts another one on schedule
   * regardless. Overlapping runs then both walk the same shipped escrows, both
   * claim and both submit `record_delivery`, and a slow provider means more
   * than one run in flight at a time.
   *
   * `claimDelivery` keeps a single delivery from being recorded twice; this
   * flag stops the duplicated polling cycle itself. `SorobanPollerService.poll()`
   * guards the same way.
   */
  private running = false;

  constructor(
    private readonly escrowRepository: EscrowRepository,
    private readonly logisticsRegistry: LogisticsProviderRegistry,
    private readonly contractService: ContractService,
    private readonly configService: ConfigService,
    private readonly tracing: TracingService,
    @Optional()
    private readonly notificationsService?: NotificationsService,
    @Optional()
    private readonly metrics?: MetricsService,
    // #1377 — stores every carrier checkpoint the poll sees.
    @Optional()
    private readonly trackingEvents?: TrackingEventRepository,
    // #1378 — per-vendor delayThresholdHours / notifyOnDelay.
    @Optional()
    private readonly vendorProfiles?: VendorProfileRepository,
    @Optional()
    private readonly workerStatus?: WorkerStatusService,
  ) {}

  /**
   * Runs `fn` inside a worker span.
   *
   * One span covers a whole worker run, and a child span covers each escrow
   * handled within it, so a run and its per-escrow work group together in a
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
   * Returns the contract admin address, or throws.
   *
   * `record_delivery` calls `caller.require_auth()` and then rejects the call
   * with NotAuthorized unless `caller` equals the contract admin, so this is
   * the only address the call can be made with. Resolved on use rather than in
   * the constructor, matching AutoReleaseWorker: throwing at construction
   * would take down application boot instead of just this path.
   */
  private requireAdminAddress(): string {
    const address = this.configService.get<string>('ADMIN_ADDRESS');
    if (!address) {
      throw new Error(
        'ADMIN_ADDRESS is not configured; refusing to record delivery on-chain.',
      );
    }
    return address;
  }

  /**
   * Starts the periodic shipment tracking poll interval on module initialization.
   */
  onModuleInit(): void {
    if (this.configService.get('NODE_ENV') === 'test') {
      return;
    }

    this.timer = setInterval(() => {
      void this.run();
    }, TEN_MINUTES_MS);
  }

  /**
   * Cleans up the polling interval timer during application shutdown.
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
   * Executes a polling cycle to sync shipment delivery status from carriers and update escrows.
   */
  async run(): Promise<void> {
    // #840 — Skip a tick that arrives while the previous run is still going,
    // rather than starting a second overlapping cycle.
    if (this.running) {
      this.logger.warn(
        'TrackingPollWorker: previous run is still in progress — skipping this tick',
      );
      return;
    }
    this.running = true;
    await this.workerStatus?.recordStart('tracking-poll');
    const startTime = Date.now();
    let outcome: 'success' | 'error' = 'success';

    try {
      await this.runCycle();
    } catch (err) {
      outcome = 'error';
      throw err;
    } finally {
      const durationMs = Date.now() - startTime;
      this.metrics?.recordWorkerCycle('tracking-poll', outcome, durationMs);
      // Cleared even when the cycle throws, or the worker would refuse every
      // subsequent tick and silently stop recording deliveries.
      this.running = false;
    }
  }

  private async runCycle(): Promise<void> {
    let processedCount = 0;
    let hasError = false;
    try {
      // #960 — The repository excludes unmapped escrows (no contractEscrowId)
      // in-query and caps the result set, so no carrier call is wasted and the
      // cycle is bounded per tick.
      const shipments = await this.escrowRepository.findShippedWithTracking(
        TRACKING_POLL_BATCH_SIZE,
      );

      processedCount = shipments.length;

      await this.runWithConcurrency(
        shipments,
        TRACKING_POLL_CONCURRENCY,
        (escrow) =>
          this.traced(
            'worker.tracking_poll.escrow',
            {
              'trustlink.escrow.id': escrow.id,
              'trustlink.escrow.vendor_address': escrow.vendorAddress,
            },
            async () => {
              await this.processShipment(escrow);
            },
          ),
      );
    } catch (error) {
      hasError = true;
      this.logger.error(
        JSON.stringify({
          msg: 'tracking_poll.worker_failed',
          eventType: 'tracking_poll',
          error: error instanceof Error ? error.message : String(error),
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }

    await this.workerStatus?.recordFinish(
      'tracking-poll',
      hasError ? 'error' : 'success',
      processedCount,
    );
  }

  /**
   * Runs `worker` over `items` with at most `concurrency` in flight at once.
   * A failure on one item is logged as `tracking_poll.escrow_failed` and the
   * remaining items continue — one bad carrier call never aborts the batch
   * (issue #1057).
   */
  private async runWithConcurrency<T extends { id: string }>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
  ): Promise<void> {
    let index = 0;
    const next = async (): Promise<void> => {
      if (index >= items.length) {
        return;
      }
      const item = items[index++];
      try {
        await worker(item);
      } catch (error) {
        this.logger.error(
          JSON.stringify({
            msg: 'tracking_poll.escrow_failed',
            escrowId: item.id,
            error: error instanceof Error ? error.message : String(error),
          }),
          error instanceof Error ? error.stack : undefined,
        );
      }
      return next();
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, items.length) }).map(() =>
        next(),
      ),
    );
  }

  /**
   * Refreshes one escrow's tracking status and records delivery on-chain.
   *
   * Runs as a child of the poll run's root span. Every `continue` in the
   * original loop body becomes a `return` here, which has the same effect:
   * the escrow is skipped and the next one is handled.
   */
  private async processShipment(
    escrow: ShipmentRow,
  ): Promise<TrackingDetails | null> {
    try {
      // The repository query already excludes these rows (#960); the guards
      // keep a stale or hand-built row from reaching the carrier or the chain.
      if (!escrow.trackingId) {
        return null;
      }
      // `record_delivery` addresses the escrow by the contract's own id, so an
      // unmapped row has no call to make.
      if (escrow.contractEscrowId === null) {
        this.logger.warn(
          JSON.stringify({
            msg: 'tracking_poll.unmapped_escrow',
            escrowId: escrow.id,
            eventType: 'tracking_poll',
          }),
        );
        return null;
      }

      const status = await this.logisticsRegistry.getStatus(
        escrow.carrier,
        escrow.trackingId,
      );
      await this.storeCheckpoints(escrow.id, status.events);
      if (status.status === 'DELAYED' || status.status === 'EXCEPTION') {
        if (
          this.notificationsService &&
          escrow.lastNotifiedTrackingStatus !== status.status
        ) {
          try {
            const updated = await this.escrowRepository.findById(escrow.id);
            if (updated) {
              if (status.status === 'DELAYED') {
                await this.notificationsService.notifyShipmentDelay(updated);
              } else {
                await this.notificationsService.notifyShipmentException(
                  updated,
                );
              }
              await this.escrowRepository.updateLastNotifiedTrackingStatus?.(
                escrow.id,
                status.status,
              );
            }
          } catch (error) {
            this.logger.error(
              JSON.stringify({
                msg:
                  status.status === 'DELAYED'
                    ? 'tracking_poll.delay_notification_failed'
                    : 'tracking_poll.exception_notification_failed',
                escrowId: escrow.id,
                error: error instanceof Error ? error.message : String(error),
              }),
              error instanceof Error ? error.stack : undefined,
            );
          }
        }
        return status;
      }
      if (escrow.lastNotifiedTrackingStatus) {
        await this.escrowRepository.updateLastNotifiedTrackingStatus?.(
          escrow.id,
          null,
        );
      }
      if (status.status !== 'DELIVERED') {
        await this.checkForStall(escrow, status.events);
        return status;
      }

      // #960 — The repository excludes unmapped escrows (no contractEscrowId)
      // in-query, so every escrow reaching here has a mapping and a contract
      // call can be made. The claim-and-release pattern follows
      // AutoReleaseWorker (#507): if the contract call fails, the claim is
      // cleared so the next poll cycle retries.
      const claimed = await this.escrowRepository.claimDelivery(escrow.id);
      if (!claimed) {
        return status;
      }

      try {
        // The contract requires `caller` to be the admin and calls
        // require_auth() on it, so anything else is rejected outright.
        await this.contractService.recordDelivery(
          escrow.contractEscrowId,
          this.requireAdminAddress(),
        );
        const updated = await this.escrowRepository.markDelivered(
          escrow.id,
          new Date(),
        );
        if (this.notificationsService) {
          try {
            await this.notificationsService.notifyDelivered(updated);
          } catch (error) {
            this.logger.error(
              JSON.stringify({
                msg: 'tracking_poll.notification_failed',
                escrowId: escrow.id,
                error: error instanceof Error ? error.message : String(error),
              }),
              error instanceof Error ? error.stack : undefined,
            );
          }
        }
      } catch (error) {
        // Release the claim so the next poll cycle can retry.
        await this.escrowRepository.clearDeliveryClaim(escrow.id);
        throw error;
      }
      return status;
    } finally {
      await this.escrowRepository.markTrackingChecked(escrow.id);
    }
  }

  /**
   * #1379 — Runs the poll's per-escrow processing for one escrow now and
   * returns what the carrier reported.
   *
   * Uses the same `processShipment` as the cycle, so checkpoints are stored,
   * delay/stall alerts fire and a DELIVERED status is recorded on-chain. The
   * existing delivery claim keeps a refresh that overlaps the poll from
   * recording the delivery twice.
   *
   * @throws NotFoundException if the escrow does not exist.
   * @throws ConflictException if it is not SHIPPED, has no tracking id, or is
   *   not yet mapped to its on-chain escrow (delivery could not be recorded).
   * @throws BadGatewayException if the carrier lookup or delivery recording
   *   fails.
   */
  async refreshEscrow(escrowId: string): Promise<TrackingRefreshResult> {
    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      throw new NotFoundException('Escrow not found');
    }
    if (escrow.state !== 'SHIPPED') {
      throw new ConflictException(
        `Tracking can only be refreshed for a SHIPPED escrow; this escrow is ${escrow.state}.`,
      );
    }
    if (!escrow.trackingId) {
      throw new ConflictException('Escrow has no tracking id.');
    }
    if (escrow.contractEscrowId === null) {
      throw new ConflictException(
        'Escrow is not yet linked to its on-chain escrow, so a delivery could not be recorded.',
      );
    }

    let status: TrackingDetails | null;
    try {
      status = await this.traced(
        'worker.tracking_poll.refresh',
        {
          'trustlink.escrow.id': escrow.id,
          'trustlink.escrow.vendor_address': escrow.vendorAddress,
        },
        () => this.processShipment(escrow),
      );
    } catch (error) {
      throw new BadGatewayException(
        `Tracking refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!status) {
      // Unreachable after the guards above; kept so the type is exact.
      throw new ConflictException('Escrow has no tracking id.');
    }

    const updated = await this.escrowRepository.findById(escrow.id);
    return {
      escrowId: escrow.id,
      carrierStatus: status.status,
      carrier: status.carrier ?? escrow.carrier ?? null,
      estimatedDelivery: status.estimatedDelivery ?? null,
      events: status.events,
      previousState: escrow.state,
      state: updated?.state ?? escrow.state,
      refreshedAt: new Date(),
    };
  }

  /**
   * #1377 — Stores the carrier's checkpoints. Repeat polls insert nothing
   * (unique per escrow, status and timestamp). A storage failure is logged
   * and never blocks delivery recording.
   */
  private async storeCheckpoints(
    escrowId: string,
    events: TrackingEvent[] | undefined,
  ): Promise<void> {
    if (!this.trackingEvents || !events?.length) {
      return;
    }
    try {
      await this.trackingEvents.recordCheckpoints(
        escrowId,
        events.map((event) => ({
          status: event.status,
          location: event.location ?? null,
          description: event.description,
          occurredAt: event.timestamp,
        })),
      );
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          msg: 'tracking_poll.checkpoint_store_failed',
          escrowId,
          error: error instanceof Error ? error.message : String(error),
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * #1378 — Sends the vendor one STALLED alert when the newest carrier
   * checkpoint is older than their `delayThresholdHours`.
   *
   * The newest checkpoint is the later of the stored history and the events
   * the carrier just returned. The alert is claimed for that checkpoint's
   * timestamp before sending, so it is not repeated until a newer checkpoint
   * arrives. Vendors with `notifyOnDelay: false` are skipped. Failures are
   * logged and never block the rest of the poll.
   */
  private async checkForStall(
    escrow: ShipmentRow,
    events: TrackingEvent[] | undefined,
  ): Promise<void> {
    if (!this.notificationsService) {
      return;
    }
    try {
      const latest = await this.latestCheckpointAt(escrow.id, events);
      if (!latest) {
        return;
      }
      const settings = (await this.vendorProfiles?.findTrackingAlertSettings(
        escrow.vendorAddress,
      )) ?? {
        delayThresholdHours: DEFAULT_DELAY_THRESHOLD_HOURS,
        notifyOnDelay: true,
      };
      if (
        Date.now() - latest.getTime() <=
        settings.delayThresholdHours * HOUR_MS
      ) {
        return;
      }
      if (
        escrow.stallNotifiedCheckpointAt &&
        new Date(escrow.stallNotifiedCheckpointAt).getTime() ===
          latest.getTime()
      ) {
        return;
      }
      if (!settings.notifyOnDelay) {
        return;
      }
      const claimed = await this.escrowRepository.claimStallNotification(
        escrow.id,
        latest,
      );
      if (!claimed) {
        return;
      }
      const record = await this.escrowRepository.findById(escrow.id);
      if (record) {
        await this.notificationsService.notifyShipmentStalled(record);
      }
    } catch (error) {
      this.logger.error(
        JSON.stringify({
          msg: 'tracking_poll.stall_notification_failed',
          escrowId: escrow.id,
          error: error instanceof Error ? error.message : String(error),
        }),
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /** Newest checkpoint timestamp from storage or the carrier's response. */
  private async latestCheckpointAt(
    escrowId: string,
    events: TrackingEvent[] | undefined,
  ): Promise<Date | null> {
    let latest: number | null = null;
    for (const event of events ?? []) {
      const time = new Date(event.timestamp).getTime();
      if (!Number.isNaN(time) && (latest === null || time > latest)) {
        latest = time;
      }
    }
    const stored = await this.trackingEvents?.findLatestOccurredAt(escrowId);
    if (stored && (latest === null || stored.getTime() > latest)) {
      latest = stored.getTime();
    }
    return latest === null ? null : new Date(latest);
  }
}
