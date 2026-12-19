import { BadRequestException, NotFoundException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ChartQueryDto } from '../../vendor/analytics/chart-query.dto';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { VendorProfileRepository } from '../../vendor/vendor-profile.repository';
import { AnalyticsService } from '../../vendor/analytics/analytics.service';
import { VendorAccountDetailsRepository } from '../../vendor/vendor-account-details.repository';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { AdminVendorsController } from './admin-vendors.controller';

describe('AdminVendorsController (#1152)', () => {
  const vendorProfileRepository: jest.Mocked<
    Pick<
      VendorProfileRepository,
      | 'listVendorsForAdmin'
      | 'findByAddress'
      | 'exportVendorsForAdmin'
      | 'findAdminVendorDetails'
    >
  > = {
    listVendorsForAdmin: jest.fn(),
    findByAddress: jest.fn(),
    exportVendorsForAdmin: jest.fn(),
    findAdminVendorDetails: jest.fn(),
  };
  const analyticsService = {
    getTransactionStats: jest.fn(),
    getDailyVolumeChart: jest.fn(),
  } as unknown as jest.Mocked<
    Pick<AnalyticsService, 'getTransactionStats' | 'getDailyVolumeChart'>
  >;
  const accountDetailsRepository = {
    findByVendorAddress: jest.fn(),
    upsert: jest.fn(),
  } as unknown as jest.Mocked<
    Pick<VendorAccountDetailsRepository, 'findByVendorAddress' | 'upsert'>
  >;
  const auditLogService = {
    append: jest.fn(),
  } as unknown as jest.Mocked<Pick<AuditLogService, 'append'>>;

  const controller = new AdminVendorsController(
    vendorProfileRepository as unknown as VendorProfileRepository,
    analyticsService as unknown as AnalyticsService,
    accountDetailsRepository as unknown as VendorAccountDetailsRepository,
    auditLogService as unknown as AuditLogService,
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

  it('exports matching vendors as CSV without paging the list', async () => {
    vendorProfileRepository.exportVendorsForAdmin.mockResolvedValue([
      {
        address: 'GADDRESS',
        businessName: '=SUM(1,1)',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        escrowCount: 1,
        completedCount: 1,
        disputedCount: 0,
      },
    ]);

    const query = {
      search: 'Acme',
      sort: 'createdAt' as const,
      order: 'asc' as const,
      from: '2026-01-01',
      to: '2026-01-31',
      page: 5,
      limit: 10,
    };
    const result = await controller.exportVendors(query);

    expect(vendorProfileRepository.exportVendorsForAdmin).toHaveBeenCalledWith(
      query,
    );
    expect(result).toContain('"\'=SUM(1,1)"');
  });

  it('rejects malformed Stellar addresses before looking up a vendor', async () => {
    await expect(
      controller.getVendorDetails('invalid-address'),
    ).rejects.toThrow(BadRequestException);
    expect(
      vendorProfileRepository.findAdminVendorDetails,
    ).not.toHaveBeenCalled();
  });

  it('returns the admin vendor detail projection', async () => {
    const details = {
      profile: {
        address: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
        businessName: 'Acme Corp',
        email: 'admin@example.test',
        phone: '+1234567890',
        description: 'Vendor',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      },
      notificationPreferences: {
        notifyOnDelivery: true,
        notifyOnDelay: true,
        notifyOnException: true,
        notifyOnCancellation: true,
        notifyOnRelease: true,
        notifyOnRefund: true,
        notificationChannels: ['EMAIL'],
        webhookUrl: null,
        enableTracking: true,
        delayThresholdHours: 24,
        deliveryConfirmation: true,
        trackingHistoryRetentionDays: 90,
        webhookEvents: [],
      },
      escrowCount: 5,
      completedCount: 4,
      disputedCount: 1,
    };
    vendorProfileRepository.findAdminVendorDetails.mockResolvedValue(details);

    await expect(
      controller.getVendorDetails(details.profile.address),
    ).resolves.toEqual(details);
    expect(vendorProfileRepository.findAdminVendorDetails).toHaveBeenCalledWith(
      details.profile.address,
    );
  });

  it('returns 404 for an unknown valid Stellar address', async () => {
    vendorProfileRepository.findAdminVendorDetails.mockResolvedValue(null);

    await expect(
      controller.getVendorDetails(
        'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      ),
    ).rejects.toThrow(NotFoundException);
  });
});
