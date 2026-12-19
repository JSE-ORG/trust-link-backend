import { Test } from '@nestjs/testing';
import { TwilioWebhookController } from './twilio-webhook.controller';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from '../notifications/notification.repository';
import { NotificationsService } from '../notifications/notifications.service';

jest.mock('twilio', () => ({ validateRequest: jest.fn(() => true) }));

describe('TwilioWebhookController', () => {
  it('marks delivered and ignores unknown sid', async () => {
    const notifications = { findLatestByProviderMessageId: jest.fn().mockResolvedValueOnce({ id: 'n1', channel: 'SMS' }).mockResolvedValueOnce(null), markDelivered: jest.fn(), markBounced: jest.fn() };
    const notificationService = { sendEmailFallbackForFailedSms: jest.fn() };
    const module = await Test.createTestingModule({
      controllers: [TwilioWebhookController],
      providers: [
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('token'), isProduction: () => false } },
        { provide: NotificationRepository, useValue: notifications },
        { provide: NotificationsService, useValue: notificationService },
      ],
    }).compile();
    const ctrl = module.get(TwilioWebhookController);
    const req: any = { headers: {}, protocol: 'https', get: () => 'api.example.com', originalUrl: '/webhooks/twilio/status' };
    await ctrl.handle(req, 'sig', { MessageSid: 'SM1', MessageStatus: 'delivered' } as any);
    await ctrl.handle(req, 'sig', { MessageSid: 'SM2', MessageStatus: 'delivered' } as any);
    expect(notifications.markDelivered).toHaveBeenCalledWith('n1');
  });

  it('marks failed and triggers email fallback', async () => {
    const notifications = { findLatestByProviderMessageId: jest.fn().mockResolvedValue({ id: 'n1', channel: 'SMS', escrowId: 'e1' }), markDelivered: jest.fn(), markBounced: jest.fn() };
    const notificationService = { sendEmailFallbackForFailedSms: jest.fn() };
    const module = await Test.createTestingModule({
      controllers: [TwilioWebhookController],
      providers: [
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('token'), isProduction: () => false } },
        { provide: NotificationRepository, useValue: notifications },
        { provide: NotificationsService, useValue: notificationService },
      ],
    }).compile();
    const ctrl = module.get(TwilioWebhookController);
    const req: any = { headers: {}, protocol: 'https', get: () => 'api.example.com', originalUrl: '/webhooks/twilio/status' };
    await ctrl.handle(req, 'sig', { MessageSid: 'SM1', MessageStatus: 'failed' } as any);
    expect(notifications.markBounced).toHaveBeenCalledWith('n1');
    expect(notificationService.sendEmailFallbackForFailedSms).toHaveBeenCalled();
  });
});
