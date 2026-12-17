import { NotificationCleanupService } from './notification-cleanup.service';
import { NotificationRepository } from './notification.repository';
import { ConfigService } from '../config/config.service';

describe('NotificationCleanupService', () => {
  it('prunes finished notifications using the configured retention cutoff', async () => {
    const repository = {
      pruneFinishedOlderThan: jest.fn().mockResolvedValue({ count: 4 }),
    } as unknown as NotificationRepository;
    const config = {
      get: jest.fn().mockReturnValue(180),
    } as unknown as ConfigService;
    const service = new NotificationCleanupService(repository, config);
    const now = Date.now();
    const dateNowSpy = jest.spyOn(Date, 'now').mockReturnValue(now);

    try {
      await service.pruneFinishedNotifications();

      expect(config.get).toHaveBeenCalledWith('NOTIFICATION_RETENTION_DAYS');
      expect(repository.pruneFinishedOlderThan).toHaveBeenCalledWith(
        new Date(now - 180 * 24 * 60 * 60 * 1000),
      );
    } finally {
      dateNowSpy.mockRestore();
    }
  });
});
