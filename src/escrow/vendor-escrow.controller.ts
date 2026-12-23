import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { EscrowService } from './escrow.service';
import { VendorEscrowsQueryDto } from './dto/vendor-escrows-query.dto';
import { VendorEscrowsPaginatedResponseDto } from './dto/vendor-escrows-paginated-response.dto';

@ApiTags('Vendor')
@ApiBearerAuth()
@Controller('vendor')
@UseGuards(JwtGuard)
export class VendorEscrowController {
  constructor(private readonly escrowService: EscrowService) {}

  /**
   * Returns a paginated list of escrows for the authenticated vendor.
   * Supports filtering by state, sorting by date or amount, and
   * pagination with configurable page size.
   *
   * @param query - Query parameters for filtering, sorting and pagination
   * @param user - Authenticated vendor
   * @returns Paginated escrow summary list with total count
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @authentication Requires valid SEP-10 JWT (vendor)
   */
  @ApiOperation({ summary: 'List all escrows for the authenticated vendor' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of vendor escrows returned.',
    type: VendorEscrowsPaginatedResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid query parameters.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Forbidden.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('escrows')
  async getEscrows(
    @Query() query: VendorEscrowsQueryDto,
    @CurrentUser() user: AuthUser,
    @Query('page') rawPage?: string,
  ): ReturnType<EscrowService['findVendorEscrows']> {
    if (query.cursor && rawPage !== undefined) {
      throw new BadRequestException('cursor and page cannot be combined');
    }
    return this.escrowService.findVendorEscrows(user.address, query);
  }

  /**
   * Exports the vendor's escrows as CSV, newest first, using the same filters
   * as the list. Capped at 10,000 rows; cells that could run as spreadsheet
   * formulas are escaped.
   */
  @ApiOperation({ summary: 'Export vendor escrows as CSV (max 10,000 rows)' })
  @ApiProduces('text/csv')
  @ApiResponse({
    status: 200,
    description: 'CSV file.',
    content: {
      'text/csv': {
        schema: {
          type: 'string',
          example:
            'id,itemName,itemRef,vendorNote,amount,currency,state,buyerAddress,createdAt,shippedAt,deliveredAt\n' +
            'escrow-1,Laptop,REF-001,Gift wrap requested,1000,USDC,FUNDED,GBUYER...,2026-01-01T00:00:00.000Z,,\n',
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'Invalid query parameters.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="escrows.csv"')
  @Get('escrows/export')
  async exportEscrows(
    @Query() query: VendorEscrowsQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<string> {
    return this.escrowService.exportVendorEscrowsCsv(user.address, query);
  }
}
