import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  Logger,
  Optional,
} from '@nestjs/common';
import {
  buildPaginatedEnvelope,
  decodeEscrowCursor,
} from '../common/pagination/pagination.helper';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfigService } from '../config/config.service';
import type { EscrowRecord } from '../prisma/prisma.service';
import { LogisticsProviderRegistry } from '../logistics/logistics-provider.registry';
import { CacheService } from '../cache/cache.service';
import { ContractService } from '../stellar/contract.service';
import { EscrowResponseDto } from './dto/escrow-response.dto';
import { TrackingHistoryResponseDto } from './dto/tracking-history-response.dto';
import { TrackingEventRepository } from './tracking-event.repository';
import { CreateEscrowDto } from './dto/create-escrow.dto';
import { BuyerSummaryDto } from './dto/buyer-summary.dto';
import { EvidenceUploadResponseDto } from './dto/evidence-upload.dto';
import { EVIDENCE_FILE_EXTENSIONS } from './dto/evidence-upload-query.dto';
import { S3PresignService } from '../common/services/s3-presign.service';
import { EscrowRepository } from './escrow.repository';
import { UpdateBuyerContactDto } from './dto/update-buyer-contact.dto';
import { sanitizeText } from '../common/sanitization/sanitize-text.util';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { VendorAccountDetailsRepository } from '../vendor/vendor-account-details.repository';
import { DisputeRepository } from '../dispute/dispute.repository';
import { PrismaService } from '../prisma/prisma.service';
import {
  encryptContact,
  isContactEncryptionConfigured,
} from '../common/sanitization/contact-encryption.util';
import { TracingService } from '../tracing/tracing.service';
import { WebhooksService } from '../vendor-webhooks/webhooks.service';
import {
  EscrowListPage,
  EscrowListQuery,
  EventsResult,
  VendorEscrowsResult,
} from './escrow.types';
import { ESCROW_EXPORT_MAX_ROWS } from './escrow.constants';
import { BUYER_ESCROW_CSV_COLUMNS, escrowsToCsv } from './escrow-csv';
import { computeAutoReleaseAt } from './escrow-auto-release';
import { buildEscrowReceipt, RECEIPT_STATES } from './escrow-receipt';
import type { EscrowReceiptDto } from './dto/escrow-receipt.dto';
import {
  ONE_HOUR_SECONDS,
  SECONDS_PER_DAY,
} from '../common/constants/time.constants';

export type EscrowWithPaymentUrl = EscrowRecord & {
  paymentUrl: string;
};

/** Parsed Soroban event forwarded from the blockchain listener. */
export interface SorobanChainEvent {
  /** Soroban event name: EscrowFunded | EscrowShipped | EscrowCompleted |
   *  DisputeRaised | DisputeResolved | AutoReleased | EscrowAutoCancelled |
   *  EscrowExpired | RefundApproved */
  eventType: string;
  /** Trust-Link escrow ID stored in the contract. */
  escrowId: string;
  /** For EscrowShipped — on-chain tracking reference. */
  trackingId?: string;
  /** For AutoReleased — on-chain transaction hash or event id. */
  txHash?: string;
  /** For DisputeRaised — reason/description surfaced from contract data. */
  reason?: string;
  /** For DisputeResolved — normalized resolution outcome from contract's ResolutionType. */
  resolution?: 'RELEASE' | 'REFUND';
}

/** States that represent a terminal escrow lifecycle — no further transitions. */
const TERMINAL_STATES = new Set<string>([
  'COMPLETED',
  'RELEASED',
  'REFUNDED',
  'CANCELLED',
]);

/** Cached outcome of an idempotent create, keyed by vendor and key. */
interface IdempotencyCacheEntry {
  /** SHA-256 of the stable serialisation of the request body. */
  requestHash: string;
  result: EscrowWithPaymentUrl;
}

