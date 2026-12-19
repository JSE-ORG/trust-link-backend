/**
 * Unit tests for the tracking poll additions:
 *  - #1377 checkpoints are stored on every poll,
 *  - #1378 one STALLED alert per stale checkpoint,
 *  - #1379 `refreshEscrow`, the admin's on-demand poll of one escrow.
 *
 * All dependencies are mocked. The dedupe and claim semantics they rely on
 * are covered against the real database in tracking-event.repository.spec.ts.
 */

import {
  BadGatewayException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createTracingMock } from '../../test/unit/tracing-mock';
import { TrackingPollWorker } from './tracking-poll.worker';
import { EscrowRepository } from '../escrow/escrow.repository';
import { LogisticsProviderRegistry } from '../logistics/logistics-provider.registry';
import { TrackingDetails } from '../logistics/logistics.service';
import { ContractService } from '../stellar/contract.service';
import { ConfigService } from '../config/config.service';
import { EscrowRecord } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TrackingEventRepository } from '../escrow/tracking-event.repository';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';

const ADMIN_ADDRESS =
  'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NOW = new Date('2026-06-01T12:00:00.000Z');
const HOUR_MS = 3_600_000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS);

function makeEscrow(overrides: Partial<EscrowRecord> = {}): EscrowRecord {
  return {
    id: 'escrow-1',
    contractEscrowId: 42n,
    itemName: 'Widget',
    itemRef: 'REF-001',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'buyer-addr',
    vendorAddress: 'vendor-addr',
    state: 'SHIPPED',
    trackingId: 'TRACK-001',
    carrier: null,
    shippedAt: hoursAgo(200),
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    stallNotifiedCheckpointAt: null,
    createdAt: hoursAgo(200),
    updatedAt: hoursAgo(200),
    ...overrides,
  };
}

function inTransit(lastCheckpoint: Date): TrackingDetails {
  return {
    status: 'IN_TRANSIT',
    events: [
      {
        status: 'PICKED_UP',
        description: 'Picked up',
        location: 'Lagos',
        timestamp: new Date(lastCheckpoint.getTime() - 10 * HOUR_MS),
      },
      {
        status: 'IN_TRANSIT',
        description: 'Departed hub',
        timestamp: lastCheckpoint,
      },
    ],
  };
}

function createHarness() {
  // Mirrors the database: the escrow row and the claim are stateful, so a
  // second poll sees what the first one wrote.
  let row = makeEscrow();
  const escrowRepository = {
    findShippedWithTracking: jest.fn(() => Promise.resolve([row])),
    findById: jest.fn(() => Promise.resolve(row)),
    markTrackingChecked: jest.fn(() => Promise.resolve(row)),
    updateLastNotifiedTrackingStatus: jest.fn(() => Promise.resolve(row)),
    claimDelivery: jest.fn(() => Promise.resolve(row)),
    markDelivered: jest.fn((_id: string, at: Date) => {
      row = { ...row, state: 'DELIVERED', deliveredAt: at };
      return Promise.resolve(row);
    }),
    clearDeliveryClaim: jest.fn(() => Promise.resolve(row)),
    claimStallNotification: jest.fn((_id: string, checkpointAt: Date) => {
      const current = row.stallNotifiedCheckpointAt;
      if (
        row.state !== 'SHIPPED' ||
        (current && current.getTime() === checkpointAt.getTime())
      ) {
        return Promise.resolve(false);
      }
      row = { ...row, stallNotifiedCheckpointAt: checkpointAt };
      return Promise.resolve(true);
    }),
  };
  const logisticsRegistry = {
    getStatus: jest.fn<Promise<TrackingDetails>, [string | null, string]>(),
  };
  const contractService = {
    recordDelivery: jest.fn().mockResolvedValue('record-hash'),
  };
  const configService = {
    get: jest.fn((key: string) =>
      key === 'ADMIN_ADDRESS' ? ADMIN_ADDRESS : undefined,
    ),
  };
  const notificationsService = {
    notifyDelivered: jest.fn().mockResolvedValue(undefined),
    notifyShipmentDelay: jest.fn().mockResolvedValue(undefined),
    notifyShipmentException: jest.fn().mockResolvedValue(undefined),
    notifyShipmentStalled: jest.fn().mockResolvedValue(undefined),
  };
  const trackingEvents = {
    recordCheckpoints: jest.fn().mockResolvedValue(0),
    findLatestOccurredAt: jest.fn().mockResolvedValue(null),
  };
  const vendorProfiles = {
    findTrackingAlertSettings: jest
      .fn()
      .mockResolvedValue({ delayThresholdHours: 24, notifyOnDelay: true }),
  };

  const worker = new TrackingPollWorker(
    escrowRepository as unknown as EscrowRepository,
    logisticsRegistry as unknown as LogisticsProviderRegistry,
    contractService as unknown as ContractService,
    configService as unknown as ConfigService,
    createTracingMock().service,
    notificationsService as unknown as NotificationsService,
    undefined,
    trackingEvents as unknown as TrackingEventRepository,
    vendorProfiles as unknown as VendorProfileRepository,
  );

  return {
    worker,
    escrowRepository,
    logisticsRegistry,
    contractService,
    notificationsService,
    trackingEvents,
    vendorProfiles,
    setRow: (overrides: Partial<EscrowRecord>) => {
      row = { ...row, ...overrides };
    },
    getRow: () => row,
  };
}

