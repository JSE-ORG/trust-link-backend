import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ChartQueryDto } from '../../vendor/analytics/chart-query.dto';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { VendorProfileRepository } from '../../vendor/vendor-profile.repository';
import { AnalyticsService } from '../../vendor/analytics/analytics.service';
import { VendorAccountDetailsRepository } from '../../vendor/vendor-account-details.repository';
import { AdminVendorsController } from './admin-vendors.controller';

describe('AdminVendorsController (#1152)', () => {
  const vendorProfileRepository: jest.Mocked<
    Pick<VendorProfileRepository, 'listVendorsForAdmin' | 'findByAddress'>
  > = {
    listVendorsForAdmin: jest.fn(),
    findByAddress: jest.fn(),
  };
  const analyticsService = {
    getTransactionStats: jest.fn(),
    getDailyVolumeChart: jest.fn(),
  } as unknown as jest.Mocked<
    Pick<AnalyticsService, 'getTransactionStats' | 'getDailyVolumeChart'>
  >;
  const accountDetailsRepository = {
    findByVendorAddress: jest.fn(),
  } as unknown as jest.Mocked<
    Pick<VendorAccountDetailsRepository, 'findByVendorAddress'>
  >;

  const controller = new AdminVendorsController(
    vendorProfileRepository as unknown as VendorProfileRepository,
    analyticsService as unknown as AnalyticsService,
    accountDetailsRepository as unknown as VendorAccountDetailsRepository,
  );

  afterEach(() => jest.clearAllMocks());

  it('applies JWT and admin guards to the controller', () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AdminVendorsController),
    ).toEqual([JwtGuard, AdminGuard]);
  });

  it('delegates query to vendorProfileRepository.listVendorsForAdmin', async () => {
    const expected = {
      data: [
        {
          address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
          businessName: 'Acme Corp',
          createdAt: new Date(),
          escrowCount: 5,
          completedCount: 4,
          disputedCount: 1,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    };
    vendorProfileRepository.listVendorsForAdmin.mockResolvedValue(expected);

    const query = { page: 1, limit: 20, search: 'Acme' };
    const result = await controller.listVendors(query);

    expect(result).toBe(expected);
    expect(vendorProfileRepository.listVendorsForAdmin).toHaveBeenCalledWith(
      query,
    );
  });

  describe('vendor address validation (#1312)', () => {
    const known = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

    it.each(['not-an-address', 'GABC', ''])(
      'rejects malformed address %p with 400 on both routes before any lookup',
      async (address) => {
        await expect(
          controller.getVendorAnalytics(address, {}),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
          controller.getVendorAnalyticsChart(address, new ChartQueryDto()),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(vendorProfileRepository.findByAddress).not.toHaveBeenCalled();
      },
    );

    it('returns 404 on both routes for a valid but unknown address', async () => {
      vendorProfileRepository.findByAddress.mockResolvedValue(null);

      await expect(
        controller.getVendorAnalytics(known, {}),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        controller.getVendorAnalyticsChart(known, new ChartQueryDto()),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('vendor analytics date range (#1316)', () => {
    const known = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

    it('passes from and to through to getTransactionStats', async () => {
      vendorProfileRepository.findByAddress.mockResolvedValue({
        address: known,
      } as never);
      const query = { from: '2026-10-01', to: '2026-10-31' };

      await controller.getVendorAnalytics(known, query);

      expect(analyticsService.getTransactionStats).toHaveBeenCalledWith(
        known,
        query,
      );
    });

    it('rejects a reversed range with 400', async () => {
      await expect(
        controller.getVendorAnalytics(known, {
          from: '2026-10-31',
          to: '2026-10-01',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(analyticsService.getTransactionStats).not.toHaveBeenCalled();
    });
  });
});
