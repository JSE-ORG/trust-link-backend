import {
  MetricsService,
  httpRequestsCounter,
  httpRequestDurationHistogram,
  workerCycleCounter,
  workerCycleDurationHistogram,
  dlqSizeGauge,
  createDlqSizeCallback,
  pollerLedgerLagHistogram,
} from './metrics.service';

describe('MetricsService', () => {
  let service: MetricsService;

  beforeEach(() => {
    service = new MetricsService();
  });

  it('records http request metrics with attributes', () => {
    const counterSpy = jest.spyOn(httpRequestsCounter, 'add');
    const histSpy = jest.spyOn(httpRequestDurationHistogram, 'record');

    service.recordHttpRequest('/escrow/123', 'GET', 200, 45);

    expect(counterSpy).toHaveBeenCalledWith(1, {
      route: '/escrow/123',
      method: 'GET',
      status: '200',
    });
    expect(histSpy).toHaveBeenCalledWith(45, {
      route: '/escrow/123',
      method: 'GET',
      status: '200',
    });
  });

  it('records worker cycle metrics with attributes', () => {
    const counterSpy = jest.spyOn(workerCycleCounter, 'add');
    const histSpy = jest.spyOn(workerCycleDurationHistogram, 'record');

    service.recordWorkerCycle('auto-release', 'success', 120);

    expect(counterSpy).toHaveBeenCalledWith(1, {
      worker: 'auto-release',
      outcome: 'success',
    });
    expect(histSpy).toHaveBeenCalledWith(120, {
      worker: 'auto-release',
      outcome: 'success',
    });
  });

  describe('dlq_size gauge (issue #1293)', () => {
    const observableResult = () => ({ observe: jest.fn() });

    it('reports the repository count for each open status', async () => {
      const countByStatus = jest.fn().mockResolvedValue({
        PENDING_REVIEW: 7,
        REPLAYING: 2,
        REPLAYED: 40,
        ABANDONED: 3,
      });
      const result = observableResult();

      await createDlqSizeCallback(countByStatus)(result);

      expect(countByStatus).toHaveBeenCalledTimes(1);
      expect(result.observe).toHaveBeenCalledTimes(2);
      expect(result.observe).toHaveBeenCalledWith(7, {
        status: 'PENDING_REVIEW',
      });
      expect(result.observe).toHaveBeenCalledWith(2, { status: 'REPLAYING' });
    });

    it('reports 0 for an open status with no rows', async () => {
      const result = observableResult();

      await createDlqSizeCallback(() => Promise.resolve({}))(result);

      expect(result.observe).toHaveBeenCalledWith(0, {
        status: 'PENDING_REVIEW',
      });
      expect(result.observe).toHaveBeenCalledWith(0, { status: 'REPLAYING' });
    });

    it('does not throw or observe when the count fails', async () => {
      const result = observableResult();
      const logger = { warn: jest.fn() };

      await expect(
        createDlqSizeCallback(
          () => Promise.reject(new Error('db down')),
          logger,
        )(result),
      ).resolves.toBeUndefined();

      expect(result.observe).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('db down'),
      );
    });

    it('registers and unregisters the callback on the gauge', () => {
      const addSpy = jest.spyOn(dlqSizeGauge, 'addCallback');
      const removeSpy = jest.spyOn(dlqSizeGauge, 'removeCallback');

      const stop = service.observeDlqSize(() => Promise.resolve({}));
      expect(addSpy).toHaveBeenCalledTimes(1);

      stop();
      expect(removeSpy).toHaveBeenCalledWith(addSpy.mock.calls[0][0]);
    });
  });

  it('records poller ledger lag', () => {
    const histSpy = jest.spyOn(pollerLedgerLagHistogram, 'record');

    service.recordPollerLag(5);
    expect(histSpy).toHaveBeenCalledWith(5);
  });
});
