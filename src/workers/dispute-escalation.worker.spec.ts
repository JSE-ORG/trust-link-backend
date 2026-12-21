import { Logger } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { DisputeRepository } from '../dispute/dispute.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { DisputeEscalationWorker } from './dispute-escalation.worker';

describe('DisputeEscalationWorker', () => {
  const now = new Date('2026-12-21T12:00:00.000Z');
  const staleDisputes = [
    {
      id: 'dispute-1',
      escrowId: 'escrow-1',
      reason: 'ITEM_NOT_RECEIVED',
      createdAt: new Date('2026-12-17T12:00:00.000Z'),
      amount: 100,
      currency: 'USDC',
    },
  ];
  let findStaleOpen: jest.Mock;
  let notifyStaleDisputesAdmin: jest.Mock;
  let getConfig: jest.Mock;
  let worker: DisputeEscalationWorker;

  beforeEach(() => {
    findStaleOpen = jest.fn().mockResolvedValue(staleDisputes);
    notifyStaleDisputesAdmin = jest.fn().mockResolvedValue(undefined);
    getConfig = jest.fn((key: string) => {
      if (key === 'ADMIN_NOTIFICATION_EMAIL') return 'admin@example.test';
      if (key === 'DISPUTE_ESCALATION_HOURS') return 72;
      return undefined;
    });
    worker = new DisputeEscalationWorker(
      { findStaleOpen } as unknown as DisputeRepository,
      { notifyStaleDisputesAdmin } as unknown as NotificationsService,
      { get: getConfig } as unknown as ConfigService,
    );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('queries open disputes past the configured threshold and sends one summary', async () => {
    await expect(worker.run(now)).resolves.toBe(1);

    expect(findStaleOpen).toHaveBeenCalledWith(
      new Date('2026-12-18T12:00:00.000Z'),
    );
    expect(notifyStaleDisputesAdmin).toHaveBeenCalledWith(staleDisputes, now);
  });

  it('does not send a summary when there are no stale disputes', async () => {
    findStaleOpen.mockResolvedValue([]);

    await expect(worker.run(now)).resolves.toBe(0);
    expect(notifyStaleDisputesAdmin).not.toHaveBeenCalled();
  });

  it('skips the database query and email when the admin address is missing', async () => {
    getConfig.mockReturnValue(undefined);

    await expect(worker.run(now)).resolves.toBe(0);
    expect(findStaleOpen).not.toHaveBeenCalled();
    expect(notifyStaleDisputesAdmin).not.toHaveBeenCalled();
  });
});
