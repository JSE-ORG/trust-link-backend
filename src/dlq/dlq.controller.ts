import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { AdminGuard } from '../admin/guards/admin.guard';
import { DlqService } from './dlq.service';
import {
  FailedTransactionRecord,
  PaginatedFailedTransactions,
  DlqSummary,
} from './dlq.types';
import { ContractService } from '../stellar/contract.service';
import {
  AutoReleaseSourceNotConfiguredError,
  ConfigService,
} from '../config/config.service';
import { EscrowRepository } from '../escrow/escrow.repository';
import { ListFailedTransactionsQueryDto } from './dto/list-failed-transactions-query.dto';
import { AuditLogService } from '../audit-log/audit-log.service';

/**
 * Admin endpoints for reviewing and re-executing failed Stellar contract
 * submissions (#74).
 */
@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/dlq')
@UseGuards(JwtGuard, AdminGuard)
export class DlqController {
  /** Stellar address of the auto-release signing account used to replay `submitAutoRelease`. */
  constructor(
    private readonly dlq: DlqService,
    private readonly contract: ContractService,
    private readonly config: ConfigService,
    private readonly escrows: EscrowRepository,
    private readonly auditLog: AuditLogService,
  ) {}

  /**
   * Returns the auto-release signing address, translating the shared
   * "not configured" error into a 503 for this HTTP path (#672).
   *
   * The check itself lives in `ConfigService.requireAutoReleaseSourceAddress`
   * and is resolved on use, not at construction: `AUTO_RELEASE_SOURCE_ADDRESS`
   * is optional in `config.module.ts`, so a constructor throw would stop Nest
   * from instantiating this controller and take the whole app down. Here only
   * the replay endpoint degrades, and it does so with a clear 503.
   */
  private requireAutoReleaseSource(): string {
    try {
      return this.config.requireAutoReleaseSourceAddress();
    } catch (err) {
      if (err instanceof AutoReleaseSourceNotConfiguredError) {
        throw new ServiceUnavailableException(err.message);
      }
      throw err;
    }
  }