/**
 * JSON with object keys sorted at every level, so two bodies with the same
 * fields hash the same regardless of property order.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hashRequestBody(dto: CreateEscrowDto): string {
  return crypto.createHash('sha256').update(stableStringify(dto)).digest('hex');
}

export type SyncResult =
  { skipped: boolean; reason?: string } | { skipped: false };

@Injectable()
export class EscrowService {
  private readonly logger = new Logger(EscrowService.name);

  constructor(
    private readonly tracing: TracingService,
    private readonly escrowRepository: EscrowRepository,
    private readonly notificationsService: NotificationsService,
    private readonly s3PresignService: S3PresignService,
    private readonly contractService: ContractService,
    private readonly prisma: PrismaService,
    @Optional()
    private readonly logisticsRegistry?: LogisticsProviderRegistry,
    @Optional()
    private readonly cacheService?: CacheService,
    @Optional()
    private readonly vendorProfileRepo?: VendorProfileRepository,
    @Optional()
    private readonly vendorAccountDetailsRepo?: VendorAccountDetailsRepository,
    @Optional()
    private readonly disputeRepository?: DisputeRepository,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly webhooksService?: WebhooksService,
    // #1377 — stored carrier checkpoints for the tracking history endpoint.
    @Optional()
    private readonly trackingEvents?: TrackingEventRepository,
    @Optional()
    private readonly catalogueRepository?: CatalogueRepository,
  ) {}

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
   * Returns shipment tracking details for an escrow, served from cache when
   * available.
   *
   * The escrow must exist and must carry a `trackingId`, and the optional
   * logistics service must be wired in; each missing precondition surfaces as a
   * not-found error rather than a distinct type. Results are cached under
   * `tracking:<trackingId>` for 60 seconds, so back-to-back calls do not hit
   * the carrier. Any error raised by the logistics provider is deliberately
   * translated into a `NotFoundException` carrying the underlying message
   * rather than propagated as-is.
   *
   * @throws NotFoundException if the escrow has no tracking id, the logistics
   *   service is unavailable, or the carrier lookup fails.
   */
  async getTracking(id: string): Promise<{
    status: string;
    estimatedDelivery?: Date;
    carrier?: string;
    events: Array<{
      timestamp: Date;
      status: string;
      location?: string;
      description: string;
    }>;
  }> {
    return this.traced(
      'get_tracking',
      {
        'trustlink.escrow.id': id,
      },
      () => this.getTrackingInternal(id),
    );
  }

  /**
   * #1377 — Returns the carrier checkpoints the tracking poll stored for an
   * escrow, oldest first. Same access rules as {@link getTracking}: the escrow
   * must exist and carry a tracking id. Read from the database only, so the
   * history stays available while the carrier API is slow or down.
   *
   * @throws NotFoundException if the escrow does not exist or has no tracking
   *   id.
   */
  async getTrackingHistory(id: string): Promise<TrackingHistoryResponseDto> {
    return this.traced(
      'get_tracking_history',
      { 'trustlink.escrow.id': id },
      async () => {
        const escrow = await this.findById(id);
        if (!escrow.trackingId) {
          throw new NotFoundException('Tracking information not available');
        }
        const events = (await this.trackingEvents?.findHistory(id)) ?? [];
        return {
          escrowId: escrow.id,
          trackingId: escrow.trackingId,
          carrier: escrow.carrier ?? null,
          events: events.map((event) => ({
            status: event.status,
            location: event.location,
            description: event.description,
            occurredAt: event.occurredAt,
          })),
        };
      },
    );
  }

  private async getTrackingInternal(id: string): Promise<{
    status: string;
    estimatedDelivery?: Date;
    carrier?: string;
    events: Array<{
      timestamp: Date;
      status: string;
      location?: string;
      description: string;
    }>;
  }> {
    const escrow = await this.findById(id);

    if (!escrow.trackingId) {
      throw new NotFoundException('Tracking information not available');
    }

    const key = `tracking:${escrow.trackingId}`;
    if (!this.logisticsRegistry) {
      throw new NotFoundException('Tracking service not available');
    }

    const cached = await this.cacheService?.get<{
      status: string;
      estimatedDelivery?: Date;
      carrier?: string;
      events: Array<{
        timestamp: Date;
        status: string;
        location?: string;
        description: string;
      }>;
    }>(key);
    if (cached) {
      return cached;
    }

    try {
      const status = await this.logisticsRegistry.getStatus(
        escrow.carrier,
        escrow.trackingId,
      );

      const details = {
        status: status.status,
        estimatedDelivery: status.estimatedDelivery,
        carrier: status.carrier,
        events: status.events,
      };

      await this.cacheService?.set(key, details, 60);
      return details;
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to fetch tracking details';
      throw new NotFoundException(
        `Unable to fetch tracking details: ${message}`,
      );
    }
  }

  /**
   * Creates a new escrow in the `CREATED` state for the given vendor and
   * returns it with a generated payment URL.
   *
   * The amount must be strictly positive, and the (vendor, itemRef) pair must
   * be unique — a matching existing escrow is treated as a duplicate
   * submission and rejected. Before the row is written, a minimal
   * `VendorProfile` is upserted for the vendor so the escrow's foreign key
   * resolves for first-time vendors (see `ensureVendorProfile`). This does not
   * fund the escrow; funding happens later on-chain, so the returned record is
   * `CREATED`, not `FUNDED`.
   *
   * @throws BadRequestException if the amount is not positive.
   * @throws ConflictException if an escrow already exists for the same vendor
   *   and item reference.
   */
  async createEscrow(
    dto: CreateEscrowDto,
    vendorAddress: string,
  ): Promise<EscrowWithPaymentUrl> {
    return this.traced(
      'create',
      {
        'trustlink.vendor.address': vendorAddress,
      },
      () => this.createEscrowInternal(dto, vendorAddress),
    );
  }

  private async createEscrowInternal(
    dto: CreateEscrowDto,
    vendorAddress: string,
  ): Promise<EscrowWithPaymentUrl> {
    // Handle catalogue item if provided
    let itemName = dto.itemName;
    let amount = dto.amount;
    let currency = dto.currency;

    if (dto.catalogueItemId) {
      const catalogueItem = await this.catalogueRepository?.findByIdPublic(
        dto.catalogueItemId,
      );
      if (!catalogueItem) {
        throw new BadRequestException(`Catalogue item ${dto.catalogueItemId} not found`);
      }
      if (catalogueItem.vendorAddress !== vendorAddress) {
        throw new BadRequestException('Catalogue item does not belong to this vendor');
      }
      if (!catalogueItem.active) {
        throw new BadRequestException('Catalogue item is not active');
      }
      itemName = catalogueItem.name;
      amount = parseFloat(catalogueItem.price.toString());
      currency = catalogueItem.currency;
    }

    if (!itemName || !amount || !currency) {
      throw new BadRequestException(
        'Either catalogueItemId or itemName, amount, and currency must be provided',
      );
    }

    if (amount <= 0) {
      throw new BadRequestException('Amount must be positive');
    }

    if (dto.buyerAddress === vendorAddress) {
      throw new BadRequestException(
        'buyerAddress must be different from the vendor address',
      );
    }

    const existing = await this.escrowRepository.findByVendorAndItem(
      vendorAddress,
      dto.itemRef,
    );
    if (existing) {
      throw new ConflictException('Duplicate escrow for this item reference');
    }

    await this.ensureVendorProfile(vendorAddress);

    // Check if vendor is in away mode
    const vendorProfile = await this.vendorProfileRepository?.findById(
      vendorAddress,
    );
    if (vendorProfile?.awayUntil && vendorProfile.awayUntil > new Date()) {
      throw new ConflictException(
        vendorProfile.awayMessage || 'Vendor is currently away and not accepting new orders',
      );
    }

    // Create modified DTO with resolved values
    const resolvedDto = {
      ...dto,
      itemName,
      amount,
      currency,
    };

    const escrow = await this.escrowRepository.create(resolvedDto, vendorAddress);
    return {
      ...escrow,
      paymentUrl: this.buildPaymentUrl(escrow.id),
    };
  }

  /**
   * Guarantees the vendor has a VendorProfile row before an escrow references
   * it.
   *
   * `Escrow.vendorAddress` is a foreign key onto `VendorProfile.address`. The
   * previous in-memory store enforced no constraints, so a vendor could create
   * an escrow without ever registering a profile. Against the real database
   * (#475) that same request fails with
   * `Foreign key constraint violated on the constraint: Escrow_vendorAddress_fkey`,
   * surfacing as a 500 for every first-time vendor.
   *
   * The caller's address comes from a verified SEP-10 token, so creating a
   * minimal profile here is safe: the vendor can fill in the real business
   * details later via the vendor profile endpoints. `upsert` with an empty
   * `update` leaves an existing profile untouched.
   */
  private async ensureVendorProfile(vendorAddress: string): Promise<void> {
    await this.vendorProfileRepository?.ensurePlaceholder(vendorAddress);
  }

  /**
   * Idempotent wrapper around {@link createEscrow}, keyed by the
   * caller-supplied idempotency key.
   *
   * A successful result is cached under `idempotency:<vendorAddress>:<key>` for
   * 24 hours, so a repeated request with the same key and vendor returns the
   * original escrow (payment URL included) instead of creating a second one.
   * Idempotency depends on the optional cache service: when no cache is
   * configured every call falls through to a fresh `createEscrow`, leaving that
   * method's duplicate-item check as the only guard against double-creation.
   * The same validation and conflict errors as `createEscrow` apply.
   *
   * The cache entry also stores a hash of the request body (issue #932). A
   * retry with the same key and body gets the cached escrow; reusing the key
   * for a different body is rejected instead of silently returning the
   * first escrow.
   *
   * @throws UnprocessableEntityException if the key was already used with a
   *   different request body.
   */
  async createIdempotent(
    idempotencyKey: string,
    dto: CreateEscrowDto,
    vendorAddress: string,
  ): Promise<EscrowWithPaymentUrl> {
    return this.traced(
      'create_idempotent',
      {
        'trustlink.escrow.idempotency_key': idempotencyKey,
        'trustlink.vendor.address': vendorAddress,
      },
      () => this.createIdempotentInternal(idempotencyKey, dto, vendorAddress),
    );
  }

  private async createIdempotentInternal(
    idempotencyKey: string,
    dto: CreateEscrowDto,
    vendorAddress: string,
  ): Promise<EscrowWithPaymentUrl> {
    const cacheKey = `idempotency:${vendorAddress}:${idempotencyKey}`;
    const requestHash = hashRequestBody(dto);
    if (this.cacheService) {
      const cached =
        await this.cacheService.get<IdempotencyCacheEntry>(cacheKey);
      if (cached) {
        if (cached.requestHash !== requestHash) {
          throw new UnprocessableEntityException(
            'Idempotency-Key has already been used with a different request body',
          );
        }
        return cached.result;
      }
    }

    const result = await this.createEscrow(dto, vendorAddress);

    if (this.cacheService) {
      const entry: IdempotencyCacheEntry = { requestHash, result };
      await this.cacheService.set(cacheKey, entry, SECONDS_PER_DAY);
    }

    return result;
  }

  /**
   * Loads an escrow by its backend UUID, normalising failures into typed HTTP
   * exceptions.
   *
   * A missing escrow is logged and raised as `NotFoundException`. Any other
   * error from the repository (e.g. a database fault) is logged and rewritten
   * as a generic `BadRequestException` so internal details never leak to the
   * caller; an already-typed `NotFoundException` is re-thrown untouched rather
   * than being masked by that catch-all. Reads may be served from the
   * repository's cache.
   *
   * @throws NotFoundException if no escrow has the given id.
   * @throws BadRequestException if the lookup fails for any other reason.
   */
  async findById(id: string): Promise<EscrowRecord> {
    return this.traced(
      'get',
      {
        'trustlink.escrow.id': id,
      },
      () => this.findByIdInternal(id),
    );
  }

  private async findByIdInternal(id: string): Promise<EscrowRecord> {
    try {
      const escrow = await this.escrowRepository.findById(id);
      if (!escrow) {
        this.logger.warn(`Escrow not found with ID: ${id}`);
        throw new NotFoundException(`Escrow with ID ${id} not found`);
      }
      return escrow;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      const message =
        error instanceof Error ? error.message : 'Failed to retrieve escrow';
      this.logger.error(`Error finding escrow ${id}: ${message}`, error);
      // issue #930: an outage is a server fault, not a bad request — a 4xx
      // here told monitoring and the frontend the client was wrong.
      throw new InternalServerErrorException('Failed to retrieve escrow');
    }
  }

  /**
   * Returns the escrow's state-transition history, oldest event first.
   *
   * This is a thin pass-through to the repository's audit-table query. It does
   * not verify that the escrow exists: an unknown id simply yields an empty
   * array, which is indistinguishable from a known escrow that has no recorded
   * events.
   */
  async getEvents(id: string): Promise<EventsResult> {
    return this.traced(
      'get_events',
      {
        'trustlink.escrow.id': id,
      },
      () => this.getEventsInternal(id),
    );
  }

  private async getEventsInternal(id: string): Promise<EventsResult> {
    await this.findById(id);
    return this.escrowRepository.findEvents(id);
  }

  /**
   * Returns the client-safe projection of an escrow.
   *
   * Loads the escrow via {@link findById} (so the same not-found / bad-request
   * behaviour applies) and maps it through an explicit field allowlist. Buyer
   * contact fields and internal addresses are omitted by construction, so
   * encrypted contact information never reaches the client.
   *
   * @throws NotFoundException if the escrow does not exist.
   */
  async getPublicEscrow(id: string, include?: string): Promise<EscrowResponseDto> {
    return this.traced(
      'get_public',
      {
        'trustlink.escrow.id': id,
      },
      () => this.getPublicEscrowInternal(id, include),
    );
  }

  private async getPublicEscrowInternal(
    id: string,
    include?: string,
  ): Promise<EscrowResponseDto> {
    const escrow = await this.findById(id);
    const dto = this.toPublicEscrow(escrow);

    // Handle ?include=vendor
    if (include?.split(',').includes('vendor')) {
      const { VendorReviewService } = await import(
        '../vendor/vendor-review.service'
      );
      const reviewService = new VendorReviewService(this.prisma);

      const [stats, accountDetails, { averageRating, reviewCount }] =
        await Promise.all([
          this.repository.getVendorPublicStats(escrow.vendorAddress),
          this.vendorAccountDetailsRepo?.findByVendorAddress(
            escrow.vendorAddress,
          ),
          reviewService.getVendorAverageRating(escrow.vendorAddress),
        ]);

      const vendor = await this.vendorProfileRepo.findByAddress(
        escrow.vendorAddress,
      );

      if (vendor) {
        dto.vendor = {
          businessName: vendor.businessName,
          description: vendor.description,
          memberSince: vendor.createdAt,
          completedEscrows: stats.completedEscrows,
          disputeRate: stats.disputeRate,
          verified: accountDetails?.verificationStatus === 'VERIFIED',
          averageRating,
          reviewCount,
        };
      }
    }

    return dto;
  }

  /**
   * Returns the public escrow projection plus an optional viewer field when a
   * caller address is provided.  The viewer field is computed purely from the
   * existing record — no additional DB query is needed.
   */
  async getEscrowForViewer(
    id: string,
    callerAddress?: string,
  ): Promise<
    EscrowResponseDto & { viewer?: { isBuyer: boolean; isVendor: boolean } }
  > {
    return this.traced(
      'get_for_viewer',
      {
        'trustlink.escrow.id': id,
      },
      () => this.getEscrowForViewerInternal(id, callerAddress),
    );
  }

  private async getEscrowForViewerInternal(
    id: string,
    callerAddress?: string,
  ): Promise<
    EscrowResponseDto & { viewer?: { isBuyer: boolean; isVendor: boolean } }
  > {
    const escrow = await this.findById(id);
    const base = this.toPublicEscrow(escrow);
    if (!callerAddress) return base;
    return {
      ...base,
      viewer: {
        isBuyer: escrow.buyerAddress === callerAddress,
        isVendor: escrow.vendorAddress === callerAddress,
      },
    };
  }

  /**
   * Builds the proof-of-purchase receipt for a settled escrow (#1405).
   *
   * Only the buyer, the vendor or an admin may read it. The access check runs
   * before the state check, so a non-party never learns the escrow's state.
   *
   * @throws NotFoundException if the escrow does not exist.
   * @throws ForbiddenException if the caller is not the buyer, the vendor or an admin.
   * @throws ConflictException if the escrow is not COMPLETED, RELEASED or REFUNDED.
   */
  async getReceipt(
    escrowId: string,
    callerAddress: string,
    isAdmin = false,
  ): Promise<EscrowReceiptDto> {
    return this.traced(
      'get_receipt',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.is_admin': isAdmin,
      },
      () => this.getReceiptInternal(escrowId, callerAddress, isAdmin),
    );
  }

  private async getReceiptInternal(
    escrowId: string,
    callerAddress: string,
    isAdmin: boolean,
  ): Promise<EscrowReceiptDto> {
    const escrow = await this.findById(escrowId);

    if (
      !isAdmin &&
      escrow.buyerAddress !== callerAddress &&
      escrow.vendorAddress !== callerAddress
    ) {
      throw new ForbiddenException(
        'Only the buyer, vendor, or admin can view this receipt',
      );
    }

    if (!RECEIPT_STATES.has(escrow.state)) {
      throw new ConflictException(
        `No receipt yet: escrow is ${escrow.state}. A receipt is issued once the escrow is COMPLETED, RELEASED or REFUNDED.`,
      );
    }

    const vendor = await this.vendorProfileRepository?.findByAddress(
      escrow.vendorAddress,
    );
    return buildEscrowReceipt(escrow, vendor?.businessName ?? '');
  }

  /**
   * Returns a paginated, sorted page of a vendor's escrows as summary DTOs.
   *
   * Unset query fields fall back to defaults (`sort: 'date'`, `order: 'desc'`,
   * `page: 1`, `limit: 20`) before the query runs, so callers may pass a
   * partial query. Results are mapped to the summary projection and returned
   * alongside the unpaginated `total` count and the effective `page`/`limit`,
   * which lets callers derive the number of pages. No authorisation is
   * performed here — the caller must scope `vendorAddress` to the authenticated
   * user.
   */
  async findVendorEscrows(
    vendorAddress: string,
    query: EscrowListQuery,
  ): Promise<EscrowListPage> {
    if (query.cursor) {
      try {
        decodeEscrowCursor(query.cursor);
      } catch {
        throw new BadRequestException('Invalid cursor');
      }
    }
    return this.traced(
      'find_vendor',
      {
        'trustlink.vendor.address': vendorAddress,
      },
      () =>
        this.findEscrowPage(query, (sort, order, page, limit) =>
          this.escrowRepository.findVendorEscrows(
            vendorAddress,
            query.state,
            sort,
            order,
            page,
            limit,
            {
              from: query.from,
              to: query.to,
              buyerAddress: query.buyerAddress,
              q: query.q,
              currency: query.currency,
              minAmount: query.minAmount,
              maxAmount: query.maxAmount,
              tags: query.tags,
            },
          ),
          true,
        ),
    );
  }

  /**
   * Returns a page of the buyer's escrows, with the same query options and
   * shape as {@link findVendorEscrows}. Any `buyerAddress` in the query is
   * replaced by the caller's address, so a buyer only ever sees their own.
   */
  async findBuyerEscrows(
    buyerAddress: string,
    query: EscrowListQuery,
  ): Promise<EscrowListPage> {
    if (query.cursor) {
      try {
        decodeEscrowCursor(query.cursor);
      } catch {
        throw new BadRequestException('Invalid cursor');
      }
    }
    return this.traced(
      'find_buyer',
      { 'trustlink.buyer.address': buyerAddress },
      () =>
        this.findEscrowPage(query, (sort, order, page, limit) =>
          this.escrowRepository.findEscrows(
            {
              state: query.state,
              from: query.from,
              to: query.to,
              q: query.q,
              buyerAddress,
              vendorAddress: query.vendorAddress,
              currency: query.currency,
              minAmount: query.minAmount,
              maxAmount: query.maxAmount,
              tags: query.tags,
            },
            sort,
            order,
            page,
            limit,
          ),
        ),
    );
  }

  /** Sets or clears a note visible only to the vendor that owns the escrow. */
  async updateVendorNote(
    id: string,
    vendorAddress: string,
    vendorNote: string | null,
  ): Promise<EscrowRecord> {
    const escrow = await this.findById(id);
    if (escrow.vendorAddress !== vendorAddress) {
      throw new ForbiddenException(
        'Only the escrow vendor can update its note',
      );
    }
    const note =
      typeof vendorNote === 'string' && vendorNote.trim()
        ? sanitizeText(vendorNote, 1000) || null
        : null;
    return this.escrowRepository.updateVendorNote(id, note);
  }

  /** Returns state counts and currency totals for the authenticated buyer. */
  async getBuyerSummary(buyerAddress: string): Promise<BuyerSummaryDto> {
    const rows = await this.escrowRepository.getBuyerSummary(buyerAddress);
    const countsByState: Record<string, number> = {};
    const totalsByCurrency: Record<string, number> = {};
    for (const row of rows) {
      countsByState[row.state] = (countsByState[row.state] ?? 0) + row.count;
      totalsByCurrency[row.currency] =
        (totalsByCurrency[row.currency] ?? 0) + row.total;
    }
    return { countsByState, totalsByCurrency };
  }

  /**
   * Returns the vendor's escrows matching `query` as CSV, newest first,
   * capped at {@link ESCROW_EXPORT_MAX_ROWS} rows. Paging fields are ignored.
   */
  async exportVendorEscrowsCsv(
    vendorAddress: string,
    query: EscrowListQuery,
  ): Promise<string> {
    const { data, total } = await this.escrowRepository.findEscrows(
      {
        state: query.state,
        from: query.from,
        to: query.to,
        buyerAddress: query.buyerAddress,
        q: query.q,
        currency: query.currency,
        minAmount: query.minAmount,
        maxAmount: query.maxAmount,
        tags: query.tags,
        vendorAddress,
      },
      query.sort ?? 'date',
      query.order ?? 'desc',
      1,
      ESCROW_EXPORT_MAX_ROWS,
    );
    const csv = escrowsToCsv(data);
    return total > ESCROW_EXPORT_MAX_ROWS
      ? `${csv}# Export truncated at ${ESCROW_EXPORT_MAX_ROWS} rows\r\n`
      : csv;
  }

  /**
   * Returns the buyer's escrows matching `query` as CSV, newest first,
   * capped at {@link ESCROW_EXPORT_MAX_ROWS} rows. Paging fields are ignored.
   * Carries `vendorAddress` in place of `buyerAddress`, which the buyer
   * already knows (it is every row's caller).
   */
  async exportBuyerEscrowsCsv(
    buyerAddress: string,
    query: EscrowListQuery,
  ): Promise<string> {
    const { data, total } = await this.escrowRepository.findEscrows(
      {
        state: query.state,
        from: query.from,
        to: query.to,
        q: query.q,
        currency: query.currency,
        minAmount: query.minAmount,
        maxAmount: query.maxAmount,
        tags: query.tags,
        vendorAddress: query.vendorAddress,
        buyerAddress,
      },
      query.sort ?? 'date',
      query.order ?? 'desc',
      1,
      ESCROW_EXPORT_MAX_ROWS,
    );
    const csv = escrowsToCsv(data, BUYER_ESCROW_CSV_COLUMNS);
    return total > ESCROW_EXPORT_MAX_ROWS
      ? `${csv}# Export truncated at ${ESCROW_EXPORT_MAX_ROWS} rows\r\n`
      : csv;
  }

  private async findEscrowPage(
    query: EscrowListQuery,
    fetch: (
      sort: 'date' | 'amount',
      order: 'asc' | 'desc',
      page: number,
      limit: number,
    ) => Promise<VendorEscrowsResult>,
    includeVendorNote = false,
  ): Promise<EscrowListPage> {
    const sort = query.sort ?? 'date';
    const order = query.order ?? 'desc';
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const { data, total } = await fetch(sort, order, page, limit);

    return buildPaginatedEnvelope(
      data.map((escrow) => ({
        ...this.toSummary(escrow),
        ...(includeVendorNote
          ? { vendorNote: escrow.vendorNote ?? null }
          : {}),
      })),
      total,
      page,
      limit,
    );
  }

  toPublicEscrow(escrow: EscrowRecord): EscrowResponseDto {
    // Explicit allowlist — buyerContactEmail and buyerContactPhone are
    // deliberately excluded so encrypted contact data never reaches the client.
    return {
      id: escrow.id,
      itemName: escrow.itemName,
      itemRef: escrow.itemRef ?? '',
      amount: escrow.amount,
      currency: escrow.currency,
      state: escrow.state,
      trackingId: escrow.trackingId,
      shippedAt: escrow.shippedAt ?? null,
      fundedAt: escrow.fundedAt ?? null,
      disputedAt: escrow.disputedAt ?? null,
      completedAt: escrow.completedAt ?? null,
      releasedAt: escrow.releasedAt ?? null,
      refundedAt: escrow.refundedAt ?? null,
      autoReleaseAt: computeAutoReleaseAt(escrow),
      createdAt: escrow.createdAt,
      updatedAt: escrow.updatedAt,
    };
  }

  private toSummary(escrow: EscrowRecord) {
    return {
      id: escrow.id,
      itemName: escrow.itemName,
      itemRef: escrow.itemRef ?? '',
      amount: escrow.amount,
      currency: escrow.currency,
      state: escrow.state,
      trackingId: escrow.trackingId,
      createdAt: escrow.createdAt,
      updatedAt: escrow.updatedAt,
    };
  }

  private buildPaymentUrl(id: string): string {
    const frontendUrl =
      this.configService?.get('FRONTEND_URL') ?? 'http://localhost:3000';
    return `${frontendUrl.replace(/\/+$/, '')}/pay/${encodeURIComponent(id)}`;
  }

  private buildEvidencePublicUrl(objectKey: string): string {
    const baseUrl =
      this.configService?.get('EVIDENCE_STORAGE_BASE_URL') ??
      'http://localhost:9000';
    return `${baseUrl.replace(/\/+$/, '')}/${objectKey}`;
  }

  /**
   * Builds a pre-signed upload URL for a piece of evidence, scoped to the
   * caller's address.
   *
   * The object key is `evidence/<callerAddress>/<uuid>.<ext>`, where the
   * extension is taken from the supplied file name (falling back to `bin` when
   * the name has no extension) and the random UUID guarantees a unique key even
   * for repeated file names. This only mints the URL — it neither uploads nor
   * validates the file — and the returned link expires one hour after issuance
   * (`expiresInSeconds` is 3600).
   */
  async generateEvidenceUploadUrl(
    callerAddress: string,
    fileName: string,
  ): Promise<EvidenceUploadResponseDto> {
    return this.traced(
      'evidence_upload_url',
      {
        'trustlink.actor.address': callerAddress,
      },
      () => this.generateEvidenceUploadUrlInternal(callerAddress, fileName),
    );
  }

  private generateEvidenceUploadUrlInternal(
    callerAddress: string,
    fileName: string,
  ): EvidenceUploadResponseDto {
    // The query DTO already restricts the extension; this keeps the object key
    // safe for any other caller.
    const candidate = fileName.includes('.')
      ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
      : '';
    const ext = (EVIDENCE_FILE_EXTENSIONS as readonly string[]).includes(
      candidate,
    )
      ? candidate
      : 'bin';
    const uuid = crypto.randomUUID();
    const storagePath = `evidence/${callerAddress}/`;
    const objectKey = `${storagePath}${uuid}.${ext}`;
    const publicUrl = this.buildEvidencePublicUrl(objectKey);
    const presigned = this.s3PresignService.presign(publicUrl);
    const expiresInSeconds = ONE_HOUR_SECONDS;

    return {
      uploadUrl: presigned,
      publicUrl,
      expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
      expiresInSeconds,
      fileName,
      storagePath,
    };
  }

  /**
   * Cancels a `FUNDED` escrow at the request of the buyer, vendor, or an admin.
   *
   * Only those parties may cancel; passing `isAdmin` bypasses the participant
   * check. The escrow must currently be `FUNDED` — this path deliberately
   * handles only already-funded escrows and never touches the chain. Use
   * {@link cancelPendingEscrow} for escrows still in `CREATED`.
   *
   * @throws NotFoundException if the escrow does not exist.
   * @throws ForbiddenException if the caller is not a participant or admin.
   * @throws ConflictException if the escrow is not in `FUNDED` state.
   */
  async cancelEscrow(
    escrowId: string,
    callerAddress: string,
    isAdmin = false,
  ): Promise<EscrowRecord> {
    return this.traced(
      'cancel',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.is_admin': isAdmin,
      },
      () => this.cancelEscrowInternal(escrowId, callerAddress, isAdmin),
    );
  }

  private async cancelEscrowInternal(
    escrowId: string,
    callerAddress: string,
    isAdmin = false,
  ): Promise<EscrowRecord> {
    const escrow = await this.findById(escrowId);

    if (
      !isAdmin &&
      escrow.vendorAddress !== callerAddress &&
      escrow.buyerAddress !== callerAddress
    ) {
      throw new ForbiddenException(
        'Only the vendor, buyer, or admin can cancel this escrow',
      );
    }

    if (escrow.state !== 'FUNDED') {
      throw new ConflictException(
        `Cannot cancel escrow in ${escrow.state} state. Only FUNDED escrows can be cancelled.`,
      );
    }

    const result = await this.escrowRepository.markCancelled(escrowId, 'FUNDED');
    if (!result.changed) {
      const current = result.record!;
      throw new ConflictException(
        `Cannot cancel escrow in ${current.state} state. Only FUNDED escrows can be cancelled.`,
      );
    }

    const cancelled = result.record!;
    this.notificationsService
      .notifyCancelled(cancelled)
      .catch((err) => this.logger.error('notifyCancelled failed', err));
    this.webhooksService
      ?.dispatchEscrowEvent(cancelled.vendorAddress, 'CANCELLED', cancelled)
      .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
    return cancelled;
  }

  /**
   * Cancels a pending (`CREATED`) escrow, reconciling with on-chain state
   * first.
   *
   * Only the buyer, vendor, or an admin may cancel, and the escrow must be
   * `CREATED` locally — the funded counterpart is {@link cancelEscrow}. Chain
   * handling turns on `contractEscrowId`: when it is null there is no on-chain
   * counterpart, so the chain step is skipped and the escrow is simply marked
   * cancelled. When the on-chain escrow is `FUNDED`, an on-chain refund is
   * submitted before local cancellation; when it exists in any state other than
   * `CREATED` or `FUNDED`, cancellation is refused. The escrow is only marked
   * `CANCELLED` locally after any required chain call succeeds.
   *
   * @throws NotFoundException if the escrow does not exist.
   * @throws ForbiddenException if the caller is not a participant or admin.
   * @throws ConflictException if the escrow is not `CREATED` locally, or the
   *   on-chain escrow is in a non-cancellable state.
   */
  async cancelPendingEscrow(
    escrowId: string,
    callerAddress: string,
    isAdmin = false,
  ): Promise<EscrowRecord> {
    return this.traced(
      'cancel_pending',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.actor.is_admin': isAdmin,
      },
      () => this.cancelPendingEscrowInternal(escrowId, callerAddress, isAdmin),
    );
  }

  private async cancelPendingEscrowInternal(
    escrowId: string,
    callerAddress: string,
    isAdmin = false,
  ): Promise<EscrowRecord> {
    const escrow = await this.findById(escrowId);

    if (
      !isAdmin &&
      escrow.vendorAddress !== callerAddress &&
      escrow.buyerAddress !== callerAddress
    ) {
      throw new ForbiddenException(
        'Only the vendor, buyer, or admin can cancel this escrow',
      );
    }

    if (escrow.state !== 'CREATED') {
      throw new ConflictException(
        `Cannot cancel escrow in ${escrow.state} state. Only CREATED (pending) escrows can be cancelled.`,
      );
    }

    // Both contract calls address the escrow by the contract's own u64. An
    // unmapped escrow has no on-chain counterpart to inspect or cancel, so the
    // chain step is skipped rather than guessed at; the backend-side
    // cancellation below still applies.
    if (escrow.contractEscrowId === null) {
      this.logger.log(
        `Escrow ${escrowId} has no contractEscrowId; skipping the on-chain cancellation check`,
      );
      const result = await this.escrowRepository.markCancelled(escrowId, 'CREATED');
      if (!result.changed) {
        const current = result.record!;
        throw new ConflictException(
          `Cannot cancel escrow in ${current.state} state. Only CREATED (pending) escrows can be cancelled.`,
        );
      }
      const cancelled = result.record!;
      this.notificationsService
        .notifyCancelled(cancelled)
        .catch((err) => this.logger.error('notifyCancelled failed', err));
      this.webhooksService
        ?.dispatchEscrowEvent(cancelled.vendorAddress, 'CANCELLED', cancelled)
        .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
      return cancelled;
    }

    const chainState = await this.contractService.getEscrowState(
      escrow.contractEscrowId,
    );

    if (chainState.exists && chainState.state === 'FUNDED') {
      this.logger.log(
        `Escrow ${escrowId} funded on-chain — submitting on-chain refund before cancellation`,
      );
      const txHash = await this.contractService.cancelEscrowOnChain(
        escrow.contractEscrowId,
        callerAddress,
      );
      this.logger.log(
        `On-chain refund submitted for escrow ${escrowId}: ${txHash}`,
      );
    } else if (chainState.exists && chainState.state !== 'CREATED') {
      throw new ConflictException(
        `On-chain escrow is in ${chainState.state} state and cannot be cancelled.`,
      );
    }

    const result = await this.escrowRepository.markCancelled(escrowId, 'CREATED');
    if (!result.changed) {
      const current = result.record!;
      throw new ConflictException(
        `Cannot cancel escrow in ${current.state} state. Only CREATED (pending) escrows can be cancelled.`,
      );
    }

    const cancelled = result.record!;
    this.notificationsService
      .notifyCancelled(cancelled)
      .catch((err) => this.logger.error('notifyCancelled failed', err));
    this.webhooksService
      ?.dispatchEscrowEvent(cancelled.vendorAddress, 'CANCELLED', cancelled)
      .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
    return cancelled;
  }

  /**
   * Records a vendor shipment against a `FUNDED` escrow and transitions it to
   * `SHIPPED`.
   *
   * The tracking id is trimmed and must be at least three characters. Only the
   * escrow's vendor (or an admin) may ship, the escrow must be `FUNDED`, and it
   * must not already carry a tracking id — reshipping is refused. After the
   * state is persisted, the stale `tracking:<trackingId>` cache entry is
   * evicted and the "shipped" notification is dispatched fire-and-forget, so a
   * notification failure is logged but neither fails the call nor rolls back
   * the shipment. Any error is logged and re-thrown with its original type
   * preserved.
   *
   * @throws BadRequestException if the tracking id is empty or shorter than
   *   three characters.
   * @throws ForbiddenException if the caller is neither the vendor nor an
   *   admin.
   * @throws ConflictException if the escrow is not `FUNDED` or has already
   *   shipped.
   */
  async handleShipment(
    escrowId: string,
    vendorAddress: string,
    trackingId: string,
    isAdmin = false,
    carrier?: string,
    proofUrls?: string[],
  ): Promise<EscrowRecord> {
    return this.traced(
      'handle_shipment',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.vendor.address': vendorAddress,
      },
      () =>
        this.handleShipmentInternal(
          escrowId,
          vendorAddress,
          trackingId,
          isAdmin,
          carrier,
          proofUrls,
        ),
    );
  }

  private async handleShipmentInternal(
    escrowId: string,
    vendorAddress: string,
    trackingId: string,
    isAdmin = false,
    carrier?: string,
    proofUrls?: string[],
  ): Promise<EscrowRecord> {
    try {
      if (!trackingId?.trim()) {
        throw new BadRequestException(
          'Tracking ID is required and cannot be empty',
        );
      }

      if (trackingId.trim().length < 3) {
        throw new BadRequestException(
          'Tracking ID must be at least 3 characters long',
        );
      }

      const evidenceBaseUrl = this.configService?.get('EVIDENCE_STORAGE_BASE_URL') ?? 'http://localhost:9000';
      if (proofUrls && proofUrls.length > 0) {
        for (const url of proofUrls) {
          if (!url.startsWith(evidenceBaseUrl)) {
            throw new BadRequestException(
              `Proof URL must be from the evidence bucket (${evidenceBaseUrl})`,
            );
          }
        }
      }

      const escrow = await this.findById(escrowId);

      if (!isAdmin && escrow.vendorAddress !== vendorAddress) {
        this.logger.warn(
          `Unauthorized shipment attempt for escrow ${escrowId} by ${vendorAddress}`,
        );
        throw new ForbiddenException(
          'Only the escrow vendor or admin can ship this order',
        );
      }

      if (escrow.state !== 'FUNDED') {
        throw new ConflictException(
          `Cannot ship escrow in ${escrow.state} state. Escrow must be in FUNDED state.`,
        );
      }

      if (escrow.trackingId) {
        throw new ConflictException(
          `Escrow already shipped with tracking ID: ${escrow.trackingId}`,
        );
      }

      this.logger.log(
        `Shipping escrow ${escrowId} with tracking ID: ${trackingId}`,
      );

      // Auto-detect the carrier from the tracking ID when the caller does not
      // supply one, falling back to the default carrier (GIGL). The resolved
      // carrier is persisted on the escrow so subsequent tracking polls and
      // lookups route to the correct provider (issue #1146).
      const resolvedCarrier =
        carrier?.trim() ||
        this.logisticsRegistry?.detectCarrier(trackingId.trim()) ||
        null;

      const result = await this.escrowRepository.markShipped(
        escrow.id,
        trackingId.trim(),
        resolvedCarrier,
        proofUrls ?? [],
      );

      if (!result.changed) {
        const current = result.record!;
        throw new ConflictException(
          `Cannot ship escrow in ${current.state} state. Escrow must be in FUNDED state.`,
        );
      }

      const shipped = result.record!;
      await this.cacheService?.del(`tracking:${trackingId.trim()}`);

      this.notificationsService.notifyShipped(shipped).catch((error) => {
        this.logger.error(
          `Failed to send shipped notification for escrow ${shipped.id}`,
          error,
        );
      });

      this.webhooksService
        ?.dispatchEscrowEvent(shipped.vendorAddress, 'SHIPPED', shipped)
        .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));

      this.logger.log(`Escrow ${escrowId} shipped successfully`);
      return shipped;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to ship escrow';
      // issue #931: an expected client error (400/403/409) already got its
      // own warn/no log above; only an unexpected failure belongs at error.
      const isClientError =
        error instanceof HttpException && error.getStatus() < 500;
      if (!isClientError) {
        this.logger.error(
          `Failed to ship escrow ${escrowId}: ${message}`,
          error,
        );
      }
      throw error;
    }
  }

  /**
   * Corrects tracking details on a shipped escrow, up to three times.
   * Permission/state checks happen before the repository's atomic limit check.
   */
  async correctTrackingNumber(
    escrowId: string,
    vendorAddress: string,
    trackingId: string,
    isAdmin = false,
    carrier?: string,
  ): Promise<EscrowRecord> {
    return this.traced(
      'correct_tracking_number',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.vendor.address': vendorAddress,
      },
      () =>
        this.correctTrackingNumberInternal(
          escrowId,
          vendorAddress,
          trackingId,
          isAdmin,
          carrier,
        ),
    );
  }

  private async correctTrackingNumberInternal(
    escrowId: string,
    vendorAddress: string,
    trackingId: string,
    isAdmin: boolean,
    carrier?: string,
  ): Promise<EscrowRecord> {
    const normalizedTrackingId = trackingId?.trim();
    if (!normalizedTrackingId || normalizedTrackingId.length < 3) {
      throw new BadRequestException(
        'Tracking ID must be at least 3 characters long',
      );
    }

    const escrow = await this.findById(escrowId);
    if (!isAdmin && escrow.vendorAddress !== vendorAddress) {
      throw new ForbiddenException(
        'Only the escrow vendor or admin can correct tracking details',
      );
    }
    if (escrow.state !== 'SHIPPED') {
      throw new ConflictException(
        `Cannot correct tracking details for an escrow in ${escrow.state} state. Escrow must be in SHIPPED state.`,
      );
    }

    const resolvedCarrier =
      carrier?.trim() ||
      this.logisticsRegistry?.detectCarrier(normalizedTrackingId) ||
      escrow.carrier ||
      null;
    if (
      escrow.trackingId === normalizedTrackingId &&
      escrow.carrier === resolvedCarrier
    ) {
      return escrow;
    }

    const corrected = await this.escrowRepository.correctTrackingNumber(
      escrowId,
      normalizedTrackingId,
      resolvedCarrier,
      {
        type: isAdmin ? 'ADMIN' : 'VENDOR',
        address: vendorAddress,
      },
    );

    await Promise.all([
      this.cacheService?.del(`tracking:${escrow.trackingId}`),
      this.cacheService?.del(`tracking:${normalizedTrackingId}`),
    ]);

    this.notificationsService
      .notifyTrackingCorrection(corrected)
      .catch((error) => {
        this.logger.error(
          `Failed to send tracking correction notification for escrow ${corrected.id}`,
          error,
        );
      });

    return corrected;
  }

  // ── Issue #28 ─────────────────────────────────────────────────────────────

  /**
   * Stores encrypted buyer contact info (email and/or phone) on the escrow.
   *
   * The escrow must exist and must not be in a terminal state — there is no
   * point collecting contact info for a completed or cancelled escrow.
   *
   * Each value is encrypted individually with AES-256-GCM before being
   * handed to the repository. The repository never sees plaintext.
   *
   * Returns a minimal acknowledgement — the encrypted values are never
   * included in any response shape.
   */
  async updateBuyerContact(
    escrowId: string,
    dto: UpdateBuyerContactDto,
  ): Promise<{ message: string }> {
    return this.traced(
      'update_buyer_contact',
      {
        'trustlink.escrow.id': escrowId,
      },
      () => this.updateBuyerContactInternal(escrowId, dto),
    );
  }

  private async updateBuyerContactInternal(
    escrowId: string,
    dto: UpdateBuyerContactDto,
  ): Promise<{ message: string }> {
    const escrow = await this.findById(escrowId);

    if (TERMINAL_STATES.has(escrow.state)) {
      throw new ConflictException(
        `Cannot update buyer contact for an escrow in ${escrow.state} state.`,
      );
    }

    if (!isContactEncryptionConfigured()) {
      throw new ServiceUnavailableException(
        'Buyer contact encryption is not configured.',
      );
    }

    const encryptedEmail = dto.email ? encryptContact(dto.email) : null;
    const encryptedPhone = dto.phone ? encryptContact(dto.phone) : null;

    const updated = await this.escrowRepository.saveBuyerContact(
      escrowId,
      encryptedEmail,
      encryptedPhone,
    );

    // #1388 — TrustLink delivers the payment link itself now that a
    // reachable buyer contact exists, instead of relying on the vendor to
    // copy it into a chat. Fire-and-forget like every other notification.
    this.notificationsService
      .notifyPaymentLink(updated, this.buildPaymentUrl(escrowId))
      .catch((err) => this.logger.error('notifyPaymentLink failed', err));

    this.logger.log(
      JSON.stringify({
        msg: 'escrow.buyer_contact.updated',
        escrowId,
        hasEmail: Boolean(dto.email),
        hasPhone: Boolean(dto.phone),
      }),
    );

    return { message: 'Buyer contact information saved.' };
  }

  /**
   * Updates the tags on an escrow (vendor only). Tags are at most 10 and
   * each is 1-30 lowercase letters, digits or hyphens.
   */
  async updateTags(
    escrowId: string,
    vendorAddress: string,
    tags: string[],
  ): Promise<EscrowRecord> {
    return this.traced(
      'update_tags',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.vendor.address': vendorAddress,
        'trustlink.escrow.tags_count': tags.length,
      },
      () => this.updateTagsInternal(escrowId, vendorAddress, tags),
    );
  }

  private async updateTagsInternal(
    escrowId: string,
    vendorAddress: string,
    tags: string[],
  ): Promise<EscrowRecord> {
    if (tags.length > 10) {
      throw new BadRequestException('At most 10 tags allowed');
    }

    const escrow = await this.findById(escrowId);

    if (escrow.vendorAddress !== vendorAddress) {
      throw new ForbiddenException(
        'Only the vendor can update tags for this escrow.',
      );
    }

    if (TERMINAL_STATES.has(escrow.state)) {
      throw new ConflictException(
        `Cannot update tags for an escrow in ${escrow.state} state.`,
      );
    }

    return this.escrowRepository.updateTags(escrowId, tags);
  }

  /**
   * Returns a PNG (or SVG with format=svg) QR code encoding the payment URL.
   * Only available while the escrow is in CREATED state.
   * Cache-Control: private, max-age=300.
   */
  async getPaymentQr(
    escrowId: string,
    format: 'png' | 'svg' = 'png',
  ): Promise<Buffer> {
    return this.traced(
      'get_payment_qr',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.payment_qr.format': format,
      },
      () => this.getPaymentQrInternal(escrowId, format),
    );
  }

  private async getPaymentQrInternal(
    escrowId: string,
    format: 'png' | 'svg',
  ): Promise<Buffer> {
    const escrow = await this.findById(escrowId);

    if (escrow.state !== 'CREATED') {
      throw new ConflictException(
        `QR code is only available for escrows in CREATED state, not ${escrow.state}.`,
      );
    }

    const paymentUrl = this.buildPaymentUrl(escrowId);
    const QRCode = await import('qrcode');

    if (format === 'svg') {
      const svg = await QRCode.toString(paymentUrl, {
        type: 'svg',
        width: 200,
      });
      return Buffer.from(svg, 'utf-8');
    }

    return QRCode.toBuffer(paymentUrl, { type: 'png', width: 200 });
  }

  /**
   * Resolves a Soroban contract escrow id to the backend escrow's UUID.
   * Delegates to the repository; see `findIdByContractEscrowId` there for why
   * the two identifier spaces are separate.
   */
  findIdByContractEscrowId(contractEscrowId: bigint): Promise<string | null> {
    return this.traced(
      'find_by_contract_id',
      {
        'trustlink.escrow.contract_id': contractEscrowId.toString(),
      },
      () => this.findIdByContractEscrowIdInternal(contractEscrowId),
    );
  }

  private findIdByContractEscrowIdInternal(
    contractEscrowId: bigint,
  ): Promise<string | null> {
    return this.escrowRepository.findIdByContractEscrowId(contractEscrowId);
  }

  // ── Issue #40: on-chain event handler ─────────────────────────────────────

  /**
   * Applies a parsed on-chain Soroban event to the backend escrow, driving its
   * state machine forward. Called by the Soroban poller for each contract
   * event.
   *
   * Every branch is idempotent and guarded so redelivered or out-of-order
   * events are safe: if the escrow is missing, already in the event's target
   * state, or in a terminal state, the event is skipped and the reason is
   * returned in the {@link SyncResult} rather than throwing. The event's
   * `escrowId` is the backend UUID (the caller resolves it from the contract id
   * beforehand). Handled types are `EscrowFunded`, `EscrowShipped`,
   * `EscrowCompleted`, `DisputeRaised`, `DisputeResolved` and `AutoReleased`;
   * any other type is skipped as `unknown_event_type`. The two dispute events
   * also touch the dispute table, but only when its repository is wired in. All
   * notifications are dispatched fire-and-forget, so a notification failure
   * neither fails the sync nor blocks the poller's cursor.
   *
   * @returns a {@link SyncResult} whose `skipped` flag (and `reason` when
   *   skipped) reports whether the event changed state or was intentionally
   *   ignored.
   */
  async syncStateFromChain(event: SorobanChainEvent): Promise<SyncResult> {
    return this.traced(
      'sync_from_chain',
      {
        'trustlink.escrow.id': event.escrowId,
        'trustlink.chain.event_type': event.eventType,
      },
      () => this.syncStateFromChainInternal(event),
    );
  }

  private async syncStateFromChainInternal(
    event: SorobanChainEvent,
  ): Promise<SyncResult> {
    const { eventType, escrowId } = event;

    this.logger.log(
      JSON.stringify({ msg: 'escrow.sync.received', eventType, escrowId }),
    );

    const escrow = await this.escrowRepository.findById(escrowId);
    if (!escrow) {
      this.logger.warn(
        JSON.stringify({ msg: 'escrow.sync.not_found', eventType, escrowId }),
      );
      return { skipped: true, reason: 'escrow_not_found' };
    }

    switch (eventType) {
      case 'EscrowFunded': {
        if (escrow.state !== 'CREATED') {
          return { skipped: true, reason: 'already_funded_or_terminal' };
        }
        const funded = await this.escrowRepository.updateState(
          escrowId,
          'FUNDED',
        );
        this.notificationsService
          .notifyFunded(funded)
          .catch((err) => this.logger.error('notifyFunded failed', err));
        this.webhooksService
          ?.dispatchEscrowEvent(funded.vendorAddress, 'FUNDED', funded)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'EscrowShipped': {
        if (escrow.state !== 'CREATED' && escrow.state !== 'FUNDED') {
          return { skipped: true, reason: 'already_shipped_or_terminal' };
        }
        const trackingId = event.trackingId ?? escrow.trackingId ?? '';
        const shipped = await this.escrowRepository.markShipped(
          escrowId,
          trackingId,
        );
        this.notificationsService
          .notifyShipped(shipped)
          .catch((err) => this.logger.error('notifyShipped failed', err));
        this.webhooksService
          ?.dispatchEscrowEvent(shipped.vendorAddress, 'SHIPPED', shipped)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'EscrowCompleted': {
        if (escrow.state === 'COMPLETED' || TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'already_completed_or_terminal' };
        }
        const completed = await this.escrowRepository.markCompleted(escrowId);
        this.notificationsService
          .notifyCompleted(completed)
          .catch((err) => this.logger.error('notifyCompleted failed', err));
        this.webhooksService
          ?.dispatchEscrowEvent(completed.vendorAddress, 'COMPLETED', completed)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'EscrowCancelled':
      case 'EscrowCanceled': {
        if (escrow.state === 'CANCELLED' || TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'already_cancelled_or_terminal' };
        }
        const result = await this.escrowRepository.markCancelled(escrowId, escrow.state);
        if (!result.changed) {
          return { skipped: true, reason: 'state_changed_concurrently' };
        }
        const cancelled = result.record!;
        this.notificationsService
          .notifyCancelled(cancelled)
          .catch((err) => this.logger.error('notifyCancelled failed', err));
        this.webhooksService
          ?.dispatchEscrowEvent(cancelled.vendorAddress, 'CANCELLED', cancelled)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'DisputeRaised': {
        if (escrow.state === 'DISPUTED') {
          return { skipped: true, reason: 'already_disputed' };
        }
        if (TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'terminal_state' };
        }
        await this.disputeRepository?.create({
          id: crypto.randomUUID(),
          escrowId,
          reason: event.reason ?? 'on-chain dispute',
          description: '',
          evidenceUrls: [],
        });
        const disputed = await this.escrowRepository.updateState(
          escrowId,
          'DISPUTED',
        );
        this.notificationsService
          .notifyDisputed(disputed)
          .catch((err) => this.logger.error('notifyDisputed failed', err));
        this.webhooksService
          ?.dispatchEscrowEvent(disputed.vendorAddress, 'DISPUTED', disputed)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'DisputeResolved': {
        if (TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'terminal_state' };
        }
        if (this.disputeRepository) {
          const dispute = await this.disputeRepository.findByEscrow(escrowId);
          if (dispute?.status === 'RESOLVED') {
            return { skipped: true, reason: 'dispute_already_resolved' };
          }
          if (dispute) {
            await this.disputeRepository.update({
              where: { id: dispute.id },
              data: { status: 'RESOLVED', resolvedAt: new Date() },
            });
          }
        }
        if (event.resolution === 'REFUND') {
          const refunded = await this.escrowRepository.markRefunded(escrowId);
          this.notificationsService
            .notifyRefunded(refunded)
            .catch((err) =>
              this.logger.error('notifyRefunded(dispute refund) failed', err),
            );
          this.webhooksService
            ?.dispatchEscrowEvent(refunded.vendorAddress, 'REFUNDED', refunded)
            .catch((err) =>
              this.logger.error('dispatchEscrowEvent failed', err),
            );
          return { skipped: false };
        }

        const resolved = await this.escrowRepository.markCompleted(escrowId);
        this.notificationsService
          .notifyCompleted(resolved)
          .catch((err) =>
            this.logger.error('notifyCompleted(dispute resolved) failed', err),
          );
        this.webhooksService
          ?.dispatchEscrowEvent(resolved.vendorAddress, 'COMPLETED', resolved)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'AutoReleased': {
        if (escrow.state === 'RELEASED') {
          return { skipped: true, reason: 'already_released' };
        }
        if (TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'terminal_state' };
        }
        const txHash = event.txHash || escrow.autoReleaseTxHash || '';
        const released = await this.escrowRepository.markAutoReleased(
          escrowId,
          txHash,
        );
        this.notificationsService
          .notifyCompleted(released)
          .catch((err) =>
            this.logger.error('notifyCompleted(auto-released) failed', err),
          );
        this.webhooksService
          ?.dispatchEscrowEvent(released.vendorAddress, 'COMPLETED', released)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'EscrowAutoCancelled': {
        if (escrow.state === 'CANCELLED' || TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'already_cancelled_or_terminal' };
        }
        const result = await this.escrowRepository.markCancelled(escrowId, escrow.state);
        if (!result.changed) {
          return { skipped: true, reason: 'state_changed_concurrently' };
        }
        const cancelled = result.record!;
        this.notificationsService
          .notifyCancelled(cancelled)
          .catch((err) =>
            this.logger.error('notifyCancelled(auto) failed', err),
          );
        this.webhooksService
          ?.dispatchEscrowEvent(cancelled.vendorAddress, 'CANCELLED', cancelled)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'EscrowExpired': {
        if (escrow.state === 'REFUNDED' || TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'already_refunded_or_terminal' };
        }
        const refunded = await this.escrowRepository.markRefunded(escrowId);
        this.notificationsService
          .notifyRefunded(refunded)
          .catch((err) =>
            this.logger.error('notifyRefunded(expired) failed', err),
          );
        this.webhooksService
          ?.dispatchEscrowEvent(refunded.vendorAddress, 'REFUNDED', refunded)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      case 'RefundApproved': {
        if (escrow.state === 'REFUNDED' || TERMINAL_STATES.has(escrow.state)) {
          return { skipped: true, reason: 'already_refunded_or_terminal' };
        }
        const refunded = await this.escrowRepository.markRefunded(escrowId);
        this.notificationsService
          .notifyRefunded(refunded)
          .catch((err) =>
            this.logger.error('notifyRefunded(refund-approved) failed', err),
          );
        this.webhooksService
          ?.dispatchEscrowEvent(refunded.vendorAddress, 'REFUNDED', refunded)
          .catch((err) => this.logger.error('dispatchEscrowEvent failed', err));
        return { skipped: false };
      }

      default: {
        this.logger.warn(
          JSON.stringify({
            msg: 'escrow.sync.unknown_event',
            eventType,
            escrowId,
          }),
        );
        return { skipped: true, reason: 'unknown_event_type' };
      }
    }
  }

  /**
   * Duplicates an existing escrow with a new item reference.
   * Issue #1412.
   */
  async duplicateEscrow(
    sourceEscrowId: string,
    dto: import('./dto/duplicate-escrow.dto').DuplicateEscrowDto,
    vendorAddress: string,
    idempotencyKey: string,
  ): Promise<EscrowWithPaymentUrl> {
    return this.traced(
      'duplicate_escrow',
      {
        'trustlink.escrow.source_id': sourceEscrowId,
        'trustlink.vendor.address': vendorAddress,
      },
      async () => {
        // Find source escrow
        const sourceEscrow = await this.findById(sourceEscrowId);

        // Verify vendor owns the source escrow
        if (sourceEscrow.vendorAddress !== vendorAddress) {
          throw new NotFoundException('Escrow not found');
        }

        // Create new escrow with copied fields
        const createDto: CreateEscrowDto = {
          itemName: sourceEscrow.itemName,
          itemRef: dto.itemRef,
          amount: Number(sourceEscrow.amount),
          currency: sourceEscrow.currency,
          buyerAddress: dto.buyerAddress || sourceEscrow.buyerAddress,
          shippingWindow: SECONDS_PER_DAY * 7, // Default 7 days
          description: '', // Copy description if it exists
          tags: sourceEscrow.tags || [],
        };

        // Use the existing create logic with idempotency
        return this.createIdempotent(idempotencyKey, createDto, vendorAddress);
      },
    );
  }

  /**
   * Creates a review for a completed escrow.
   * Issue #1414.
   */
  async createReview(
    escrowId: string,
    buyerAddress: string,
    dto: import('./dto/create-review.dto').CreateReviewDto,
  ) {
    return this.traced(
      'create_review',
      {
        'trustlink.escrow.id': escrowId,
        'trustlink.buyer.address': buyerAddress,
      },
      async () => {
        // Import and delegate to vendor review service
        const { VendorReviewService } = await import(
          '../vendor/vendor-review.service'
        );
        const reviewService = new VendorReviewService(
          this.escrowRepository.prisma,
        );
        return reviewService.createReview(escrowId, buyerAddress, dto);
      },
    );
  }
}
