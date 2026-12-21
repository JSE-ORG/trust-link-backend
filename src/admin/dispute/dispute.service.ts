import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { buildPaginatedEnvelope } from '../../common/pagination/pagination.helper';
import {
  DisputeMessageRecord,
  DisputeRecord,
  DisputeState,
  EscrowRecord,
} from '../../prisma/prisma.service';
import { DisputeMessageService } from '../../dispute/dispute-message.service';
import { EscrowRepository } from '../../escrow/escrow.repository';
import { DisputeRepository } from '../../dispute/dispute.repository';
import { ContractService } from '../../stellar/contract.service';
import { ConfigService } from '../../config/config.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { resolveDateRange } from '../../common/date-range';
import type { AdminDisputeStatsResponseDto } from './dto/admin-dispute-stats-response.dto';

@Injectable()
export class DisputeService {
  private readonly logger = new Logger(DisputeService.name);

  constructor(
    private readonly escrowRepository: EscrowRepository,
    private readonly contractService: ContractService,
    private readonly disputeRepository: DisputeRepository,
    private readonly configService: ConfigService,
    private readonly notificationsService: NotificationsService,
    private readonly disputeMessageService: DisputeMessageService,
  ) {}

  /**
   * Returns the contract admin address, or throws.
   *
   * `resolve_dispute` calls `caller.require_auth()` and the contract only
   * accepts an authorised resolver, so this is the address the call has to be
   * made and signed with. Resolved on use rather than in the constructor so an
   * unset value fails this path instead of application boot.
   */
  private requireAdminAddress(): string {
    const address = this.configService.get<string>('ADMIN_ADDRESS');
    if (!address) {
      throw new ConflictException(
        'ADMIN_ADDRESS is not configured; cannot resolve disputes on-chain.',
      );
    }
    return address;
  }

