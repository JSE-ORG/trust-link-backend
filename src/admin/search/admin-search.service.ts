import { Injectable } from '@nestjs/common';
import { EscrowRepository } from '../../escrow/escrow.repository';
import { VendorProfileRepository } from '../../vendor/vendor-profile.repository';
import { DisputeRepository } from '../../dispute/dispute.repository';
import {
  AdminSearchResponseDto,
  SearchResultDto,
} from './dto/admin-search-response.dto';

/**
 * Issue #1418 — Global admin search service.
 *
 * Searches across escrows (id, tracking id, item ref), vendors (address,
 * business name) and disputes (escrow id). Returns up to 10 matches per kind.
 * SQL wildcards (% and _) are matched literally by escaping them.
 */
@Injectable()
export class AdminSearchService {
  constructor(
    private readonly escrowRepo: EscrowRepository,
    private readonly vendorRepo: VendorProfileRepository,
    private readonly disputeRepo: DisputeRepository,
  ) {}

  async search(query: string): Promise<AdminSearchResponseDto> {
    const [escrows, vendors, disputes] = await Promise.all([
      this.escrowRepo.searchEscrows(query),
      this.vendorRepo.searchVendors(query),
      this.disputeRepo.searchDisputes(query),
    ]);

    const results: SearchResultDto[] = [
      ...escrows.map((e) => ({
        kind: 'escrow' as const,
        id: e.id,
        label: `${e.itemRef}: ${e.itemName}`,
      })),
      ...vendors.map((v) => ({
        kind: 'vendor' as const,
        id: v.address,
        label: `${v.businessName} (${v.address.slice(0, 8)}...)`,
      })),
      ...disputes.map((d) => ({
        kind: 'dispute' as const,
        id: d.id,
        label: `Dispute #${d.id.slice(0, 8)} (Escrow: ${d.escrowId.slice(0, 8)}...)`,
      })),
    ];

    return {
      results,
      total: results.length,
    };
  }
}