  /**
   * Lists failed contract transactions available for review and replay.
   *
   * @param query Filtering and pagination parameters (status, operation, escrowId, from, to, page, limit).
   * @returns Paginated failed transaction records.
   * @throws BadRequestException if query parameters are invalid or from is after to.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({
    summary:
      'List failed contract transactions available for review and replay',
  })
  @ApiResponse({
    status: 200,
    description: 'Failed transaction records returned.',
    type: PaginatedFailedTransactions,
  })
  @ApiResponse({ status: 400, description: 'Invalid query parameters.' })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Filter failed transactions by replay lifecycle status.',
    example: 'PENDING_REVIEW',
  })
  @ApiQuery({
    name: 'operation',
    required: false,
    description: 'Filter failed transactions by operation name.',
    example: 'submitAutoRelease',
  })
  @ApiQuery({
    name: 'escrowId',
    required: false,
    description: 'Filter failed transactions by escrow ID.',
    example: '9d9e2e16-0c78-4a84-9c8c-0f3a5eb2d4e3',
  })
  @ApiQuery({
    name: 'from',
    required: false,
    description: 'Earliest createdAt, inclusive (ISO 8601).',
    example: '2026-01-01',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    description:
      'Latest createdAt, inclusive (ISO 8601). A date without a time covers the whole day.',
    example: '2026-12-31',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number (default 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Maximum records per page (default 20, max 100)',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  list(
    @Query() query: ListFailedTransactionsQueryDto,
  ): Promise<PaginatedFailedTransactions> {
    return this.dlq.list(query);
  }

  /**
   * Exports all DLQ records matching the list filters as a CSV download.
   *
   * @param query Filters matching the DLQ list.
   * @param admin Authenticated administrator initiating the export.
   * @returns CSV file content.
   */
  @ApiOperation({ summary: 'Export DLQ records as CSV (admin only)' })
  @ApiProduces('text/csv')
  @ApiResponse({
    status: 200,
    description: 'CSV export of matching DLQ records.',
    content: { 'text/csv': {} },
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="dlq.csv"')
  @Get('export')
  async exportCsv(
    @Query() query: ListFailedTransactionsQueryDto,
    @CurrentUser() admin?: AuthUser,
  ): Promise<string> {
    const csv = await this.dlq.exportCsv(query);
    await this.auditLog.append({
      action: 'DLQ_EXPORTED',
      adminAddress: admin?.address ?? 'unknown',
      entityType: 'failed_transaction',
      entityId: 'export',
      details: {
        filters: {
          status: query.status ?? null,
          operation: query.operation ?? null,
          escrowId: query.escrowId ?? null,
          from: query.from ?? null,
          to: query.to ?? null,
        },
      },
    });
    return csv;
  }

  @ApiOperation({ summary: 'Get DLQ status summary counts (admin)' })
  @ApiResponse({
    status: 200,
    description: 'DLQ summary counts.',
    type: DlqSummary,
  })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get('summary')
  summary(): Promise<DlqSummary> {
    return this.dlq.summary();
  }

  /**
   * Retrieves details for a specific failed transaction record.
   *
   * @param id Unique identifier of the failed transaction record.
   * @returns Detailed failed transaction record.
   * @throws NotFoundException if the record is not found.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Get details for a failed transaction record' })
  @ApiResponse({
    status: 200,
    description: 'Failed transaction record returned.',
    type: FailedTransactionRecord,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({
    status: 404,
    description: 'Failed transaction record not found.',
  })
  @ApiParam({ name: 'id', example: 'abc123-def4-5678-90ab-cdef12345678' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 30, ttl: THROTTLE_WINDOW_MS } })
  @Get(':id')
  detail(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<FailedTransactionRecord> {
    return this.dlq.get(id);
  }

  /**
   * Re-executes the original failed operation.
   *
   * Today the only auto-retryable operation is auto-release; other operations
   * must be replayed manually. Either way the record is updated with the outcome.
   * Issue #953: Successful replays are logged to the audit trail.
   *
   * @param id Unique identifier of the failed transaction to replay.
   * @param admin Authenticated admin user initiating the replay.
   * @returns Updated failed transaction record marked as replayed.
   * @throws NotFoundException if the record is not found.
   * @throws ConflictException if the record is not in pending review status or contract escrow ID is missing.
   * @throws BadRequestException if the operation cannot be automatically replayed.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({ summary: 'Replay a failed on-chain transaction attempt' })
  @ApiResponse({
    status: 200,
    description: 'Replay request accepted and replay execution started.',
    type: FailedTransactionRecord,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({
    status: 404,
    description: 'Failed transaction record not found.',
  })
  @ApiResponse({
    status: 409,
    description: 'Failed transaction record is not in pending review status.',
  })
  @ApiParam({ name: 'id', example: 'abc123-def4-5678-90ab-cdef12345678' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Post(':id/replay')
  async replay(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin?: AuthUser,
  ): Promise<FailedTransactionRecord> {
    const record = await this.dlq.get(id);
    const result = await this.dlq.replay(record.id, async (r) => {
      if (r.operation === 'submitAutoRelease' && r.escrowId) {
        // `auto_release(env, escrow_id: u64)` takes the contract's own id.
        // The DLQ record carries the backend UUID, so it has to be translated
        // before replay; without a mapping there is no valid call to make.
        // Issue #844: the lookup goes through EscrowRepository so the
        // controller never reaches for PrismaService itself.
        const contractEscrowId = await this.escrows.findContractEscrowId(
          r.escrowId,
        );
        if (contractEscrowId === null) {
          throw new ConflictException(
            `Escrow "${r.escrowId}" has no contractEscrowId, so auto-release ` +
              `cannot be replayed on-chain.`,
          );
        }
        return this.contract.submitAutoRelease(
          contractEscrowId,
          this.requireAutoReleaseSource(),
        );
      }
      throw new BadRequestException(
        `Operation "${r.operation}" cannot be replayed automatically; replay manually.`,
      );
    });

    // Issue #953: Audit successful replay
    const adminAddress = admin?.address ?? 'unknown';
    await this.auditLog.append({
      action: 'DLQ_REPLAYED',
      adminAddress,
      entityType: 'failed_transaction',
      entityId: id,
      details: {
        txHash: result.lastReplayTxHash,
        operation: result.operation,
      },
    });

    return result;
  }

  /**
   * Abandons a failed transaction record and prevents future replay attempts.
   *
   * @param id Unique identifier of the failed transaction record to abandon.
   * @param admin Authenticated admin user abandoning the record.
   * @returns Updated failed transaction record marked as abandoned.
   * @throws NotFoundException if the record is not found.
   * @throws ConflictException if the record is not in pending review status.
   * @throws UnauthorizedException if authentication token is missing or invalid.
   * @throws ForbiddenException if caller is not an admin.
   */
  @ApiOperation({
    summary:
      'Abandon a failed transaction record and prevent future replay attempts',
  })
  @ApiResponse({
    status: 200,
    description: 'Failed transaction record abandoned.',
    type: FailedTransactionRecord,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({
    status: 404,
    description: 'Failed transaction record not found.',
  })
  @ApiResponse({
    status: 409,
    description: 'Failed transaction record is not in pending review status.',
  })
  @ApiParam({ name: 'id', example: 'abc123-def4-5678-90ab-cdef12345678' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @ApiResponse({ status: 500, description: 'Internal server error.' })
  @Throttle({ default: { limit: 5, ttl: THROTTLE_WINDOW_MS } })
  @Post(':id/abandon')
  async abandon(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() admin?: AuthUser,
  ): Promise<FailedTransactionRecord> {
    const result = await this.dlq.abandon(id);

    // Issue #953: Audit abandon action
    const adminAddress = admin?.address ?? 'unknown';
    await this.auditLog.append({
      action: 'DLQ_ABANDONED',
      adminAddress,
      entityType: 'failed_transaction',
      entityId: id,
      details: {
        operation: result.operation,
      },
    });

    return result;
  }
}
