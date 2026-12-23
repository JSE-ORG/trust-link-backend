import { Logger } from '@nestjs/common';
import { TrackingEventRepository } from '../escrow/tracking-event.repository';
import { TrackingHistoryRetentionService } from './tracking-history-retention.service';

/**
 * #1377 — the daily job delegates to `deleteExpired`, whose per-vendor
 * retention is covered against the database in tracking-event.repository.spec.
 */
describe('TrackingHistoryRetentionService', () => {
  const deleteExpired = jest.fn<Promise<number>, [Date]>();
  const service = new TrackingHistoryRetentionService({
    deleteExpired,
  } as unknown as TrackingEventRepository);

  beforeEach(() => {
    deleteExpired.mockReset();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('deletes expired checkpoints as of the given time and returns the count', async () => {
    deleteExpired.mockResolvedValue(4);
    const now = new Date('2026-06-01T03:15:00Z');

    await expect(service.pruneExpiredCheckpoints(now)).resolves.toBe(4);
    expect(deleteExpired).toHaveBeenCalledWith(now);
  });

  it('logs and returns 0 when the delete fails, so the scheduler keeps running', async () => {
    deleteExpired.mockRejectedValue(new Error('db down'));

    await expect(service.pruneExpiredCheckpoints()).resolves.toBe(0);
    expect(Logger.prototype.error).toHaveBeenCalled();
  });
});
