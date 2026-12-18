import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { CreateVendorProfileDto } from './dto/create-vendor-profile.dto';
import { UpdateVendorProfileDto } from './dto/update-vendor-profile.dto';
import { UpdateNotificationPreferencesDto } from './dto/update-notification-preferences.dto';
import { VendorProfileResponseDto } from './dto/vendor-profile-response.dto';
import { NotificationPreferencesResponseDto } from './dto/notification-preferences-response.dto';
import { UpdateNotificationPreferencesResponseDto } from './dto/update-notification-preferences-response.dto';
import { VendorNotificationsQueryDto } from './dto/vendor-notifications-query.dto';
import { VendorNotificationHistoryPaginatedResponseDto } from './dto/vendor-notification-history-response.dto';
import { VendorProfileService } from './vendor-profile.service';

@ApiTags('Vendor')
@ApiBearerAuth()
@Controller('vendor/profile')
@UseGuards(JwtGuard)
export class VendorProfileController {
  constructor(private readonly vendorProfileService: VendorProfileService) {}

  /**
   * Creates a new vendor profile for the authenticated user.
   *
   * @param dto - Profile details including business name and optional contact info
   * @param user - Authenticated vendor
   * @returns Created vendor profile
   * @throws BadRequestException if business name is invalid
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Create vendor profile' })
  @ApiResponse({
    status: 201,
    description: 'Vendor profile created.',
    type: VendorProfileResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid profile data.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Post()
  @HttpCode(HttpStatus.CREATED)
  create(
    @Body() dto: CreateVendorProfileDto,
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['createProfile']> {
    return this.vendorProfileService.createProfile(user.address, dto);
  }

  /**
   * Returns the vendor profile for the authenticated user.
   *
   * @param user - Authenticated vendor
   * @returns Vendor profile record
   * @throws NotFoundException if profile does not exist
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Get current vendor profile' })
  @ApiResponse({
    status: 200,
    description: 'Vendor profile returned.',
    type: VendorProfileResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 404, description: 'Profile not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  get(
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['getProfile']> {
    return this.vendorProfileService.getProfile(user.address);
  }

  /**
   * Creates or replaces the vendor profile for the authenticated user.
   * If a profile already exists it is fully replaced.
   *
   * @param dto - Full profile details
   * @param user - Authenticated vendor
   * @returns Upserted vendor profile
   * @throws BadRequestException if profile data is invalid
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Create or replace vendor profile' })
  @ApiResponse({
    status: 200,
    description: 'Vendor profile upserted.',
    type: VendorProfileResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid profile data.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Put()
  @HttpCode(HttpStatus.OK)
  upsert(
    @Body() dto: CreateVendorProfileDto,
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['upsertProfile']> {
    return this.vendorProfileService.upsertProfile(user.address, dto);
  }

  /**
   * Partially updates the vendor profile. Only provided fields are changed.
   *
   * @param dto - Partial profile update payload
   * @param user - Authenticated vendor
   * @returns Updated vendor profile
   * @throws BadRequestException if update data is invalid
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Partially update vendor profile' })
  @ApiResponse({
    status: 200,
    description: 'Vendor profile updated.',
    type: VendorProfileResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid update payload.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Patch()
  update(
    @Body() dto: UpdateVendorProfileDto,
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['updateProfile']> {
    return this.vendorProfileService.updateProfile(user.address, dto);
  }

  /**
   * Returns the notification preferences for the authenticated vendor.
   *
   * @param user - Authenticated vendor
   * @returns Current notification preferences
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Get vendor notification preferences' })
  @ApiResponse({
    status: 200,
    description: 'Notification preferences returned.',
    type: NotificationPreferencesResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('notifications')
  getNotifications(
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['getNotificationPreferences']> {
    return this.vendorProfileService.getNotificationPreferences(user.address);
  }

  /**
   * Updates the notification preferences for the authenticated vendor.
   *
   * @param dto - Updated notification preferences
   * @param user - Authenticated vendor
   * @returns Updated notification preferences
   * @throws BadRequestException if preferences payload is invalid
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'Update vendor notification preferences' })
  @ApiResponse({
    status: 200,
    description: 'Notification preferences updated.',
    type: UpdateNotificationPreferencesResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid preferences payload.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Patch('notifications')
  @HttpCode(HttpStatus.OK)
  updateNotifications(
    @Body() dto: UpdateNotificationPreferencesDto,
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorProfileService['updateNotificationPreferences']> {
    return this.vendorProfileService.updateNotificationPreferences(
      user.address,
      dto,
    );
  }

  @ApiOperation({ summary: 'Get vendor notification history' })
  @ApiResponse({
    status: 200,
    description: 'Paginated notification history for the authenticated vendor.',
    type: VendorNotificationHistoryPaginatedResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('notifications/history')
  getNotificationHistory(
    @CurrentUser() user: AuthUser,
    @Query() query: VendorNotificationsQueryDto,
  ): ReturnType<VendorProfileService['getNotificationHistory']> {
    return this.vendorProfileService.getNotificationHistory(
      user.address,
      query,
    );
  }
}
