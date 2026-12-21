import {
  BadRequestException,
  Controller,
  Get,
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
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { AdminSearchService } from './admin-search.service';
import { AdminSearchResponseDto } from './dto/admin-search-response.dto';

/**
 * Issue #1418 — Global admin search across escrows, vendors and disputes.
 *
 * GET /admin/search?q= returns up to 10 matches per kind:
 * - escrows (id, tracking id, item ref)
 * - vendors (address, business name)
 * - disputes (escrow id)
 *
 * % and _ are matched literally (escaped in SQL LIKE).
 */
@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/search')
@UseGuards(JwtGuard, AdminGuard)
export class AdminSearchController {
  constructor(private readonly searchService: AdminSearchService) {}

  /**
   * Searches across escrows, vendors and disputes.
   *
   * @param q Search query (3 to 100 characters)
   * @returns Matching results grouped by kind
   * @throws BadRequestException if q is too short or too long
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @throws ForbiddenException if caller is not an admin
   * @authentication Requires valid SEP-10 JWT (admin only)
   */
  @ApiOperation({
    summary: 'Search across escrows, vendors and disputes (admin only)',
  })
  @ApiQuery({
    name: 'q',
    required: true,
    description: 'Search query (3 to 100 characters)',
    example: 'SKU-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Search results returned.',
    type: AdminSearchResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Query too short or too long.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  async search(@Query('q') q: string): Promise<AdminSearchResponseDto> {
    if (!q || q.length < 3) {
      throw new BadRequestException('Query must be at least 3 characters');
    }
    if (q.length > 100) {
      throw new BadRequestException('Query must be at most 100 characters');
    }
    return this.searchService.search(q);
  }
}
