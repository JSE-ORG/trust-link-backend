import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import {
  DisputeMessageRecord,
  DisputeRecord,
  EscrowRecord,
} from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { S3PresignService } from '../common/services/s3-presign.service';
import { TracingService } from '../tracing/tracing.service';
import { DisputeRepository } from '../dispute/dispute.repository';
import { DisputeMessageService } from '../dispute/dispute-message.service';
import { EscrowRepository } from './escrow.repository';
import { OpenDisputeDto } from './dto/open-dispute.dto';
import { RespondDisputeDto } from './dto/respond-dispute.dto';

/** The other party's response, as shown to the buyer, vendor and admin. */
export interface DisputePartyResponse {
  description: string;
  evidenceUrls: string[];
  respondedByRole: string | null;
  respondedAt: Date;
}

/**
 * Dispute as returned to the buyer and vendor. Deliberately omits
 * `resolvedBy` and `reviewedBy` (#1393): which admin acted is internal.
 */
export interface DisputeResponseDto {
  id: string;
  escrowId: string;
  reason: string;
  description: string;
  evidenceUrls: string[];
  status: string;
  openedByRole: string | null;
  resolution: string | null;
  resolutionNote: string | null;
  response: DisputePartyResponse | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const DISPUTABLE_STATES = new Set<string>(['FUNDED', 'SHIPPED', 'DELIVERED']);

/** Statuses in which the other party may still respond (#1394). */
const RESPONDABLE_STATUSES = new Set<string>(['OPEN', 'UNDER_REVIEW']);

type PartyRole = 'BUYER' | 'VENDOR';

@Injectable()
export class BuyerDisputeService {
  private readonly logger = new Logger(BuyerDisputeService.name);

  constructor(
    private readonly escrowRepository: EscrowRepository,
    private readonly disputeRepository: DisputeRepository,
    private readonly notificationsService: NotificationsService,
    private readonly s3PresignService: S3PresignService,
    private readonly configService: ConfigService,
    private readonly tracing: TracingService,
    private readonly disputeMessageService: DisputeMessageService,
  ) {}

  /** The caller's role on the escrow, or null if they are neither party. */
  private partyRole(
    escrow: EscrowRecord,
    callerAddress: string,
  ): PartyRole | null {
    if (callerAddress === escrow.buyerAddress) return 'BUYER';
    if (callerAddress === escrow.vendorAddress) return 'VENDOR';
    return null;
  }

  /**
   * Loads the escrow and its dispute for a buyer/vendor-only operation.
   * Participation is checked before the dispute lookup, so a stranger cannot
   * probe whether a dispute exists.
   */
  private async loadForParty(
    escrowId: string,
    callerAddress: string,
    forbiddenMessage: string,
  ): Promise<{
    escrow: EscrowRecord;
    dispute: DisputeRecord;
    role: PartyRole;
  }> {
    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      throw new NotFoundException(`Escrow ${escrowId} not found`);
    }
    const role = this.partyRole(escrow, callerAddress);
    if (!role) {
      throw new ForbiddenException(forbiddenMessage);
    }
    const dispute = await this.disputeRepository.findByEscrow(escrowId);
    if (!dispute) {
      throw new NotFoundException(`No dispute found for escrow ${escrowId}`);
    }
    return { escrow, dispute, role };
  }

  /**
   * Runs `fn` inside a span named for the escrow operation.
   *
   * Identifiers are recorded as attributes so an operation can be traced
   * back to a specific escrow. Request bodies and contact details are never
   * recorded, and failures are captured by `withSpan` as error spans.
   */
  private traced<T>(
    operation: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    return this.tracing.withSpan(`escrow.${operation}`, { attributes }, fn);
  }

