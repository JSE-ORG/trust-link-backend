import {
  BadRequestException,
  Controller,
  forwardRef,
  Get,
  Inject,
  Optional,
  NotFoundException,
  Param,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { isValidStellarPublicKey } from '../stellar/key-validation';
import { ETagInterceptor } from '../common/interceptors/etag.interceptor';
import { EscrowRepository } from '../escrow/escrow.repository';
import { VendorProfileRepository } from './vendor-profile.repository';
import { VendorAccountDetailsRepository } from './vendor-account-details.repository';
import { PublicVendorProfileDto } from './dto/public-vendor-profile.dto';
import { CacheService } from '../cache/cache.service';
import { isValidVendorHandle } from './vendor-profile.constants';
import { ConfigService } from '@nestjs/config';

const PUBLIC_VENDOR_CACHE_TTL_SECONDS = 60;

@ApiTags('Vendors')
@Controller('vendors')
export class PublicVendorController {
  constructor(
    private readonly vendorProfileRepository: VendorProfileRepository,
    private readonly accountDetailsRepository: VendorAccountDetailsRepository,
    @Inject(forwardRef(() => EscrowRepository))
    private readonly escrowRepository: EscrowRepository,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  @ApiOperation({
    summary: 'Get public vendor profile for buyers',
    description:
      'Returns public trust signal data for a vendor: businessName, description, member since date, completed escrows count, dispute rate and median ship time. The vendor can be given either as a Stellar address or as their public handle (#1425).',
  })
  @ApiParam({
    name: 'addressOrHandle',
    description:
      'Stellar public address of the vendor, or the vendor public handle (case-insensitive).',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @ApiResponse({
    status: 200,
    description: 'Public vendor profile returned successfully.',
    type: PublicVendorProfileDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Neither a Stellar address nor a valid handle.',
  })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Get(':addressOrHandle')
  async getPublicProfile(
    @Param('addressOrHandle') addressOrHandle: string,
  ): Promise<PublicVendorProfileDto> {
    const address = await this.resolveAddress(addressOrHandle);

    const cacheKey = `public-vendor-profile:${address}`;
    const cached = await this.cache?.get<PublicVendorProfileDto>(cacheKey);
    if (cached) return cached;

    const vendor = await this.vendorProfileRepository.findByAddress(address);
    if (!vendor) {
      throw new NotFoundException(`Vendor with address ${address} not found`);
    }

    const [stats, accountDetails, medianShipHours] = await Promise.all([
      this.escrowRepository.getVendorPublicStats(address),
      this.accountDetailsRepository.findByVendorAddress(address),
      this.escrowRepository.getMedianShipHours(address),
    ]);

    // Get review statistics - lazy import to avoid circular dependency
    const { VendorReviewService } = await import('./vendor-review.service');
    const reviewService = new VendorReviewService(
      this.vendorProfileRepository.prisma,
    );
    const { averageRating, reviewCount } =
      await reviewService.getVendorAverageRating(address);

    const result = {
      businessName: vendor.businessName,
      description: vendor.description,
      logoUrl:
        vendor.logoUrl?.startsWith('https://') &&
        (!this.configService ||
          vendor.logoUrl.startsWith(
            String(
              this.configService.get('EVIDENCE_STORAGE_BASE_URL') ??
                'http://localhost:9000',
            ),
          ))
          ? vendor.logoUrl
          : null,
      websiteUrl:
        accountDetails?.websiteUrl?.startsWith('https://') === true
          ? accountDetails.websiteUrl
          : null,
      socialMediaLinks: (accountDetails?.socialMediaLinks ?? []).filter((url) =>
        url.startsWith('https://'),
      ),
      memberSince: vendor.createdAt,
      completedEscrows: stats.completedEscrows,
      disputeRate: stats.disputeRate,
      verified: accountDetails?.verificationStatus === 'VERIFIED',
      averageRating,
      reviewCount,
      medianShipHours,
    };
    await this.cache?.set(cacheKey, result, PUBLIC_VENDOR_CACHE_TTL_SECONDS);
    return result;
  }

  @ApiOperation({
    summary: 'Get public reviews for a vendor',
    description: 'Returns all reviews for a vendor, newest first, without buyer addresses.',
  })
  @ApiParam({
    name: 'address',
    description: 'Stellar public address of the vendor',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @ApiResponse({
    status: 200,
    description: 'Reviews returned successfully.',
  })
  @ApiResponse({ status: 400, description: 'Invalid Stellar address.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Get(':address/reviews')
  async getVendorReviews(@Param('address') address: string) {
    if (!address || !isValidStellarPublicKey(address)) {
      throw new BadRequestException('Invalid Stellar address');
    }

    // Verify vendor exists
    const vendor = await this.vendorProfileRepository.findByAddress(address);
    if (!vendor) {
      throw new NotFoundException(`Vendor with address ${address} not found`);
    }

    // Get reviews
    const { VendorReviewService } = await import('./vendor-review.service');
    const reviewService = new VendorReviewService(
      this.vendorProfileRepository.prisma,
    );
    return reviewService.getVendorReviews(address);
  }

  /**
   * Maps the route parameter to a vendor address (#1425). A Stellar address is
   * used as given. Anything else must be a handle, matched case-insensitively,
   * and an unknown handle is a 404.
   */
  private async resolveAddress(addressOrHandle: string): Promise<string> {
    if (addressOrHandle && isValidStellarPublicKey(addressOrHandle)) {
      return addressOrHandle;
    }

    const handle = (addressOrHandle ?? '').toLowerCase();
    if (!isValidVendorHandle(handle)) {
      throw new BadRequestException(
        'Invalid Stellar address or vendor handle',
      );
    }

    const vendor = await this.vendorProfileRepository.findByHandle(handle);
    if (!vendor) {
      throw new NotFoundException('Vendor not found');
    }
    return vendor.address;
  }
}
