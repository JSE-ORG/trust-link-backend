import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { StrKey } from '@stellar/stellar-sdk';
import { NotificationsService } from './notifications.service';
import { ConfigService } from '../config/config.service';
import { SENDGRID_CLIENT, TWILIO_CLIENT } from './notifications.tokens';
import {
  EscrowRecord,
  PrismaService,
  toEscrowRecord,
} from '../prisma/prisma.service';
import { NotificationRepository } from './notification.repository';
import { ensureVendors } from '../../test/prisma-helpers';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import * as contactEncryption from '../common/sanitization/contact-encryption.util';

/** A syntactically valid SendGrid dynamic template id (d- + 32 hex). */
function templateId(seed: string): string {
  return `d-${seed.repeat(32).slice(0, 32)}`;
}

const EMAIL_CONFIG: Record<string, string> = {
  SENDGRID_API_KEY: 'SG.test-api-key',
  SENDGRID_FROM_EMAIL: 'notifications@example.test',
  SENDGRID_TEMPLATE_FUNDED: templateId('a'),
  SENDGRID_TEMPLATE_SHIPPED: templateId('b'),
  SENDGRID_TEMPLATE_DELIVERED: templateId('c'),
  SENDGRID_TEMPLATE_DISPUTED: templateId('d'),
  SENDGRID_TEMPLATE_COMPLETED: templateId('e'),
  SENDGRID_TEMPLATE_REFUNDED: templateId('f'),
  SENDGRID_TEMPLATE_CANCELLED: templateId('1'),
  SENDGRID_TEMPLATE_DELAYED: templateId('2'),
  SENDGRID_TEMPLATE_EXCEPTION: templateId('3'),
  SENDGRID_TEMPLATE_DISPUTE_RESPONSE: templateId('4'),
  SENDGRID_TEMPLATE_DISPUTE_MESSAGE: templateId('5'),
};
const VENDOR_EMAIL = 'vendor@example.test';
const VENDOR_PHONE = '+15555550100';

/** A valid 56-char base32 Stellar ed25519 public key (starts with G). */
const VALID_STELLAR_PUBLIC_KEY =
  'GDUI2TZ4FY7F5NQQ3GJ6ZCRKIOABSXBZWMHWMGK34LZDPNNCSYLOD4YD';

/** Minimal ConfigService stand-in returning `values[key]`. */
function emailConfig(
  values: Record<string, string | undefined>,
): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

/**
 * VendorProfileRepository stand-in for specs that build the service by hand.
 * Without one, vendor notifications are recorded as undeliverable (#946).
 */
function vendorProfilesStub(
  channels: Array<'EMAIL' | 'SMS'> = ['EMAIL'],
): VendorProfileRepository {
  return {
    findByAddress: jest
      .fn()
      .mockResolvedValue({ email: VENDOR_EMAIL, phone: VENDOR_PHONE }),
    findNotificationPreferences: jest
      .fn()
      .mockResolvedValue({ notificationChannels: channels }),
  } as unknown as VendorProfileRepository;
}

