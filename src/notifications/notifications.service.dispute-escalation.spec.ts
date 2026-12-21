import { Logger } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from './notification.repository';
import { NotificationsService } from './notifications.service';

describe('NotificationsService.notifyStaleDisputesAdmin', () => {
  let send: jest.Mock;
  let service: NotificationsService;
  let config: { get: jest.Mock };
  const now = new Date('2026-12-21T12:00:00.000Z');
  const newer = {
    id: 'dispute-new',
    escrowId: 'escrow-new',
    reason: 'DAMAGED_ITEM',
    createdAt: new Date('2026-12-20T12:00:00.000Z'),
    amount: 200,
    currency: 'USDC',
  };
  const older = {
    id: 'dispute-old',
    escrowId: 'escrow-old',
    reason: 'ITEM_NOT_RECEIVED',
    createdAt: new Date('2026-12-18T12:00:00.000Z'),
    amount: 100,
    currency: 'XLM',
  };

  beforeEach(() => {
    send = jest.fn().mockResolvedValue(undefined);
    config = {
      get: jest.fn((key: string) => {
        if (key === 'ADMIN_NOTIFICATION_EMAIL') return 'admin@example.test';
        if (key === 'SENDGRID_FROM_EMAIL') return 'alerts@example.test';
        return undefined;
      }),
    };
    service = new NotificationsService(
      {} as NotificationRepository,
      { send } as never,
      undefined,
      config as unknown as ConfigService,
    );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends an oldest-first email containing escrow, amount, age, and reason', async () => {
    await service.notifyStaleDisputesAdmin([newer, older], now);

    expect(send).toHaveBeenCalledTimes(1);
    const message = send.mock.calls[0]?.[0] as {
      to: string;
      from: string;
      text: string;
    };
    expect(message.to).toBe('admin@example.test');
    expect(message.from).toBe('alerts@example.test');
    expect(message.text).toContain(
      'Escrow escrow-old | Amount: 100 XLM | Age: 72.00 hours | Reason: ITEM_NOT_RECEIVED',
    );
    expect(message.text).toContain(
      'Escrow escrow-new | Amount: 200 USDC | Age: 24.00 hours | Reason: DAMAGED_ITEM',
    );
    expect(message.text.indexOf('escrow-old')).toBeLessThan(
      message.text.indexOf('escrow-new'),
    );
  });

  it('does not send when the dispute list is empty', async () => {
    await service.notifyStaleDisputesAdmin([], now);

    expect(send).not.toHaveBeenCalled();
  });

  it('does not send when the admin email is not configured', async () => {
    config.get.mockReturnValue(undefined);

    await service.notifyStaleDisputesAdmin([older], now);

    expect(send).not.toHaveBeenCalled();
  });
});
