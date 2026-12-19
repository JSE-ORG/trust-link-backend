import {
  Body,
  Controller,
  Param,
  Put,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiOkResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { VendorReviewService } from './vendor-review.service';
import { VendorReplyDto } from './dto/vendor-reply.dto';
import { ReviewResponseDto } from './dto/review-response.dto';
import { ErrorResponseDto } from '../common/dto/error-response.dto';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';

@ApiTags('Vendor')
@ApiBearerAuth()
@UseGuards(JwtGuard)
@Controller('vendor')
export class VendorController {
  constructor(private readonly reviewService: VendorReviewService) {}

  /**
   * Reply to a review as a vendor.
   * Only the vendor who owns the reviewed escrow can reply.
   * Replies can be edited within 7 days of posting.
   *
   * @param reviewId - ID of the review to reply to
   * @param dto - Reply text (max 500 characters, sanitized)
   * @param user - Authenticated vendor making the request
   * @returns Updated review with vendor reply
   * @throws NotFoundException if review not found or not owned by vendor
   * @throws ForbiddenException if editing window (7 days) has expired
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   * @rateLimit 10 requests per 60 seconds
   */
  @ApiOperation({
    summary: 'Reply to a review',
    description:
      'Vendors can reply to reviews of their escrows. Replies can be edited within 7 days.',
  })
  @ApiOkResponse({
    description: 'Reply saved successfully.',
    type: ReviewResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — reply edit window expired.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Review not found.',
    type: ErrorResponseDto,
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests.',
    type: ErrorResponseDto,
  })
  @Put('reviews/:id/reply')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  async replyToReview(
    @Param('id') reviewId: string,
    @Body() dto: VendorReplyDto,
    @CurrentUser() user: AuthUser,
  ): Promise<ReviewResponseDto> {
    return this.reviewService.replyToReview(reviewId, user.address, dto);
  }
}