describe('NotificationsService', () => {
  let service: NotificationsService;
  let prisma: PrismaService;
  let sendGrid: { send: jest.Mock };
  let twilio: { messages: { create: jest.Mock } };

  let escrow: EscrowRecord = {
    id: 'escrow-1',
    contractEscrowId: null,
    itemName: 'Widget',
    itemRef: 'ref-1',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'GBUYER',
    vendorAddress: 'GVENDOR',
    state: 'FUNDED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  beforeEach(async () => {
    sendGrid = { send: jest.fn().mockResolvedValue([{ headers: {} }]) };
    twilio = {
      messages: { create: jest.fn().mockResolvedValue({ sid: 'SM123' }) },
    };

    // #839 — A real SendGrid client is only ever handed a verified sender and a
    // configured dynamic template id, so the spec supplies both. Without them
    // dispatchEmail() now records the notification as unsent instead of calling
    // the provider (see the "unconfigured email" tests below).
    const moduleRef = await Test.createTestingModule({
      providers: [
        NotificationsService,
        // Issue #845: NotificationsService writes through the repository; the
        // spec keeps PrismaService directly to seed and assert against the
        // same database.
        NotificationRepository,
        VendorProfileRepository,
        PrismaService,
        { provide: SENDGRID_CLIENT, useValue: sendGrid },
        { provide: TWILIO_CLIENT, useValue: twilio },
        { provide: ConfigService, useValue: emailConfig(EMAIL_CONFIG) },
      ],
    }).compile();

    service = moduleRef.get(NotificationsService);
    prisma = moduleRef.get(PrismaService);

    await prisma.reset();
    await ensureVendors(prisma, escrow.vendorAddress);
    await prisma.vendorProfile.update({
      where: { address: escrow.vendorAddress },
      data: { email: VENDOR_EMAIL, phone: VENDOR_PHONE },
    });
    await prisma.vendorTrackingSettings.create({
      data: {
        vendorAddress: escrow.vendorAddress,
        notificationChannels: ['EMAIL', 'SMS'],
      },
    });
    escrow = toEscrowRecord(
      await prisma.escrow.create({
        data: {
          itemName: escrow.itemName,
          itemRef: escrow.itemRef,
          amount: escrow.amount,
          currency: escrow.currency,
          buyerAddress: escrow.buyerAddress,
          vendorAddress: escrow.vendorAddress,
          state: escrow.state,
        },
      }),
    );

    // Prevent actual timer delays in all tests
    jest
      .spyOn(service, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await prisma?.$disconnect();
    jest.restoreAllMocks();
  });

  describe('notification message formatting and required fields (#240)', () => {
    it('creates a notification record with the message field set', async () => {
      await service.notifyFunded(escrow);

      const notifications = await prisma.notification.findMany();
      expect(notifications.length).toBeGreaterThan(0);

      const record = notifications[0];
      expect(record.message).toBeDefined();
      expect(record.message).toBe(`FUNDED: ${escrow.itemName}`);
    });

    it('sets all required fields (message, escrowId, type, channel, recipientAddress)', async () => {
      await service.notifyFunded(escrow);

      const notifications = await prisma.notification.findMany();
      const record = notifications[0];

      expect(record.escrowId).toBe(escrow.id);
      expect(record.type).toBe('FUNDED');
      expect(record.channel).toMatch(/^(EMAIL|SMS)$/);
      expect([VENDOR_EMAIL, VENDOR_PHONE]).toContain(record.recipientAddress);
      expect(record.message).toBeTruthy();
    });

    it('creates a notification record with message field for SMS channel', async () => {
      await service.notifyDisputed(escrow);

      const notifications = await prisma.notification.findMany();
      const smsRecord = notifications.find((n) => n.channel === 'SMS');

      expect(smsRecord).toBeDefined();
      expect(smsRecord!.message).toBe(`DISPUTED: ${escrow.itemName}`);
    });
  });

  describe('happy-path dispatch behaviour (#18, #288)', () => {
    it('notifyFunded calls SendGrid and Twilio with the funded template', async () => {
      await service.notifyFunded(escrow);

      // #839 — the configured dynamic template id, not a synthesised
      // `trustlink-funded` that exists in no SendGrid account.
      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: VENDOR_EMAIL,
          from: 'notifications@example.test',
          templateId: EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED,
        }),
      );
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_PHONE }),
      );
    });

    it('dispatches SMS via Twilio and records providerMessageId', async () => {
      const buyerPhone = '+15551234567';
      jest
        .spyOn(contactEncryption, 'decryptContact')
        .mockReturnValue(buyerPhone);
      const escrowWithPhone = {
        ...escrow,
        buyerContactPhone: 'enc-phone',
      };
      await service.notifyShipped(escrowWithPhone);

      expect(twilio.messages.create).toHaveBeenCalledTimes(1);
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: buyerPhone }),
      );

      const notifications = await prisma.notification.findMany();
      const smsRecord = notifications.find((n) => n.channel === 'SMS');
      expect(smsRecord).toBeDefined();
      expect(smsRecord!.type).toBe('SHIPPED');
      expect(smsRecord!.providerMessageId).toBe('SM123');
    });

    it('creates a notification record for each dispatch', async () => {
      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(2);
      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ channel: 'EMAIL', type: 'FUNDED' }),
          expect.objectContaining({ channel: 'SMS', type: 'FUNDED' }),
        ]),
      );
    });

    it('supports all escrow notification event types and stores records', async () => {
      await service.notifyFunded(escrow);
      await service.notifyShipped(escrow);
      await service.notifyDelivered(escrow);
      await service.notifyDisputed(escrow);
      await service.notifyCompleted(escrow);
      await service.notifyRefunded(escrow);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(14);
      expect(records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'DELIVERED' }),
          expect.objectContaining({ type: 'DISPUTED' }),
          expect.objectContaining({ type: 'COMPLETED' }),
          expect.objectContaining({ type: 'REFUNDED' }),
        ]),
      );
    });

    describe('notifyOnDelivery setting (#1159)', () => {
      it('when notifyOnDelivery is false, vendor receives no delivered notification while buyer still does', async () => {
        await prisma.vendorTrackingSettings.update({
          where: { vendorAddress: escrow.vendorAddress },
          data: { notifyOnDelivery: false },
        });

        await service.notifyDelivered(escrow);

        const records = await prisma.notification.findMany({
          where: { type: 'DELIVERED' },
        });
        expect(records.length).toBeGreaterThan(0);
        expect(
          records.some(
            (r) =>
              r.recipientAddress === VENDOR_EMAIL ||
              r.recipientAddress === VENDOR_PHONE,
          ),
        ).toBe(false);
      });

      it('when notifyOnDelivery is true, vendor receives delivered notification and buyer does too', async () => {
        await prisma.vendorTrackingSettings.update({
          where: { vendorAddress: escrow.vendorAddress },
          data: { notifyOnDelivery: true },
        });

        await service.notifyDelivered(escrow);

        const records = await prisma.notification.findMany({
          where: { type: 'DELIVERED' },
        });
        expect(records.some((r) => r.recipientAddress === VENDOR_EMAIL)).toBe(
          true,
        );
        expect(records.some((r) => r.recipientAddress === VENDOR_PHONE)).toBe(
          true,
        );
        expect(
          records.some((r) => r.recipientAddress === escrow.buyerAddress),
        ).toBe(true);
      });
    });

    it('uses vendor for funded notifications and buyer for shipped notifications', async () => {
      await service.notifyFunded(escrow);
      await service.notifyShipped({ ...escrow, state: 'SHIPPED' });

      const recipients = (await prisma.notification.findMany()).map(
        (record) => record.recipientAddress,
      );
      expect(recipients).toEqual([
        VENDOR_EMAIL,
        VENDOR_PHONE,
        escrow.buyerAddress,
        escrow.buyerAddress,
      ]);
    });

    it('sends vendor notifications to VendorProfile email and phone when both are set', async () => {
      await service.notifyDisputed(escrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_EMAIL }),
      );
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_PHONE }),
      );
    });

    it('skips only the missing vendor phone channel', async () => {
      await prisma.vendorProfile.update({
        where: { address: escrow.vendorAddress },
        data: { phone: null },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_EMAIL }),
      );
      expect(twilio.messages.create).not.toHaveBeenCalled();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('No vendor phone'),
      );
    });

    it('skips only the missing vendor email channel', async () => {
      await prisma.vendorProfile.update({
        where: { address: escrow.vendorAddress },
        data: { email: null },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).not.toHaveBeenCalled();
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_PHONE }),
      );
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('No vendor email'),
      );
    });

    it('skips both vendor channels when neither contact field is set', async () => {
      await prisma.vendorProfile.update({
        where: { address: escrow.vendorAddress },
        data: { email: null, phone: null },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).not.toHaveBeenCalled();
      expect(twilio.messages.create).not.toHaveBeenCalled();
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('No vendor email'),
      );
      expect(Logger.prototype.warn).toHaveBeenCalledWith(
        expect.stringContaining('No vendor phone'),
      );
    });
  });

  describe('vendor notification channel preferences (#944)', () => {
    it('sends only EMAIL when vendor preferences specify EMAIL only', async () => {
      await prisma.vendorTrackingSettings.update({
        where: { vendorAddress: escrow.vendorAddress },
        data: { notificationChannels: ['EMAIL'] },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_EMAIL }),
      );
      expect(twilio.messages.create).not.toHaveBeenCalled();
    });

    it('sends only SMS when vendor preferences specify SMS only', async () => {
      await prisma.vendorTrackingSettings.update({
        where: { vendorAddress: escrow.vendorAddress },
        data: { notificationChannels: ['SMS'] },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).not.toHaveBeenCalled();
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_PHONE }),
      );
    });

    it('sends both EMAIL and SMS when vendor preferences specify both', async () => {
      await prisma.vendorTrackingSettings.update({
        where: { vendorAddress: escrow.vendorAddress },
        data: { notificationChannels: ['EMAIL', 'SMS'] },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_EMAIL }),
      );
      expect(twilio.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_PHONE }),
      );
    });

    it('defaults to EMAIL only when no settings row exists', async () => {
      await prisma.vendorTrackingSettings.deleteMany({
        where: { vendorAddress: escrow.vendorAddress },
      });

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ to: VENDOR_EMAIL }),
      );
      expect(twilio.messages.create).not.toHaveBeenCalled();
    });
  });

  describe('unconfigured email provider behaviour (#839)', () => {
    it('is a no-op (noop provider) when SendGrid is not configured', async () => {
      const serviceNoSendgrid = new NotificationsService(
        new NotificationRepository(prisma),
        undefined,
        twilio,
        undefined,
        new VendorProfileRepository(prisma),
      );

      await expect(
        serviceNoSendgrid.notifyFunded(escrow),
      ).resolves.toBeUndefined();

      const notifications = await prisma.notification.findMany();
      const emailRecord = notifications.find((n) => n.channel === 'EMAIL');
      expect(emailRecord).toBeDefined();
      expect(emailRecord!.attemptCount).toBe(1);
    });

    it('is a no-op (noop provider) when Twilio is not configured', async () => {
      const serviceNoTwilio = new NotificationsService(
        new NotificationRepository(prisma),
        sendGrid,
        undefined,
        undefined,
        new VendorProfileRepository(prisma),
      );

      await expect(
        serviceNoTwilio.notifyDisputed(escrow),
      ).resolves.toBeUndefined();

      const notifications = await prisma.notification.findMany();
      const smsRecord = notifications.find((n) => n.channel === 'SMS');
      expect(smsRecord).toBeDefined();
      expect(smsRecord!.attemptCount).toBe(1);
    });
  });

  describe('retry behaviour (#18, #288)', () => {
    it('retries up to 3 times on transient provider failure then resolves', async () => {
      sendGrid.send
        .mockRejectedValueOnce(new Error('upstream down'))
        .mockRejectedValueOnce(new Error('upstream down'))
        .mockResolvedValueOnce([{ headers: {} }]);
      twilio.messages.create
        .mockRejectedValueOnce(new Error('upstream down'))
        .mockRejectedValueOnce(new Error('upstream down'))
        .mockResolvedValueOnce({ sid: 'SM2' });

      await expect(service.notifyFunded(escrow)).resolves.toBeUndefined();

      expect(sendGrid.send).toHaveBeenCalledTimes(3);
      expect(twilio.messages.create).toHaveBeenCalledTimes(3);
    });

    it('records attemptCount=1 on first-attempt success', async () => {
      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.attemptCount).toBe(1);
      }
    });

    it('records attemptCount=2 when second attempt succeeds', async () => {
      sendGrid.send
        .mockRejectedValueOnce(new Error('transient'))
        .mockResolvedValueOnce([{ headers: {} }]);
      twilio.messages.create
        .mockRejectedValueOnce(new Error('transient'))
        .mockResolvedValueOnce({ sid: 'SM3' });

      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.attemptCount).toBe(2);
      }
    });

    it('records attemptCount=3 after exhausting all retries', async () => {
      sendGrid.send.mockRejectedValue(new Error('persistent failure'));
      twilio.messages.create.mockRejectedValue(new Error('persistent failure'));

      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.attemptCount).toBe(3);
      }
    });

    it('applies exponentially increasing delays between retries', async () => {
      const sleepSpy = jest.spyOn(
        service,
        'sleep' as keyof NotificationsService,
      );
      sendGrid.send
        .mockRejectedValueOnce(new Error('fail'))
        .mockRejectedValueOnce(new Error('fail'))
        .mockResolvedValueOnce([{ headers: {} }]);
      twilio.messages.create.mockResolvedValue({ sid: 'SM1' });

      await service.notifyFunded(escrow);

      const emailSleepCalls = sleepSpy.mock.calls.filter((_, i) => i < 2);
      expect(emailSleepCalls[0][0]).toBe(1000);
      expect(emailSleepCalls[1][0]).toBe(2000);
    });

    it('catches provider failures and logs without throwing', async () => {
      sendGrid.send.mockRejectedValue(new Error('sendgrid down'));
      twilio.messages.create.mockRejectedValue(new Error('twilio down'));

      await expect(service.notifyFunded(escrow)).resolves.toBeUndefined();
      expect(Logger.prototype.error).toHaveBeenCalledTimes(2);
    });

    it('does not retry non-retryable 4xx errors (e.g. 400 Bad Request) and fails after 1 attempt (#947)', async () => {
      const badRequestError = Object.assign(new Error('bad request'), {
        status: 400,
      });
      sendGrid.send.mockRejectedValue(badRequestError);
      twilio.messages.create.mockRejectedValue(badRequestError);

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledTimes(1);
      expect(twilio.messages.create).toHaveBeenCalledTimes(1);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(2);
      for (const r of records) {
        expect(r.attemptCount).toBe(1);
        expect(r.lastResponseCode).toBe(400);
      }
    });

    it('retries 5xx server errors up to 3 times (#947)', async () => {
      const serverError = Object.assign(new Error('service unavailable'), {
        status: 503,
      });
      sendGrid.send.mockRejectedValue(serverError);
      twilio.messages.create.mockRejectedValue(serverError);

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledTimes(3);
      expect(twilio.messages.create).toHaveBeenCalledTimes(3);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(2);
      for (const r of records) {
        expect(r.attemptCount).toBe(3);
        expect(r.lastResponseCode).toBe(503);
      }
    });

    it('retries retryable 4xx errors (408 and 429) up to 3 times (#947)', async () => {
      const rateLimitError = Object.assign(new Error('rate limited'), {
        status: 429,
      });
      sendGrid.send.mockRejectedValue(rateLimitError);
      twilio.messages.create.mockRejectedValue(rateLimitError);

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledTimes(3);
      expect(twilio.messages.create).toHaveBeenCalledTimes(3);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(2);
      for (const r of records) {
        expect(r.attemptCount).toBe(3);
        expect(r.lastResponseCode).toBe(429);
      }
    });

    it('retries network errors with null status up to 3 times (#947)', async () => {
      const networkError = new Error('network timeout');
      sendGrid.send.mockRejectedValue(networkError);
      twilio.messages.create.mockRejectedValue(networkError);

      await service.notifyFunded(escrow);

      expect(sendGrid.send).toHaveBeenCalledTimes(3);
      expect(twilio.messages.create).toHaveBeenCalledTimes(3);

      const records = await prisma.notification.findMany();
      expect(records).toHaveLength(2);
      for (const r of records) {
        expect(r.attemptCount).toBe(3);
        expect(r.lastResponseCode).toBeNull();
      }
    });
  });

  describe('response-code logging (#18, #288)', () => {
    it('logs HTTP response code from provider error into the notification record', async () => {
      const httpError = Object.assign(new Error('rate limited'), { code: 429 });
      sendGrid.send.mockRejectedValue(httpError);
      twilio.messages.create.mockRejectedValue(httpError);

      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.lastResponseCode).toBe(429);
      }
    });

    it('stores null response code when provider error carries no status', async () => {
      sendGrid.send.mockRejectedValue(new Error('unknown error'));
      twilio.messages.create.mockRejectedValue(new Error('unknown error'));

      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.lastResponseCode).toBeNull();
      }
    });

    it('logs response code from nested error.response.statusCode', async () => {
      const nestedError = Object.assign(new Error('server error'), {
        response: { statusCode: 503 },
      });
      sendGrid.send.mockRejectedValue(nestedError);
      twilio.messages.create.mockRejectedValue(nestedError);

      await service.notifyFunded(escrow);

      const records = await prisma.notification.findMany();
      for (const r of records) {
        expect(r.lastResponseCode).toBe(503);
      }
    });
  });
});

