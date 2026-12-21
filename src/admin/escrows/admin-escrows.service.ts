import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditLogRepository } from '../../audit-log/audit-log.repository';
import { EscrowRepository } from '../../escrow/escrow.repository';
import { NotificationRepository } from '../../notifications/notification.repository';
import type { DisputeRecord, EscrowRecord } from '../../prisma/prisma.service';
import { AdminEscrowsQueryDto } from './dto/admin-escrows-query.dto';
import type { EscrowTimelineKind } from './dto/escrow-timeline-entry.dto';
import {
  buildPaginatedEnvelope,
  PaginatedEnvelope,
} from '../../common/pagination/pagination.helper';
import {
  ADMIN_ESCROW_CSV_COLUMNS,
  escrowsToCsv,
} from '../../escrow/escrow-csv';
import { ESCROW_EXPORT_MAX_ROWS } from '../../escrow/escrow.constants';

export interface EscrowTimelineItem {
  at: Date;
  kind: EscrowTimelineKind;
  summary: string;
}

const KIND_ORDER: Record<EscrowTimelineKind, number> = {
  STATE_CHANGE: 0,
  DISPUTE_OPENED: 1,
  NOTIFICATION: 2,
  DISPUTE_RESOLVED: 3,
  AUDIT: 4,
};

function stateChangeSummary(
  fromState: string | null,
  toState: string,
  actorType: string | null,
): string {
  const transition = fromState ? `${fromState} -> ${toState}` : toState;
  return actorType ? `${transition} by ${actorType}` : transition;
}

function notificationSummary(
  type: string,
  channel: string,
  status: string,
): string {
  return `${type} via ${channel} (${status})`;
}

function disputeOpenedSummary(
  reason: string,
  openedByRole: string | null,
): string {
  return openedByRole
    ? `Dispute opened by ${openedByRole}: ${reason}`
    : `Dispute opened: ${reason}`;
}

function disputeResolvedSummary(resolution: string | null): string {
  return resolution ? `Dispute resolved (${resolution})` : 'Dispute resolved';
}

/** An escrow as admins see it: every column except the encrypted contact fields. */
export type AdminEscrowView = Omit<
  EscrowRecord,
  'buyerContactEmail' | 'buyerContactPhone' | 'contractEscrowId'
> & { contractEscrowId: string | null };

function toAdminView(escrow: EscrowRecord): AdminEscrowView {
  const view: Partial<EscrowRecord> = { ...escrow };
  delete view.buyerContactEmail;
  delete view.buyerContactPhone;
  const { contractEscrowId } = escrow;
  return {
    ...(view as Omit<EscrowRecord, 'buyerContactEmail' | 'buyerContactPhone'>),
    contractEscrowId:
      contractEscrowId === null || contractEscrowId === undefined
        ? null
        : contractEscrowId.toString(),
  };
}

@Injectable()
export class AdminEscrowsService {
  constructor(
    private readonly escrowRepository: EscrowRepository,
    private readonly notificationRepository: NotificationRepository,
    private readonly auditLogRepository: AuditLogRepository,
  ) {}

  /**
   * Lists escrows matching administrative query filters with pagination.
   *
   * @param query Admin query filters and pagination parameters.
   * @returns Paginated envelope containing transformed admin escrow views.
   */
  async list(
    query: AdminEscrowsQueryDto,
  ): Promise<PaginatedEnvelope<AdminEscrowView>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { data, total } = await this.escrowRepository.findEscrows(
      {
        state: query.state,
        vendorAddress: query.vendorAddress,
        buyerAddress: query.buyerAddress,
        from: query.from,
        to: query.to,
        q: query.q,
      },
      query.sort ?? 'date',
      query.order ?? 'desc',
      page,
      limit,
    );
    return buildPaginatedEnvelope(data.map(toAdminView), total, page, limit);
  }

  /** Same filters as {@link list}, capped at {@link ESCROW_EXPORT_MAX_ROWS} rows, ignoring paging. */
  async exportCsv(query: AdminEscrowsQueryDto): Promise<string> {
    const { data } = await this.escrowRepository.findEscrows(
      {
        state: query.state,
        vendorAddress: query.vendorAddress,
        buyerAddress: query.buyerAddress,
        from: query.from,
        to: query.to,
        q: query.q,
      },
      query.sort ?? 'date',
      query.order ?? 'desc',
      1,
      ESCROW_EXPORT_MAX_ROWS,
    );
    return escrowsToCsv(data, ADMIN_ESCROW_CSV_COLUMNS);
  }

  /**
   * Retrieves an escrow by UUID including its associated dispute, if any.
   *
   * @param id Escrow UUID.
   * @returns Admin escrow view with optional dispute record.
   * @throws NotFoundException if the escrow is not found.
   */
  async get(
    id: string,
  ): Promise<AdminEscrowView & { dispute: DisputeRecord | null }> {
    const found = await this.escrowRepository.findByIdWithDispute(id);
    if (!found) throw new NotFoundException(`Escrow ${id} not found`);
    return { ...toAdminView(found.escrow), dispute: found.dispute };
  }

  /**
   * Returns a single oldest-first timeline combining state events,
   * notifications (type, channel, status), dispute opened/resolved markers,
   * and audit log entries for the escrow without exposing buyer contacts.
   *
   * @param id Escrow UUID.
   * @returns Timeline entries sorted oldest first.
   * @throws NotFoundException if the escrow is not found.
   */
  async getTimeline(id: string): Promise<EscrowTimelineItem[]> {
    const found = await this.escrowRepository.findByIdWithDispute(id);
    if (!found) throw new NotFoundException(`Escrow ${id} not found`);

    const dispute = found.dispute;
    const [events, notifications, auditEntries] = await Promise.all([
      this.escrowRepository.findEvents(id),
      this.notificationRepository.findByEscrowForTimeline(id),
      this.auditLogRepository.findByEntityForTimeline(id, dispute?.id),
    ]);

    const items: EscrowTimelineItem[] = [
      ...events.map((event) => ({
        at: event.occurredAt,
        kind: 'STATE_CHANGE' as const,
        summary: stateChangeSummary(
          event.fromState,
          event.toState,
          event.actorType,
        ),
      })),
      ...notifications.map((notification) => ({
        at: notification.createdAt,
        kind: 'NOTIFICATION' as const,
        summary: notificationSummary(
          notification.type,
          notification.channel,
          notification.status,
        ),
      })),
      ...auditEntries.map((entry) => ({
        at: entry.occurredAt,
        kind: 'AUDIT' as const,
        summary: entry.action,
      })),
    ];

    if (dispute) {
      items.push({
        at: dispute.createdAt,
        kind: 'DISPUTE_OPENED',
        summary: disputeOpenedSummary(dispute.reason, dispute.openedByRole),
      });
      if (dispute.resolvedAt) {
        items.push({
          at: dispute.resolvedAt,
          kind: 'DISPUTE_RESOLVED',
          summary: disputeResolvedSummary(dispute.resolution),
        });
      }
    }

    items.sort((a, b) => {
      const timeDiff = a.at.getTime() - b.at.getTime();
      if (timeDiff !== 0) return timeDiff;
      const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
      if (kindDiff !== 0) return kindDiff;
      return a.summary.localeCompare(b.summary);
    });

    return items;
  }
}
