/**
 * Tests for the refundedAt / releasedAt timestamps (#1402).
 *
 * Each timestamp must be written in the same `update` call that changes the
 * state, and must not be written by any other transition.
 */

import { EscrowRepository, reviveCachedEscrow } from './escrow.repository';
import { PrismaService, EscrowRecord } from '../prisma/prisma.service';
import { CacheService } from '../cache/cache.service';

function makeRow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: 'e-1',
    contractEscrowId: null,
    itemName: 'Item',
    itemRef: 'REF',
    amount: 10,
    currency: 'USDC',
    buyerAddress: 'B',
    vendorAddress: 'V',
    state: 'DELIVERED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: new Date('2024-01-02'),
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    refundedAt: null,
    releasedAt: null,
    createdAt: new Date('2024-01-01'),
    updatedAt: new Date('2024-01-01'),
    ...overrides,
  };
}

function makeRepo(row: EscrowRecord) {
  const prisma = {
    escrow: {
      findUnique: jest.fn().mockResolvedValue(row),
      update: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve({ ...row, ...data })),
    },
    escrowEvent: { create: jest.fn().mockResolvedValue({}) },
  } as unknown as jest.Mocked<PrismaService> & {
    escrow: { update: jest.Mock; findUnique: jest.Mock };
    escrowEvent: { create: jest.Mock };
  };
  const cache = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<CacheService>;
  return { repo: new EscrowRepository(prisma, cache), prisma };
}

describe('EscrowRepository refundedAt (#1402)', () => {
  it('sets refundedAt in the same write that moves the escrow to REFUNDED', async () => {
    const { repo, prisma } = makeRepo(makeRow());

    const result = await repo.markRefunded('e-1');

    expect(prisma.escrow.update).toHaveBeenCalledTimes(1);
    const { data } = prisma.escrow.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.state).toBe('REFUNDED');
    expect(data.refundedAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty('releasedAt');
    expect(result.refundedAt).toBeInstanceOf(Date);
  });

  it('records the refund event alongside the timestamp', async () => {
    const { repo, prisma } = makeRepo(makeRow({ state: 'DISPUTED' }));

    await repo.markRefunded('e-1', { type: 'ADMIN', address: 'ADMIN' });

    expect(prisma.escrowEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        escrowId: 'e-1',
        fromState: 'DISPUTED',
        toState: 'REFUNDED',
      }) as unknown,
    });
  });
});

describe('EscrowRepository releasedAt (#1402)', () => {
  it('sets releasedAt and the tx hash in the same write that moves the escrow to RELEASED', async () => {
    const { repo, prisma } = makeRepo(makeRow());

    const result = await repo.markAutoReleased('e-1', 'tx-hash-abc');

    expect(prisma.escrow.update).toHaveBeenCalledTimes(1);
    const { data } = prisma.escrow.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data.state).toBe('RELEASED');
    expect(data.autoReleaseTxHash).toBe('tx-hash-abc');
    expect(data.releasedAt).toBeInstanceOf(Date);
    expect(data).not.toHaveProperty('refundedAt');
    expect(result.releasedAt).toBeInstanceOf(Date);
  });
});

describe('EscrowRepository: other transitions leave both timestamps alone', () => {
  it('markCompleted does not write refundedAt or releasedAt', async () => {
    const { repo, prisma } = makeRepo(makeRow({ state: 'DISPUTED' }));

    await repo.markCompleted('e-1');

    const { data } = prisma.escrow.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data).not.toHaveProperty('refundedAt');
    expect(data).not.toHaveProperty('releasedAt');
  });

  it('markDelivered does not write refundedAt or releasedAt', async () => {
    const { repo, prisma } = makeRepo(makeRow({ state: 'SHIPPED' }));

    await repo.markDelivered('e-1', new Date('2024-01-02'));

    const { data } = prisma.escrow.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data).not.toHaveProperty('refundedAt');
    expect(data).not.toHaveProperty('releasedAt');
  });
});

describe('reviveCachedEscrow revives the lifecycle timestamps (#1402)', () => {
  it('turns cached refundedAt and releasedAt strings back into Dates', () => {
    const cached = {
      ...makeRow({ state: 'REFUNDED' }),
      refundedAt: '2024-01-03T00:00:00.000Z',
      releasedAt: '2024-01-04T00:00:00.000Z',
    } as unknown as EscrowRecord;

    const revived = reviveCachedEscrow(cached);

    expect(revived.refundedAt).toEqual(new Date('2024-01-03T00:00:00.000Z'));
    expect(revived.releasedAt).toEqual(new Date('2024-01-04T00:00:00.000Z'));
  });
});
