import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  HttpCode,
  HttpStatus,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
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
import { AdminGuard } from '../guards/admin.guard';
import { AuditLogService } from '../../audit-log/audit-log.service';
import { ResolveDisputeDto } from './dto/resolve-dispute.dto';
import { DisputeService } from './dispute.service';
import { AdminDisputesPaginatedResponseDto } from './dto/admin-disputes-paginated-response.dto';
import { AdminAuditLogPaginatedResponseDto } from './dto/admin-audit-log-paginated-response.dto';
import { EscrowResponseDto } from '../../escrow/dto/escrow-response.dto';
import { AdminDisputesQueryDto } from './dto/admin-disputes-query.dto';
import { AdminAuditLogQueryDto } from './dto/admin-audit-log-query.dto';
import { DisputeResponseDto } from '../../escrow/dto/dispute-response.dto';
import { PostDisputeMessageDto } from '../../dispute/dto/post-dispute-message.dto';
import { DisputeMessageResponseDto } from '../../dispute/dto/dispute-message-response.dto';
import { AdminDisputeStatsQueryDto } from './dto/admin-dispute-stats-query.dto';
import { AdminDisputeStatsResponseDto } from './dto/admin-dispute-stats-response.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtGuard, AdminGuard)
export class DisputeController {
  constructor(
    private readonly disputeService: DisputeService,
    private readonly auditLogService: AuditLogService,
  ) {}

