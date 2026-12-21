import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  AdminWorkersService,
  WORKER_RUN_AUDIT_ACTION,
} from './admin-workers.service';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AutoReleaseWorker } from '../../workers/auto-release.worker';
import { TrackingPollWorker } from '../../workers/tracking-poll.worker';

/** Unit tests for POST /admin/workers/:name/run (#1424). */
describe('AdminWorkersService.runCycle (#1424)', () => {
  const ADMIN = 'GADMINADDRESSFORTESTS';

  function makeService(opts: {
    autoRunning?: boolean;
    trackingRunning?: boolean;
    autoRunError?: Error;
  } = {}) {
    const autoRelease = {
      isRunning: jest.fn().mockReturnValue(opts.autoRunning ?? false),
      run: opts.autoRunError
        ? jest.fn().mockRejectedValue(opts.autoRunError)
        : jest.fn().mockResolvedValue(undefined),
    };
    const trackingPoll = {
      isRunning: jest.fn().mockReturnValue(opts.trackingRunning ?? false),
      run: jest.fn().mockResolvedValue(undefined),
    };
    const audit = {
      append: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AdminWorkersService(
      autoRelease as unknown as AutoReleaseWorker,
      trackingPoll as unknown as TrackingPollWorker,
      audit as unknown as AuditLogService,
    );
    return { service, autoRelease, trackingPoll, audit };
  }

  it('starts the auto-release cycle, audits it and returns STARTED', async () => {
    const { service, autoRelease, audit } = makeService();

    const result = await service.runCycle('auto-release', ADMIN);

    expect(result).toEqual({ worker: 'auto-release', status: 'STARTED' });
    expect(autoRelease.run).toHaveBeenCalledTimes(1);
    expect(audit.append).toHaveBeenCalledWith({
      action: WORKER_RUN_AUDIT_ACTION,
      adminAddress: ADMIN,
      entityType: 'worker',
      entityId: 'auto-release',
      details: {},
    });
  });

  it('starts the tracking-poll cycle when that name is requested', async () => {
    const { service, trackingPoll, autoRelease } = makeService();

    const result = await service.runCycle('tracking-poll', ADMIN);

    expect(result.worker).toBe('tracking-poll');
    expect(trackingPoll.run).toHaveBeenCalledTimes(1);
    expect(autoRelease.run).not.toHaveBeenCalled();
  });

  it('returns 409 and starts nothing when that worker is already running', async () => {
    const { service, autoRelease, audit } = makeService({ autoRunning: true });

    await expect(service.runCycle('auto-release', ADMIN)).rejects.toThrow(
      ConflictException,
    );
    expect(autoRelease.run).not.toHaveBeenCalled();
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('checks running state per worker, so a busy tracking-poll does not block auto-release', async () => {
    const { service, autoRelease } = makeService({ trackingRunning: true });

    await expect(service.runCycle('auto-release', ADMIN)).resolves.toEqual({
      worker: 'auto-release',
      status: 'STARTED',
    });
    expect(autoRelease.run).toHaveBeenCalledTimes(1);
  });

  it('returns 404 for an unknown worker name and starts nothing', async () => {
    const { service, autoRelease, trackingPoll, audit } = makeService();

    await expect(service.runCycle('payouts', ADMIN)).rejects.toThrow(
      NotFoundException,
    );
    expect(autoRelease.run).not.toHaveBeenCalled();
    expect(trackingPoll.run).not.toHaveBeenCalled();
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('still returns STARTED when the cycle later fails, so the failure cannot reach the request', async () => {
    const { service } = makeService({
      autoRunError: new Error('carrier unreachable'),
    });

    await expect(
      service.runCycle('auto-release', ADMIN),
    ).resolves.toEqual({ worker: 'auto-release', status: 'STARTED' });
    // Let the rejected cycle settle; the service's catch handles it.
    await new Promise((resolve) => setImmediate(resolve));
  });
});
