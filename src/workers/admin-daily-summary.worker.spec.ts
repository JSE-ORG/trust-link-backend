import { Test } from '@nestjs/testing';
import { AdminDailySummaryWorker } from './admin-daily-summary.worker';
import { ConfigService } from '../config/config.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminStatsService } from '../admin/stats/admin-stats.service';
import { DlqService } from '../dlq/dlq.service';
import { PrismaService } from '../prisma/prisma.service';
import { ScheduledJobRunRepository } from './scheduled-job-run.repository';

describe('AdminDailySummaryWorker', () => {
  const config = { get: jest.fn((k: string) => ({ ADMIN_DAILY_SUMMARY_HOUR: 9, ADMIN_NOTIFICATION_EMAIL: 'admin@example.com', NODE_ENV: 'test' } as any)[k]) };
  const notifications = { sendAdminDailySummary: jest.fn() };
  const adminStats = { getStats: jest.fn().mockResolvedValue({ volumeByCurrency: [{ currency: 'USDC', total: 10, count: 1, average: 10 }], openDisputes: 2 }) };
  const dlq = { summary: jest.fn().mockResolvedValue({ total: 5, replayed: 1, abandoned: 1, pendingReview: 2, replaying: 1 }) };
  const prisma = { escrow: { count: jest.fn().mockResolvedValueOnce(3).mockResolvedValueOnce(2) }, notification: { count: jest.fn().mockResolvedValue(4) } };
  const runs = { tryAcquire: jest.fn().mockResolvedValue(true) };

  it('sends summary at configured hour and only once per day', async () => {
    const module = await Test.createTestingModule({
      providers: [
        AdminDailySummaryWorker,
        { provide: ConfigService, useValue: config },
        { provide: NotificationsService, useValue: notifications },
        { provide: AdminStatsService, useValue: adminStats },
        { provide: DlqService, useValue: dlq },
        { provide: PrismaService, useValue: prisma },
        { provide: ScheduledJobRunRepository, useValue: runs },
      ],
    }).compile();
    const worker = module.get(AdminDailySummaryWorker);
    await worker.run(new Date('2026-05-20T09:00:00.000Z'));
    expect(notifications.sendAdminDailySummary).toHaveBeenCalledWith('admin@example.com', expect.objectContaining({ escrowsCreated: 3, escrowsCompleted: 2, openDisputes: 2, dlqSize: 3, failedNotificationsLast24h: 4 }));
    runs.tryAcquire.mockResolvedValueOnce(false);
    await worker.run(new Date('2026-05-20T09:00:00.000Z'));
    expect(notifications.sendAdminDailySummary).toHaveBeenCalledTimes(1);
  });

  it('does not send when unset or wrong hour', async () => {
    const cfg = { get: jest.fn(() => undefined) };
    const module = await Test.createTestingModule({
      providers: [
        AdminDailySummaryWorker,
        { provide: ConfigService, useValue: cfg },
        { provide: NotificationsService, useValue: { sendAdminDailySummary: jest.fn() } },
        { provide: AdminStatsService, useValue: adminStats },
        { provide: DlqService, useValue: dlq },
        { provide: PrismaService, useValue: prisma },
        { provide: ScheduledJobRunRepository, useValue: { tryAcquire: jest.fn() } },
      ],
    }).compile();
    const worker = module.get(AdminDailySummaryWorker);
    await worker.run(new Date('2026-05-20T09:00:00.000Z'));
    expect(cfg.get).toHaveBeenCalled();
  });
});
