import { Inject, Injectable, Optional } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.module';

export interface WorkerStatus {
  lastStart: Date | null;
  lastFinish: Date | null;
  lastOutcome: 'success' | 'error' | null;
  itemsProcessed: number;
  stale: boolean;
}

@Injectable()
export class WorkerStatusService {
  constructor(
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  /**
   * Records that a worker run started.
   */
  async recordStart(workerName: string): Promise<void> {
    if (!this.redis) return;
    const key = `worker:${workerName}:status`;
    await this.redis.hset(key, 'lastStart', new Date().toISOString());
  }

  /**
   * Records that a worker run finished.
   *
   * @param workerName Name of the worker (e.g., 'auto-release', 'tracking-poll')
   * @param outcome 'success' or 'error'
   * @param itemsProcessed Number of items processed in this cycle
   */
  async recordFinish(
    workerName: string,
    outcome: 'success' | 'error',
    itemsProcessed: number,
  ): Promise<void> {
    if (!this.redis) return;
    const key = `worker:${workerName}:status`;
    await this.redis.hset(
      key,
      'lastFinish',
      new Date().toISOString(),
      'lastOutcome',
      outcome,
      'itemsProcessed',
      itemsProcessed.toString(),
    );
  }

  /**
   * Retrieves the status for a specific worker.
   *
   * @param workerName Name of the worker
   * @param intervalMs Worker's configured interval in milliseconds
   * @returns Worker status with stale flag
   */
  async getStatus(
    workerName: string,
    intervalMs: number,
  ): Promise<WorkerStatus> {
    if (!this.redis) {
      return {
        lastStart: null,
        lastFinish: null,
        lastOutcome: null,
        itemsProcessed: 0,
        stale: false,
      };
    }

    const key = `worker:${workerName}:status`;
    const data = await this.redis.hgetall(key);

    const lastStart = data.lastStart ? new Date(data.lastStart) : null;
    const lastFinish = data.lastFinish ? new Date(data.lastFinish) : null;
    const lastOutcome = (data.lastOutcome as 'success' | 'error') || null;
    const itemsProcessed = parseInt(data.itemsProcessed || '0', 10);

    // Stale if last finish is older than three intervals
    const stale = lastFinish
      ? Date.now() - lastFinish.getTime() > intervalMs * 3
      : false;

    return {
      lastStart,
      lastFinish,
      lastOutcome,
      itemsProcessed,
      stale,
    };
  }

  /**
   * Retrieves status for all known workers.
   *
   * @param workers Map of worker names to their interval in milliseconds
   * @returns Map of worker names to their status
   */
  async getAllStatuses(
    workers: Record<string, number>,
  ): Promise<Record<string, WorkerStatus>> {
    const statuses: Record<string, WorkerStatus> = {};
    for (const [name, intervalMs] of Object.entries(workers)) {
      statuses[name] = await this.getStatus(name, intervalMs);
    }
    return statuses;
  }
}
