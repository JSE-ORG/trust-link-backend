import { INestApplication } from '@nestjs/common';
import type { EscrowState } from '@prisma/client';
import { Test, TestingModule } from '@nestjs/testing';
import { getStorageToken, ThrottlerStorage } from '@nestjs/throttler';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { createGlobalPipes } from '../../src/common/pipes/global-pipes';
import { ConfigService } from '../../src/config/config.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ContractService } from '../../src/stellar/contract.service';
import { EscrowRepository } from '../../src/escrow/escrow.repository';
import { bearer } from '../auth-helper';
import { ensureVendors } from '../prisma-helpers';

/**
 * Dispute workflow against a real database (#1392, #1393, #1394, #1395):
 * review, recorded resolution, the other party's response and the message
 * thread, all driven over HTTP.
 */
describe('Dispute workflow integration (#1392-#1395)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let notifications: NotificationsService;
  let contractService: ContractService;
  let adminAddress: string;
  let escrowRepository: EscrowRepository;
  // Every test shares one app, so throttle counters are cleared between
  // tests (same approach as dispute-create.integration-spec.ts).
  let throttlerStorage: ThrottlerStorage & {
    _storage?: Map<string, unknown>;
    timeoutIds?: Map<string, NodeJS.Timeout[]>;
  };

  const vendorAddress =
    'GB3LCRCZEETCBYV4PEIPV2PD2R3AJMC6S2OOBMV5MA6WCOKEMN3XA3K3';
  const buyerAddress =
    'GDAMQCBXJI72A6R4QOTF6BJTXVLE5P7G2RT7ADADDB4UKMILJ3YF77F2';
  const strangerAddress =
    'GDTM7BUWHKUNZQVC3TA2O3NESSWCD26CHH6ORQLB4JCO6JXF4L3EUVCL';

  const escrowId = '00000000-0000-4000-8000-000000001010';
  const disputeId = 'dispute-workflow-1';
  const RESPONSE_TEXT =
    'The camera was tested and packed in foam before it was shipped.';

  const adminAuth = (): string => bearer(adminAddress, { role: 'admin' });
  const http = () => request(app.getHttpServer());

  async function seed(
    dispute: Partial<{
      status: string;
      openedBy: string | null;
      openedByRole: string | null;
      escrowState: EscrowState;
    }> = {},
  ): Promise<void> {
    await prisma.escrow.create({
      data: {
        id: escrowId,
        contractEscrowId: 77n,
        itemName: 'Vintage camera',
        itemRef: 'DSP-WF-001',
        amount: 150,
        currency: 'USDC',
        buyerAddress,
        vendorAddress,
        state: dispute.escrowState ?? 'DISPUTED',
      },
    });
    await prisma.dispute.create({
      data: {
        id: disputeId,
        escrowId,
        reason: 'DAMAGED_ITEM',
        description: 'The camera arrived with a cracked LCD screen.',
        status: dispute.status ?? 'OPEN',
        openedBy:
          dispute.openedBy === undefined ? buyerAddress : dispute.openedBy,
        openedByRole:
          dispute.openedByRole === undefined ? 'BUYER' : dispute.openedByRole,
      },
    });
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(...createGlobalPipes());
    await app.init();
    prisma = app.get(PrismaService);
    notifications = app.get(NotificationsService);
    contractService = app.get(ContractService);
    adminAddress = app.get(ConfigService).get<string>('ADMIN_ADDRESS')!;
    escrowRepository = app.get(EscrowRepository);
    throttlerStorage = app.get(getStorageToken());
  });

  beforeEach(async () => {
    throttlerStorage.timeoutIds?.forEach((ids) => ids.forEach(clearTimeout));
    throttlerStorage.timeoutIds?.clear();
    throttlerStorage._storage?.clear();
    await prisma.reset();
    // The escrow read cache outlives the TRUNCATE; drop the shared id.
    await escrowRepository.invalidateCache(escrowId);
    await ensureVendors(prisma, vendorAddress);
    jest.restoreAllMocks();
    jest
      .spyOn(notifications, 'notifyDisputeMessage')
      .mockResolvedValue(undefined);
    jest
      .spyOn(notifications, 'notifyDisputeResponseAdmin')
      .mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await app.close();
  });

  // ── #1392 ─────────────────────────────────────────────────────────────

  describe('PATCH /admin/disputes/:id/review', () => {
    it('moves an OPEN dispute to UNDER_REVIEW and writes an audit entry', async () => {
      await seed();

      const res = await http()
        .patch(`/admin/disputes/${disputeId}/review`)
        .set('Authorization', adminAuth())
        .expect(200);

      expect(res.body).toMatchObject({
        id: disputeId,
        status: 'UNDER_REVIEW',
        reviewedBy: adminAddress,
      });
      const row = await prisma.dispute.findUniqueOrThrow({
        where: { id: disputeId },
      });
      expect(row.status).toBe('UNDER_REVIEW');
      expect(row.reviewStartedAt).toBeInstanceOf(Date);

      const audit = await prisma.auditLog.findMany({
        where: { action: 'DISPUTE_UNDER_REVIEW' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        adminAddress,
        entityType: 'dispute',
        entityId: disputeId,
      });
    });

    it('returns 409 for a dispute that is not OPEN and leaves it unchanged', async () => {
      await seed({ status: 'UNDER_REVIEW' });

      await http()
        .patch(`/admin/disputes/${disputeId}/review`)
        .set('Authorization', adminAuth())
        .expect(409);

      const audit = await prisma.auditLog.count({
        where: { action: 'DISPUTE_UNDER_REVIEW' },
      });
      expect(audit).toBe(0);
    });

    it('returns 404 for an unknown dispute id', async () => {
      await http()
        .patch('/admin/disputes/no-such-dispute/review')
        .set('Authorization', adminAuth())
        .expect(404);
    });

    it('rejects non-admin callers', async () => {
      await seed();
      await http()
        .patch(`/admin/disputes/${disputeId}/review`)
        .set('Authorization', bearer(buyerAddress))
        .expect(403);
    });
  });

  // ── #1393 ─────────────────────────────────────────────────────────────

  describe('PATCH /admin/dispute/:id/resolve records the outcome', () => {
    beforeEach(() => {
      jest
        .spyOn(contractService, 'resolveDispute')
        .mockResolvedValue('tx-hash');
    });

    it.each([
      ['RELEASE', 'COMPLETED'],
      ['REFUND', 'REFUNDED'],
    ] as const)(
      '%s writes resolution, note and resolvedBy with RESOLVED',
      async (resolution, escrowState) => {
        await seed({ status: 'UNDER_REVIEW' });

        await http()
          .patch(`/admin/dispute/${escrowId}/resolve`)
          .set('Authorization', adminAuth())
          .send({ resolution, note: 'Photos confirm the damage.' })
          .expect(200);

        const row = await prisma.dispute.findUniqueOrThrow({
          where: { id: disputeId },
        });
        expect(row).toMatchObject({
          status: 'RESOLVED',
          resolution,
          resolutionNote: 'Photos confirm the damage.',
          resolvedBy: adminAddress,
        });
        expect(row.resolvedAt).toBeInstanceOf(Date);
        const escrow = await prisma.escrow.findUniqueOrThrow({
          where: { id: escrowId },
        });
        expect(escrow.state).toBe(escrowState);
      },
    );

    it('treats the note as optional', async () => {
      await seed();

      await http()
        .patch(`/admin/dispute/${escrowId}/resolve`)
        .set('Authorization', adminAuth())
        .send({ resolution: 'REFUND' })
        .expect(200);

      const row = await prisma.dispute.findUniqueOrThrow({
        where: { id: disputeId },
      });
      expect(row).toMatchObject({
        resolution: 'REFUND',
        resolutionNote: null,
        resolvedBy: adminAddress,
      });
    });

    it('rejects a note over 2000 characters', async () => {
      await seed();

      await http()
        .patch(`/admin/dispute/${escrowId}/resolve`)
        .set('Authorization', adminAuth())
        .send({ resolution: 'REFUND', note: 'x'.repeat(2001) })
        .expect(400);
      expect(contractService.resolveDispute).not.toHaveBeenCalled();
    });

    it('shows resolution and note to the parties but never resolvedBy', async () => {
      await seed();
      await http()
        .patch(`/admin/dispute/${escrowId}/resolve`)
        .set('Authorization', adminAuth())
        .send({ resolution: 'RELEASE', note: 'Delivered as described.' })
        .expect(200);

      for (const party of [buyerAddress, vendorAddress]) {
        const res = await http()
          .get(`/escrow/${escrowId}/dispute`)
          .set('Authorization', bearer(party))
          .expect(200);
        expect(res.body).toMatchObject({
          status: 'RESOLVED',
          resolution: 'RELEASE',
          resolutionNote: 'Delivered as described.',
        });
        expect(res.body).not.toHaveProperty('resolvedBy');
        expect(res.body).not.toHaveProperty('reviewedBy');
      }
    });
  });

  // ── #1394 ─────────────────────────────────────────────────────────────

  describe('POST /escrow/:id/dispute/response', () => {
    it('saves the response of the party that did not open the dispute', async () => {
      await seed();

      const res = await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(vendorAddress))
        .send({
          description: RESPONSE_TEXT,
          evidenceUrls: ['https://evidence.trustlink.io/packing.jpg'],
        })
        .expect(201);

      expect(res.body.response).toMatchObject({
        description: RESPONSE_TEXT,
        respondedByRole: 'VENDOR',
      });
      const row = await prisma.dispute.findUniqueOrThrow({
        where: { id: disputeId },
      });
      expect(row).toMatchObject({
        responseDescription: RESPONSE_TEXT,
        responseEvidenceUrls: ['https://evidence.trustlink.io/packing.jpg'],
        respondedBy: vendorAddress,
        respondedByRole: 'VENDOR',
      });
      expect(notifications.notifyDisputeResponseAdmin).toHaveBeenCalledTimes(1);

      // Visible on the party view and the admin list.
      const view = await http()
        .get(`/escrow/${escrowId}/dispute`)
        .set('Authorization', bearer(buyerAddress))
        .expect(200);
      expect(view.body.response.description).toBe(RESPONSE_TEXT);
      const list = await http()
        .get('/admin/disputes')
        .set('Authorization', adminAuth())
        .expect(200);
      expect(list.body.data[0]).toMatchObject({
        responseDescription: RESPONSE_TEXT,
        respondedByRole: 'VENDOR',
      });
    });

    it('applies the open-dispute validation rules', async () => {
      await seed();
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(vendorAddress))
        .send({ description: 'too short' })
        .expect(400);
    });

    it('rejects the party that opened the dispute with 403', async () => {
      await seed();
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(buyerAddress))
        .send({ description: RESPONSE_TEXT })
        .expect(403);
    });

    it('rejects outsiders with 403', async () => {
      await seed();
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(strangerAddress))
        .send({ description: RESPONSE_TEXT })
        .expect(403);
    });

    it('returns 409 for a second response', async () => {
      await seed({ openedBy: null, openedByRole: null });
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(vendorAddress))
        .send({ description: RESPONSE_TEXT })
        .expect(201);
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(buyerAddress))
        .send({ description: RESPONSE_TEXT })
        .expect(409);
    });

    it('returns 409 once the dispute is resolved', async () => {
      await seed({ status: 'RESOLVED', escrowState: 'COMPLETED' });
      await http()
        .post(`/escrow/${escrowId}/dispute/response`)
        .set('Authorization', bearer(vendorAddress))
        .send({ description: RESPONSE_TEXT })
        .expect(409);
    });

    it('records who opened a dispute', async () => {
      await prisma.escrow.create({
        data: {
          id: escrowId,
          itemName: 'Vintage camera',
          itemRef: 'DSP-WF-002',
          amount: 150,
          currency: 'USDC',
          buyerAddress,
          vendorAddress,
          state: 'SHIPPED',
        },
      });
      jest.spyOn(notifications, 'notifyDisputed').mockResolvedValue(undefined);
      jest
        .spyOn(notifications, 'notifyDisputedAdmin')
        .mockResolvedValue(undefined);

      const res = await http()
        .post(`/escrow/${escrowId}/dispute`)
        .set('Authorization', bearer(vendorAddress))
        .send({
          reason: 'OTHER',
          description: 'The buyer refuses to confirm a delivered parcel.',
        })
        .expect(201);

      expect(res.body.openedByRole).toBe('VENDOR');
      const row = await prisma.dispute.findFirstOrThrow({
        where: { escrowId },
      });
      expect(row.openedBy).toBe(vendorAddress);
    });
  });

  // ── #1395 ─────────────────────────────────────────────────────────────

  describe('dispute messages', () => {
    const body = (text: string) => ({ body: text });

    it('lets the buyer, the vendor and the admin post, in order', async () => {
      await seed();

      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(buyerAddress))
        .send(body('Here are more photos of the screen.'))
        .expect(201);
      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(vendorAddress))
        .send(body('It left the warehouse intact.'))
        .expect(201);
      const adminPost = await http()
        .post(`/admin/disputes/${disputeId}/messages`)
        .set('Authorization', adminAuth())
        .send(body('Can you share the courier receipt?'))
        .expect(201);
      expect(adminPost.body).toMatchObject({
        authorRole: 'ADMIN',
        authorAddress: adminAddress,
      });

      const partyView = await http()
        .get(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(vendorAddress))
        .expect(200);
      expect(
        partyView.body.map((m: { authorRole: string }) => m.authorRole),
      ).toEqual(['BUYER', 'VENDOR', 'ADMIN']);

      const adminView = await http()
        .get(`/admin/disputes/${disputeId}/messages`)
        .set('Authorization', adminAuth())
        .expect(200);
      expect(adminView.body).toHaveLength(3);
    });

    it('sanitises the message body like other free text', async () => {
      await seed();
      const res = await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(buyerAddress))
        .send(body('<script>alert(1)</script>See <b>photos</b>'))
        .expect(201);
      expect(res.body.body).toBe('alert(1)See photos');
    });

    it('rejects bodies over 2000 characters', async () => {
      await seed();
      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(buyerAddress))
        .send(body('x'.repeat(2001)))
        .expect(400);
    });

    it('returns 403 to outsiders for both reading and posting', async () => {
      await seed();
      await http()
        .get(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(strangerAddress))
        .expect(403);
      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(strangerAddress))
        .send(body('Let me in.'))
        .expect(403);
      await http()
        .post(`/admin/disputes/${disputeId}/messages`)
        .set('Authorization', bearer(strangerAddress))
        .send(body('Let me in.'))
        .expect(403);
    });

    it('closes posting once the dispute is resolved, but keeps the thread readable', async () => {
      await seed();
      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(buyerAddress))
        .send(body('Before the decision.'))
        .expect(201);
      await prisma.dispute.update({
        where: { id: disputeId },
        data: { status: 'RESOLVED', resolvedAt: new Date() },
      });

      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(vendorAddress))
        .send(body('After the decision.'))
        .expect(409);
      await http()
        .post(`/admin/disputes/${disputeId}/messages`)
        .set('Authorization', adminAuth())
        .send(body('After the decision.'))
        .expect(409);
      const thread = await http()
        .get(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(vendorAddress))
        .expect(200);
      expect(thread.body).toHaveLength(1);
    });

    it('notifies the other participants at most once per thread per 10 minutes', async () => {
      await seed();

      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(buyerAddress))
        .send(body('First message.'))
        .expect(201);
      await http()
        .post(`/admin/disputes/${disputeId}/messages`)
        .set('Authorization', adminAuth())
        .send(body('Second message, inside the window.'))
        .expect(201);

      expect(notifications.notifyDisputeMessage).toHaveBeenCalledTimes(1);
      expect(notifications.notifyDisputeMessage).toHaveBeenCalledWith(
        expect.objectContaining({ id: escrowId }),
        ['VENDOR', 'ADMIN'],
      );

      // Once the window has passed, the next message notifies again.
      await prisma.dispute.update({
        where: { id: disputeId },
        data: { messagesNotifiedAt: new Date(Date.now() - 11 * 60 * 1000) },
      });
      await http()
        .post(`/escrow/${escrowId}/dispute/messages`)
        .set('Authorization', bearer(vendorAddress))
        .send(body('Third message, after the window.'))
        .expect(201);

      expect(notifications.notifyDisputeMessage).toHaveBeenCalledTimes(2);
      expect(notifications.notifyDisputeMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: escrowId }),
        ['BUYER', 'ADMIN'],
      );
    });
  });
});
