import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../prisma/prisma.service';
import { AnalyticsRepository } from '../vendor/analytics/analytics.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { ScheduledJobRunRepository } from './scheduled-job-run.repository';
import { MILLISECONDS_PER_HOUR } from '../common/constants/time.constants';

@Injectable()
export class VendorWeeklySummaryWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(VendorWeeklySummaryWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly analyticsRepo: AnalyticsRepository,
    private readonly notifications: NotificationsService,
    private readonly runs: ScheduledJobRunRepository,
  ) {}

  onModuleInit(): void {
    if (this.config.get('NODE_ENV') === 'test') return;
    this.timer = setInterval(() => {
      void this.run();
    }, MILLISECONDS_PER_HOUR);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const vendors = await this.prisma.vendorProfile.findMany({
        where: {
          email: { not: null },
          trackingSettings: { is: { weeklySummary: true } },
        },
        select: {
          address: true,
          email: true,
          accountDetails: { select: { timezone: true } },
        },
      });

      for (const vendor of vendors) {
        if (!vendor.email) continue;
        const tz = vendor.accountDetails?.timezone || 'UTC';
        const local = this.localParts(now, tz);
        if (local.weekday !== 'Mon' || local.hour !== 8) continue;
        const periodKey = local.date; // local Monday date
        const acquired = await this.runs.tryAcquire(`vendor-weekly-summary:${vendor.address}`, periodKey);
        if (!acquired) continue;

        const { start, end } = this.lastWeekRangeForTimezone(now, tz);
        const [escrowsCreated, completed, disputed, fundedUnshipped, openDisputes, volumeByCurrency] = await Promise.all([
          this.prisma.escrow.count({ where: { vendorAddress: vendor.address, createdAt: { gte: start, lt: end } } }),
          this.prisma.escrow.count({ where: { vendorAddress: vendor.address, state: { in: ['COMPLETED', 'RELEASED'] }, updatedAt: { gte: start, lt: end } } }),
          this.prisma.escrow.count({ where: { vendorAddress: vendor.address, state: 'DISPUTED', updatedAt: { gte: start, lt: end } } }),
          this.prisma.escrow.count({ where: { vendorAddress: vendor.address, state: 'FUNDED', shippedAt: null } }),
          this.prisma.escrow.count({ where: { vendorAddress: vendor.address, state: 'DISPUTED' } }),
          this.analyticsRepo.getVolumeByCurrency(vendor.address, { gte: start, lt: end }),
        ]);
        const hasActivity =
          escrowsCreated > 0 || completed > 0 || disputed > 0 || fundedUnshipped > 0 || openDisputes > 0;
        if (!hasActivity) continue;

        await this.notifications.sendVendorWeeklySummary(vendor.email, {
          vendorAddress: vendor.address,
          periodStart: start.toISOString(),
          periodEnd: end.toISOString(),
          escrowsCreated,
          completed,
          disputed,
          volumeByCurrency: volumeByCurrency.map((v) => ({ currency: v.currency, total: v.total, count: v.count })),
          fundedUnshipped,
          openDisputes,
        });
      }
    } catch (error) {
      this.logger.error(
        `Vendor weekly summary failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  private localParts(date: Date, timeZone: string): { weekday: string; hour: number; date: string } {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return {
      weekday: get('weekday'),
      hour: Number(get('hour')),
      date: `${get('year')}-${get('month')}-${get('day')}`,
    };
  }

  private lastWeekRangeForTimezone(now: Date, timeZone: string): { start: Date; end: Date } {
    // Approximate local Monday 00:00 by computing the local date then mapping to UTC midnight boundaries in that timezone.
    // We derive using local date parts; for correctness across DST we compute via Date in UTC then adjust by timezone offset minutes.
    const p = this.localParts(now, timeZone);
    const [y, m, d] = p.date.split('-').map(Number);
    // local Monday midnight as UTC Date baseline then subtract 7 days for start of last week
    const localMidnightUtc = new Date(Date.UTC(y, m - 1, d, 0, 0, 0));
    // get weekday index for local date
    const weekday = new Date(localMidnightUtc).getUTCDay(); // 0 Sun..1 Mon
    const daysSinceMonday = (weekday + 6) % 7;
    const thisMonday = new Date(localMidnightUtc);
    thisMonday.setUTCDate(thisMonday.getUTCDate() - daysSinceMonday);
    const start = new Date(thisMonday);
    start.setUTCDate(start.getUTCDate() - 7);
    const end = thisMonday;
    // Adjust from "local wall clock interpreted as UTC" to actual UTC by timezone offset at those instants.
    return { start: this.toUtcForZone(start, timeZone), end: this.toUtcForZone(end, timeZone) };
  }

  private toUtcForZone(date: Date, timeZone: string): Date {
    // date's components represent intended local wall-clock time.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? '0');
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    // offset = (zoned interpretation) - (actual instant). We want instant whose zoned parts equal date's UTC parts.
    const want = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
    return new Date(date.getTime() - (asUtc - want));
  }
}