// ── Issue #726 — channel selection + provider error parsing ──────────────────

describe('NotificationsService (#726) — channel selection', () => {
  // Uses an in-memory prisma stub — no Postgres required.
  // The stub captures notification.create calls so we can inspect which
  // channels were dispatched and what recipientAddress was used.

  const makeStubEscrow = (
    overrides: Partial<EscrowRecord> = {},
  ): EscrowRecord => ({
    id: 'escrow-726',
    itemName: 'Widget',
    itemRef: 'ref-726',
    amount: 50,
    currency: 'USDC',
    buyerAddress: 'GBUYER726',
    vendorAddress: 'GVENDOR',
    state: 'SHIPPED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    contractEscrowId: null,
    buyerContactEmail: null,
    buyerContactPhone: null,
    ...overrides,
  });

  function makeStubPrisma() {
    const created: Array<Record<string, unknown>> = [];
    return {
      stubPrisma: {
        notification: {
          create: jest
            .fn()
            .mockImplementation(
              ({ data }: { data: Record<string, unknown> }) => {
                created.push(data);
                return Promise.resolve(data);
              },
            ),
          findMany: jest
            .fn()
            .mockImplementation(() => Promise.resolve(created)),
        },
      } as unknown as PrismaService,
      created,
    };
  }

  let service: NotificationsService;
  let created: Array<Record<string, unknown>>;

  beforeEach(() => {
    const stub = makeStubPrisma();
    created = stub.created;
    // Issue #845: the service takes the repository; the Prisma-shaped
    // stub keeps working because the repository calls `notification.create`.
    service = new NotificationsService(
      new NotificationRepository(stub.stubPrisma),
    );
    jest
      .spyOn(service, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('sends only EMAIL when only buyerContactEmail resolves', async () => {
    // Supply a non-null stored value so tryDecrypt actually calls decryptContact
    const escrow = makeStubEscrow({
      buyerContactEmail: 'encrypted-email',
      buyerContactPhone: 'encrypted-phone',
    });

    jest
      .spyOn(contactEncryption, 'decryptContact')
      .mockImplementationOnce(() => 'buyer@example.com') // email succeeds
      .mockImplementationOnce(() => {
        throw new Error('bad phone');
      }); // phone fails

    await service.notifyShipped(escrow);

    const channels = created.map((n) => n.channel);
    expect(channels).toContain('EMAIL');
    expect(channels).not.toContain('SMS');

    const emailRecord = created.find((n) => n.channel === 'EMAIL');
    expect(emailRecord!.recipientAddress).toBe('buyer@example.com');
  });

  it('sends only SMS when only buyerContactPhone resolves', async () => {
    const escrow = makeStubEscrow({
      buyerContactEmail: 'encrypted-email',
      buyerContactPhone: 'encrypted-phone',
    });

    jest
      .spyOn(contactEncryption, 'decryptContact')
      .mockImplementationOnce(() => {
        throw new Error('bad email');
      }) // email fails
      .mockImplementationOnce(() => '+15550001234'); // phone succeeds

    await service.notifyShipped(escrow);

    const channels = created.map((n) => n.channel);
    expect(channels).toContain('SMS');
    expect(channels).not.toContain('EMAIL');

    const smsRecord = created.find((n) => n.channel === 'SMS');
    expect(smsRecord!.recipientAddress).toBe('+15550001234');
  });

  it('falls back to Stellar buyerAddress when neither email nor phone resolves, and writes a notification row', async () => {
    // No stored contact fields — tryDecrypt returns null immediately without
    // calling decryptContact, so the no-contact branch is exercised.
    const escrow = makeStubEscrow({ buyerAddress: 'GBUYER_NO_CONTACT' });

    await service.notifyShipped(escrow);

    // Records EMAIL and SMS as undeliverable without calling providers (issue #946)
    expect(created.length).toBeGreaterThanOrEqual(1);
    for (const n of created) {
      expect(n.recipientAddress).toBe('GBUYER_NO_CONTACT');
      expect(n.attemptCount).toBe(0);
      expect(n.providerMessageId).toBeNull();
    }
  });
});

describe('NotificationsService (#726) — extractResponseCode shapes', () => {
  // These tests exercise pure parsing logic — no database required.
  // A minimal prisma stub captures whatever lastResponseCode the service
  // computes and stores, without touching Postgres.

  const stubEscrow: EscrowRecord = {
    id: 'escrow-726-err',
    itemName: 'Widget',
    itemRef: 'ref-726-err',
    amount: 50,
    currency: 'USDC',
    buyerAddress: 'GBUYER726ERR',
    vendorAddress: 'GVENDOR',
    state: 'FUNDED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    contractEscrowId: null,
  };

  function makeStubPrisma() {
    // Captures the `data` passed to notification.create so tests can inspect it.
    const created: Array<Record<string, unknown>> = [];
    const stubPrisma = {
      notification: {
        create: jest
          .fn()
          .mockImplementation(({ data }: { data: Record<string, unknown> }) => {
            created.push(data);
            return Promise.resolve(data);
          }),
        findFirst: jest
          .fn()
          .mockImplementation(({ where }: { where: { channel?: string } }) =>
            Promise.resolve(
              created.find((r) => r.channel === where.channel) ?? null,
            ),
          ),
      },
    } as unknown as PrismaService;
    return { stubPrisma, created };
  }

  function makeSvc(error: unknown) {
    const { stubPrisma, created } = makeStubPrisma();
    const sendGrid = { send: jest.fn().mockRejectedValue(error) };
    // #839 — supply a valid sender + template ids so the call actually reaches
    // the provider; these tests are about reading the status code off the
    // rejection, not about the configuration guard.
    const svc = new NotificationsService(
      new NotificationRepository(stubPrisma),
      sendGrid,
      undefined,
      emailConfig(EMAIL_CONFIG),
      vendorProfilesStub(),
    );
    jest
      .spyOn(svc, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);
    return { svc, created };
  }

  afterEach(() => jest.restoreAllMocks());

  it('extracts status code from e.status (SendGrid-style top-level status)', async () => {
    const { svc, created } = makeSvc({ status: 403 });
    await svc.notifyFunded(stubEscrow);
    const email = created.find((r) => r.channel === 'EMAIL');
    expect(email!.lastResponseCode).toBe(403);
  });

  it('extracts status code from e.response.statusCode (SendGrid-style nested statusCode)', async () => {
    const { svc, created } = makeSvc({ response: { statusCode: 422 } });
    await svc.notifyFunded(stubEscrow);
    const email = created.find((r) => r.channel === 'EMAIL');
    expect(email!.lastResponseCode).toBe(422);
  });

  it('extracts status code from e.response.status (Twilio/Axios-style nested status)', async () => {
    const { svc, created } = makeSvc({ response: { status: 429 } });
    await svc.notifyFunded(stubEscrow);
    const email = created.find((r) => r.channel === 'EMAIL');
    expect(email!.lastResponseCode).toBe(429);
  });

  it('returns null when error is not an object (primitive throw)', async () => {
    // Throwing a string — the guard `typeof error === 'object'` is false
    const { svc, created } = makeSvc('network timeout');
    await svc.notifyFunded(stubEscrow);
    const email = created.find((r) => r.channel === 'EMAIL');
    expect(email!.lastResponseCode).toBeNull();
  });
});

/**
 * Issue #839 — SendGrid was called with no `from` and a fabricated
 * `trustlink-<type>` template id, so every email was rejected once a real API
 * key was configured.
 *
 * These tests need no database: the service's only persistence on the email
 * path is the single `notification.create` audit row, which is stubbed.
 */
describe('NotificationsService SendGrid sender and template ids (#839)', () => {
  const stubEscrow: EscrowRecord = {
    id: 'escrow-839',
    contractEscrowId: null,
    itemName: 'Widget',
    itemRef: 'ref-839',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'GBUYER839',
    vendorAddress: 'GVENDOR839',
    state: 'FUNDED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    buyerContactEmail: 'enc-buyer-email',
  };

  function stubPrismaFor(created: unknown[]): PrismaService {
    return {
      notification: {
        create: jest.fn(({ data }: { data: unknown }) => {
          created.push(data);
          return Promise.resolve(data);
        }),
      },
    } as unknown as PrismaService;
  }

  function build(
    configValues: Record<string, string | undefined>,
    created: unknown[],
  ) {
    const sendGrid = { send: jest.fn().mockResolvedValue([{ headers: {} }]) };
    const svc = new NotificationsService(
      stubPrismaFor(created),
      sendGrid,
      undefined,
      emailConfig(configValues),
      vendorProfilesStub(),
    );
    jest
      .spyOn(svc, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);
    jest
      .spyOn(contactEncryption, 'decryptContact')
      .mockReturnValue('buyer@example.test');
    return { svc, sendGrid, created };
  }

  afterEach(() => jest.restoreAllMocks());

  // ── A sender is always sent ─────────────────────────────────────────────

  it('sends a verified `from` on every email', async () => {
    const { svc, sendGrid } = build(EMAIL_CONFIG, []);

    await svc.notifyFunded(stubEscrow);

    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'notifications@example.test' }),
    );
  });

  it('uses the configured sender rather than one derived from the recipient', async () => {
    const { svc, sendGrid } = build(EMAIL_CONFIG, []);

    await svc.notifyFunded(stubEscrow);

    const call = sendGrid.send.mock.calls[0][0] as Record<string, unknown>;
    expect(call.from).toBe(EMAIL_CONFIG.SENDGRID_FROM_EMAIL);
    expect(call.from).not.toBe(stubEscrow.vendorAddress);
  });

  // ── Every type maps to its own configured template id ───────────────────

  it.each([
    ['notifyFunded', EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED],
    ['notifyShipped', EMAIL_CONFIG.SENDGRID_TEMPLATE_SHIPPED],
    ['notifyDelivered', EMAIL_CONFIG.SENDGRID_TEMPLATE_DELIVERED],
    ['notifyCompleted', EMAIL_CONFIG.SENDGRID_TEMPLATE_COMPLETED],
    ['notifyRefunded', EMAIL_CONFIG.SENDGRID_TEMPLATE_REFUNDED],
  ] as const)(
    '%s sends the template id configured for that type',
    async (method, expectedTemplateId) => {
      const created: unknown[] = [];
      const { svc, sendGrid } = build(EMAIL_CONFIG, created);

      await svc[method](stubEscrow);

      expect(sendGrid.send).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: expectedTemplateId }),
      );
    },
  );

  it('never sends a `trustlink-<type>` template id', async () => {
    const { svc, sendGrid } = build(EMAIL_CONFIG, []);

    await svc.notifyFunded(stubEscrow);

    const call = sendGrid.send.mock.calls[0][0] as { templateId: string };
    expect(call.templateId).not.toMatch(/^trustlink-/);
  });

  it('sends the DISPUTED template id for the vendor dispute notification', async () => {
    const { svc, sendGrid } = build(EMAIL_CONFIG, []);

    await svc.notifyDisputed(stubEscrow);

    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: EMAIL_CONFIG.SENDGRID_TEMPLATE_DISPUTED,
      }),
    );
  });

  it('gives each type a distinct template id', () => {
    const ids = Object.values(EMAIL_CONFIG).filter((v) => v.startsWith('d-'));
    expect(new Set(ids).size).toBe(ids.length);
  });

  // ── A missing template id is reported at boot, not at send time ─────────

  it('logs an error at startup naming every type with no template id', () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const { svc } = build(
      {
        SENDGRID_API_KEY: 'SG.test-api-key',
        SENDGRID_FROM_EMAIL: 'notifications@example.test',
        SENDGRID_TEMPLATE_FUNDED: EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED,
      },
      [],
    );

    svc.onModuleInit();

    const message = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(message).toContain('SHIPPED');
    expect(message).toContain('DELIVERED');
    expect(message).toContain('DISPUTED');
    expect(message).toContain('COMPLETED');
    expect(message).toContain('REFUNDED');
    // The configured type must not be reported as missing.
    expect(message).not.toMatch(
      /notification type\(s\): .*?(^|,\s*)FUNDED(,|\.|$)/,
    );
    // And the config key is named so the operator knows what to set.
    expect(message).toContain('SENDGRID_TEMPLATE_SHIPPED');
  });

  it('logs no template error when every type is configured', () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const { svc } = build(EMAIL_CONFIG, []);

    svc.onModuleInit();

    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('does not report template ids at boot when no API key is configured', () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const { svc } = build({ SENDGRID_FROM_EMAIL: 'x@example.test' }, []);

    svc.onModuleInit();

    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('reports a missing sender at boot while a key is configured', () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const { svc } = build({ SENDGRID_API_KEY: 'SG.test-api-key' }, []);

    svc.onModuleInit();

    const message = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(message).toContain('SENDGRID_FROM_EMAIL');
  });

  // ── A missing template id is not retried at send time ───────────────────

  it('does not call the provider when the type has no template id', async () => {
    const created: unknown[] = [];
    const { svc, sendGrid } = build(
      {
        SENDGRID_API_KEY: 'SG.test-api-key',
        SENDGRID_FROM_EMAIL: 'notifications@example.test',
        SENDGRID_TEMPLATE_FUNDED: EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED,
      },
      created,
    );

    await svc.notifyShipped(stubEscrow);

    expect(sendGrid.send).not.toHaveBeenCalled();
  });

  it('still records an audit row for an unconfigured type', async () => {
    const created: unknown[] = [];
    const { svc } = build(
      {
        SENDGRID_API_KEY: 'SG.test-api-key',
        SENDGRID_FROM_EMAIL: 'notifications@example.test',
        SENDGRID_TEMPLATE_FUNDED: EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED,
      },
      created,
    );

    await svc.notifyShipped(stubEscrow);

    const email = created.find(
      (r) => (r as { channel: string }).channel === 'EMAIL',
    ) as { type: string; attemptCount: number } | undefined;
    expect(email).toBeDefined();
    expect(email!.type).toBe('SHIPPED');
    // No provider call was attempted, so no attempt was counted.
    expect(email!.attemptCount).toBe(0);
  });

  it('does not retry a permanently unconfigured email (one audit row only)', async () => {
    const created: unknown[] = [];
    const { svc, sendGrid } = build(
      { SENDGRID_API_KEY: 'SG.test-api-key' },
      created,
    );

    await svc.notifyFunded(stubEscrow);

    expect(sendGrid.send).not.toHaveBeenCalled();
    const emailRows = created.filter(
      (r) => (r as { channel: string }).channel === 'EMAIL',
    );
    expect(emailRows).toHaveLength(1);
  });

  it('treats a blank template id as unconfigured', async () => {
    const created: unknown[] = [];
    const { svc, sendGrid } = build(
      {
        SENDGRID_API_KEY: 'SG.test-api-key',
        SENDGRID_FROM_EMAIL: 'notifications@example.test',
        SENDGRID_TEMPLATE_FUNDED: '   ',
      },
      created,
    );

    await svc.notifyFunded(stubEscrow);

    expect(sendGrid.send).not.toHaveBeenCalled();
  });

  it('trims surrounding whitespace from a configured template id', async () => {
    const { svc, sendGrid } = build(
      {
        ...EMAIL_CONFIG,
        SENDGRID_TEMPLATE_FUNDED: `  ${EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED}  `,
      },
      [],
    );

    await svc.notifyFunded(stubEscrow);

    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: EMAIL_CONFIG.SENDGRID_TEMPLATE_FUNDED,
      }),
    );
  });

  // ── Unconfigured deployments keep working ───────────────────────────────

  it('still records the audit row when SendGrid is disabled (no-op client)', async () => {
    const created: unknown[] = [];
    const svc = new NotificationsService(stubPrismaFor(created));

    await svc.notifyFunded(stubEscrow);

    const email = created.find(
      (r) => (r as { channel: string }).channel === 'EMAIL',
    );
    expect(email).toBeDefined();
  });

  it('does not throw at boot when no ConfigService is available', () => {
    const svc = new NotificationsService(stubPrismaFor([]));
    expect(() => svc.onModuleInit()).not.toThrow();
  });
});

