import { VendorProfileRepository } from './vendor-profile.repository';
import { PrismaService } from '../prisma/prisma.service';

describe('VendorProfileRepository', () => {
  const profile = {
    address: 'vendor-1',
    businessName: 'Original',
    email: null,
    phone: null,
    description: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const trackingSettings = {
    id: 'settings-1',
    vendorAddress: 'vendor-1',
    enableTracking: false,
    trackingProvider: null,
    trackingApiKey: null,
    autoUpdateTracking: true,
    trackingUpdateInterval: 12,
    notifyOnDelivery: false,
    notifyOnDelay: false,
    notifyOnException: false,
    notifyOnCancellation: false,
    notifyOnRelease: false,
    notifyOnRefund: false,
    delayThresholdHours: 36,
    deliveryConfirmation: false,
    requireSignature: false,
    insuranceRequired: false,
    insuranceValue: null,
    customTrackingRules: null,
    webhookUrl: 'https://example.test/hook',
    webhookSecret: 'secret',
    notificationChannels: ['SMS'],
    trackingHistoryRetentionDays: 30,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const vendorProfile = {
    create: jest.fn(),
    findUnique: jest.fn(),
    upsert: jest.fn(),
    update: jest.fn(),
  };
  const vendorTrackingSettings = {
    findUnique: jest.fn(),
    upsert: jest.fn(),
  };
  const escrow = {
    groupBy: jest.fn(),
  };
  const prisma = {
    vendorProfile,
    vendorTrackingSettings,
    escrow,
  } as unknown as PrismaService;
  const repository = new VendorProfileRepository(prisma);

  beforeEach(() => jest.clearAllMocks());

  it('creates only a placeholder and leaves existing profiles unchanged', async () => {
    vendorProfile.upsert.mockResolvedValue(profile);

    await repository.ensurePlaceholder('vendor-1');

    expect(vendorProfile.upsert).toHaveBeenCalledWith({
      where: { address: 'vendor-1' },
      create: {
        address: 'vendor-1',
        businessName: 'vendor-1',
        description: '[placeholder]',
      },
      update: {},
    });
  });

  it.each([
    [
      'creates a profile and normalizes omitted optional fields',
      { businessName: 'New vendor' },
      { email: null, phone: null, description: null },
    ],
    [
      'preserves supplied profile fields',
      {
        businessName: 'New vendor',
        email: 'vendor@example.test',
        phone: '+2348000000000',
        description: 'Reliable goods',
      },
      {
        email: 'vendor@example.test',
        phone: '+2348000000000',
        description: 'Reliable goods',
      },
    ],
  ])('%s', async (_name, dto, expectedOptionalFields) => {
    vendorProfile.create.mockResolvedValue({ ...profile, ...dto });

    const created = await repository.create('vendor-1', dto);

    expect(created.businessName).toBe('New vendor');
    expect(vendorProfile.create).toHaveBeenCalledWith({
      data: {
        address: 'vendor-1',
        businessName: 'New vendor',
        ...expectedOptionalFields,
      },
    });
  });

  it('finds by address and delegates partial updates to that address', async () => {
    vendorProfile.findUnique.mockResolvedValue(profile);
    vendorProfile.update.mockResolvedValue({
      ...profile,
      businessName: 'Updated',
    });

    await expect(repository.findByAddress('vendor-1')).resolves.toEqual(
      profile,
    );
    await expect(
      repository.update('vendor-1', { businessName: 'Updated' }),
    ).resolves.toMatchObject({ businessName: 'Updated' });
    expect(vendorProfile.findUnique).toHaveBeenCalledWith({
      where: { address: 'vendor-1' },
    });
    expect(vendorProfile.update).toHaveBeenCalledWith({
      where: { address: 'vendor-1' },
      data: { businessName: 'Updated' },
    });
  });

  it('upserts with complete create data and the same mutable update data', async () => {
    const dto = {
      businessName: 'Updated vendor',
      email: 'updated@example.test',
    };
    vendorProfile.upsert.mockResolvedValue({ ...profile, ...dto });

    await expect(repository.upsert('vendor-1', dto)).resolves.toMatchObject(
      dto,
    );

    expect(vendorProfile.upsert).toHaveBeenCalledWith({
      where: { address: 'vendor-1' },
      create: { address: 'vendor-1', ...dto, phone: null, description: null },
      update: { ...dto, phone: null, description: null },
    });
  });

  it('upserts with email: null in both create and update when email is omitted', async () => {
    const dto = { businessName: 'No-email vendor' };
    vendorProfile.upsert.mockResolvedValue({ ...profile, ...dto, email: null });

    await expect(repository.upsert('vendor-1', dto)).resolves.toMatchObject({
      businessName: 'No-email vendor',
      email: null,
    });

    expect(vendorProfile.upsert).toHaveBeenCalledWith({
      where: { address: 'vendor-1' },
      create: {
        address: 'vendor-1',
        businessName: 'No-email vendor',
        email: null,
        phone: null,
        description: null,
      },
      update: {
        businessName: 'No-email vendor',
        email: null,
        phone: null,
        description: null,
      },
    });
  });

  it.each([
    [
      'creates settings with defaults',
      {},
      {
        notifyOnDelivery: true,
        notifyOnDelay: true,
        notifyOnException: true,
        notifyOnCancellation: true,
        notifyOnRelease: true,
        notifyOnRefund: true,
        notificationChannels: ['EMAIL'],
        webhookUrl: null,
        webhookSecret: null,
      },
      {},
    ],
    [
      'updates only supplied preferences including false and null',
      {
        notifyOnDelivery: false,
        notifyOnDelay: false,
        notifyOnException: false,
        notificationChannels: ['SMS'],
        webhookUrl: 'https://updated.example.test/hook',
        webhookSecret: 'new-secret',
      },
      {
        notifyOnDelivery: false,
        notifyOnDelay: false,
        notifyOnException: false,
        notifyOnCancellation: true,
        notifyOnRelease: true,
        notifyOnRefund: true,
        notificationChannels: ['SMS'],
        webhookUrl: 'https://updated.example.test/hook',
        webhookSecret: 'new-secret',
      },
      {
        notifyOnDelivery: false,
        notifyOnDelay: false,
        notifyOnException: false,
        notificationChannels: ['SMS'],
        webhookUrl: 'https://updated.example.test/hook',
        webhookSecret: 'new-secret',
      },
    ],
  ])('%s', async (_name, dto, expectedCreate, expectedUpdate) => {
    vendorTrackingSettings.upsert.mockResolvedValue(trackingSettings);

    const result = await repository.updateNotificationPreferences(
      'vendor-1',
      dto,
    );

    expect(result.trackingSettings).toMatchObject({
      vendorAddress: 'vendor-1',
      notificationChannels: ['SMS'],
    });
    expect(vendorTrackingSettings.upsert).toHaveBeenCalledWith({
      where: { vendorAddress: 'vendor-1' },
      // #1500 — webhookEvents defaults to [] (every event) on create.
      create: {
        vendorAddress: 'vendor-1',
        webhookEvents: [],
        ...expectedCreate,
      },
      update: expectedUpdate,
    });
  });

  it.each([
    [
      'uses platform defaults when settings are absent',
      null,
      {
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
    ],
    [
      'returns configured settings',
      trackingSettings,
      {
        notifyOnDelivery: false,
        notifyOnDelay: false,
        notifyOnException: false,
        notifyOnCancellation: false,
        notifyOnRelease: false,
        notifyOnRefund: false,
        notificationChannels: ['SMS'],
        webhookUrl: 'https://example.test/hook',
        enableTracking: false,
        delayThresholdHours: 36,
        deliveryConfirmation: false,
        trackingHistoryRetentionDays: 30,
        webhookEvents: [],
      },
    ],
  ])('%s', async (_name, settings, expected) => {
    vendorTrackingSettings.findUnique.mockResolvedValue(settings);

    await expect(
      repository.findNotificationPreferences('vendor-1'),
    ).resolves.toEqual(expected);
    expect(vendorTrackingSettings.findUnique).toHaveBeenCalledWith({
      where: { vendorAddress: 'vendor-1' },
    });
  });

  describe('findAdminVendorDetails()', () => {
    it('returns only profile, notification preferences, and the list escrow counts', async () => {
      vendorProfile.findUnique.mockResolvedValue(profile);
      vendorTrackingSettings.findUnique.mockResolvedValue(trackingSettings);
      escrow.groupBy.mockResolvedValue([
        {
          vendorAddress: 'vendor-1',
          state: 'COMPLETED',
          _count: { _all: 2 },
        },
        {
          vendorAddress: 'vendor-1',
          state: 'DISPUTED',
          _count: { _all: 1 },
        },
      ]);

      const details = await repository.findAdminVendorDetails('vendor-1');

      expect(details).toEqual({
        profile: {
          address: 'vendor-1',
          businessName: 'Original',
          email: null,
          phone: null,
          description: null,
          createdAt: profile.createdAt,
          updatedAt: profile.updatedAt,
        },
        notificationPreferences: {
          notifyOnDelivery: false,
          notifyOnDelay: false,
          notifyOnException: false,
          notifyOnCancellation: false,
          notifyOnRelease: false,
          notifyOnRefund: false,
          notificationChannels: ['SMS'],
          webhookUrl: 'https://example.test/hook',
          enableTracking: false,
          delayThresholdHours: 36,
          deliveryConfirmation: false,
          trackingHistoryRetentionDays: 30,
          webhookEvents: [],
        },
        escrowCount: 3,
        completedCount: 2,
        disputedCount: 1,
      });
      expect(vendorProfile.findUnique).toHaveBeenCalledWith({
        where: { address: 'vendor-1' },
        select: {
          address: true,
          businessName: true,
          email: true,
          phone: true,
          description: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      expect('bankAccountNumber' in (details?.profile ?? {})).toBe(false);
    });

    it('returns null without querying preferences or escrow counts when missing', async () => {
      vendorProfile.findUnique.mockResolvedValue(null);

      await expect(
        repository.findAdminVendorDetails('missing'),
      ).resolves.toBeNull();
      expect(vendorTrackingSettings.findUnique).not.toHaveBeenCalled();
      expect(escrow.groupBy).not.toHaveBeenCalled();
    });
  });
});