  /**
   * Opens a dispute against an escrow on behalf of one of its participants.
   *
   * The caller must be the buyer, the vendor, or the configured admin address;
   * anyone else is rejected. A second dispute cannot be opened while the escrow
   * is already `DISPUTED`.
   *
   * On success the dispute row is created first, then the linked escrow is
   * transitioned to `DISPUTED` (which evicts the escrow cache so a subsequent
   * `findById` sees the new state), and finally the buyer/vendor and admin
   * notifications are dispatched together. Those notifications are awaited, so
   * a notification failure rejects the call even though the dispute and the
   * state change have already been persisted.
   *
   * @throws NotFoundException if the escrow does not exist.
   * @throws ForbiddenException if the caller is not a participant or the admin.
   * @throws ConflictException if a dispute is already open for the escrow.
   */
  async openDispute(
    escrowId: string,
    callerAddress: string,
    dto: OpenDisputeDto,
  ): Promise<DisputeResponseDto> {
    return this.traced(
      'dispute.open',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.address': callerAddress,
      },
      () => this.openDisputeInternal(escrowId, callerAddress, dto),
    );
  }

  private async openDisputeInternal(
    escrowId: string,
    callerAddress: string,
    dto: OpenDisputeDto,
  ): Promise<DisputeResponseDto> {
    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      throw new NotFoundException(`Escrow ${escrowId} not found`);
    }

    const adminAddress = this.configService.get('ADMIN_ADDRESS');
    const isAdmin = callerAddress === adminAddress;
    const isBuyer = callerAddress === escrow.buyerAddress;
    const isVendor = callerAddress === escrow.vendorAddress;

    if (!isAdmin && !isBuyer && !isVendor) {
      throw new ForbiddenException('You are not involved in this escrow');
    }

    if (escrow.state === 'DISPUTED') {
      throw new ConflictException('A dispute is already open for this escrow');
    }

    // docs/state-machine.md: only these states may move to DISPUTED.
    if (!DISPUTABLE_STATES.has(escrow.state)) {
      throw new ConflictException(
        `Cannot open a dispute on an escrow in ${escrow.state} state`,
      );
    }

    const dispute = await this.disputeRepository.create({
      escrowId,
      reason: dto.reason,
      description: dto.description,
      evidenceUrls: dto.evidenceUrls ?? [],
      // Recorded so the other party can be identified for a response (#1394).
      openedBy: callerAddress,
      openedByRole: isBuyer ? 'BUYER' : isVendor ? 'VENDOR' : 'ADMIN',
    });
    // Transition the linked escrow to DISPUTED and evict the cache so
    // a subsequent findById sees the fresh state.
    const disputedEscrow = await this.escrowRepository.updateState(
      escrowId,
      'DISPUTED',
    );

    // Delivery retries email and SMS with backoff, so it can take seconds
    // when a provider is down; the response must not wait for it.
    // Notify with the post-update record (issue #929) — the one loaded
    // above still carries the pre-dispute state (FUNDED/SHIPPED/DELIVERED).
    this.notificationsService.notifyDisputed(disputedEscrow).catch((error) => {
      this.logger.error(
        `Failed to send disputed notification for escrow ${escrow.id}`,
        error,
      );
    });
    this.notificationsService
      .notifyDisputedAdmin(disputedEscrow, adminAddress)
      .catch((error) => {
        this.logger.error(
          `Failed to send admin disputed notification for escrow ${escrow.id}`,
          error,
        );
      });

    return this.toResponse(dispute);
  }

  /**
   * Returns the dispute attached to an escrow after authorising the caller.
   *
   * Access is limited to the escrow's buyer, vendor, or the configured admin
   * address, and participation is checked before the dispute lookup so a
   * stranger cannot probe whether a dispute exists. Evidence URLs on the
   * returned DTO are re-signed for direct client access.
   *
   * @throws NotFoundException if the escrow does not exist, or if it exists but
   *   has no dispute recorded.
   * @throws ForbiddenException if the caller is not a participant or the admin.
   */
  async getDispute(
    escrowId: string,
    callerAddress: string,
  ): Promise<DisputeResponseDto> {
    return this.traced(
      'dispute.get',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.address': callerAddress,
      },
      () => this.getDisputeInternal(escrowId, callerAddress),
    );
  }

  private async getDisputeInternal(
    escrowId: string,
    callerAddress: string,
  ): Promise<DisputeResponseDto> {
    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      throw new NotFoundException(`Escrow ${escrowId} not found`);
    }

    const adminAddress = this.configService.get('ADMIN_ADDRESS');
    const isAdmin = callerAddress === adminAddress;
    const isBuyer = callerAddress === escrow.buyerAddress;
    const isVendor = callerAddress === escrow.vendorAddress;

    if (!isAdmin && !isBuyer && !isVendor) {
      throw new ForbiddenException('You are not involved in this escrow');
    }

    const dispute = await this.disputeRepository.findByEscrow(escrowId);
    if (!dispute) {
      throw new NotFoundException(`No dispute found for escrow ${escrowId}`);
    }

    return this.toResponse(dispute);
  }

  /**
   * Records the other party's account of a dispute (#1394).
   *
   * Only the buyer or vendor who did not open the dispute may respond, once,
   * while it is `OPEN` or `UNDER_REVIEW`. When the opener is unknown (rows
   * created before it was recorded) or was the admin, whichever party
   * responds first is accepted. The admin is notified by email.
   *
   * @throws NotFoundException if the escrow or its dispute does not exist.
   * @throws ForbiddenException if the caller is not a party, or opened the dispute.
   * @throws ConflictException if the dispute is closed or already has a response.
   */
  async respondToDispute(
    escrowId: string,
    callerAddress: string,
    dto: RespondDisputeDto,
  ): Promise<DisputeResponseDto> {
    return this.traced(
      'dispute.respond',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.address': callerAddress,
      },
      () => this.respondToDisputeInternal(escrowId, callerAddress, dto),
    );
  }

  private async respondToDisputeInternal(
    escrowId: string,
    callerAddress: string,
    dto: RespondDisputeDto,
  ): Promise<DisputeResponseDto> {
    const { escrow, dispute, role } = await this.loadForParty(
      escrowId,
      callerAddress,
      'Only the buyer or vendor can respond to a dispute',
    );

    if (dispute.openedByRole === role || dispute.openedBy === callerAddress) {
      throw new ForbiddenException(
        'The party that opened the dispute cannot respond to it',
      );
    }
    if (!RESPONDABLE_STATUSES.has(dispute.status)) {
      throw new ConflictException(
        `Dispute is ${dispute.status}; responses are closed`,
      );
    }
    if (dispute.respondedAt) {
      throw new ConflictException('A response has already been recorded');
    }

    const recorded = await this.disputeRepository.recordResponse(dispute.id, {
      responseDescription: dto.description,
      responseEvidenceUrls: dto.evidenceUrls ?? [],
      respondedBy: callerAddress,
      respondedByRole: role,
      respondedAt: new Date(),
    });
    if (!recorded) {
      // Lost a race with another response or a resolve.
      throw new ConflictException(
        'A response has already been recorded or the dispute is closed',
      );
    }

    this.notificationsService
      .notifyDisputeResponseAdmin(escrow)
      .catch((error) => {
        this.logger.error(
          `Failed to send dispute response notification for escrow ${escrow.id}`,
          error,
        );
      });

    const updated = await this.disputeRepository.findById(dispute.id);
    return this.toResponse(updated ?? dispute);
  }

  /**
   * Lists the dispute's message thread for the buyer or vendor (#1395).
   *
   * @throws NotFoundException if the escrow or its dispute does not exist.
   * @throws ForbiddenException if the caller is neither the buyer nor the vendor.
   */
  async getDisputeMessages(
    escrowId: string,
    callerAddress: string,
  ): Promise<DisputeMessageRecord[]> {
    const { dispute } = await this.loadForParty(
      escrowId,
      callerAddress,
      'You are not involved in this escrow',
    );
    return this.disputeMessageService.list(dispute.id);
  }

  /**
   * Posts a message to the dispute thread as the buyer or vendor (#1395).
   * The other participants are emailed, at most once per thread per
   * 10 minutes.
   *
   * @throws NotFoundException if the escrow or its dispute does not exist.
   * @throws ForbiddenException if the caller is neither the buyer nor the vendor.
   * @throws ConflictException once the dispute is no longer open.
   */
  async postDisputeMessage(
    escrowId: string,
    callerAddress: string,
    body: string,
  ): Promise<DisputeMessageRecord> {
    const { escrow, dispute, role } = await this.loadForParty(
      escrowId,
      callerAddress,
      'You are not involved in this escrow',
    );
    const { message, notify } = await this.disputeMessageService.post(
      dispute,
      { address: callerAddress, role },
      body,
    );
    if (notify.length > 0) {
      this.notificationsService
        .notifyDisputeMessage(escrow, notify)
        .catch((error) => {
          this.logger.error(
            `Failed to send dispute message notification for escrow ${escrow.id}`,
            error,
          );
        });
    }
    return message;
  }

  private toResponse(dispute: DisputeRecord): DisputeResponseDto {
    return {
      id: dispute.id,
      escrowId: dispute.escrowId,
      reason: dispute.reason,
      description: dispute.description ?? '',
      evidenceUrls: this.s3PresignService.presignAll(
        dispute.evidenceUrls ?? [],
      ),
      status: dispute.status,
      openedByRole: dispute.openedByRole ?? null,
      resolution: dispute.resolution ?? null,
      resolutionNote: dispute.resolutionNote ?? null,
      response: dispute.respondedAt
        ? {
            description: dispute.responseDescription ?? '',
            evidenceUrls: this.s3PresignService.presignAll(
              dispute.responseEvidenceUrls ?? [],
            ),
            respondedByRole: dispute.respondedByRole ?? null,
            respondedAt: dispute.respondedAt,
          }
        : null,
      resolvedAt: dispute.resolvedAt,
      createdAt: dispute.createdAt,
      updatedAt: dispute.updatedAt,
    };
  }
}