describe('NotificationsService (#946) — stop sending to Stellar addresses', () => {
  const stubEscrow: EscrowRecord = {
    id: 'escrow-946',
    contractEscrowId: null,
    itemName: 'Widget',
    itemRef: 'ref-946',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'GBUYER946_STELLAR_KEY_LONGER_THAN_50_CHARS_TEST',
    vendorAddress: 'GVENDOR946_STELLAR_KEY_LONGER_THAN_50_CHARS_TEST',
    state: 'DISPUTED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  function makeRepo(created: Array<Record<string, unknown>>) {
    return {
      create: jest.fn((data: unknown) => {
        created.push(data as Record<string, unknown>);
        return Promise.resolve(data);
      }),
    } as unknown as NotificationRepository;
  }

  it('notifies admin via SendGrid when ADMIN_NOTIFICATION_EMAIL is configured', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn().mockResolvedValue([{ headers: {} }]) };
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig({
      ...EMAIL_CONFIG,
      ADMIN_NOTIFICATION_EMAIL: 'admin@trustlink.org',
    });

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      twilio,
      config,
    );

    await svc.notifyDisputedAdmin(
      stubEscrow,
      'GADMIN_STELLAR_KEY_SHOULD_NOT_BE_SENT',
    );

    expect(sendGrid.send).toHaveBeenCalledTimes(1);
    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'admin@trustlink.org',
      }),
    );
    expect(sendGrid.send).not.toHaveBeenCalledWith(
      expect.objectContaining({
        to: expect.stringMatching(/^G/),
      }),
    );
    expect(twilio.messages.create).not.toHaveBeenCalled();
  });

  it('skips admin notification with a warning when ADMIN_NOTIFICATION_EMAIL is unset', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn() };
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig({
      ...EMAIL_CONFIG,
      ADMIN_NOTIFICATION_EMAIL: undefined,
    });

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      twilio,
      config,
    );

    await svc.notifyDisputedAdmin(
      stubEscrow,
      'GADMIN_STELLAR_KEY_SHOULD_NOT_BE_SENT',
    );

    expect(sendGrid.send).not.toHaveBeenCalled();
    expect(twilio.messages.create).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
  });

  it('records buyer notification as undeliverable without calling providers when contact info is missing', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn() };
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      twilio,
      config,
    );

    await svc.notifyCompleted(stubEscrow);

    expect(sendGrid.send).not.toHaveBeenCalled();
    expect(twilio.messages.create).not.toHaveBeenCalled();

    // #1387 — notifyCompleted also records vendor-side undeliverable rows;
    // assert on the buyer rows specifically.
    const buyerRows = created.filter(
      (row) => row.recipientAddress === stubEscrow.buyerAddress,
    );
    expect(buyerRows.length).toBeGreaterThanOrEqual(1);
    for (const row of buyerRows) {
      expect(row.attemptCount).toBe(0);
      expect(row.providerMessageId).toBeNull();
    }
  });

  it('neither SendGrid nor Twilio is called when a recipient address is a valid Stellar public key', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn() };
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      twilio,
      config,
    );

    await (
      svc as unknown as { dispatchEmail: (...args: unknown[]) => Promise<void> }
    ).dispatchEmail('SHIPPED', stubEscrow, VALID_STELLAR_PUBLIC_KEY);
    await (
      svc as unknown as { dispatchSms: (...args: unknown[]) => Promise<void> }
    ).dispatchSms('SHIPPED', stubEscrow, VALID_STELLAR_PUBLIC_KEY);

    expect(sendGrid.send).not.toHaveBeenCalled();
    expect(twilio.messages.create).not.toHaveBeenCalled();
    expect(created).toHaveLength(2);
    expect(created[0].attemptCount).toBe(0);
    expect(created[1].attemptCount).toBe(0);
  });

  it('does not call providers with a Stellar vendor address when VendorProfileRepository is unavailable (#946)', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn() };
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig(EMAIL_CONFIG);

    // No VendorProfileRepository argument → legacy path used to dispatch to G…
    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      twilio,
      config,
    );

    await svc.notifyDisputed({
      ...stubEscrow,
      vendorAddress: VALID_STELLAR_PUBLIC_KEY,
    });

    expect(sendGrid.send).not.toHaveBeenCalled();
    expect(twilio.messages.create).not.toHaveBeenCalled();
    expect(created.length).toBeGreaterThanOrEqual(1);
    for (const row of created) {
      expect(row.attemptCount).toBe(0);
      expect(row.providerMessageId).toBeNull();
    }
  });
});