  /**
   * Retrieves a paginated list of disputes matching optional status criteria.
   *
   * @param query Pagination and filtering parameters.
   * @returns Paginated disputes envelope.
   */
  async getDisputes(query: {
    status?: string;
    vendorAddress?: string;
    buyerAddress?: string;
    reason?: string;
    from?: string;
    to?: string;
    sort?: 'createdAt' | 'amount' | 'asc' | 'desc';
    direction?: 'asc' | 'desc';
    minAmount?: number;
    page?: number;
    limit?: number;
  }): Promise<{
    data: Array<DisputeRecord & { ageHours: number }>;
    total: number;
    page: number;
    limit: number;
    totalPages: number;
    hasNextPage: boolean;
  }> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const fromDate = query.from ? new Date(query.from) : undefined;
    const isDateOnlyTo = Boolean(
      query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to),
    );
    const toExclusive =
      query.to && isDateOnlyTo
        ? new Date(new Date(`${query.to}T00:00:00.000Z`).getTime() + 86_400_000)
        : undefined;
    const toInclusive =
      query.to && !isDateOnlyTo ? new Date(query.to) : undefined;

    const rangeEnd = toExclusive
      ? new Date(toExclusive.getTime() - 1)
      : toInclusive;
    if (fromDate && rangeEnd && fromDate > rangeEnd) {
      throw new BadRequestException(
        'Invalid date range: "from" must not be after "to".',
      );
    }

    const where: Prisma.DisputeWhereInput = {};
    const escrowFilter: Prisma.EscrowWhereInput = {};
    if (query.status) {
      where.status = query.status;
    }
    if (query.reason) {
      where.reason = query.reason;
    }
    if (query.vendorAddress) {
      escrowFilter.vendorAddress = query.vendorAddress;
    }
    if (query.buyerAddress) {
      escrowFilter.buyerAddress = query.buyerAddress;
    }
    if (query.minAmount !== undefined) {
      escrowFilter.amount = { gte: query.minAmount };
    }
    if (Object.keys(escrowFilter).length > 0) {
      where.escrow = escrowFilter;
    }
    if (fromDate || toExclusive || toInclusive) {
      where.createdAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toExclusive ? { lt: toExclusive } : {}),
        ...(toInclusive ? { lte: toInclusive } : {}),
      };
    }

    const hasFilters = Object.keys(where).length > 0;
    const effectiveWhere = hasFilters ? where : undefined;
    const legacyDirection =
      query.sort === 'asc' || query.sort === 'desc' ? query.sort : undefined;
    const sortDirection: 'asc' | 'desc' =
      query.direction ?? legacyDirection ?? 'desc';
    const sortField = query.sort === 'amount' ? 'amount' : 'createdAt';

    const [data, total] = await Promise.all([
      this.disputeRepository.findMany({
        where: effectiveWhere,
        orderBy:
          sortField === 'amount'
            ? { escrow: { amount: sortDirection } }
            : { createdAt: sortDirection },
        skip,
        take: limit,
      }),
      this.disputeRepository.count(effectiveWhere),
    ]);
    const now = Date.now();
    return buildPaginatedEnvelope(
      data.map((dispute) => ({
        ...dispute,
        ageHours: Math.max(
          0,
          Number(((now - dispute.createdAt.getTime()) / 3_600_000).toFixed(2)),
        ),
      })),
      total,
      page,
      limit,
    );
  }

  /** Returns database-aggregated dispute workload and resolution metrics. */
  async getDisputeStats(query: {
    from?: string;
    to?: string;
  }): Promise<AdminDisputeStatsResponseDto> {
    return this.disputeRepository.getStats(
      resolveDateRange(query.from, query.to),
      new Date(),
    );
  }

  /** Returns the complete dispute context for the admin detail view. */
  async getDisputeDetail(disputeId: string): Promise<{
    escrow: EscrowRecord;
    dispute: DisputeRecord;
  }> {
    const dispute = await this.disputeRepository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }
    const detail = await this.escrowRepository.findByIdWithDispute(
      dispute.escrowId,
    );
    if (!detail) {
      throw new NotFoundException('Escrow for dispute not found');
    }
    return { ...detail, dispute };
  }

  /**
   * Moves an `OPEN` dispute to `UNDER_REVIEW` and records which admin picked
   * it up (#1392). The status check and the write are one conditional update,
   * so two admins cannot both claim the same dispute.
   *
   * @throws NotFoundException if the dispute does not exist.
   * @throws ConflictException if the dispute is not `OPEN`.
   */
  async markUnderReview(
    disputeId: string,
    adminAddress: string,
  ): Promise<DisputeRecord> {
    const dispute = await this.disputeRepository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }
    if (dispute.status !== 'OPEN') {
      throw new ConflictException(
        `Only OPEN disputes can be moved to UNDER_REVIEW (current: ${dispute.status})`,
      );
    }
    const moved = await this.disputeRepository.updateIfStatus(
      disputeId,
      ['OPEN'],
      {
        status: 'UNDER_REVIEW',
        reviewedBy: adminAddress,
        reviewStartedAt: new Date(),
      },
    );
    if (!moved) {
      throw new ConflictException('Dispute is no longer OPEN');
    }
    const updated = await this.disputeRepository.findById(disputeId);
    if (!updated) {
      throw new NotFoundException('Dispute not found');
    }
    return updated;
  }

  /**
   * Resolves a dispute by submitting the contract action and finalizing escrow state.
   *
   * The dispute row records the outcome, the optional admin note and the
   * resolving admin in the same update that sets `RESOLVED` (#1393).
   */
  async resolve(
    escrowId: string,
    resolution: 'RELEASE' | 'REFUND',
    adminAddress: string,
    note?: string,
  ): Promise<EscrowRecord> {
    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      throw new NotFoundException('Escrow not found');
    }

    if (escrow.state === 'COMPLETED' || escrow.state === 'REFUNDED') {
      throw new ConflictException('Dispute has already been resolved');
    }

    if (escrow.state !== 'DISPUTED') {
      throw new ConflictException('Escrow is not currently disputed');
    }

    // `resolve_dispute(env, caller: Address, escrow_id: u64, resolution)`
    // addresses the escrow by the contract's own id, and require_auth()s the
    // caller. Without the mapping there is no valid on-chain call to make.
    if (escrow.contractEscrowId === null) {
      throw new ConflictException(
        'Escrow has no contractEscrowId, so the dispute cannot be resolved on-chain.',
      );
    }

    await this.contractService.resolveDispute(
      escrow.contractEscrowId,
      resolution,
      this.requireAdminAddress(),
    );

    const dispute = await this.disputeRepository.findFirst({
      where: {
        escrowId,
        status: { in: ['OPEN', 'UNDER_REVIEW'] as DisputeState[] },
      },
    });
    if (dispute) {
      await this.disputeRepository.update({
        where: { id: dispute.id },
        data: {
          status: 'RESOLVED',
          resolvedAt: new Date(),
          resolution,
          resolutionNote: note?.trim() || null,
          resolvedBy: adminAddress,
        },
      });
    }

    let result: EscrowRecord;
    if (resolution === 'RELEASE') {
      result = await this.escrowRepository.markCompleted(escrowId);
      await this.notifySafely('notifyCompleted', () =>
        this.notificationsService.notifyCompleted(result),
      );
    } else {
      result = await this.escrowRepository.markRefunded(escrowId);
      await this.notifySafely('notifyRefunded', () =>
        this.notificationsService.notifyRefunded(result),
      );
    }
    return result;
  }

  /** Returns a dispute's message thread for the admin (#1395). */
  async getMessages(disputeId: string): Promise<DisputeMessageRecord[]> {
    const dispute = await this.disputeRepository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }
    return this.disputeMessageService.list(dispute.id);
  }

  /**
   * Posts an admin message to a dispute thread (#1395). The buyer and vendor
   * are emailed, at most once per thread per 10 minutes.
   *
   * @throws NotFoundException if the dispute or its escrow does not exist.
   * @throws ConflictException once the dispute is no longer open.
   */
  async postMessage(
    disputeId: string,
    adminAddress: string,
    body: string,
  ): Promise<DisputeMessageRecord> {
    const dispute = await this.disputeRepository.findById(disputeId);
    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }
    const escrow = await this.escrowRepository.findById(dispute.escrowId);
    if (!escrow) {
      throw new NotFoundException('Escrow not found');
    }
    const { message, notify } = await this.disputeMessageService.post(
      dispute,
      { address: adminAddress, role: 'ADMIN' },
      body,
    );
    if (notify.length > 0) {
      await this.notifySafely('notifyDisputeMessage', () =>
        this.notificationsService.notifyDisputeMessage(escrow, notify),
      );
    }
    return message;
  }

  /**
   * The escrow state is already written by the time the notifier runs, so a
   * delivery failure must not roll the request back — it is logged and the
   * resolve still succeeds.
   */
  private async notifySafely(
    label: string,
    send: () => Promise<void>,
  ): Promise<void> {
    try {
      await send();
    } catch (error) {
      this.logger.error(`${label} failed for resolved dispute`, error);
    }
  }
}
