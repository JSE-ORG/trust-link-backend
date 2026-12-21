/**
 * Tests for the proof-of-purchase receipt (#1405): the builder, the escaped
 * HTML rendering, and the access and state rules in EscrowService.getReceipt.
 */

import { ConflictException, ForbiddenException } from '@nestjs/common';
import { createTracingMock } from '../../test/unit/tracing-mock';
import { EscrowService } from './escrow.service';
import { EscrowRepository } from './escrow.repository';
import {
  buildEscrowReceipt,
  escapeHtml,
  renderEscrowReceiptHtml,
} from './escrow-receipt';
import { EscrowRecord } from '../prisma/prisma.service';

const BUYER = 'BUYER-ADDRESS';
const VENDOR = 'VENDOR-ADDRESS';
const ISSUED_AT = new Date('2026-06-01T12:00:00.000Z');

function makeEscrow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: '6f9619ff-8b86-4d11-a42d-00cf4fc964ff',
    contractEscrowId: null,
    itemName: 'Sony A7 IV Camera',
    itemRef: 'SKU-CAM-001',
    amount: 2499.99,
    currency: 'USDC',
    buyerAddress: BUYER,
    vendorAddress: VENDOR,
    state: 'COMPLETED',
    tags: [],
    trackingId: 'TRK-1',
    carrier: null,
    trackingCheckedAt: null,
    lastNotifiedTrackingStatus: null,
    stallNotifiedCheckpointAt: null,
    shippedAt: new Date('2026-05-20T10:00:00.000Z'),
    deliveredAt: new Date('2026-05-21T10:00:00.000Z'),
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    buyerContactEmail: null,
    buyerContactPhone: null,
    cancelledAt: null,
    fundedAt: new Date('2026-05-19T10:00:00.000Z'),
    disputedAt: null,
    completedAt: new Date('2026-05-22T10:00:00.000Z'),
    refundedAt: null,
    releasedAt: null,
    createdAt: new Date('2026-05-18T10:00:00.000Z'),
    updatedAt: new Date('2026-05-22T10:00:00.000Z'),
    ...overrides,
  } as EscrowRecord;
}

describe('buildEscrowReceipt (#1405)', () => {
  it('carries the item, amount, both addresses and vendor name', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow(),
      'Acme Electronics',
      ISSUED_AT,
    );

    expect(receipt).toMatchObject({
      escrowId: '6f9619ff-8b86-4d11-a42d-00cf4fc964ff',
      state: 'COMPLETED',
      item: { name: 'Sony A7 IV Camera', reference: 'SKU-CAM-001' },
      amount: 2499.99,
      currency: 'USDC',
      buyerAddress: BUYER,
      vendorAddress: VENDOR,
      vendorBusinessName: 'Acme Electronics',
      issuedAt: '2026-06-01T12:00:00.000Z',
    });
  });

  it('returns every lifecycle timestamp as ISO text, or null when unset', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow({
        state: 'REFUNDED',
        refundedAt: new Date('2026-05-23T09:00:00.000Z'),
      }),
      'Acme',
      ISSUED_AT,
    );

    expect(receipt.timestamps).toEqual({
      createdAt: '2026-05-18T10:00:00.000Z',
      fundedAt: '2026-05-19T10:00:00.000Z',
      cancelledAt: null,
      shippedAt: '2026-05-20T10:00:00.000Z',
      deliveredAt: '2026-05-21T10:00:00.000Z',
      disputedAt: null,
      completedAt: '2026-05-22T10:00:00.000Z',
      releasedAt: null,
      refundedAt: '2026-05-23T09:00:00.000Z',
    });
  });

  it('reports the transaction hash when one exists, and null when not', () => {
    const withHash = buildEscrowReceipt(
      makeEscrow({ state: 'RELEASED', autoReleaseTxHash: 'abc123' }),
      'Acme',
      ISSUED_AT,
    );
    const withoutHash = buildEscrowReceipt(makeEscrow(), 'Acme', ISSUED_AT);

    expect(withHash.transactionHash).toBe('abc123');
    expect(withoutHash.transactionHash).toBeNull();
  });

  it('uses an empty item reference when the stored one is empty', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow({ itemRef: '' }),
      'Acme',
      ISSUED_AT,
    );
    expect(receipt.item.reference).toBe('');
  });
});

