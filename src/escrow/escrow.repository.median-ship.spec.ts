import { EscrowRepository } from './escrow.repository';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Unit tests for EscrowRepository.getMedianShipHours (#1427).
 *
 * The median itself is computed by Postgres (percentile_cont) and is covered by
 * the integration suite. These tests pin the JavaScript side: the 5-shipment
 * floor, the null cases, and the 90-day window that is passed to the query.
 */
describe('EscrowRepository.getMedianShipHours (#1427)', () => {
  const VENDOR = 'GVENDORADDRESSFORTESTS';
  const NOW = new Date('2026-06-01T00:00:00.000Z');
  const DAY_MS = 86_400_000;

  function makeRepo(rows: unknown[]) {
    const $queryRaw = jest.fn().mockResolvedValue(rows);
    const prisma = { $queryRaw } as unknown as PrismaService;
    return { repo: new EscrowRepository(prisma), $queryRaw };
  }

  it('returns null when the vendor has fewer than 5 measurable shipments', async () => {
    const { repo } = makeRepo([{ shipmentCount: 4, medianHours: 10 }]);

    await expect(repo.getMedianShipHours(VENDOR, NOW)).resolves.toBeNull();
  });

  it('returns the median from the query at the 5-shipment floor', async () => {
    const { repo } = makeRepo([{ shipmentCount: 5, medianHours: 36.5 }]);

    await expect(repo.getMedianShipHours(VENDOR, NOW)).resolves.toBe(36.5);
  });

  it('converts a numeric string median to a number', async () => {
    const { repo } = makeRepo([{ shipmentCount: 9, medianHours: '12.25' }]);

    await expect(repo.getMedianShipHours(VENDOR, NOW)).resolves.toBe(12.25);
  });

  it('returns null when the query returns no row', async () => {
    const { repo } = makeRepo([]);

    await expect(repo.getMedianShipHours(VENDOR, NOW)).resolves.toBeNull();
  });

  it('returns null when the median is null even with enough shipments', async () => {
    const { repo } = makeRepo([{ shipmentCount: 6, medianHours: null }]);

    await expect(repo.getMedianShipHours(VENDOR, NOW)).resolves.toBeNull();
  });

  it('looks back 90 days from the given time for the vendor only', async () => {
    const { repo, $queryRaw } = makeRepo([]);

    await repo.getMedianShipHours(VENDOR, NOW);

    const [, vendorParam, sinceParam] = $queryRaw.mock.calls[0];
    expect(vendorParam).toBe(VENDOR);
    expect(sinceParam).toEqual(new Date(NOW.getTime() - 90 * DAY_MS));
  });
});
