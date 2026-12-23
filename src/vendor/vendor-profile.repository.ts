import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  PrismaService,
  VendorProfileRecord,
  VendorTrackingSettingsRecord,
  toVendorTrackingSettingsRecord,
} from '../prisma/prisma.service';
import { CreateVendorProfileDto } from './dto/create-vendor-profile.dto';
import { UpdateVendorProfileDto } from './dto/update-vendor-profile.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { NotificationPreferencesResponseDto } from './dto/notification-preferences-response.dto';
import {
  DEFAULT_DELAY_THRESHOLD_HOURS,
  DEFAULT_NOTIFICATION_CHANNELS,
} from './vendor.constants';
import { VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION } from './vendor-profile.constants';

/** Columns the admin vendor list can be sorted by (#1317). */
export type AdminVendorSort = 'createdAt' | 'escrowCount' | 'disputedCount';

export interface AdminVendorListQuery {
  page?: number;
  limit?: number;
  search?: string;
  sort?: AdminVendorSort;
  order?: 'asc' | 'desc';
  from?: string;
  to?: string;
}

export interface AdminVendorListItem {
  address: string;
  businessName: string | null;
  createdAt: Date;
  escrowCount: number;
  completedCount: number;
  disputedCount: number;
}

export interface AdminVendorDetails {
  profile: Pick<
    VendorProfileRecord,
    | 'address'
    | 'businessName'
    | 'email'
    | 'phone'
    | 'description'
    | 'createdAt'
    | 'updatedAt'
  >;
  notificationPreferences: NotificationPreferencesResponseDto;
  escrowCount: number;
  completedCount: number;
  disputedCount: number;
}