describe('escapeHtml (#1405)', () => {
  it('escapes all five characters that change HTML structure', () => {
    expect(escapeHtml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &#39;');
  });

  it('leaves ordinary text untouched', () => {
    expect(escapeHtml('Sony A7 IV Camera 2499.99')).toBe(
      'Sony A7 IV Camera 2499.99',
    );
  });
});

describe('renderEscrowReceiptHtml (#1405)', () => {
  it('escapes attacker-controlled item and vendor names', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow({ itemName: '<script>alert("x")</script>' }),
      `"><img src=x onerror='steal()'>`,
      ISSUED_AT,
    );

    const html = renderEscrowReceiptHtml(receipt);

    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(html).not.toContain(`"><img`);
    expect(html).toContain(
      '&quot;&gt;&lt;img src=x onerror=&#39;steal()&#39;&gt;',
    );
  });

  it('escapes the escrow id used in the page title', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow({ id: '<b>id</b>' }),
      'Acme',
      ISSUED_AT,
    );
    const html = renderEscrowReceiptHtml(receipt);
    expect(html).toContain(
      '<title>Escrow receipt &lt;b&gt;id&lt;/b&gt;</title>',
    );
  });

  it('renders a printable page with the receipt rows', () => {
    const receipt = buildEscrowReceipt(
      makeEscrow(),
      'Acme Electronics',
      ISSUED_AT,
    );
    const html = renderEscrowReceiptHtml(receipt);

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('@media print');
    expect(html).toContain('Acme Electronics');
    expect(html).toContain('2499.99 USDC');
    expect(html).toContain('Released to vendor');
  });

  it('shows an em dash for missing values', () => {
    const receipt = buildEscrowReceipt(makeEscrow(), 'Acme', ISSUED_AT);
    const html = renderEscrowReceiptHtml(receipt);

    // Transaction hash and refundedAt are both absent on a COMPLETED escrow.
    expect(html).toContain('<th scope="row">Transaction hash</th><td>—</td>');
    expect(html).toContain('<th scope="row">Refunded to buyer</th><td>—</td>');
  });
});

describe('EscrowService.getReceipt (#1405)', () => {
  function makeService(escrow: EscrowRecord | null, businessName?: string) {
    const repo = {
      findById: jest.fn().mockResolvedValue(escrow),
    } as unknown as jest.Mocked<EscrowRepository>;
    const vendorProfileRepository = {
      findByAddress: jest
        .fn()
        .mockResolvedValue(
          businessName === undefined ? null : { businessName },
        ),
    };
    const service = new EscrowService(
      createTracingMock().service,
      repo,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      vendorProfileRepository as never,
      undefined,
    );
    return { service, vendorProfileRepository };
  }

  it('lets the buyer read the receipt of a completed escrow', async () => {
    const { service } = makeService(makeEscrow(), 'Acme Electronics');
    const receipt = await service.getReceipt(makeEscrow().id, BUYER);
    expect(receipt.vendorBusinessName).toBe('Acme Electronics');
  });

  it('lets the vendor read the receipt of a released escrow', async () => {
    const { service } = makeService(makeEscrow({ state: 'RELEASED' }), 'Acme');
    await expect(
      service.getReceipt(makeEscrow().id, VENDOR),
    ).resolves.toMatchObject({ state: 'RELEASED' });
  });

  it('lets an admin who is neither party read any settled receipt', async () => {
    const { service } = makeService(makeEscrow({ state: 'REFUNDED' }), 'Acme');
    await expect(
      service.getReceipt(makeEscrow().id, 'SOME-ADMIN', true),
    ).resolves.toMatchObject({ state: 'REFUNDED' });
  });

  it('refuses a caller who is neither party nor admin with 403', async () => {
    const { service } = makeService(makeEscrow(), 'Acme');
    await expect(
      service.getReceipt(makeEscrow().id, 'STRANGER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('checks access before state, so a non-party learns nothing about the escrow', async () => {
    const { service } = makeService(makeEscrow({ state: 'FUNDED' }), 'Acme');
    await expect(
      service.getReceipt(makeEscrow().id, 'STRANGER'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    'CREATED',
    'FUNDED',
    'SHIPPED',
    'DELIVERED',
    'DISPUTED',
    'CANCELLED',
  ])('returns 409 for a party when the escrow is %s', async (state) => {
    const { service } = makeService(
      makeEscrow({ state: state as EscrowRecord['state'] }),
      'Acme',
    );
    await expect(
      service.getReceipt(makeEscrow().id, BUYER),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('uses an empty business name when the vendor profile is missing', async () => {
    const { service } = makeService(makeEscrow());
    const receipt = await service.getReceipt(makeEscrow().id, BUYER);
    expect(receipt.vendorBusinessName).toBe('');
  });

  it('looks the vendor up by the escrow vendor address', async () => {
    const { service, vendorProfileRepository } = makeService(
      makeEscrow(),
      'Acme',
    );
    await service.getReceipt(makeEscrow().id, BUYER);
    expect(vendorProfileRepository.findByAddress).toHaveBeenCalledWith(VENDOR);
  });
});
