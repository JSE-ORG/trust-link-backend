import { Logger } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service';

describe('NotificationsService summaries/webhooks helpers', () => {
  it('builds twilio status callback url from API_BASE_URL', () => {
    const svc = new NotificationsService({} as any, undefined as any, undefined as any, { get: (k: string) => k === 'API_BASE_URL' ? 'https://api.example.com' : undefined } as any);
    expect((svc as any).twilioStatusCallbackUrl()).toBe('https://api.example.com/webhooks/twilio/status');
  });
});
