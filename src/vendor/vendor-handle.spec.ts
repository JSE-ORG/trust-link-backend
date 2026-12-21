/**
 * Vendor public handles (#1425) and the median ship time on the public profile
 * (#1427).
 *
 * Covers: setting and changing a handle through VendorProfileService
 * (reserved, taken, 30-day cooldown), and resolving a handle or an address on
 * the public profile route.
 */

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { VendorProfileService } from './vendor-profile.service';
import { VendorProfileRepository } from './vendor-profile.repository';
import { PublicVendorController } from './public-vendor.controller';
import { VendorAccountDetailsRepository } from './vendor-account-details.repository';
import { EscrowRepository } from '../escrow/escrow.repository';
import { createTracingMock } from '../../test/unit/tracing-mock';
import type { VendorProfileRecord } from '../prisma/prisma.service';
import { VENDOR_HANDLE_CHANGE_COOLDOWN_MS } from './vendor-profile.constants';

// The public controller loads the review service lazily. Replace it so the
// tests do not need a real Prisma client.
jest.mock('./vendor-review.service', () => ({
  VendorReviewService: jest.fn().mockImplementation(() => ({
    getVendorAverageRating: jest
      .fn()
      .mockResolvedValue({ averageRating: 4.5, reviewCount: 2 }),
  })),
}));

const ADDRESS = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const OTHER_ADDRESS = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const DAY_MS = 86_400_000;

