import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MAX_TRACKING_CORRECTIONS } from './escrow.constants';
import { EscrowRepository } from './escrow.repository';

const existingEscrow = {
  id: 'escrow-1',
  amount: 10,
  state: 'SHIPPED',
  trackingId: 'OLD-123',
  carrier: 'GIGL',
};

const correctedEscrow = {
  ...existingEscrow,
  trackingId: 'NEW-123',
};

function makeRepo(claimed: Array<{ id: string }>) {
  const tx = {
    escrow: {
      findUnique: jest
        .fn()
        .mockResolvedValueOnce(existingEscrow)
        .mockResolvedValueOnce(correctedEscrow),
    },
    $queryRaw: jest.fn().mockResolvedValue(claimed),
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const prisma = {
    $transaction: jest.fn(
      async (callback: (transaction: never) => Promise<unknown>) =>
        callback(tx as never),
    ),
  } as unknown as PrismaService;

  return { repo: new EscrowRepository(prisma), tx };
}

describe('EscrowRepository.correctTrackingNumber', () => {
  it('atomically updates tracking state and records the old and new values', async () => {
    const { repo, tx } = makeRepo([{ id: 'escrow-1' }]);

    await expect(
      repo.correctTrackingNumber('escrow-1', 'NEW-123', 'TERMINAL_AFRICA', {
        type: 'VENDOR',
        address: 'VENDOR',
      }),
    ).resolves.toMatchObject({ trackingId: 'NEW-123' });

    const [query, ...queryValues] = tx.$queryRaw.mock.calls[0];
    expect(Array.from(query as TemplateStringsArray).join('')).toContain(
      '"trackingCheckedAt" = NULL',
    );
    expect(Array.from(query as TemplateStringsArray).join('')).toContain(
      '"lastNotifiedTrackingStatus" = NULL',
    );
    expect(queryValues).toContain(MAX_TRACKING_CORRECTIONS);

    const [, ...auditValues] = tx.$executeRaw.mock.calls[0];
    expect(auditValues).toEqual(
      expect.arrayContaining([
        'escrow-1',
        'OLD-123',
        'NEW-123',
        'GIGL',
        'TERMINAL_AFRICA',
        'VENDOR',
      ]),
    );
  });

  it('rejects at the correction limit without writing an audit row', async () => {
    const { repo, tx } = makeRepo([]);

    await expect(
      repo.correctTrackingNumber('escrow-1', 'NEW-123', null, {
        type: 'VENDOR',
        address: 'VENDOR',
      }),
    ).rejects.toThrow(ConflictException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