// ── Issue #1062 — Emails starting with capital 'G' must be sent ──────────
//
// dispatchEmail and dispatchSms previously used `recipientAddress.startsWith('G')`
// to detect Stellar public keys. This incorrectly flagged real email addresses
// like `George@example.com` as Stellar keys, so they were recorded as
// undeliverable and never sent. The fix uses `StrKey.isValidEd25519PublicKey`
// which only returns true for valid 56-char base32-encoded ed25519 public keys.

describe('NotificationsService (#1062) — emails starting with G are sent, not blocked', () => {
  const stubEscrow: EscrowRecord = {
    id: 'escrow-1062',
    contractEscrowId: null,
    itemName: 'Widget',
    itemRef: 'ref-1062',
    amount: 100,
    currency: 'USDC',
    buyerAddress: 'GBUYER1062',
    vendorAddress: 'GVENDOR1062',
    state: 'FUNDED',
    trackingId: null,
    carrier: null,
    shippedAt: null,
    deliveredAt: null,
    deliveryRecordedAt: null,
    autoReleaseSubmittedAt: null,
    autoReleaseTxHash: null,
    disputeId: null,
    cancelledAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  function makeRepo(created: Array<Record<string, unknown>>) {
    return {
      create: jest.fn((data: unknown) => {
        created.push(data as Record<string, unknown>);
        return Promise.resolve(data);
      }),
    } as unknown as NotificationRepository;
  }

  afterEach(() => jest.restoreAllMocks());

  it('sends an email to an address that starts with G but is not a Stellar key', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn().mockResolvedValue([{ headers: {} }]) };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      undefined,
      config,
    );
    jest
      .spyOn(svc, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);

    // George@example.com starts with 'G' but is not a valid Stellar public key
    await (
      svc as unknown as { dispatchEmail: (...args: unknown[]) => Promise<void> }
    ).dispatchEmail('FUNDED', stubEscrow, 'George@example.com');

    // The email WAS sent — this is the bug: it used to be blocked
    expect(sendGrid.send).toHaveBeenCalledTimes(1);
    expect(sendGrid.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'George@example.com' }),
    );

    // An audit row was written with attemptCount=1 (the send succeeded)
    expect(created).toHaveLength(1);
    expect(created[0].channel).toBe('EMAIL');
    expect(created[0].recipientAddress).toBe('George@example.com');
    expect(created[0].attemptCount).toBe(1);
  });

  it('sends an SMS to a phone number that starts with G but is not a Stellar key', async () => {
    const created: Array<Record<string, unknown>> = [];
    const twilio = {
      messages: { create: jest.fn().mockResolvedValue({ sid: 'SM1062' }) },
    };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      undefined,
      twilio,
      config,
    );
    jest
      .spyOn(svc, 'sleep' as keyof NotificationsService)
      .mockResolvedValue(undefined);

    // A phone number string that starts with 'G' — not a valid Stellar key
    await (
      svc as unknown as { dispatchSms: (...args: unknown[]) => Promise<void> }
    ).dispatchSms('FUNDED', stubEscrow, 'GSM-555-0199');

    expect(twilio.messages.create).toHaveBeenCalledTimes(1);
    expect(twilio.messages.create).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'GSM-555-0199' }),
    );

    expect(created).toHaveLength(1);
    expect(created[0].channel).toBe('SMS');
    expect(created[0].recipientAddress).toBe('GSM-555-0199');
    expect(created[0].attemptCount).toBe(1);
  });

  it('records a real Stellar public key as undeliverable for email', async () => {
    const created: Array<Record<string, unknown>> = [];
    const sendGrid = { send: jest.fn() };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      sendGrid,
      undefined,
      config,
    );

    // A valid 56-char Stellar ed25519 public key
    expect(StrKey.isValidEd25519PublicKey(VALID_STELLAR_PUBLIC_KEY)).toBe(true);

    await (
      svc as unknown as { dispatchEmail: (...args: unknown[]) => Promise<void> }
    ).dispatchEmail('FUNDED', stubEscrow, VALID_STELLAR_PUBLIC_KEY);

    // The email was NOT sent
    expect(sendGrid.send).not.toHaveBeenCalled();

    // But an undeliverable audit row was written
    expect(created).toHaveLength(1);
    expect(created[0].channel).toBe('EMAIL');
    expect(created[0].recipientAddress).toBe(VALID_STELLAR_PUBLIC_KEY);
    expect(created[0].attemptCount).toBe(0);
    expect(created[0].providerMessageId).toBeNull();
  });

  it('records a real Stellar public key as undeliverable for SMS', async () => {
    const created: Array<Record<string, unknown>> = [];
    const twilio = { messages: { create: jest.fn() } };
    const config = emailConfig(EMAIL_CONFIG);

    const svc = new NotificationsService(
      makeRepo(created),
      undefined,
      twilio,
      config,
    );

    await (
      svc as unknown as { dispatchSms: (...args: unknown[]) => Promise<void> }
    ).dispatchSms('FUNDED', stubEscrow, VALID_STELLAR_PUBLIC_KEY);

    expect(twilio.messages.create).not.toHaveBeenCalled();

    expect(created).toHaveLength(1);
    expect(created[0].channel).toBe('SMS');
    expect(created[0].recipientAddress).toBe(VALID_STELLAR_PUBLIC_KEY);
    expect(created[0].attemptCount).toBe(0);
    expect(created[0].providerMessageId).toBeNull();
  });
});
