import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { AuthUser } from '../../auth/auth-user';
import type { TrackingRefreshResult } from '../../workers/tracking-poll.worker';
import { AdminEscrowTrackingService } from './admin-escrow-tracking.service';
import { AdminGuard } from '../guards/admin.guard';
import { AdminEscrowsService } from './admin-escrows.service';
import { AdminEscrowsQueryDto } from './dto/admin-escrows-query.dto';
import { EscrowTimelineEntryDto } from './dto/escrow-timeline-entry.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtGuard, AdminGuard)
export class AdminEscrowsController {
  constructor(
    private readonly adminEscrows: AdminEscrowsService,
    private readonly escrowTracking: AdminEscrowTrackingService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Lists escrows across all buyers and vendors with pagination and filters.
   *
   * @param query Admin escrow filtering and pagination parameters.
   * @returns Paginated list of escrows.
   * @throws BadRequestException if query parameters fail validation.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'List escrows (admin only)' })
  @ApiResponse({ status: 200, description: 'Paginated list of escrows.' })
  @ApiResponse({ status: 400, description: 'Invalid query parameters.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('escrows')
  async list(
    @Query() query: AdminEscrowsQueryDto,
  ): ReturnType<AdminEscrowsService['list']> {
    return this.adminEscrows.list(query);
  }

  /**
   * Exports matching escrows as a CSV file download.
   *
   * @param query Query filters matching the escrows to export.
   * @returns CSV file content.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Export escrows as CSV (admin only)' })
  @ApiResponse({ status: 200, description: 'CSV of matching escrows.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="escrows.csv"')
  @Get('escrows/export')
  async exportCsv(@Query() query: AdminEscrowsQueryDto): Promise<string> {
    return this.adminEscrows.exportCsv(query);
  }

  /**
   * Retrieves a single escrow along with its dispute details, if any.
   *
   * @param id Unique identifier of the escrow.
   * @returns Escrow record and optional dispute information.
   * @throws NotFoundException if the escrow is not found.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Get one escrow with its dispute (admin only)' })
  @ApiResponse({ status: 200, description: 'Escrow and its dispute, if any.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('escrows/:id')
  async get(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): ReturnType<AdminEscrowsService['get']> {
    return this.adminEscrows.get(id);
  }

  /**
   * Returns a unified oldest-first timeline for a single escrow combining
   * state transitions, notifications, dispute open/resolution milestones, and
   * admin audit log entries without buyer contact details.
   *
   * @param id Unique identifier of the escrow.
   * @returns Chronological timeline entries, oldest first.
   * @throws BadRequestException if id is not a valid UUID.
   * @throws NotFoundException if the escrow is not found.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Get timeline for one escrow (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Chronological escrow timeline, oldest first.',
    type: [EscrowTimelineEntryDto],
  })
  @ApiResponse({ status: 400, description: 'Invalid escrow id.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('escrows/:id/timeline')
  async getTimeline(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): ReturnType<AdminEscrowsService['getTimeline']> {
    return this.adminEscrows.getTimeline(id);
  }

  /**
   * #1379 — Refreshes one escrow's tracking now, using the same processing as
   * the tracking poll: stores new checkpoints, raises delay/stall alerts and
   * records delivery on-chain when the carrier reports DELIVERED.
   *
   * @param id Unique identifier of the escrow.
   * @returns The carrier status and the escrow state before and after.
   * @throws NotFoundException if the escrow is not found.
   * @throws ConflictException if the escrow is not SHIPPED, has no tracking
   *   id, or is not yet linked to its on-chain escrow.
   * @throws BadGatewayException if the carrier lookup or delivery recording fails.
   */
  @ApiOperation({ summary: 'Refresh tracking for one escrow (admin only)' })
  @ApiResponse({ status: 200, description: 'Carrier status after refresh.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({
    status: 409,
    description: 'Escrow is not SHIPPED or has no tracking id.',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 502, description: 'Carrier lookup failed.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Post('escrows/:id/tracking/refresh')
  @HttpCode(HttpStatus.OK)
  async refreshTracking(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<TrackingRefreshResult> {
    return this.escrowTracking.refresh(id, user.address);
  }

  /**
   * Issue #1419 — Creates an internal admin note on an escrow.
   *
   * @param id Unique identifier of the escrow.
   * @param dto Note content.
   * @param user Authenticated admin.
   * @returns Created admin note.
   * @throws NotFoundException if the escrow is not found.
   */
  @ApiOperation({ summary: 'Add internal note on escrow (admin only)' })
  @ApiResponse({
    status: 201,
    description: 'Admin note created.',
    type: AdminNoteResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Post('escrows/:id/notes')
  async createNote(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateAdminNoteDto,
    @CurrentUser() user: AuthUser,
  ): Promise<AdminNoteResponseDto> {
    // Verify escrow exists
    await this.adminEscrows.get(id);

    const note = await this.prisma.adminNote.create({
      data: {
        escrowId: id,
        adminAddress: user.address,
        note: dto.note,
      },
    });

    return AdminNoteResponseDto.fromRecord(note);
  }

  /**
   * Issue #1419 — Retrieves all internal admin notes for an escrow.
   *
   * @param id Unique identifier of the escrow.
   * @returns List of admin notes, ordered by creation time (newest first).
   * @throws NotFoundException if the escrow is not found.
   */
  @ApiOperation({ summary: 'Get all notes for an escrow (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'List of admin notes.',
    type: [AdminNoteResponseDto],
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('escrows/:id/notes')
  async getNotes(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdminNoteResponseDto[]> {
    // Verify escrow exists
    await this.adminEscrows.get(id);

    const notes = await this.prisma.adminNote.findMany({
      where: { escrowId: id },
      orderBy: { createdAt: 'desc' },
    });

    return notes.map(AdminNoteResponseDto.fromRecord);
  }
}
