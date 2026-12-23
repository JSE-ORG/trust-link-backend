import { DisputeRecord, EscrowRecord } from '../prisma/prisma.service';
import type { EscrowSummaryDto } from './dto/escrow-summary.dto';

/**
 * Named return-type interfaces for {@link EscrowRepository} methods (issue #237).
 *
 * Declaring these explicitly (rather than inline object literals) documents the
 * repository contract in one place and makes it easy to swap the underlying
 * persistence implementation without touching every call site.
 */

/**
 * Result of {@link EscrowRepository.findVendorEscrows}: a single page of escrow
 * records plus the total count of matching rows before pagination was applied.
 */
export interface VendorEscrowsResult {
  /** The escrow records for the requested page. */
  data: EscrowRecord[];
  /** Total number of escrows matching the filter, ignoring `page`/`limit`. */
  total: number;
}

/**
 * Result of {@link EscrowRepository.findAutoReleaseEligible}: the set of escrows
 * eligible for auto-release at the supplied reference time.
 */
export type AutoReleaseEligibleResult = EscrowRecord[];

/**
 * Who caused an escrow state transition (#1460).
 *
 * - `BUYER` / `VENDOR` / `ADMIN`: a signed-in party, identified by wallet.
 * - `SYSTEM`: a backend worker (auto-release, tracking poll, cleanup).
 * - `CHAIN`: an on-chain event observed by the Soroban/Horizon pollers.
 */
export type EscrowActorType =
  | 'BUYER'
  | 'VENDOR'
  | 'ADMIN'
  | 'SYSTEM'
  | 'CHAIN';

/**
 * The actor recorded on an {@link EscrowEvent}. `address` is the acting
 * wallet when there is one and `null` for SYSTEM and CHAIN actors.
 */
export interface EscrowActor {
  type: EscrowActorType;
  address?: string | null;
}

/**
 * A single lifecycle event for an escrow.
 *
 * - `event`: the lifecycle state name (e.g. `CREATED`, `SHIPPED`).
 * - `occurredAt`: when the transition was recorded.
 * - `fromState`: the state before the transition (null for the initial event).
 * - `toState`: the state after the transition.
 * - `actorType`: who caused the transition (null on legacy rows).
 * - `actorAddress`: the acting wallet, or null for SYSTEM/CHAIN actors.
 */
export interface EscrowEventEntry {
  event: string;
  occurredAt: Date;
  fromState: string | null;
  toState: string;
  actorType: string | null;
  actorAddress: string | null;
}

/**
 * Result of {@link EscrowRepository.findEvents}: the chronological lifecycle
 * history derived from an escrow's timestamp fields.
 */
export type EventsResult = EscrowEventEntry[];

/** Optional filters for escrow list queries. Unset fields are ignored. */
export interface EscrowListFilter {
  vendorAddress?: string;
  buyerAddress?: string;
  /** One state, or several (matches any) — same shape the DTOs normalize to. */
  state?: string | string[];
  /** Earliest `createdAt`, inclusive (ISO 8601). */
  from?: string;
  /** Latest `createdAt`, inclusive. A date-only value covers the whole day. */
  to?: string;
  /** Case-insensitive match on `itemName` or `itemRef`. */
  q?: string;
  /** Filter by currency code. */
  currency?: string;
  /** Filter by minimum amount (inclusive), as a decimal string. */
  minAmount?: string;
  /** Filter by maximum amount (inclusive), as a decimal string. */
  maxAmount?: string;
  /** Filter by one or more tags (matches any). */
  tags?: string[];
}

/** Result of {@link EscrowRepository.findByIdWithDispute}. */
export interface EscrowWithDispute {
  escrow: EscrowRecord;
  dispute: DisputeRecord | null;
}

/**
 * Query accepted by the vendor and buyer escrow lists. `vendorAddress` is
 * only meaningful on the buyer list (ignored on the vendor list, which
 * always scopes to the caller, the same way `buyerAddress` is ignored there).
 */
export interface EscrowListQuery extends EscrowListFilter {
  sort?: 'date' | 'amount';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  cursor?: string;
}

/** One page of escrow summaries plus the unpaginated total. */
export interface EscrowListPage {
  data: EscrowSummaryDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNextPage: boolean;
  nextCursor?: string;
}