function profile(
  overrides: Partial<VendorProfileRecord> = {},
): VendorProfileRecord {
  return {
    address: ADDRESS,
    businessName: 'Acme',
    description: 'Wholesale goods',
    email: null,
    phone: null,
    handle: null,
    handleChangedAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeProfileService(
  existing: VendorProfileRecord | null,
  holder?: VendorProfileRecord | null,
) {
  const repo = {
    findByAddress: jest.fn().mockResolvedValue(existing),
    findByHandle: jest.fn().mockResolvedValue(holder ?? null),
    update: jest
      .fn()
      .mockImplementation(async (_address: string, data: object) => ({
        ...(existing ?? profile()),
        ...data,
      })),
  };
  const service = new VendorProfileService(
    repo as unknown as VendorProfileRepository,
    createTracingMock().service,
  );
  return { service, repo };
}

describe('VendorProfileService.updateProfile handles (#1425)', () => {
  it('sets a handle for the first time and stamps handleChangedAt', async () => {
    const { service, repo } = makeProfileService(profile());

    await service.updateProfile(ADDRESS, { handle: 'acme-supplies' });

    expect(repo.update).toHaveBeenCalledWith(
      ADDRESS,
      { handle: 'acme-supplies' },
      expect.any(Date),
    );
  });

  it('rejects a reserved handle with 400 and writes nothing', async () => {
    const { service, repo } = makeProfileService(profile());

    await expect(
      service.updateProfile(ADDRESS, { handle: 'admin' }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('rejects a handle another vendor already holds with 409', async () => {
    const holder = profile({
      address: OTHER_ADDRESS,
      handle: 'acme-supplies',
    });
    const { service, repo } = makeProfileService(profile(), holder);

    await expect(
      service.updateProfile(ADDRESS, { handle: 'acme-supplies' }),
    ).rejects.toThrow(ConflictException);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('lets a vendor resubmit their own handle without a cooldown or a stamp', async () => {
    const own = profile({
      handle: 'acme-supplies',
      handleChangedAt: new Date(Date.now() - DAY_MS),
    });
    const { service, repo } = makeProfileService(own, own);

    await service.updateProfile(ADDRESS, { handle: 'acme-supplies' });

    expect(repo.findByHandle).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(ADDRESS, {});
  });

  it('refuses a handle change inside the 30-day cooldown with 409', async () => {
    const existing = profile({
      handle: 'old-name',
      handleChangedAt: new Date(Date.now() - DAY_MS),
    });
    const { service, repo } = makeProfileService(existing);

    await expect(
      service.updateProfile(ADDRESS, { handle: 'new-name' }),
    ).rejects.toThrow(ConflictException);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('allows a handle change once the 30-day cooldown has passed', async () => {
    const existing = profile({
      handle: 'old-name',
      handleChangedAt: new Date(
        Date.now() - VENDOR_HANDLE_CHANGE_COOLDOWN_MS - DAY_MS,
      ),
    });
    const { service, repo } = makeProfileService(existing);

    await service.updateProfile(ADDRESS, { handle: 'new-name' });

    expect(repo.update).toHaveBeenCalledWith(
      ADDRESS,
      { handle: 'new-name' },
      expect.any(Date),
    );
  });

  it('updates other fields without checking or touching the handle', async () => {
    const { service, repo } = makeProfileService(profile({ handle: 'acme' }));

    await service.updateProfile(ADDRESS, { businessName: 'Acme Ltd' });

    expect(repo.findByHandle).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(ADDRESS, {
      businessName: 'Acme Ltd',
    });
  });
});

describe('PublicVendorController lookup and median ship time (#1425, #1427)', () => {
  function makeController(options: {
    byAddress?: VendorProfileRecord | null;
    byHandle?: VendorProfileRecord | null;
    median?: number | null;
  }) {
    const vendorRepo = {
      findByAddress: jest.fn().mockResolvedValue(options.byAddress ?? null),
      findByHandle: jest.fn().mockResolvedValue(options.byHandle ?? null),
    };
    const accountRepo = {
      findByVendorAddress: jest.fn().mockResolvedValue(null),
    };
    const escrowRepo = {
      getVendorPublicStats: jest
        .fn()
        .mockResolvedValue({ completedEscrows: 3, disputeRate: 0 }),
      getMedianShipHours: jest
        .fn()
        .mockResolvedValue(options.median ?? null),
    };
    const controller = new PublicVendorController(
      vendorRepo as unknown as VendorProfileRepository,
      accountRepo as unknown as VendorAccountDetailsRepository,
      escrowRepo as unknown as EscrowRepository,
    );
    return { controller, vendorRepo, escrowRepo };
  }

  it('resolves a Stellar address without looking up a handle', async () => {
    const { controller, vendorRepo } = makeController({
      byAddress: profile(),
    });

    const result = await controller.getPublicProfile(ADDRESS);

    expect(result.businessName).toBe('Acme');
    expect(vendorRepo.findByHandle).not.toHaveBeenCalled();
  });

  it('resolves a handle to the vendor address, case-insensitively', async () => {
    const byHandle = profile({ handle: 'acme-supplies' });
    const { controller, vendorRepo, escrowRepo } = makeController({
      byAddress: byHandle,
      byHandle,
    });

    const result = await controller.getPublicProfile('Acme-Supplies');

    expect(vendorRepo.findByHandle).toHaveBeenCalledWith('acme-supplies');
    expect(escrowRepo.getVendorPublicStats).toHaveBeenCalledWith(ADDRESS);
    expect(result.businessName).toBe('Acme');
  });

  it('returns 404 for a handle no vendor holds', async () => {
    const { controller } = makeController({ byHandle: null });

    await expect(
      controller.getPublicProfile('no-such-shop'),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns 400 for input that is neither an address nor a handle', async () => {
    const { controller, vendorRepo } = makeController({});

    await expect(controller.getPublicProfile('Not Valid!')).rejects.toThrow(
      BadRequestException,
    );
    expect(vendorRepo.findByHandle).not.toHaveBeenCalled();
  });

  it('includes the median ship time in the public profile (#1427)', async () => {
    const { controller, escrowRepo } = makeController({
      byAddress: profile(),
      median: 36.5,
    });

    const result = await controller.getPublicProfile(ADDRESS);

    expect(escrowRepo.getMedianShipHours).toHaveBeenCalledWith(ADDRESS);
    expect(result.medianShipHours).toBe(36.5);
  });

  it('reports a null median ship time when there are too few shipments', async () => {
    const { controller } = makeController({
      byAddress: profile(),
      median: null,
    });

    const result = await controller.getPublicProfile(ADDRESS);

    expect(result.medianShipHours).toBeNull();
  });
});
