/**
 * Integration tests for NotificationCleanupService (issue #1296).
 *
 * Runs the prune job against a real PostgreSQL database:
 * - SENT and FAILED rows older than NOTIFICATION_RETENTION_DAYS are deleted.
 * - Rows inside the window are kept.
 * - PENDING rows are never deleted, however old.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { NotificationStatus } from '@prisma/client';
import { NotificationCleanupService } from '../../src/notifications/notification-cleanup.service';
import { NotificationRepository } from '../../src/notifications/notification.repository';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ConfigService } from '../../src/config/config.service';
import { ensureVendors } from '../prisma-helpers';

const DAY_MS = 24 * 60 * 60 * 1000;
const VENDOR = 'GVENDORNOTIFPRUNE01';
const ESCROW_ID = '9b7f2a1e-4c3d-4e5f-8a9b-0c1d2e3f4a5b';

function makeConfig(retentionDays: number) {
  return {
    get: jest.fn((key: string) =>
      key === 'NOTIFICATION_RETENTION_DAYS' ? retentionDays : undefined,
    ),
  } as unknown as ConfigService;
}

describe('NotificationCleanupService integration (issue #1296)', () => {
  let prisma: PrismaService;

  beforeAll(() => {
    prisma = new PrismaService();
  });

  afterAll(async () => {
    await prisma.reset();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.reset();
    await ensureVendors(prisma, VENDOR);
    await prisma.escrow.create({
      data: {
        id: ESCROW_ID,
        itemName: 'Prune test item',
        itemRef: 'PRUNE-1',
        amount: 10,
        currency: 'USDC',
        buyerAddress: 'GBUYERNOTIFPRUNE01',
        vendorAddress: VENDOR,
      },
    });
  });

  async function cleanupWith(retentionDays: number) {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationCleanupService,
        NotificationRepository,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: makeConfig(retentionDays) },
      ],
    }).compile();
    return moduleFixture.get(NotificationCleanupService);
  }

  function createNotification(
    type: string,
    status: NotificationStatus,
    createdAt: Date,
  ) {
    return prisma.notification.create({
      data: {
        escrowId: ESCROW_ID,
        type,
        channel: 'EMAIL',
        recipientAddress: 'buyer@example.com',
        message: 'Your escrow was funded',
        status,
        createdAt,
      },
    });
  }

  async function remainingTypes() {
    const rows = await prisma.notification.findMany({
      select: { type: true },
      orderBy: { type: 'asc' },
    });
    return rows.map((r) => r.type);
  }

  it('deletes SENT and FAILED rows past the cutoff and keeps newer ones', async () => {
    const now = Date.now();
    await createNotification('sent-old', 'SENT', new Date(now - 181 * DAY_MS));
    await createNotification(
      'failed-old',
      'FAILED',
      new Date(now - 181 * DAY_MS),
    );
    await createNotification('sent-new', 'SENT', new Date(now - 179 * DAY_MS));
    await createNotification('failed-new', 'FAILED', new Date(now - DAY_MS));

    await (await cleanupWith(180)).pruneFinishedNotifications();

    expect(await remainingTypes()).toEqual(['failed-new', 'sent-new']);
  });

  it('never deletes PENDING rows, however old', async () => {
    const now = Date.now();
    await createNotification(
      'pending-ancient',
      'PENDING',
      new Date(now - 1000 * DAY_MS),
    );
    await createNotification(
      'pending-recent',
      'PENDING',
      new Date(now - DAY_MS),
    );
    await createNotification('sent-old', 'SENT', new Date(now - 1000 * DAY_MS));

    await (await cleanupWith(180)).pruneFinishedNotifications();

    expect(await remainingTypes()).toEqual([
      'pending-ancient',
      'pending-recent',
    ]);
  });

  it('honours a custom NOTIFICATION_RETENTION_DAYS value', async () => {
    const now = Date.now();
    await createNotification('sent-8d', 'SENT', new Date(now - 8 * DAY_MS));
    await createNotification('sent-6d', 'SENT', new Date(now - 6 * DAY_MS));

    await (await cleanupWith(7)).pruneFinishedNotifications();

    expect(await remainingTypes()).toEqual(['sent-6d']);
  });
});
