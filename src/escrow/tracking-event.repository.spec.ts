import { PrismaService } from '../prisma/prisma.service';
import { EscrowRepository } from './escrow.repository';
import { TrackingEventRepository } from './tracking-event.repository';

/**
 * #1377 / #1378 — stored tracking checkpoints and the stall-notification
 * claim, against the real database (the dedupe key, ordering and retention
 * are all enforced in SQL).
 */
describe('TrackingEventRepository', () => {
  let prisma: PrismaService;
  let repo: TrackingEventRepository;

  const DAY_MS = 86_400_000;
  const NOW = new Date('2026-06-01T12:00:00.000Z');
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

  async function seedEscrow(
    id: string,
    vendorAddress: string,
    state: 'SHIPPED' | 'FUNDED' = 'SHIPPED',
  ): Promise<void> {
    await prisma.vendorProfile.upsert({
      where: { address: vendorAddress },
      create: { address: vendorAddress, businessName: vendorAddress },
      update: {},
    });
    await prisma.escrow.create({
      data: {
        id,
        itemName: 'Widget',
        itemRef: `REF-${id}`,
        amount: 100,
        currency: 'USDC',
        buyerAddress: 'GBUYER',
        vendorAddress,
        state,
        trackingId: `TRACK-${id}`,
      },
    });
  }

  beforeEach(async () => {
    prisma = new PrismaService();
    await prisma.reset();
    repo = new TrackingEventRepository(prisma);
  });

  afterEach(async () => {
    await prisma?.$disconnect();
  });

  describe('recordCheckpoints()', () => {
    it('stores each (status, occurredAt) once, across polls and within a batch', async () => {
      await seedEscrow('esc-1', 'GVENDOR1');
      const checkpoints = [
        {
          status: 'IN_TRANSIT',
          location: 'Lagos',
          description: 'Departed facility',
          occurredAt: new Date('2026-05-01T08:00:00Z'),
        },
        {
          status: 'IN_TRANSIT',
          location: 'Lagos',
          description: 'Departed facility (duplicate in batch)',
          occurredAt: new Date('2026-05-01T08:00:00Z'),
        },
        {
          status: 'OUT_FOR_DELIVERY',
          description: 'With courier',
          occurredAt: new Date('2026-05-02T08:00:00Z'),
        },
      ];

      expect(await repo.recordCheckpoints('esc-1', checkpoints)).toBe(2);
      // The next poll reports the same history plus one new checkpoint.
      expect(
        await repo.recordCheckpoints('esc-1', [
          ...checkpoints,
          {
            status: 'DELIVERED',
            description: 'Delivered',
            occurredAt: new Date('2026-05-03T08:00:00Z'),
          },
        ]),
      ).toBe(1);

      expect(await prisma.trackingEvent.count()).toBe(3);
    });

    it('keeps the same status at different times as separate checkpoints', async () => {
      await seedEscrow('esc-1', 'GVENDOR1');

      await repo.recordCheckpoints('esc-1', [
        {
          status: 'IN_TRANSIT',
          description: 'Hub A',
          occurredAt: new Date('2026-05-01T08:00:00Z'),
        },
        {
          status: 'IN_TRANSIT',
          description: 'Hub B',
          occurredAt: new Date('2026-05-01T20:00:00Z'),
        },
      ]);

      expect(await prisma.trackingEvent.count()).toBe(2);
    });

    it('skips checkpoints without a status or a valid timestamp', async () => {
      await seedEscrow('esc-1', 'GVENDOR1');

      const inserted = await repo.recordCheckpoints('esc-1', [
        { status: ' ', description: 'blank', occurredAt: new Date() },
        {
          status: 'IN_TRANSIT',
          description: 'bad date',
          occurredAt: new Date('not a date'),
        },
      ]);

      expect(inserted).toBe(0);
      expect(await prisma.trackingEvent.count()).toBe(0);
    });
  });

  describe('findHistory()', () => {
    it('returns checkpoints oldest first, whatever order they were stored in', async () => {
      await seedEscrow('esc-1', 'GVENDOR1');
      await seedEscrow('esc-2', 'GVENDOR1');
      await repo.recordCheckpoints('esc-1', [
        {
          status: 'DELIVERED',
          description: 'Delivered',
          occurredAt: new Date('2026-05-03T08:00:00Z'),
        },
        {
          status: 'PICKED_UP',
          description: 'Picked up',
          occurredAt: new Date('2026-05-01T08:00:00Z'),
        },
      ]);
      await repo.recordCheckpoints('esc-1', [
        {
          status: 'IN_TRANSIT',
          description: 'In transit',
          occurredAt: new Date('2026-05-02T08:00:00Z'),
        },
      ]);
      await repo.recordCheckpoints('esc-2', [
        {
          status: 'PICKED_UP',
          description: 'Other escrow',
          occurredAt: new Date('2026-04-01T08:00:00Z'),
        },
      ]);

      const history = await repo.findHistory('esc-1');

      expect(history.map((e) => e.status)).toEqual([
        'PICKED_UP',
        'IN_TRANSIT',
        'DELIVERED',
      ]);
      expect(await repo.findLatestOccurredAt('esc-1')).toEqual(
        new Date('2026-05-03T08:00:00Z'),
      );
      expect(await repo.findLatestOccurredAt('missing')).toBeNull();
    });
  });

  describe('deleteExpired()', () => {
    it("deletes checkpoints older than each vendor's retention, defaulting to 90 days", async () => {
      // 30-day vendor, 365-day vendor, and a vendor with no settings row.
      await seedEscrow('esc-short', 'GSHORT');
      await seedEscrow('esc-long', 'GLONG');
      await seedEscrow('esc-default', 'GDEFAULT');
      await prisma.vendorTrackingSettings.create({
        data: { vendorAddress: 'GSHORT', trackingHistoryRetentionDays: 30 },
      });
      await prisma.vendorTrackingSettings.create({
        data: { vendorAddress: 'GLONG', trackingHistoryRetentionDays: 365 },
      });

      const ages = [10, 45, 120, 400];
      for (const escrowId of ['esc-short', 'esc-long', 'esc-default']) {
        await repo.recordCheckpoints(
          escrowId,
          ages.map((age) => ({
            status: `AGE_${age}`,
            description: `${age} days old`,
            occurredAt: daysAgo(age),
          })),
        );
      }

      const deleted = await repo.deleteExpired(NOW);

      const remaining = async (escrowId: string) =>
        (await repo.findHistory(escrowId)).map((e) => e.status);
      expect(await remaining('esc-short')).toEqual(['AGE_10']);
      expect(await remaining('esc-default')).toEqual(['AGE_45', 'AGE_10']);
      expect(await remaining('esc-long')).toEqual([
        'AGE_120',
        'AGE_45',
        'AGE_10',
      ]);
      expect(deleted).toBe(3 + 2 + 1);
    });
  });
});