@Injectable()
export class VendorProfileRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates a new vendor profile linked to the given Stellar address. */
  create(
    address: string,
    dto: CreateVendorProfileDto,
  ): Promise<VendorProfileRecord> {
    return this.prisma.vendorProfile.create({
      data: {
        address,
        businessName: dto.businessName,
        email: dto.email ?? null,
        phone: dto.phone ?? null,
        description: dto.description ?? null,
        logoUrl: dto.logoUrl ?? null,
      },
    });
  }

  /** Returns the vendor profile for the given Stellar address, or null if not registered. */
  findByAddress(address: string): Promise<VendorProfileRecord | null> {
    return this.prisma.vendorProfile.findUnique({ where: { address } });
  }

  /** Returns the vendor profile that holds `handle`, or null if no vendor has it (#1425). */
  findByHandle(handle: string): Promise<VendorProfileRecord | null> {
    return this.prisma.vendorProfile.findUnique({ where: { handle } });
  }

  /** Creates or updates a vendor profile — safe to call without checking existence first. */
  upsert(
    address: string,
    dto: CreateVendorProfileDto,
  ): Promise<VendorProfileRecord> {
    return this.prisma.vendorProfile.upsert({
      where: { address },
      create: {
        address,
        businessName: dto.businessName,
        email: dto.email ?? null,
        phone: dto.phone ?? null,
        description: dto.description ?? null,
        logoUrl: dto.logoUrl ?? null,
      },
      update: {
        businessName: dto.businessName,
        email: dto.email ?? null,
        phone: dto.phone ?? null,
        description: dto.description ?? null,
        logoUrl: dto.logoUrl ?? null,
      },
    });
  }

  /**
   * Ensures the foreign-key parent exists without overwriting an existing
   * profile.
   */
  ensurePlaceholder(address: string): Promise<VendorProfileRecord> {
    return this.prisma.vendorProfile.upsert({
      where: { address },
      create: {
        address,
        businessName: address,
        description: VENDOR_PROFILE_PLACEHOLDER_DESCRIPTION,
      },
      update: {},
    });
  }

  /**
   * Updates mutable fields on the vendor profile identified by address.
   *
   * `handleChangedAt` is stored only when given, which the service does when
   * the handle changes (#1425). A handle already held by another vendor fails
   * the unique index; that is reported as a 409 rather than a 500, so two
   * concurrent claims on one handle cannot both succeed.
   */
  async update(
    address: string,
    dto: UpdateVendorProfileDto,
    handleChangedAt?: Date,
  ): Promise<VendorProfileRecord> {
    try {
      return await this.prisma.vendorProfile.update({
        where: { address },
        data: handleChangedAt ? { ...dto, handleChangedAt } : dto,
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException('Handle is already taken');
      }
      throw err;
    }
  }

  async markEmailBouncing(address: string, bouncedAt: Date): Promise<void> {
    await this.prisma.vendorProfile.update({
      where: { address },
      data: { emailBouncing: true, emailBouncedAt: bouncedAt },
    });
  }

  /** Updates notification preferences for the vendor, creating tracking settings if they don't exist. */
  async updateNotificationPreferences(
    address: string,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<{ trackingSettings: VendorTrackingSettingsRecord }> {
    // Upsert VendorTrackingSettings to ensure it exists
    const trackingSettings = await this.prisma.vendorTrackingSettings.upsert({
      where: { vendorAddress: address },
      create: {
        vendorAddress: address,
        notifyOnDelivery: dto.notifyOnDelivery ?? true,
        notifyOnDelay: dto.notifyOnDelay ?? true,
        notifyOnException: dto.notifyOnException ?? true,
        notifyOnCancellation: dto.notifyOnCancellation ?? true,
        notifyOnRelease: dto.notifyOnRelease ?? true,
        notifyOnRefund: dto.notifyOnRefund ?? true,
        weeklySummary: dto.weeklySummary ?? false,
        notificationChannels: dto.notificationChannels ?? [
          ...DEFAULT_NOTIFICATION_CHANNELS,
        ],
        webhookUrl: dto.webhookUrl ?? null,
        webhookSecret: dto.webhookSecret ?? null,
        webhookEvents: dto.webhookEvents ?? [],
      },
      update: {
        ...(dto.notifyOnDelivery !== undefined && {
          notifyOnDelivery: dto.notifyOnDelivery,
        }),
        ...(dto.notifyOnDelay !== undefined && {
          notifyOnDelay: dto.notifyOnDelay,
        }),
        ...(dto.notifyOnException !== undefined && {
          notifyOnException: dto.notifyOnException,
        }),
        ...(dto.notifyOnCancellation !== undefined && {
          notifyOnCancellation: dto.notifyOnCancellation,
        }),
        ...(dto.notifyOnRelease !== undefined && {
          notifyOnRelease: dto.notifyOnRelease,
        }),
        ...(dto.notifyOnRefund !== undefined && {
          notifyOnRefund: dto.notifyOnRefund,
        }),
        ...(dto.weeklySummary !== undefined && {
          weeklySummary: dto.weeklySummary,
        }),
        ...(dto.notificationChannels !== undefined && {
          notificationChannels: dto.notificationChannels,
        }),
        ...(dto.webhookUrl !== undefined && {
          webhookUrl: dto.webhookUrl,
        }),
        ...(dto.webhookSecret !== undefined && {
          webhookSecret: dto.webhookSecret,
        }),
        ...(dto.webhookEvents !== undefined && {
          webhookEvents: dto.webhookEvents,
        }),
      },
    });

    return {
      trackingSettings: toVendorTrackingSettingsRecord(trackingSettings),
    };
  }

  /**
   * The two settings the tracking poll needs to decide on a STALLED alert
   * (#1378), with the schema defaults when the vendor has no settings row.
   */
  async findTrackingAlertSettings(
    address: string,
  ): Promise<{ delayThresholdHours: number; notifyOnDelay: boolean }> {
    const settings = await this.prisma.vendorTrackingSettings.findUnique({
      where: { vendorAddress: address },
      select: { delayThresholdHours: true, notifyOnDelay: true },
    });
    return {
      delayThresholdHours:
        settings?.delayThresholdHours ?? DEFAULT_DELAY_THRESHOLD_HOURS,
      notifyOnDelay: settings?.notifyOnDelay ?? true,
    };
  }

  /** Returns notification preferences for the vendor, falling back to platform defaults if not configured. */
  async findNotificationPreferences(
    address: string,
  ): Promise<NotificationPreferencesResponseDto> {
    const settings = await this.prisma.vendorTrackingSettings.findUnique({
      where: { vendorAddress: address },
    });

    return {
      notifyOnDelivery: settings?.notifyOnDelivery ?? true,
      notifyOnDelay: settings?.notifyOnDelay ?? true,
      notifyOnException: settings?.notifyOnException ?? true,
      notifyOnCancellation: settings?.notifyOnCancellation ?? true,
      notifyOnRelease: settings?.notifyOnRelease ?? true,
      notifyOnRefund: settings?.notifyOnRefund ?? true,
      weeklySummary: settings?.weeklySummary ?? false,
      notificationChannels: settings?.notificationChannels ?? [
        ...DEFAULT_NOTIFICATION_CHANNELS,
      ],
      webhookUrl: settings?.webhookUrl ?? null,
      webhookEvents: settings?.webhookEvents ?? [],
      enableTracking: settings?.enableTracking ?? true,
      delayThresholdHours:
        settings?.delayThresholdHours ?? DEFAULT_DELAY_THRESHOLD_HOURS,
      deliveryConfirmation: settings?.deliveryConfirmation ?? true,
      trackingHistoryRetentionDays:
        settings?.trackingHistoryRetentionDays ?? 90,
    };
  }

  /**
   * Paged list of vendors for admin dashboard with escrow counts (#1152).
   * Aggregates escrow, completed, and disputed counts in a single query across all returned vendors.
   */
  async listVendorsForAdmin(params: AdminVendorListQuery): Promise<{
    data: AdminVendorListItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    return this.findVendorsForAdmin(params, 100);
  }

  /** Returns the full filtered vendor list for CSV export, capped at 50,000 rows. */
  async exportVendorsForAdmin(
    params: Omit<AdminVendorListQuery, 'page' | 'limit'>,
  ): Promise<AdminVendorListItem[]> {
    const result = await this.findVendorsForAdmin(
      { ...params, page: 1, limit: 50_000 },
      50_000,
    );
    return result.data;
  }

  /** Returns one vendor profile, preferences, and the same escrow counts as the list. */
  async findAdminVendorDetails(
    address: string,
  ): Promise<AdminVendorDetails | null> {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { address },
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
    if (!vendor) return null;

    const [counts, notificationPreferences] = await Promise.all([
      this.getEscrowCounts([address]),
      this.findNotificationPreferences(address),
    ]);

    return {
      profile: vendor,
      notificationPreferences,
      ...(counts.get(address) ?? {
        escrowCount: 0,
        completedCount: 0,
        disputedCount: 0,
      }),
    };
  }

  private async findVendorsForAdmin(
    params: AdminVendorListQuery,
    maxLimit: number,
  ): Promise<{
    data: AdminVendorListItem[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.max(1, Math.min(maxLimit, params.limit ?? 20));
    const skip = (page - 1) * limit;

    const conditions: Prisma.Sql[] = [];
    if (params.search?.trim()) {
      const pattern = `%${params.search.trim().replace(/[\\%_]/g, '\\$&')}%`;
      conditions.push(
        Prisma.sql`(p."address" ILIKE ${pattern} OR p."businessName" ILIKE ${pattern})`,
      );
    }
    if (params.from) {
      conditions.push(Prisma.sql`p."createdAt" >= ${new Date(params.from)}`);
    }
    if (params.to) {
      // A date-only `to` includes the full UTC calendar day, as in analytics.
      conditions.push(
        params.to.length === 10
          ? Prisma.sql`p."createdAt" < ${new Date(new Date(`${params.to}T00:00:00.000Z`).getTime() + 86_400_000)}`
          : Prisma.sql`p."createdAt" <= ${new Date(params.to)}`,
      );
    }
    const whereSql = conditions.length
      ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}`
      : Prisma.empty;

    // Sort columns and direction are whitelisted, never interpolated from input.
    const sortColumn = {
      createdAt: Prisma.sql`p."createdAt"`,
      escrowCount: Prisma.sql`COALESCE(e."escrowCount", 0)`,
      disputedCount: Prisma.sql`COALESCE(e."disputedCount", 0)`,
    }[params.sort ?? 'createdAt'];
    const direction =
      params.order === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;

    const [pageRows, countRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ address: string }>>`
        SELECT p."address"
        FROM "VendorProfile" p
        LEFT JOIN (
          SELECT "vendorAddress",
            COUNT(*) AS "escrowCount",
            COUNT(*) FILTER (WHERE "state" = 'DISPUTED') AS "disputedCount"
          FROM "Escrow"
          GROUP BY "vendorAddress"
        ) e ON e."vendorAddress" = p."address"
        ${whereSql}
        ORDER BY ${sortColumn} ${direction}, p."address" ASC
        LIMIT ${limit} OFFSET ${skip}
      `,
      this.prisma.$queryRaw<Array<{ total: bigint }>>`
        SELECT COUNT(*) AS total FROM "VendorProfile" p ${whereSql}
      `,
    ]);
    const total = Number(countRows[0]?.total ?? 0);

    const order = pageRows.map((row) => row.address);
    const profiles = await this.prisma.vendorProfile.findMany({
      where: { address: { in: order } },
    });
    const byAddress = new Map(profiles.map((v) => [v.address, v]));
    const vendors = order.flatMap((address) => {
      const vendor = byAddress.get(address);
      return vendor ? [vendor] : [];
    });

    const vendorAddresses = vendors.map((v) => v.address);
    const countsMap = await this.getEscrowCounts(vendorAddresses);

    const data = vendors.map((v) => {
      const stats = countsMap.get(v.address) ?? {
        escrowCount: 0,
        completedCount: 0,
        disputedCount: 0,
      };
      return {
        address: v.address,
        businessName: v.businessName,
        createdAt: v.createdAt,
        escrowCount: stats.escrowCount,
        completedCount: stats.completedCount,
        disputedCount: stats.disputedCount,
      };
    });

    const totalPages = Math.ceil(total / limit);

    return {
      data,
      total,
      page,
      limit,
      totalPages,
    };
  }

  private async getEscrowCounts(
    vendorAddresses: string[],
  ): Promise<
    Map<
      string,
      { escrowCount: number; completedCount: number; disputedCount: number }
    >
  > {
    const counts = new Map<
      string,
      { escrowCount: number; completedCount: number; disputedCount: number }
    >();
    for (const address of vendorAddresses) {
      counts.set(address, {
        escrowCount: 0,
        completedCount: 0,
        disputedCount: 0,
      });
    }

    if (vendorAddresses.length === 0) return counts;

    const grouped = await this.prisma.escrow.groupBy({
      by: ['vendorAddress', 'state'],
      where: { vendorAddress: { in: vendorAddresses } },
      _count: { _all: true },
    });

    for (const row of grouped) {
      const stats = counts.get(row.vendorAddress);
      if (!stats) continue;

      stats.escrowCount += row._count._all;
      if (row.state === 'COMPLETED' || row.state === 'RELEASED') {
        stats.completedCount += row._count._all;
      }
      if (row.state === 'DISPUTED') {
        stats.disputedCount += row._count._all;
      }
    }

    return counts;
  }

  /**
   * Issue #1418 — Searches vendors by address or business name.
   * Returns up to 10 matches. % and _ are matched literally.
   *
   * @param query Search term (3 to 100 characters)
   * @returns Up to 10 matching vendors with address and businessName
   */
  async searchVendors(
    query: string,
  ): Promise<Array<{ address: string; businessName: string }>> {
    const escaped = query.replace(/[%_]/g, '\\$&');
    const results = await this.prisma.vendorProfile.findMany({
      where: {
        OR: [
          { address: { contains: query, mode: 'insensitive' } },
          { businessName: { contains: escaped, mode: 'insensitive' } },
        ],
      },
      select: {
        address: true,
        businessName: true,
      },
      take: 10,
    });
    return results;
  }
}
