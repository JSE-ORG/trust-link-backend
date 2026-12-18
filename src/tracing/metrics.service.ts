import { Injectable, Logger } from '@nestjs/common';
import { metrics, ObservableCallback } from '@opentelemetry/api';

const meter = metrics.getMeter('trustlink-backend', '1.0.0');

export const httpRequestsCounter = meter.createCounter('http_requests_total', {
  description: 'Total number of HTTP requests processed',
});

export const httpRequestDurationHistogram = meter.createHistogram(
  'http_request_duration_ms',
  {
    description: 'Duration of HTTP requests in milliseconds',
    unit: 'ms',
  },
);

export const workerCycleDurationHistogram = meter.createHistogram(
  'worker_cycle_duration_ms',
  {
    description: 'Duration of background worker cycles in milliseconds',
    unit: 'ms',
  },
);

export const workerCycleCounter = meter.createCounter('worker_cycle_total', {
  description: 'Total number of completed background worker cycles',
});

/**
 * Open dead-letter records, read from the database at each collection
 * (issue #1293), so the value survives restarts and cannot go negative.
 */
export const dlqSizeGauge = meter.createObservableGauge('dlq_size', {
  description: 'Current number of open dead-letter records, by status',
});

/** DLQ statuses that still need an operator; resolved rows are not counted. */
export const OPEN_DLQ_STATUSES = ['PENDING_REVIEW', 'REPLAYING'] as const;

/** Returns the number of DLQ records per status. */
export type DlqCountSource = () => Promise<Partial<Record<string, number>>>;

const metricsLogger = new Logger('MetricsService');

/**
 * Builds the `dlq_size` callback: one observation per open status. A failing
 * count is logged and skipped (no observation) instead of throwing into the
 * metrics pipeline.
 */
export function createDlqSizeCallback(
  countByStatus: DlqCountSource,
  logger: Pick<Logger, 'warn'> = metricsLogger,
): ObservableCallback {
  return async (result) => {
    let counts: Partial<Record<string, number>>;
    try {
      counts = await countByStatus();
    } catch (error) {
      logger.warn(
        `dlq_size not reported: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    for (const status of OPEN_DLQ_STATUSES) {
      result.observe(counts[status] ?? 0, { status });
    }
  };
}

export const pollerLedgerLagHistogram = meter.createHistogram(
  'poller_ledger_lag',
  {
    description: 'Lag in ledgers between chain head and processed events',
    unit: 'ledgers',
  },
);

@Injectable()
export class MetricsService {
  /**
   * Records count and duration metrics for an HTTP request.
   *
   * @param route Route pattern.
   * @param method HTTP method.
   * @param status HTTP response status code.
   * @param durationMs Request processing duration in milliseconds.
   */
  recordHttpRequest(
    route: string,
    method: string,
    status: number,
    durationMs: number,
  ): void {
    const attributes = { route, method, status: String(status) };
    httpRequestsCounter.add(1, attributes);
    httpRequestDurationHistogram.record(durationMs, attributes);
  }

  /**
   * Records execution count and duration metrics for a background worker cycle.
   *
   * @param worker Worker name.
   * @param outcome Execution outcome ('success' or 'error').
   * @param durationMs Cycle duration in milliseconds.
   */
  recordWorkerCycle(
    worker: string,
    outcome: 'success' | 'error',
    durationMs: number,
  ): void {
    const attributes = { worker, outcome };
    workerCycleCounter.add(1, attributes);
    workerCycleDurationHistogram.record(durationMs, attributes);
  }

  /**
   * Reports `dlq_size` from `countByStatus` at every metric collection.
   *
   * @returns A function that unregisters the callback.
   */
  observeDlqSize(countByStatus: DlqCountSource): () => void {
    const callback = createDlqSizeCallback(countByStatus);
    dlqSizeGauge.addCallback(callback);
    return () => dlqSizeGauge.removeCallback(callback);
  }

  /**
   * Records lag between latest ledger and processed ledger for the poller.
   *
   * @param lag Ledger lag count.
   */
  recordPollerLag(lag: number): void {
    pollerLedgerLagHistogram.record(lag);
  }
}
