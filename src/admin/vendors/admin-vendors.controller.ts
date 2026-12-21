import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { isValidStellarPublicKey } from '../../stellar/key-validation';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { VendorProfileRepository } from '../../vendor/vendor-profile.repository';
import { AdminVendorsQueryDto } from './dto/admin-vendors-query.dto';
import { AdminVendorsPaginatedResponseDto } from './dto/admin-vendors-response.dto';
import { AdminVendorDetailResponseDto } from './dto/admin-vendor-detail-response.dto';
import { adminVendorsToCsv } from './admin-vendors.csv';
import { AnalyticsService } from '../../vendor/analytics/analytics.service';
import { AnalyticsStatsResponse } from '../../vendor/analytics/analytics-stats.dto';
import { ChartDataResponse } from '../../vendor/analytics/analytics.dto';
import { ChartQueryDto } from '../../vendor/analytics/chart-query.dto';
import { AnalyticsStatsQueryDto } from '../../vendor/analytics/analytics-stats-query.dto';
import { VendorAccountDetailsRepository } from '../../vendor/vendor-account-details.repository';
import { VendorAccountDetailsResponseDto } from '../../vendor/dto/vendor-account-details-response.dto';
import { UpdateVendorVerificationDto } from './dto/update-vendor-verification.dto';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { AuthUser } from '../../auth/auth-user';
import { PrismaService } from '../../prisma/prisma.service';
import { HideReviewDto } from './dto/hide-review.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/vendors')
@UseGuards(JwtGuard, AdminGuard)
export class AdminVendorsController {
  constructor(
    private readonly vendorProfileRepository: VendorProfileRepository,
    private readonly analyticsService: AnalyticsService,
    private readonly accountDetailsRepository: VendorAccountDetailsRepository,
    private readonly auditLogService: AuditLogService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Lists registered vendors with aggregated escrow counts and pagination for admin inspection.
   *
   * @param query Admin vendor query and pagination criteria.
   * @returns Paginated list of vendor profiles.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'List vendors with escrow counts (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Paged list of vendors with aggregated escrow counts.',
    type: AdminVendorsPaginatedResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  listVendors(
    @Query() query: AdminVendorsQueryDto,
  ): Promise<AdminVendorsPaginatedResponseDto> {
    return this.vendorProfileRepository.listVendorsForAdmin(query);
  }

  /**
   * Issue #1421 — Retrieves top vendors by total volume or escrow count.
   *
   * @param query Sort order (volume/count) and limit.
   * @returns List of top vendors with aggregated stats.
   */
  @ApiOperation({ summary: 'Get top vendors by volume or count (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'List of top vendors.',
    type: [TopVendorResponseDto],
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('top')
  async getTopVendors(
    @Query() query: TopVendorsQueryDto,
  ): Promise<TopVendorResponseDto[]> {
    const sortBy = query.sortBy ?? 'volume';
    const limit = query.limit ?? 10;

    type VendorStatsRow = {
      address: string;
      businessName: string;
      totalVolume: number;
      escrowCount: bigint;
    };

    const orderByColumn = sortBy === 'volume' ? '"totalVolume"' : '"escrowCount"';

    const rows = await this.prisma.$queryRaw<VendorStatsRow[]>`
      SELECT
        v.address,
        v."businessName",
        COALESCE(SUM(e.amount), 0)::float AS "totalVolume",
        COUNT(e.id)::bigint AS "escrowCount"
      FROM "VendorProfile" v
      LEFT JOIN "Escrow" e ON e."vendorAddress" = v.address
      GROUP BY v.address, v."businessName"
      HAVING COUNT(e.id) > 0
      ORDER BY ${sortBy === 'volume' ? Prisma.raw('"totalVolume"') : Prisma.raw('"escrowCount"')} DESC
      LIMIT ${limit}
    `;

    return rows.map((row) => {
      const escrowCount = Number(row.escrowCount);
      return {
        address: row.address,
        businessName: row.businessName,
        totalVolume: row.totalVolume,
        escrowCount,
        averageEscrowAmount:
          escrowCount > 0 ? row.totalVolume / escrowCount : 0,
      };
    });
  }

  /**
   * Exports all matching admin vendor list rows as a CSV download.
   *
   * @param query Filters used by the vendor list. Pagination is ignored.
   * @returns CSV file content.
   */
  @ApiOperation({ summary: 'Export vendors as CSV (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'CSV export of matching vendors.',
    content: { 'text/csv': {} },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="vendors.csv"')
  @Get('export')
  async exportVendors(@Query() query: AdminVendorsQueryDto): Promise<string> {
    const vendors =
      await this.vendorProfileRepository.exportVendorsForAdmin(query);
    return adminVendorsToCsv(vendors);
  }

  /**
   * Retrieves an admin-safe profile and summary for one vendor.
   *
   * @param address Stellar public address of the vendor.
   * @returns Profile, notification preferences, and escrow counts.
   */
  @ApiOperation({ summary: 'Get vendor details (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Vendor details returned.',
    type: AdminVendorDetailResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid Stellar address.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get(':address')
  async getVendorDetails(
    @Param('address') address: string,
  ): Promise<AdminVendorDetailResponseDto> {
    if (!isValidStellarPublicKey(address)) {
      throw new BadRequestException(
        'Address must be a valid Stellar public key',
      );
    }

    const details =
      await this.vendorProfileRepository.findAdminVendorDetails(address);
    if (!details) {
      throw new NotFoundException('Vendor not found');
    }
    return details;
  }

  /**
   * Approves or rejects a vendor's verification request (#1380). Writes
   * verificationStatus/verifiedAt/kycStatus/kycCompletedAt on the vendor's
   * account details and records an audit log entry.
   *
   * @param address Stellar public address of the vendor.
   * @param dto Verification decision (VERIFIED or REJECTED).
   * @param admin Authenticated admin performing the decision.
   * @returns Updated vendor account details with masked sensitive fields.
   */
  @ApiOperation({ summary: 'Set vendor verification status (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Vendor verification status updated.',
    type: VendorAccountDetailsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid Stellar address or status.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Patch(':address/verification')
  async setVendorVerification(
    @Param('address') address: string,
    @Body() dto: UpdateVendorVerificationDto,
    @CurrentUser() admin: AuthUser,
  ): Promise<VendorAccountDetailsResponseDto> {
    if (!isValidStellarPublicKey(address)) {
      throw new BadRequestException(
        'Address must be a valid Stellar public key',
      );
    }
    await this.requireVendor(address);

    const verified = dto.status === 'VERIFIED';
    const now = new Date();
    const details = await this.accountDetailsRepository.upsert(address, {
      verificationStatus: dto.status,
      verifiedAt: verified ? now : null,
      kycStatus: verified ? 'COMPLETED' : 'REJECTED',
      kycCompletedAt: verified ? now : null,
    });

    await this.auditLogService.append({
      action: 'VENDOR_VERIFICATION_UPDATED',
      adminAddress: admin.address,
      entityType: 'vendor',
      entityId: address,
      details: { verificationStatus: dto.status },
    });

    return VendorAccountDetailsResponseDto.fromRecord(details);
  }

  /**
   * Retrieves transaction analytics summary for a specific vendor.
   *
   * @param address Stellar address of the vendor.
   * @param query Optional inclusive createdAt range (from/to).
   * @returns Transaction statistics for the specified vendor.
   * @throws BadRequestException if the address is malformed or from is after to.
   * @throws NotFoundException if the vendor does not exist.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({
    summary: "Get a vendor's transaction analytics (admin only)",
  })
  @ApiResponse({
    status: 200,
    description: 'Vendor analytics returned.',
    type: AnalyticsStatsResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid Stellar address or date range.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get(':address/analytics')
  async getVendorAnalytics(
    @Param('address') address: string,
    @Query() query: AnalyticsStatsQueryDto,
  ): Promise<AnalyticsStatsResponse> {
    if (
      query?.from &&
      query?.to &&
      new Date(query.from).getTime() > new Date(query.to).getTime()
    ) {
      throw new BadRequestException('from must not be after to');
    }
    await this.requireVendor(address);
    return this.analyticsService.getTransactionStats(address, query);
  }

  /**
   * Retrieves volume chart data for a specific vendor across a timeframe.
   *
   * @param address Stellar address of the vendor.
   * @param query Chart query containing days, timezone, interval, or date range.
   * @param rawDays Query param for days.
   * @param rawTimezone Query param for timezone override.
   * @returns Chart data with volume series and totals.
   * @throws BadRequestException if the address is malformed, or from/to range is invalid or combined with days.
   * @throws NotFoundException if the vendor does not exist.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: "Get a vendor's analytics chart (admin only)" })
  @ApiResponse({
    status: 200,
    description: 'Vendor chart data returned.',
    type: ChartDataResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid Stellar address or chart query.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiQuery({ name: 'days', required: false, example: 30 })
  @ApiQuery({ name: 'timezone', required: false, example: 'UTC' })
  @ApiQuery({
    name: 'interval',
    required: false,
    enum: ['day', 'week', 'month'],
  })
  @ApiQuery({ name: 'from', required: false, example: '2026-01-01' })
  @ApiQuery({ name: 'to', required: false, example: '2026-01-31' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get(':address/analytics/chart')
  async getVendorAnalyticsChart(
    @Param('address') address: string,
    @Query() query: ChartQueryDto,
    @Query('days') rawDays?: string,
    @Query('timezone') rawTimezone?: string,
  ): Promise<ChartDataResponse> {
    await this.requireVendor(address);

    const hasRange = Boolean(query?.from || query?.to);
    if (hasRange) {
      if (rawDays !== undefined) {
        throw new BadRequestException('from/to cannot be combined with days');
      }
      if (!query?.from || !query?.to) {
        throw new BadRequestException('from and to must both be provided');
      }
      if (query.from > query.to) {
        throw new BadRequestException('from must not be after to');
      }
      const spanDays =
        Math.round(
          (Date.parse(query.to) - Date.parse(query.from)) / 86_400_000,
        ) + 1;
      if (spanDays > 366) {
        throw new BadRequestException('from/to must span at most 366 days');
      }
    }

    let timezone = rawTimezone;
    if (!timezone) {
      const details =
        await this.accountDetailsRepository.findByVendorAddress(address);
      timezone = details?.timezone ?? query?.timezone ?? 'UTC';
    }

    return this.analyticsService.getDailyVolumeChart(
      address,
      query?.days ?? 30,
      timezone,
      query?.interval ?? 'day',
      hasRange ? { from: query.from!, to: query.to! } : undefined,
    );
  }

  /**
   * Hides a vendor review from public display (#1416).
   * Sets hiddenAt timestamp and stores the reason. Hidden reviews are excluded
   * from the public list and average rating calculation.
   *
   * @param id Review ID to hide
   * @param dto Hide reason (required)
   * @param admin Authenticated admin performing the action
   * @returns Updated review record
   * @throws NotFoundException if review does not exist
   * @throws BadRequestException if review is already hidden
   * @throws UnauthorizedException if authentication token is missing or invalid
   * @throws ForbiddenException if caller is not an admin
   */
  @ApiOperation({ summary: 'Hide a vendor review (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Review hidden successfully.',
  })
  @ApiResponse({ status: 400, description: 'Review already hidden.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Review not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Post('reviews/:id/hide')
  async hideReview(
    @Param('id') id: string,
    @Body() dto: HideReviewDto,
    @CurrentUser() admin: AuthUser,
  ) {
    const review = await this.prisma.vendorReview.findUnique({
      where: { id },
    });

    if (!review) {
      throw new NotFoundException('Review not found');
    }

    if (review.hiddenAt) {
      throw new BadRequestException('Review is already hidden');
    }

    const updated = await this.prisma.vendorReview.update({
      where: { id },
      data: {
        hiddenAt: new Date(),
        hiddenReason: dto.reason,
      },
    });

    await this.auditLogService.append({
      action: 'REVIEW_HIDDEN',
      adminAddress: admin.address,
      entityType: 'review',
      entityId: id,
      details: { reason: dto.reason },
    });

    return updated;
  }

  /**
   * Restores a hidden vendor review (#1416).
   * Clears hiddenAt and hiddenReason, making the review visible in the public
   * list and included in average rating calculations.
   *
   * @param id Review ID to restore
   * @param admin Authenticated admin performing the action
   * @returns Updated review record
   * @throws NotFoundException if review does not exist
   * @throws BadRequestException if review is not currently hidden
   * @throws UnauthorizedException if authentication token is missing or invalid
   * @throws ForbiddenException if caller is not an admin
   */
  @ApiOperation({ summary: 'Restore a hidden vendor review (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Review restored successfully.',
  })
  @ApiResponse({ status: 400, description: 'Review is not hidden.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Review not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Post('reviews/:id/restore')
  async restoreReview(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
  ) {
    const review = await this.prisma.vendorReview.findUnique({
      where: { id },
    });

    if (!review) {
      throw new NotFoundException('Review not found');
    }

    if (!review.hiddenAt) {
      throw new BadRequestException('Review is not hidden');
    }

    const updated = await this.prisma.vendorReview.update({
      where: { id },
      data: {
        hiddenAt: null,
        hiddenReason: null,
      },
    });

    await this.auditLogService.append({
      action: 'REVIEW_RESTORED',
      adminAddress: admin.address,
      entityType: 'review',
      entityId: id,
      details: {},
    });

    return updated;
  }

  private async requireVendor(address: string): Promise<void> {
    if (!address || !isValidStellarPublicKey(address)) {
      throw new BadRequestException('Invalid Stellar address');
    }
    const vendor = await this.vendorProfileRepository.findByAddress(address);
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
  }
}