describe('TrackingPollWorker — history, stalls and refresh', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('checkpoint history (#1377)', () => {
    it('stores every carrier checkpoint the poll sees', async () => {
      const h = createHarness();
      const status = inTransit(hoursAgo(2));
      h.logisticsRegistry.getStatus.mockResolvedValue(status);

      await h.worker.run();

      expect(h.trackingEvents.recordCheckpoints).toHaveBeenCalledWith(
        'escrow-1',
        [
          {
            status: 'PICKED_UP',
            location: 'Lagos',
            description: 'Picked up',
            occurredAt: status.events[0].timestamp,
          },
          {
            status: 'IN_TRANSIT',
            location: null,
            description: 'Departed hub',
            occurredAt: status.events[1].timestamp,
          },
        ],
      );
    });

    it('still records a delivery when storing checkpoints fails', async () => {
      const h = createHarness();
      h.trackingEvents.recordCheckpoints.mockRejectedValue(new Error('db'));
      h.logisticsRegistry.getStatus.mockResolvedValue({
        status: 'DELIVERED',
        events: [
          { status: 'DELIVERED', description: 'Delivered', timestamp: NOW },
        ],
      });

      await h.worker.run();

      expect(h.contractService.recordDelivery).toHaveBeenCalledWith(
        42n,
        ADMIN_ADDRESS,
      );
    });
  });

  describe('STALLED alerts (#1378)', () => {
    it('notifies the vendor once while the latest checkpoint stays the same', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(30)));

      await h.worker.run();
      await h.worker.run();
      await h.worker.run();

      expect(
        h.notificationsService.notifyShipmentStalled,
      ).toHaveBeenCalledTimes(1);
      expect(h.notificationsService.notifyShipmentStalled).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'escrow-1' }),
      );
      expect(h.getRow().stallNotifiedCheckpointAt).toEqual(hoursAgo(30));
    });

    it('does not notify while the latest checkpoint is within the threshold', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(23)));

      await h.worker.run();

      expect(
        h.notificationsService.notifyShipmentStalled,
      ).not.toHaveBeenCalled();
      expect(h.escrowRepository.claimStallNotification).not.toHaveBeenCalled();
    });

    it('notifies again only after a new checkpoint arrives and also goes stale', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(30)));
      await h.worker.run();
      expect(
        h.notificationsService.notifyShipmentStalled,
      ).toHaveBeenCalledTimes(1);

      // A new checkpoint arrives: the shipment is moving again.
      const fresh = hoursAgo(1);
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(fresh));
      await h.worker.run();
      expect(
        h.notificationsService.notifyShipmentStalled,
      ).toHaveBeenCalledTimes(1);

      // That checkpoint then goes stale too.
      jest.setSystemTime(new Date(fresh.getTime() + 25 * HOUR_MS));
      await h.worker.run();
      expect(
        h.notificationsService.notifyShipmentStalled,
      ).toHaveBeenCalledTimes(2);
      expect(h.getRow().stallNotifiedCheckpointAt).toEqual(fresh);
    });

    it('uses the stored history when it is newer than the carrier response', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(30)));
      h.trackingEvents.findLatestOccurredAt.mockResolvedValue(hoursAgo(5));

      await h.worker.run();

      expect(
        h.notificationsService.notifyShipmentStalled,
      ).not.toHaveBeenCalled();
    });

    it('respects notifyOnDelay: false', async () => {
      const h = createHarness();
      h.vendorProfiles.findTrackingAlertSettings.mockResolvedValue({
        delayThresholdHours: 24,
        notifyOnDelay: false,
      });
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(72)));

      await h.worker.run();

      expect(
        h.notificationsService.notifyShipmentStalled,
      ).not.toHaveBeenCalled();
      expect(h.escrowRepository.claimStallNotification).not.toHaveBeenCalled();
    });

    it("uses the vendor's custom delayThresholdHours", async () => {
      const h = createHarness();
      h.vendorProfiles.findTrackingAlertSettings.mockResolvedValue({
        delayThresholdHours: 48,
        notifyOnDelay: true,
      });

      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(30)));
      await h.worker.run();
      expect(
        h.notificationsService.notifyShipmentStalled,
      ).not.toHaveBeenCalled();

      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(49)));
      await h.worker.run();
      expect(
        h.notificationsService.notifyShipmentStalled,
      ).toHaveBeenCalledTimes(1);
    });

    it('does not send a STALLED alert for a delivered shipment', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue({
        status: 'DELIVERED',
        events: [
          {
            status: 'DELIVERED',
            description: 'Delivered',
            timestamp: hoursAgo(72),
          },
        ],
      });

      await h.worker.run();

      expect(
        h.notificationsService.notifyShipmentStalled,
      ).not.toHaveBeenCalled();
    });

    it('logs and carries on when the alert fails', async () => {
      const h = createHarness();
      h.notificationsService.notifyShipmentStalled.mockRejectedValue(
        new Error('sms down'),
      );
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(30)));

      await expect(h.worker.run()).resolves.not.toThrow();
      expect(h.escrowRepository.markTrackingChecked).toHaveBeenCalledWith(
        'escrow-1',
      );
    });
  });

  describe('refreshEscrow() (#1379)', () => {
    it('records a DELIVERED status and returns what the carrier reported', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue({
        status: 'DELIVERED',
        carrier: 'GIGL',
        events: [
          { status: 'DELIVERED', description: 'Delivered', timestamp: NOW },
        ],
      });

      const result = await h.worker.refreshEscrow('escrow-1');

      expect(h.contractService.recordDelivery).toHaveBeenCalledWith(
        42n,
        ADMIN_ADDRESS,
      );
      expect(h.escrowRepository.markDelivered).toHaveBeenCalledWith(
        'escrow-1',
        expect.any(Date),
      );
      expect(h.notificationsService.notifyDelivered).toHaveBeenCalled();
      expect(h.trackingEvents.recordCheckpoints).toHaveBeenCalled();
      expect(result).toMatchObject({
        escrowId: 'escrow-1',
        carrierStatus: 'DELIVERED',
        carrier: 'GIGL',
        previousState: 'SHIPPED',
        state: 'DELIVERED',
      });
    });

    it('returns the carrier status without recording a delivery when still in transit', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockResolvedValue(inTransit(hoursAgo(1)));

      const result = await h.worker.refreshEscrow('escrow-1');

      expect(h.contractService.recordDelivery).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        carrierStatus: 'IN_TRANSIT',
        previousState: 'SHIPPED',
        state: 'SHIPPED',
      });
    });

    it.each([
      ['not SHIPPED', { state: 'FUNDED' as const }],
      ['missing a tracking id', { trackingId: null }],
      ['not linked on-chain', { contractEscrowId: null }],
    ])('rejects an escrow that is %s with 409', async (_label, overrides) => {
      const h = createHarness();
      h.setRow(overrides);

      await expect(h.worker.refreshEscrow('escrow-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(h.logisticsRegistry.getStatus).not.toHaveBeenCalled();
    });

    it('returns 404 for an unknown escrow', async () => {
      const h = createHarness();
      h.escrowRepository.findById.mockResolvedValue(
        null as unknown as EscrowRecord,
      );

      await expect(h.worker.refreshEscrow('missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('reports a carrier failure as 502 and releases nothing it did not claim', async () => {
      const h = createHarness();
      h.logisticsRegistry.getStatus.mockRejectedValue(new Error('timeout'));

      await expect(h.worker.refreshEscrow('escrow-1')).rejects.toBeInstanceOf(
        BadGatewayException,
      );
      expect(h.escrowRepository.claimDelivery).not.toHaveBeenCalled();
      expect(h.escrowRepository.markTrackingChecked).toHaveBeenCalledWith(
        'escrow-1',
      );
    });
  });
});
