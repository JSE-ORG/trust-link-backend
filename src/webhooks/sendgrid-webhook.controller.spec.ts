import { Test } from '@nestjs/testing';
import { SendGridWebhookController } from './sendgrid-webhook.controller';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from '../notifications/notification.repository';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

describe('SendGridWebhookController', () => {
  it('updates delivered notification and ignores unknown id', async () => {
    const notifications = { findLatestByProviderMessageId: jest.fn().mockResolvedValueOnce({ id: 'n1', channel: 'EMAIL', recipientAddress: 'v@example.com' }).mockResolvedValueOnce(null), markDelivered: jest.fn(), markBounced: jest.fn() };
    const vendorProfiles = { markEmailBouncing: jest.fn() };
    const prisma = { vendorProfile: { findMany: jest.fn().mockResolvedValue([]) } };
    const module = await Test.createTestingModule({
      controllers: [SendGridWebhookController],
      providers: [
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue(undefined), isProduction: () => false } },
        { provide: NotificationRepository, useValue: notifications },
        { provide: VendorProfileRepository, useValue: vendorProfiles },
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationsService, useValue: {} },
      ],
    }).compile();
    const ctrl = module.get(SendGridWebhookController);
    const req: any = { rawBody: Buffer.from('[]') };
    await ctrl.handle(req, 'sig', String(Math.floor(Date.now()/1000)), [{ event: 'delivered', sg_message_id: 'm1' }, { event: 'delivered', sg_message_id: 'unknown' }]);
    expect(notifications.markDelivered).toHaveBeenCalledWith('n1', expect.any(Date));
  });

  it('marks bounce and vendor email bouncing', async () => {
    const notifications = { findLatestByProviderMessageId: jest.fn().mockResolvedValue({ id: 'n1', channel: 'EMAIL', recipientAddress: 'Vendor@Example.com' }), markDelivered: jest.fn(), markBounced: jest.fn() };
    const vendorProfiles = { markEmailBouncing: jest.fn() };
    const prisma = { vendorProfile: { findMany: jest.fn().mockResolvedValue([{ address: 'GADDR' }]) } };
    const module = await Test.createTestingModule({
      controllers: [SendGridWebhookController],
      providers: [
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue(undefined), isProduction: () => false } },
        { provide: NotificationRepository, useValue: notifications },
        { provide: VendorProfileRepository, useValue: vendorProfiles },
        { provide: PrismaService, useValue: prisma },
        { provide: NotificationsService, useValue: {} },
      ],
    }).compile();
    const ctrl = module.get(SendGridWebhookController);
    const req: any = { rawBody: Buffer.from('[]') };
    await ctrl.handle(req, 'sig', String(Math.floor(Date.now()/1000)), [{ event: 'bounce', sg_message_id: 'm1.x' }]);
    expect(notifications.markBounced).toHaveBeenCalled();
    expect(vendorProfiles.markEmailBouncing).toHaveBeenCalledWith('GADDR', expect.any(Date));
  });
});
