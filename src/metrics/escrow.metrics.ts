import { Counter, Histogram, Registry } from 'prom-client';

export class EscrowMetrics {
  readonly created: Counter<'currency' | 'region'>;
  readonly funded: Counter<'currency' | 'region'>;
  readonly released: Counter<'currency' | 'region'>;
  readonly disputed: Counter<'currency' | 'region'>;
  readonly timeToRelease: Histogram<'currency'>;

  constructor(registry: Registry) {
    this.created = new Counter({
      name: 'escrow_created_total',
      help: 'Number of escrow contracts created.',
      labelNames: ['currency', 'region'],
      registers: [registry],
    });
    this.funded = new Counter({
      name: 'escrow_funded_total',
      help: 'Number of escrow contracts funded.',
      labelNames: ['currency', 'region'],
      registers: [registry],
    });
    this.released = new Counter({
      name: 'escrow_released_total',
      help: 'Number of escrow contracts released to the seller.',
      labelNames: ['currency', 'region'],
      registers: [registry],
    });
    this.disputed = new Counter({
      name: 'escrow_disputed_total',
      help: 'Number of escrow contracts that entered dispute.',
      labelNames: ['currency', 'region'],
      registers: [registry],
    });
    this.timeToRelease = new Histogram({
      name: 'escrow_time_to_release_seconds',
      help: 'Elapsed time between funding and release.',
      labelNames: ['currency'],
      buckets: [60, 300, 1800, 3600, 14400, 86400, 259200, 604800],
      registers: [registry],
    });
  }
}