describe('EscrowRepository.claimStallNotification() (#1378)', () => {
  let prisma: PrismaService;
  let repo: EscrowRepository;

  beforeEach(async () => {
    prisma = new PrismaService();
    await prisma.reset();
    repo = new EscrowRepository(prisma);
    await prisma.vendorProfile.create({
      data: { address: 'GVENDOR1', businessName: 'Vendor' },
    });
    await prisma.escrow.create({
      data: {
        id: 'esc-1',
        itemName: 'Widget',
        itemRef: 'REF-1',
        amount: 100,
        currency: 'USDC',
        buyerAddress: 'GBUYER',
        vendorAddress: 'GVENDOR1',
        state: 'SHIPPED',
        trackingId: 'TRACK-1',
      },
    });
  });

  afterEach(async () => {
    await prisma?.$disconnect();
  });

  it('claims a checkpoint once, and again only for a newer checkpoint', async () => {
    const first = new Date('2026-05-01T08:00:00Z');
    const second = new Date('2026-05-04T08:00:00Z');

    expect(await repo.claimStallNotification('esc-1', first)).toBe(true);
    expect(await repo.claimStallNotification('esc-1', first)).toBe(false);
    expect(await repo.claimStallNotification('esc-1', second)).toBe(true);

    const row = await prisma.escrow.findUniqueOrThrow({
      where: { id: 'esc-1' },
    });
    expect(row.stallNotifiedCheckpointAt).toEqual(second);
  });

  it('does not claim for an escrow that is no longer SHIPPED', async () => {
    await prisma.escrow.update({
      where: { id: 'esc-1' },
      data: { state: 'DELIVERED' },
    });

    expect(
      await repo.claimStallNotification('esc-1', new Date('2026-05-01')),
    ).toBe(false);
  });
});