  /**
   * Lists all disputes across all escrows with pagination.
   *
   * @param query Query filters and pagination parameters.
   * @returns Paginated list of disputes.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'List all disputes (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Paginated dispute list returned.',
    type: AdminDisputesPaginatedResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('disputes')
  async getDisputes(
    @Query() query: AdminDisputesQueryDto,
  ): ReturnType<DisputeService['getDisputes']> {
    return this.disputeService.getDisputes(query);
  }

  @ApiOperation({ summary: 'Get admin dispute workload statistics' })
  @ApiResponse({
    status: 200,
    description: 'Database-aggregated dispute statistics returned.',
    type: AdminDisputeStatsResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid date range.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('disputes/stats')
  getDisputeStats(
    @Query() query: AdminDisputeStatsQueryDto,
  ): ReturnType<DisputeService['getDisputeStats']> {
    return this.disputeService.getDisputeStats(query);
  }

  @ApiOperation({ summary: 'Get dispute detail (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Dispute and escrow detail returned.',
  })
  @ApiResponse({ status: 404, description: 'Dispute not found.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('disputes/:id')
  getDisputeDetail(
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<DisputeService['getDisputeDetail']> {
    return this.disputeService.getDisputeDetail(id);
  }

  /**
   * Resolves an open dispute by releasing funds to vendor or refunding buyer.
   *
   * @param id Unique identifier of the disputed escrow.
   * @param dto Resolution payload (RELEASE or REFUND).
   * @param admin Authenticated admin user performing the resolution.
   * @returns Updated escrow record reflecting resolution.
   * @throws BadRequestException if resolution value is invalid.
   * @throws NotFoundException if escrow is not found.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({
    summary: 'Resolve a dispute by releasing or refunding the escrow',
  })
  @ApiResponse({
    status: 200,
    description: 'Dispute resolved, escrow state updated.',
    type: EscrowResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Invalid resolution value.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Escrow not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Patch('dispute/:id/resolve')
  async resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveDisputeDto,
    @CurrentUser() admin: AuthUser,
  ): ReturnType<DisputeService['resolve']> {
    const result = await this.disputeService.resolve(
      id,
      dto.resolution,
      admin.address,
      dto.note,
    );
    await this.auditLogService.append({
      action: 'DISPUTE_RESOLVED',
      adminAddress: admin.address,
      entityType: 'escrow',
      entityId: id,
      details: { resolution: dto.resolution, noteProvided: Boolean(dto.note) },
    });
    return result;
  }

  /**
   * Marks an OPEN dispute as UNDER_REVIEW so other admins can see it has
   * been picked up (#1392).
   *
   * @param id Dispute id.
   * @param admin Authenticated admin taking the dispute.
   * @returns The updated dispute.
   * @throws NotFoundException if the dispute does not exist.
   * @throws ConflictException if the dispute is not OPEN.
   */
  @ApiOperation({ summary: 'Move an OPEN dispute to UNDER_REVIEW' })
  @ApiResponse({
    status: 200,
    description: 'Dispute moved to UNDER_REVIEW.',
    type: DisputeResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Dispute not found.' })
  @ApiResponse({ status: 409, description: 'Dispute is not OPEN.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Patch('disputes/:id/review')
  async markUnderReview(
    @Param('id') id: string,
    @CurrentUser() admin: AuthUser,
  ): ReturnType<DisputeService['markUnderReview']> {
    const dispute = await this.disputeService.markUnderReview(
      id,
      admin.address,
    );
    await this.auditLogService.append({
      action: 'DISPUTE_UNDER_REVIEW',
      adminAddress: admin.address,
      entityType: 'dispute',
      entityId: id,
      details: { escrowId: dispute.escrowId, previousStatus: 'OPEN' },
    });
    return dispute;
  }

  /**
   * Lists a dispute's message thread (#1395).
   *
   * @param id Dispute id.
   * @returns Messages, oldest first.
   * @throws NotFoundException if the dispute does not exist.
   */
  @ApiOperation({ summary: 'List messages in a dispute thread (admin)' })
  @ApiResponse({
    status: 200,
    description: 'Messages, oldest first.',
    type: [DisputeMessageResponseDto],
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Dispute not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get('disputes/:id/messages')
  async getDisputeMessages(
    @Param('id') id: string,
  ): ReturnType<DisputeService['getMessages']> {
    return this.disputeService.getMessages(id);
  }

  /**
   * Posts an admin message to a dispute thread (#1395).
   *
   * @param id Dispute id.
   * @param dto Message body.
   * @param admin Authenticated admin author.
   * @returns The stored message.
   * @throws NotFoundException if the dispute does not exist.
   * @throws ConflictException once the dispute is closed.
   */
  @ApiOperation({ summary: 'Post a message to a dispute thread (admin)' })
  @ApiResponse({
    status: 201,
    description:
      'Message stored. The buyer and vendor are emailed, at most once per thread per 10 minutes.',
    type: DisputeMessageResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Validation error.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Dispute not found.' })
  @ApiResponse({
    status: 409,
    description: 'Dispute is closed to new messages.',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Post('disputes/:id/messages')
  @HttpCode(HttpStatus.CREATED)
  async postDisputeMessage(
    @Param('id') id: string,
    @Body() dto: PostDisputeMessageDto,
    @CurrentUser() admin: AuthUser,
  ): ReturnType<DisputeService['postMessage']> {
    return this.disputeService.postMessage(id, admin.address, dto.body);
  }

  /**
   * Exports admin audit log entries matching filters as a CSV download.
   *
   * @param query Filtering parameters for audit log export.
   * @param res Express response object for setting download headers.
   * @returns CSV formatted audit log string.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Export admin audit log as CSV' })
  @ApiResponse({
    status: 200,
    description: 'CSV export of admin audit log returned.',
    content: { 'text/csv': {} },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Get('audit-log/export')
  async exportAuditLog(
    @Query() query: AdminAuditLogQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const csv = await this.auditLogService.exportCsv(query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="audit-log.csv"',
    );
    return csv;
  }

  /**
   * Retrieves paginated admin audit log records matching filters.
   *
   * @param query Filtering and pagination parameters for audit log.
   * @returns Paginated audit log records envelope.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Get admin audit log entries' })
  @ApiResponse({
    status: 200,
    description: 'Paginated audit log returned.',
    type: AdminAuditLogPaginatedResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('audit-log')
  async getAuditLog(
    @Query() query: AdminAuditLogQueryDto,
  ): ReturnType<AuditLogService['findAll']> {
    return this.auditLogService.findAll(query);
  }
}
