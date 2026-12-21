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
  ) {}

  @ApiOperation({
    summary: 'Get public vendor profile for buyers',
    description:
      'Returns public trust signal data for a vendor: businessName, description, member since date, completed escrows count and dispute rate.',
  })
  @ApiParam({
    name: 'address',
    description: 'Stellar public address of the vendor',
    example: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  })
  @ApiResponse({
    status: 200,
    description: 'Public vendor profile returned successfully.',
    type: PublicVendorProfileDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid Stellar address.' })
  @ApiResponse({ status: 404, description: 'Vendor not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Get(':address')
  @UseInterceptors(ETagInterceptor)
  async getPublicProfile(
    @Param('address') address: string,
  ): Promise<PublicVendorProfileDto> {
    if (!address || !isValidStellarPublicKey(address)) {
      throw new BadRequestException('Invalid Stellar address');
    }

    const cacheKey = `public-vendor-profile:${address}`;
    const cached = await this.cache?.get<PublicVendorProfileDto>(cacheKey);
    if (cached) return cached;

    const vendor = await this.vendorProfileRepository.findByAddress(address);
    if (!vendor) {
      throw new NotFoundException(`Vendor with address ${address} not found`);
    }

    const [stats, accountDetails] = await Promise.all([
      this.escrowRepository.getVendorPublicStats(address),
      this.accountDetailsRepository.findByVendorAddress(address),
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
      memberSince: vendor.createdAt,
      completedEscrows: stats.completedEscrows,
      disputeRate: stats.disputeRate,
      verified: accountDetails?.verificationStatus === 'VERIFIED',
      awayUntil: vendor.awayUntil,
      awayMessage: vendor.awayMessage,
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
}
