import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ensureVendors } from '../prisma-helpers';

/**
 * #1402: the migration that adds `Escrow.refundedAt` and `Escrow.releasedAt`
 * backfills them from the EscrowEvent audit rows. This runs the real backfill
 * section of that migration file against Postgres, so a typo in the SQL fails
 * here rather than on a production deploy.
 */
const MIGRATION = join(
  __dirname,
  '../../prisma/migrations/20261222020000_add_escrow_refunded_released_at/migration.sql',
);

const VENDOR = 'GA36PERSXWPBG7HYKNBVT5PFLTOFYO4Q3CWGJZTYH5GU5OLTKHW7SJHE';
const BUYER = 'GADRXQS5ZCXLBX6U67CY2WBJNDUXCWGHSQKR76AOJDQECYX36W5S6IYK';

/** The statements under the `-- Backfill` marker, split for one-by-one execution. */
function backfillStatements(): string[] {
  const sql = readFileSync(MIGRATION, 'utf8');
  const start = sql.indexOf('-- Backfill');
  if (start === -1) {
    throw new Error('migration has no -- Backfill section');
  }
  return sql
    .slice(start)
    .split(';')
    .map((statement) =>
      statement
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((statement) => statement.length > 0);
}

describe('escrow refundedAt / releasedAt backfill migration (#1402)', () => {
  let prisma: PrismaService;

  beforeEach(async () => {
    prisma = new PrismaService();
    await prisma.reset();
    await ensureVendors(prisma, VENDOR);
  });

  afterEach(async () => {
    await prisma.$disconnect();
  });

  async function makeEscrow(
    id: string,
    state: 'REFUNDED' | 'RELEASED' | 'COMPLETED',
  ) {
    return prisma.escrow.create({
      data: {
        id,
        itemName: 'Camera',
        itemRef: `REF-${id}`,
        amount: 100,
        currency: 'USDC',
        buyerAddress: BUYER,
        vendorAddress: VENDOR,
        state,
      },
    });
  }

  it('fills refundedAt and releasedAt from the matching EscrowEvent rows', async () => {
    const refundedAt = new Date('2026-05-23T09:00:00.000Z');
    const releasedAt = new Date('2026-05-24T10:00:00.000Z');
    await makeEscrow('11111111-1111-4111-8111-111111111111', 'REFUNDED');
    await makeEscrow('22222222-2222-4222-8222-222222222222', 'RELEASED');
    await prisma.escrowEvent.create({
      data: {
        escrowId: '11111111-1111-4111-8111-111111111111',
        fromState: 'DISPUTED',
        toState: 'REFUNDED',
        createdAt: refundedAt,
      },
    });
    await prisma.escrowEvent.create({
      data: {
        escrowId: '22222222-2222-4222-8222-222222222222',
        fromState: 'DELIVERED',
        toState: 'RELEASED',
        createdAt: releasedAt,
      },
    });

    for (const statement of backfillStatements()) {
      await prisma.$executeRawUnsafe(statement);
    }

    const refunded = await prisma.escrow.findUniqueOrThrow({
      where: { id: '11111111-1111-4111-8111-111111111111' },
    });
    const released = await prisma.escrow.findUniqueOrThrow({
      where: { id: '22222222-2222-4222-8222-222222222222' },
    });
    expect(refunded.refundedAt).toEqual(refundedAt);
    expect(refunded.releasedAt).toBeNull();
    expect(released.releasedAt).toEqual(releasedAt);
    expect(released.refundedAt).toBeNull();
  });

  it('uses the earliest transition when an escrow has more than one such event', async () => {
    const first = new Date('2026-05-23T09:00:00.000Z');
    const later = new Date('2026-05-25T09:00:00.000Z');
    const id = '33333333-3333-4333-8333-333333333333';
    await makeEscrow(id, 'REFUNDED');
    for (const createdAt of [later, first]) {
      await prisma.escrowEvent.create({
        data: {
          escrowId: id,
          fromState: 'DISPUTED',
          toState: 'REFUNDED',
          createdAt,
        },
      });
    }

    for (const statement of backfillStatements()) {
      await prisma.$executeRawUnsafe(statement);
    }

    const row = await prisma.escrow.findUniqueOrThrow({ where: { id } });
    expect(row.refundedAt).toEqual(first);
  });

  it('leaves escrows without a matching event NULL, and never overwrites a set value', async () => {
    const existing = new Date('2026-01-01T00:00:00.000Z');
    const eventAt = new Date('2026-05-23T09:00:00.000Z');
    const noEvent = '44444444-4444-4444-8444-444444444444';
    const alreadySet = '55555555-5555-4555-8555-555555555555';
    await makeEscrow(noEvent, 'COMPLETED');
    await makeEscrow(alreadySet, 'REFUNDED');
    await prisma.escrow.update({
      where: { id: alreadySet },
      data: { refundedAt: existing },
    });
    await prisma.escrowEvent.create({
      data: {
        escrowId: alreadySet,
        fromState: 'DISPUTED',
        toState: 'REFUNDED',
        createdAt: eventAt,
      },
    });

    for (const statement of backfillStatements()) {
      await prisma.$executeRawUnsafe(statement);
    }

    const untouched = await prisma.escrow.findUniqueOrThrow({
      where: { id: noEvent },
    });
    expect(untouched.refundedAt).toBeNull();
    expect(untouched.releasedAt).toBeNull();
    const kept = await prisma.escrow.findUniqueOrThrow({
      where: { id: alreadySet },
    });
    expect(kept.refundedAt).toEqual(existing);
  });
});
