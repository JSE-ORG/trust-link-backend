import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { TracingService } from '../tracing/tracing.service';
import { isValidStellarPublicKey } from '../stellar/key-validation';
import { EscrowRecord, NotificationType, PrismaService } from '../prisma/prisma.service';
import { ConfigService } from '../config/config.service';
import {
  CreateNotificationInput,
  NotificationRepository,
} from './notification.repository';
import { SENDGRID_CLIENT, TWILIO_CLIENT } from './notifications.tokens';
import { decryptContact } from '../common/sanitization/contact-encryption.util';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { VendorAccountDetailsService } from '../vendor/vendor-account-details.service';
import { DEFAULT_NOTIFICATION_CHANNELS } from '../vendor/vendor.constants';
import { VendorWebhookService } from '../vendor-webhooks/vendor-webhook.service';
import type { StaleOpenDispute } from '../dispute/dispute.repository';

interface SendGridClient {
  send(message: Record<string, unknown>): Promise<unknown>;
}

interface TwilioClient {
  messages: {
    create(message: Record<string, unknown>): Promise<{ sid?: string }>;
  };
}

const noopSendGrid: SendGridClient = {
  send: () => Promise.resolve(undefined),
};
const noopTwilio: TwilioClient = {
  messages: { create: () => Promise.resolve({ sid: undefined }) },
};

const MAX_ATTEMPTS = 3;
const SMS_MESSAGES: Record<NotificationType, string> = {
  FUNDED: 'Your escrow is funded: ',
  SHIPPED: 'Your escrow has shipped: ',
  DELIVERED: 'Your escrow was delivered: ',
  DISPUTED: 'Your escrow is under dispute: ',
  COMPLETED: 'Your escrow is complete: ',
  REFUNDED: 'Your escrow was refunded: ',
  CANCELLED: 'Your escrow was cancelled: ',
  DELAYED: 'Shipment delayed: ',
  EXCEPTION: 'Shipment exception: ',
  DISPUTE_RESPONSE: 'Dispute response received: ',
  DISPUTE_MESSAGE: 'New dispute message: ',
  RELEASE_REMINDER: 'Escrow release coming up: ',
  SHIP_REMINDER: 'Please ship your escrow: ',
  STALLED: 'Shipment not moving: ',
};

export function formatSmsMessage(
  type: NotificationType,
  itemName: string,
): string {
  const prefix = SMS_MESSAGES[type];
  const available = Math.max(0, 160 - prefix.length);
  const name =
    itemName.length > available
      ? itemName.slice(0, Math.max(0, available - 1)) + '…'
      : itemName;
  return prefix + name;
}

type NotificationWriter =
  | NotificationRepository
  | {
      notification?: {
        create(args: { data: CreateNotificationInput }): Promise<unknown>;
      };
    };

/**
 * #839 — Every notification type the service can emit, paired with the config
 * key holding its SendGrid dynamic template id.
 *
 * The dispatch path used to synthesise ``trustlink-<type>`` and send that as
 * the template id. No SendGrid account has a template with that name, so every
 * request was rejected; the ids are now read from configuration. Keeping the
 * type→key mapping in one place lets the boot check and the send path agree,
 * and makes a newly added type a compile error rather than a silent failure.
 */
const TEMPLATE_ID_CONFIG_KEYS: Record<
  NotificationType,
  | 'SENDGRID_TEMPLATE_FUNDED'
  | 'SENDGRID_TEMPLATE_SHIPPED'
  | 'SENDGRID_TEMPLATE_DELIVERED'
  | 'SENDGRID_TEMPLATE_DISPUTED'
  | 'SENDGRID_TEMPLATE_COMPLETED'
  | 'SENDGRID_TEMPLATE_REFUNDED'
  | 'SENDGRID_TEMPLATE_CANCELLED'
  | 'SENDGRID_TEMPLATE_DELAYED'
  | 'SENDGRID_TEMPLATE_EXCEPTION'
  | 'SENDGRID_TEMPLATE_RELEASE_REMINDER'
  | 'SENDGRID_TEMPLATE_SHIP_REMINDER'
  | 'SENDGRID_TEMPLATE_DISPUTE_RESPONSE'
  | 'SENDGRID_TEMPLATE_DISPUTE_MESSAGE'
  | 'SENDGRID_TEMPLATE_STALLED'
> = {
  FUNDED: 'SENDGRID_TEMPLATE_FUNDED',
  SHIPPED: 'SENDGRID_TEMPLATE_SHIPPED',
  DELIVERED: 'SENDGRID_TEMPLATE_DELIVERED',
  DISPUTED: 'SENDGRID_TEMPLATE_DISPUTED',
  COMPLETED: 'SENDGRID_TEMPLATE_COMPLETED',
  REFUNDED: 'SENDGRID_TEMPLATE_REFUNDED',
  CANCELLED: 'SENDGRID_TEMPLATE_CANCELLED',
  DELAYED: 'SENDGRID_TEMPLATE_DELAYED',
  EXCEPTION: 'SENDGRID_TEMPLATE_EXCEPTION',
  RELEASE_REMINDER: 'SENDGRID_TEMPLATE_RELEASE_REMINDER',
  SHIP_REMINDER: 'SENDGRID_TEMPLATE_SHIP_REMINDER',
  DISPUTE_RESPONSE: 'SENDGRID_TEMPLATE_DISPUTE_RESPONSE',
  DISPUTE_MESSAGE: 'SENDGRID_TEMPLATE_DISPUTE_MESSAGE',
  STALLED: 'SENDGRID_TEMPLATE_STALLED',
};

/**
 * Optional context threaded through buyer/vendor dispatch. `paymentUrl`
 * carries the escrow payment link so the buyer-facing sends (#1388) can
 * include it in the email template data and the SMS body.
 */
interface DispatchOptions {
  paymentUrl?: string;
  trackingCorrection?: boolean;
  /** ISO 639-1 language used for vendor-facing message text (#1391). */
  language?: string;
}

/**
 * #1391 — SMS bodies per vendor language. English keeps the historical
 * `${type}: ${itemName}` shape; other languages get a translated sentence.
 * Unknown languages fall back to English.
 */
const SMS_BODIES: Partial<
  Record<string, Partial<Record<NotificationType, string>>>
> = {
  es: {
    FUNDED: 'Pago confirmado: {item}',
    SHIPPED: 'Envío realizado: {item}',
    DELIVERED: 'Entregado: {item}',
    DISPUTED: 'Disputa abierta: {item}',
    COMPLETED: 'Pago liberado: {item}',
    REFUNDED: 'Reembolso emitido: {item}',
    CANCELLED: 'Cancelado: {item}',
    DELAYED: 'Retraso en el envío: {item}',
    EXCEPTION: 'Problema con el envío: {item}',
    RELEASE_REMINDER: 'Liberación próxima: {item}',
    SHIP_REMINDER: 'Pendiente de envío: {item}',
  },
  fr: {
    FUNDED: 'Paiement confirmé : {item}',
    SHIPPED: 'Expédié : {item}',
    DELIVERED: 'Livré : {item}',
    DISPUTED: 'Litige ouvert : {item}',
    COMPLETED: 'Fonds libérés : {item}',
    REFUNDED: 'Remboursement effectué : {item}',
    CANCELLED: 'Annulé : {item}',
    DELAYED: "Retard d'expédition : {item}",
    EXCEPTION: "Problème d'expédition : {item}",
    RELEASE_REMINDER: 'Libération prochaine : {item}',
    SHIP_REMINDER: "En attente d'expédition : {item}",
  },
  de: {
    FUNDED: 'Zahlung bestätigt: {item}',
    SHIPPED: 'Versandt: {item}',
    DELIVERED: 'Zugestellt: {item}',
    DISPUTED: 'Streitfall eröffnet: {item}',
    COMPLETED: 'Auszahlung freigegeben: {item}',
    REFUNDED: 'Rückerstattung erfolgt: {item}',
    CANCELLED: 'Storniert: {item}',
    DELAYED: 'Versand verzögert: {item}',
    EXCEPTION: 'Versandproblem: {item}',
    RELEASE_REMINDER: 'Auszahlung steht bevor: {item}',
    SHIP_REMINDER: 'Versand ausstehend: {item}',
  },
  pt: {
    FUNDED: 'Pagamento confirmado: {item}',
    SHIPPED: 'Enviado: {item}',
    DELIVERED: 'Entregue: {item}',
    DISPUTED: 'Disputa aberta: {item}',
    COMPLETED: 'Fundos liberados: {item}',
    REFUNDED: 'Reembolso emitido: {item}',
    CANCELLED: 'Cancelado: {item}',
    DELAYED: 'Atraso na entrega: {item}',
    EXCEPTION: 'Problema na entrega: {item}',
    RELEASE_REMINDER: 'Liberação próxima: {item}',
    SHIP_REMINDER: 'Envio pendente: {item}',
  },
};

/** "Pay here:" label per language, used when a payment URL is attached. */
const PAY_LINK_LABELS: Record<string, string> = {
  es: 'Pague aquí:',
  fr: 'Payez ici :',
  de: 'Hier zahlen:',
  pt: 'Pague aqui:',
};

@Injectable()
export class NotificationsService implements OnModuleInit {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    // Issue #845: notification writes go through the repository (R-DB-02).
    @Inject(NotificationRepository)
    private readonly notifications: NotificationWriter,
    @Optional()
    @Inject(SENDGRID_CLIENT)
    private readonly sendGrid: SendGridClient = noopSendGrid,
    @Optional()
    @Inject(TWILIO_CLIENT)
    private readonly twilio: TwilioClient = noopTwilio,
    // #839 �?" Email configuration is now read from config rather than assumed.
    // @Optional so a caller that constructs the service directly (several
    // specs do) still gets the no-op clients and a clear warning instead of a
    // Nest resolution failure.
    @Optional()
    private readonly config?: ConfigService,
    @Optional()
    private readonly vendorProfiles?: VendorProfileRepository,
    @Optional()
    private readonly tracing?: TracingService,
    @Optional()
    private readonly vendorWebhooks?: VendorWebhookService,
    @Optional()
    private readonly prisma?: PrismaService,
    // #1391 — VendorAccountDetails carries the vendor's preferred language.
    // Optional so directly-constructed services (specs) still work. Restored
    // after a merge dropped the parameter while the code using it remained.
    @Optional()
    private readonly accountDetails?: VendorAccountDetailsService,
  ) {}

  /**
   * Runs `fn` inside a notification span.
   *
   * Spans record the notification type and channel so a slow or failing
   * dispatch can be traced. Recipient addresses, message bodies and contact
   * details are never recorded as attributes. Tracing is optional, so a
   * service built without it still dispatches normally.
   */
  private traced<T>(
    name: string,
    attributes: Record<string, string | number | boolean>,
    fn: () => T | Promise<T>,
  ): Promise<T> {
    if (!this.tracing) {
      return Promise.resolve(fn());
    }
    return this.tracing.withSpan(name, { attributes }, fn);
  }

  /**
   * #839 — Reports an unusable email configuration at boot.
   *
   * A missing sender or a missing template id used to surface as a rejected
   * SendGrid call on the first notification of each type, and then on every
   * notification thereafter, with nothing in the logs tying the failure back to
   * configuration. Both are now configuration problems, so both are reported
   * once during startup:
   *
   *  - no `SENDGRID_FROM_EMAIL` while a key is set — SendGrid rejects the send
   *  - no template id for a type — that type can never be delivered
   *
   * Only warns. Email is optional infrastructure (the no-op client already
   * covers an unconfigured deployment), so a missing key must not block boot
   * the way an invalid key would.
   */
  onModuleInit(): void {
    if (!this.config || !this.config.get('SENDGRID_API_KEY')) {
      return;
    }

    const fromEmail = this.config.get('SENDGRID_FROM_EMAIL');
    if (!fromEmail) {
      this.logger.error(
        'SENDGRID_FROM_EMAIL is not set while SENDGRID_API_KEY is — SendGrid ' +
          'rejects every send without a sender, so no email will be delivered. ' +
          'Set SENDGRID_FROM_EMAIL to a verified sender address.',
      );
    }

    const missing = (
      Object.keys(TEMPLATE_ID_CONFIG_KEYS) as NotificationType[]
    ).filter((type) => !this.templateIdFor(type));

    if (missing.length > 0) {
      this.logger.error(
        `No SendGrid template id configured for notification type(s): ${missing.join(', ')}. ` +
          `Set ${missing
            .map((type) => TEMPLATE_ID_CONFIG_KEYS[type])
            .join(', ')}. These notifications cannot be sent until configured.`,
      );
    }
  }

  /**
   * Reads the configured SendGrid dynamic template id for a notification type.
   *
   * Returns `null` rather than a fabricated fallback: a made-up id is exactly
   * the failure this replaces, and the caller must be able to tell "not
   * configured" apart from "configured".
   */
  private templateIdFor(type: NotificationType): string | null {
    if (!this.config) {
      return null;
    }
    const value = this.config.get<string>(TEMPLATE_ID_CONFIG_KEYS[type]);
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  /**
   * Notifies the vendor that the escrow has been funded.
   *
   * Sends over email **and** SMS to the same address, each with its own
   * 3-attempt exponential-backoff retry, then writes one `Notification` row
   * per channel regardless of send success — a failed provider call still
   * produces an audit row with `attemptCount` / `lastResponseCode`. The
   * returned promise resolves once both channels have been attempted and
   * recorded; it does not reject on a provider failure.
   *
   * The buyer is notified too (#1386): the moment funds land in escrow is
   * when the buyer most needs confirmation. Buyer dispatch prefers the
   * stored contact details and records an undeliverable row when none are
   * on file yet.
   */
  async notifyFunded(escrow: EscrowRecord): Promise<void> {
    await this.dispatchToBuyer('FUNDED', escrow);
    await this.dispatchToVendor('FUNDED', escrow);
  }

  /**
   * Sends the buyer their escrow payment link (#1388). Called after the
   * vendor stores buyer contact details via `PATCH /escrow/:id/buyer-contact`,
   * so TrustLink delivers the link itself instead of relying on the vendor
   * to copy it into a chat. Reuses the FUNDED template; the payment URL is
   * passed as dispatch context.
   */
  notifyPaymentLink(escrow: EscrowRecord, paymentUrl: string): Promise<void> {
    return this.dispatchToBuyer('FUNDED', escrow, { paymentUrl });
  }

  /**
   * Reminds the buyer that their delivered escrow will auto-release soon
   * unless they open a dispute (#1389).
   */
  notifyReleaseReminder(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToBuyer('RELEASE_REMINDER', escrow);
  }

  /**
   * Reminds the vendor that a funded escrow is still awaiting shipment
   * (#1390), over their configured notification channels.
   */
  notifyShipReminder(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToVendor('SHIP_REMINDER', escrow);
  }

  /**
   * Returns the subset of `escrowIds` that have NOT yet received a
   * notification of `type`. Used by the reminder jobs so each escrow is
   * reminded at most once — the Notification audit rows double as the
   * dedupe ledger, surviving worker restarts.
   */
  async unnotifiedEscrowIds(
    escrowIds: string[],
    type: NotificationType,
  ): Promise<string[]> {
    if (escrowIds.length === 0) {
      return [];
    }
    if (!('findEscrowIdsWithType' in this.notifications)) {
      return escrowIds;
    }
    const notified = await this.notifications.findEscrowIdsWithType(
      type,
      escrowIds,
    );
    return escrowIds.filter((id) => !notified.has(id));
  }

  /**
   * Notifies the buyer that the vendor marked the escrow as shipped.
   * Prefers the stored buyer contact (email/phone) over the Stellar address
   * so the buyer actually receives the notification at a real channel.
   */
  notifyShipped(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToBuyer('SHIPPED', escrow);
  }

  /** Sends the buyer the corrected tracking number over their saved channels. */
  notifyTrackingCorrection(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToBuyer('SHIPPED', escrow, {
      trackingCorrection: true,
    });
  }

  /**
   * Notifies the buyer and vendor that delivery has been recorded for the escrow (#1159).
   * Prefers stored buyer contact over Stellar address.
   * Honours vendor's notifyOnDelivery preference.
   */
  async notifyDelivered(escrow: EscrowRecord): Promise<void> {
    await this.dispatchToBuyer('DELIVERED', escrow);
    await this.dispatchToVendor('DELIVERED', escrow);
  }

  /**
   * Notifies the vendor that a dispute has been opened against this escrow.
   *
   * Same delivery model as {@link notifyFunded}: email + SMS to the vendor
   * address, per-channel retry, one audit `Notification` row per channel,
   * never rejects on a provider error. This is the vendor-facing half of a
   * dispute notification; {@link notifyDisputedAdmin} is the operator-facing
   * half and is a separate call.
   */
  notifyDisputed(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToVendor('DISPUTED', escrow);
  }

  /**
   * Notifies an operator that a dispute needs attention (issue #946).
   *
   * Dispatches to the configured ADMIN_NOTIFICATION_EMAIL if set.
   * If unset, skips with a warning so no provider is invoked with an
   * invalid address and no failed notification rows are written.
   */
  async notifyDisputedAdmin(
    escrow: EscrowRecord,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _adminAddress?: string,
  ): Promise<void> {
    const adminEmail = this.config?.get<string>('ADMIN_NOTIFICATION_EMAIL');
    if (!adminEmail) {
      this.logger.warn(
        `ADMIN_NOTIFICATION_EMAIL is not configured — skipping admin dispute notification for escrow ${escrow.id}`,
      );
      return;
    }
    return this.dispatchEmail('DISPUTED', escrow, adminEmail);
  }

  /**
   * Notifies the buyer that escrow funds have been released/completed, and
   * the vendor that they have been paid (#1387).
   * Prefers stored buyer contact over Stellar address.
   */
  async notifyCompleted(escrow: EscrowRecord): Promise<void> {
    await this.dispatchToBuyer('COMPLETED', escrow);
    await this.dispatchToVendor('COMPLETED', escrow);
  }

  /**
   * Notifies the buyer that escrow funds have been refunded, and the vendor
   * that the buyer was refunded (#1387).
   * Prefers stored buyer contact over Stellar address.
   */
  async notifyRefunded(escrow: EscrowRecord): Promise<void> {
    await this.dispatchToBuyer('REFUNDED', escrow);
    await this.dispatchToVendor('REFUNDED', escrow);
  }

  /** Notifies the buyer and vendor that the escrow was cancelled. */
  async notifyCancelled(escrow: EscrowRecord): Promise<void> {
    await this.dispatchToBuyer('CANCELLED', escrow);
    await this.dispatchToVendor('CANCELLED', escrow);
  }

  /**
   * Tells the operator that the other party responded to a dispute (#1394).
   *
   * Email only, to ADMIN_NOTIFICATION_EMAIL; skipped with a warning when that
   * is not configured, like {@link notifyDisputedAdmin}.
   */
  async notifyDisputeResponseAdmin(escrow: EscrowRecord): Promise<void> {
    const adminEmail = this.adminNotificationEmail();
    if (!adminEmail) {
      this.logger.warn(
        `ADMIN_NOTIFICATION_EMAIL is not configured — skipping dispute response notification for escrow ${escrow.id}`,
      );
      return;
    }
    return this.dispatchEmail('DISPUTE_RESPONSE', escrow, adminEmail);
  }

  /** Emails admins one ordered summary of disputes that need attention. */
  async notifyStaleDisputesAdmin(
    disputes: readonly StaleOpenDispute[],
    now = new Date(),
  ): Promise<void> {
    if (disputes.length === 0) {
      return;
    }

    const adminEmail = this.adminNotificationEmail();
    if (!adminEmail) {
      this.logger.warn(
        'ADMIN_NOTIFICATION_EMAIL is not configured — skipping stale dispute summary',
      );
      return;
    }

    const fromEmail = this.config?.get<string>('SENDGRID_FROM_EMAIL');
    if (!fromEmail || this.sendGrid === noopSendGrid) {
      this.logger.warn(
        'SendGrid is not configured — skipping stale dispute summary',
      );
      return;
    }

    const lines = [...disputes]
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .map((dispute) => {
        const ageHours = Math.max(
          0,
          (now.getTime() - dispute.createdAt.getTime()) / 3_600_000,
        );
        return (
          `Escrow ${dispute.escrowId} | Amount: ${dispute.amount} ${dispute.currency}` +
          ` | Age: ${ageHours.toFixed(2)} hours | Reason: ${dispute.reason}`
        );
      });

    await this.sendGrid.send({
      to: adminEmail,
      from: fromEmail,
      subject: 'Stale disputes require attention',
      text: `Open disputes requiring attention:\n\n${lines.join('\n')}`,
    });
  }

  /**
   * Tells the given participants that a dispute thread has a new message
   * (#1395). Email only: the buyer at their stored contact email, the vendor
   * at their profile email (unless they opted out of email), and the admin at
   * ADMIN_NOTIFICATION_EMAIL. A participant with no usable email is skipped
   * with a warning; one recipient failing does not stop the others.
   *
   * Throttling is the caller's job; this sends whatever it is asked to.
   */
  async notifyDisputeMessage(
    escrow: EscrowRecord,
    recipients: ReadonlyArray<'BUYER' | 'VENDOR' | 'ADMIN'>,
  ): Promise<void> {
    for (const recipient of recipients) {
      const email = await this.disputeMessageEmailFor(recipient, escrow);
      if (!email) {
        this.logger.warn(
          `No email for dispute message recipient ${recipient} on escrow ${escrow.id}; skipping`,
        );
        continue;
      }
      try {
        await this.dispatchEmail('DISPUTE_MESSAGE', escrow, email);
      } catch (error) {
        this.logger.error(
          `Dispute message email to ${recipient} failed for escrow ${escrow.id}`,
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }

  private adminNotificationEmail(): string | null {
    const value = this.config?.get<string>('ADMIN_NOTIFICATION_EMAIL');
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private async disputeMessageEmailFor(
    recipient: 'BUYER' | 'VENDOR' | 'ADMIN',
    escrow: EscrowRecord,
  ): Promise<string | null> {
    if (recipient === 'ADMIN') {
      return this.adminNotificationEmail();
    }
    if (recipient === 'BUYER') {
      const stored = (
        escrow as EscrowRecord & { buyerContactEmail?: string | null }
      ).buyerContactEmail;
      return this.tryDecrypt(stored ?? null, escrow.id, 'email');
    }
    if (!this.vendorProfiles) {
      return null;
    }
    const [profile, prefs] = await Promise.all([
      this.vendorProfiles.findByAddress(escrow.vendorAddress),
      this.vendorProfiles
        .findNotificationPreferences(escrow.vendorAddress)
        .catch(() => null),
    ]);
    const channels = prefs?.notificationChannels ?? [
      ...DEFAULT_NOTIFICATION_CHANNELS,
    ];
    if (!channels.includes('EMAIL')) {
      return null;
    }
    return profile?.email?.trim() || null;
  }

  /** Notifies the vendor about a shipment delay according to their preferences. */
  notifyShipmentDelay(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToVendor('DELAYED', escrow);
  }

  /**
   * Tells the vendor that a SHIPPED parcel has had no new carrier checkpoint
   * for longer than their `delayThresholdHours` (#1378). Gated by
   * `notifyOnDelay`, like carrier-reported delays.
   */
  notifyShipmentStalled(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToVendor('STALLED', escrow);
  }

  /** Notifies the vendor about a shipment exception according to their preferences. */
  notifyShipmentException(escrow: EscrowRecord): Promise<void> {
    return this.dispatchToVendor('EXCEPTION', escrow);
  }

  async sendEmailFallbackForFailedSms(notification: {
    escrowId: string;
    recipientAddress?: string;
  }): Promise<void> {
    if (!this.vendorProfiles || !this.prisma) return;
    const escrow = await this.prisma.escrow.findUnique({
      where: { id: notification.escrowId },
    });
    if (!escrow) return;
    const profile = await this.vendorProfiles.findByAddress(escrow.vendorAddress);
    const email = profile?.email?.trim();
    if (!email) return;
    const record = {
      ...escrow,
      amount: Number(escrow.amount),
      state: escrow.state as EscrowRecord['state'],
    } as unknown as EscrowRecord;
    await this.dispatchEmail('EXCEPTION', record, email, { language: 'en' });
  }

  async sendAdminDailySummary(
    to: string,
    summary: {
      periodStart: string;
      periodEnd: string;
      escrowsCreated: number;
      escrowsCompleted: number;
      volumeByCurrency: Array<{ currency: string; total: number; count: number; average: number }>;
      openDisputes: number;
      dlqSize: number;
      failedNotificationsLast24h: number;
    },
  ): Promise<void> {
    const requestId = crypto.randomUUID();
    const templateId = this.config?.get<string>('SENDGRID_TEMPLATE_ADMIN_DAILY_SUMMARY') || this.templateIdFor('COMPLETED');
    const fromEmail = this.config?.get<string>('SENDGRID_FROM_EMAIL');
    if (!fromEmail || !templateId || this.sendGrid === noopSendGrid) {
      this.logger.warn('Admin daily summary not sent: email not configured');
      return;
    }
    await this.sendGrid.send({
      to,
      from: fromEmail,
      templateId,
      dynamicTemplateData: summary as unknown as Record<string, unknown>,
      headers: { 'X-Request-ID': requestId },
    });
  }

  async sendVendorWeeklySummary(
    to: string,
    summary: {
      vendorAddress: string;
      periodStart: string;
      periodEnd: string;
      escrowsCreated: number;
      completed: number;
      disputed: number;
      volumeByCurrency: Array<{ currency: string; total: number; count: number }>;
      fundedUnshipped: number;
      openDisputes: number;
    },
  ): Promise<void> {
    const requestId = crypto.randomUUID();
    const templateId = this.config?.get<string>('SENDGRID_TEMPLATE_VENDOR_WEEKLY_SUMMARY') || this.templateIdFor('COMPLETED');
    const fromEmail = this.config?.get<string>('SENDGRID_FROM_EMAIL');
    if (!fromEmail || !templateId || this.sendGrid === noopSendGrid) {
      this.logger.warn('Vendor weekly summary not sent: email not configured');
      return;
    }
    await this.sendGrid.send({
      to,
      from: fromEmail,
      templateId,
      dynamicTemplateData: summary as unknown as Record<string, unknown>,
      headers: { 'X-Request-ID': requestId },
    });
  }

  // ── Issue #28 ─────────────────────────────────────────────────────────────

  /**
   * Resolves the buyer's real contact info from the encrypted fields on the
   * escrow record and dispatches to whichever channel(s) are available.
   *
   * Resolution order:
   *  1. Decrypt buyerContactEmail  → send email to that address
   *  2. Decrypt buyerContactPhone  → send SMS to that number
   *  3. Neither stored             → record notification as undeliverable without
   *     calling a provider (issue #946).
   *
   * Decryption failures are caught and logged rather than thrown — a bad
   * ciphertext should not block state transitions that triggered the notify.
   */
  private async dispatchToBuyer(
    type: NotificationType,
    escrow: EscrowRecord,
    options?: DispatchOptions,
  ): Promise<void> {
    const escrowData = escrow as EscrowRecord & {
      buyerContactEmail?: string | null;
      buyerContactPhone?: string | null;
    };
    const resolvedEmail = this.tryDecrypt(
      escrowData.buyerContactEmail ?? null,
      escrow.id,
      'email',
    );
    const resolvedPhone = this.tryDecrypt(
      escrowData.buyerContactPhone ?? null,
      escrow.id,
      'phone',
    );

    if (resolvedEmail) {
      await this.traced(
        'notification.dispatch.email',
        {
          'trustlink.notification.type': type,
          'trustlink.notification.channel': 'email',
          'trustlink.escrow.id': escrow.id,
        },
        () => this.dispatchEmail(type, escrow, resolvedEmail, options),
      );
    }

    if (resolvedPhone) {
      await this.traced(
        'notification.dispatch.sms',
        {
          'trustlink.notification.type': type,
          'trustlink.notification.channel': 'sms',
          'trustlink.escrow.id': escrow.id,
        },
        () => this.dispatchSms(type, escrow, resolvedPhone, options),
      );
    }

    if (!resolvedEmail && !resolvedPhone) {
      // No contact info stored yet — record as undeliverable without calling a provider (issue #946)
      this.logger.warn(
        `No buyer contact info for escrow ${escrow.id} — recording notification as undeliverable without calling a provider`,
      );
      await this.recordUndeliverable(
        type,
        escrow,
        'EMAIL',
        escrow.buyerAddress,
        'no buyer contact details available',
      );
      await this.recordUndeliverable(
        type,
        escrow,
        'SMS',
        escrow.buyerAddress,
        'no buyer contact details available',
      );
    }
  }

  /**
   * Resolves the vendor's real contact channels from VendorProfile. A missing
   * email or phone skips only that channel, and no vendor notification falls
   * back to the Stellar address because providers cannot deliver to it.
   */
  private async dispatchToVendor(
    type: NotificationType,
    escrow: EscrowRecord,
  ): Promise<void> {
    if (!this.vendorProfiles) {
      // Never hand a Stellar `G…` address to SendGrid/Twilio (#946). Record
      // undeliverable rows instead of the old legacy address dispatch.
      this.logger.warn(
        `VendorProfileRepository unavailable; recording ${type} as undeliverable for escrow ${escrow.id}`,
      );
      await this.recordUndeliverable(
        type,
        escrow,
        'EMAIL',
        escrow.vendorAddress,
        'vendor profile repository unavailable; cannot resolve a deliverable email',
      );
      return;
    }

    const [profile, prefs, language] = await Promise.all([
      this.vendorProfiles.findByAddress(escrow.vendorAddress),
      this.vendorProfiles
        .findNotificationPreferences(escrow.vendorAddress)
        .catch((err) => {
          this.logger.warn(
            `Failed to load notification preferences for vendor ${escrow.vendorAddress}; defaulting to EMAIL: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
      // #1391 — vendor's preferred language for message text; 'en' fallback.
      this.vendorLanguage(escrow.vendorAddress),
    ]);

    if (type === 'DELIVERED' && prefs?.notifyOnDelivery === false) {
      return;
    }
    // #1378 — a stalled shipment is a delay the carrier did not report, so
    // it shares the notifyOnDelay opt-out.
    if (
      (type === 'DELAYED' || type === 'STALLED') &&
      prefs?.notifyOnDelay === false
    ) {
      return;
    }
    if (type === 'EXCEPTION' && prefs?.notifyOnException === false) {
      return;
    }
    if (type === 'CANCELLED' && prefs?.notifyOnCancellation === false) {
      return;
    }
    // #1387 — vendors can opt out of payout/refund notices independently.
    if (type === 'COMPLETED' && prefs?.notifyOnRelease === false) {
      return;
    }
    if (type === 'REFUNDED' && prefs?.notifyOnRefund === false) {
      return;
    }

    await this.vendorWebhooks
      ?.dispatch(type, escrow)
      .catch((error) =>
        this.logger.error(
          `Vendor webhook dispatch failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );

    const channels = prefs?.notificationChannels ?? [
      ...DEFAULT_NOTIFICATION_CHANNELS,
    ];
    const email = profile?.email?.trim() || null;
    const phone = profile?.phone?.trim() || null;

    const dispatchOptions: DispatchOptions = { language };

    if (channels.includes('EMAIL')) {
      if (email) {
        await this.dispatchEmail(type, escrow, email, dispatchOptions);
      } else {
        this.logger.warn(
          `No vendor email for escrow ${escrow.id} vendor ${escrow.vendorAddress}; skipping ${type} email`,
        );
      }
    }

    if (channels.includes('SMS')) {
      if (phone) {
        await this.dispatchSms(type, escrow, phone, dispatchOptions);
      } else {
        this.logger.warn(
          `No vendor phone for escrow ${escrow.id} vendor ${escrow.vendorAddress}; skipping ${type} SMS`,
        );
      }
    }
  }

  /**
   * #1391 — Resolves the vendor's preferred language from their account
   * details. Returns 'en' when details are missing, the field is empty, or
   * the lookup fails — a language problem must never block a notification.
   */
  private async vendorLanguage(vendorAddress: string): Promise<string> {
    if (!this.accountDetails) {
      return 'en';
    }
    try {
      const details = await this.accountDetails.getDetails(vendorAddress);
      const language = details?.language?.trim();
      return language ? language.slice(0, 2).toLowerCase() : 'en';
    } catch (err) {
      this.logger.warn(
        `Failed to load account details language for vendor ${vendorAddress}; defaulting to en: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'en';
    }
  }

  /**
   * Attempts to decrypt a stored contact value.
   * Returns the plaintext on success, null on any failure.
   */
  private tryDecrypt(
    stored: string | null,
    escrowId: string,
    field: 'email' | 'phone',
  ): string | null {
    if (!stored) return null;
    try {
      return decryptContact(stored);
    } catch (err) {
      this.logger.error(
        `Failed to decrypt buyer ${field} for escrow ${escrowId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  // ── Internal dispatch ─────────────────────────────────────────────────────

  /**
   * Records the audit row for a notification that was never attempted (issue #946),
   * such as when recipient is an undeliverable Stellar public key or buyer contact details are missing.
   * `attemptCount` stays 0 because no provider call was made.
   */
  private async recordUndeliverable(
    type: NotificationType,
    escrow: EscrowRecord,
    channel: 'EMAIL' | 'SMS',
    recipientAddress: string,
    reason: string,
  ): Promise<void> {
    this.logger.warn(
      `Cannot send ${type} ${channel} to ${recipientAddress}: ${reason}`,
    );
    await this.createNotification({
      escrowId: escrow.id,
      type,
      channel,
      recipientAddress,
      message: `${type}: ${escrow.itemName}`,
      providerMessageId: null,
      attemptCount: 0,
      lastResponseCode: null,
    });
  }

  /**
   * #839 — Records the audit row for an email that was never attempted, and
   * logs why.
   *
   * The row is still written so the notification is auditable: a
   * configuration gap shows up as one unsent EMAIL record with a reason in the
   * log, rather than as three failed provider attempts and no indication that
   * the payload was never deliverable in the first place.
   *
   * `attemptCount` stays 0 because no provider call was made.
   */
  private async recordUndeliverableEmail(
    type: NotificationType,
    escrow: EscrowRecord,
    recipientAddress: string,
    reason: string,
  ): Promise<void> {
    this.logger.error(
      `Cannot send ${type} email to ${recipientAddress}: ${reason}`,
    );
    await this.createNotification({
      escrowId: escrow.id,
      type,
      channel: 'EMAIL',
      recipientAddress,
      message: `${type}: ${escrow.itemName}`,
      providerMessageId: null,
      attemptCount: 0,
      lastResponseCode: null,
    });
  }

  private async createNotification(
    data: CreateNotificationInput,
  ): Promise<unknown> {
    if (
      'create' in this.notifications &&
      typeof this.notifications.create === 'function'
    ) {
      return this.notifications.create(data);
    }

    const legacyPrisma = this.notifications as Exclude<
      NotificationWriter,
      NotificationRepository
    >;
    return legacyPrisma.notification?.create({ data }) ?? Promise.resolve();
  }

  private async dispatchEmail(
    type: NotificationType,
    escrow: EscrowRecord,
    recipientAddress: string,
    options?: DispatchOptions,
  ): Promise<void> {
    const requestId = crypto.randomUUID();
    let providerMessageId: string | null = null;
    let attemptCount = 0;
    let lastResponseCode: number | null = null;

    if (isValidStellarPublicKey(recipientAddress)) {
      await this.recordUndeliverable(
        type,
        escrow,
        'EMAIL',
        recipientAddress,
        `recipient address is a Stellar public key, not an email address [Request-ID: ${requestId}]`,
      );
      return;
    }

    // #839 — Resolve the sender and the template id BEFORE the retry loop.
    //
    // Neither is a transient fault, so retrying cannot help: the previous code
    // sent no `from` at all and invented `trustlink-<type>` as the template id,
    // and burned three attempts plus ~3s of backoff on every notification to
    // reach the same rejected request. With a real API key configured, every
    // email failed. Failing fast here also keeps the audit row honest — the
    // notification is recorded as not sent, with the reason, rather than as
    // three failed attempts against a payload that was never deliverable.
    const fromEmail = this.config?.get<string>('SENDGRID_FROM_EMAIL');
    const templateId = this.templateIdFor(type);
    const unconfigured = this.sendGrid === noopSendGrid;

    if (!unconfigured) {
      if (!fromEmail) {
        await this.recordUndeliverableEmail(
          type,
          escrow,
          recipientAddress,
          `SENDGRID_FROM_EMAIL is not configured [Request-ID: ${requestId}]`,
        );
        return;
      }

      if (!templateId) {
        await this.recordUndeliverableEmail(
          type,
          escrow,
          recipientAddress,
          `no SendGrid template id configured (expected ` +
            `${TEMPLATE_ID_CONFIG_KEYS[type]}) [Request-ID: ${requestId}]`,
        );
        return;
      }
    }

    while (attemptCount < MAX_ATTEMPTS) {
      attemptCount++;
      try {
        this.logger.log(
          `Dispatching SendGrid ${type} [attempt ${attemptCount}/${MAX_ATTEMPTS}, Request-ID: ${requestId}]`,
        );
        const response = await this.sendGrid.send({
          to: recipientAddress,
          // #839 — SendGrid requires a verified sender, and rejects the whole
          // request when `from` is absent. Previously omitted entirely.
          from: fromEmail,
          // #839 — The configured dynamic template id for this type, not a
          // synthesised `trustlink-<type>` name that exists in no account.
          templateId: templateId ?? '',
          dynamicTemplateData: {
            escrowId: escrow.id,
            itemName: escrow.itemName,
            // #1391 — lets a single per-type template render localized copy.
            language: options?.language ?? 'en',
            ...(options?.paymentUrl ? { paymentUrl: options.paymentUrl } : {}),
            ...(options?.trackingCorrection
              ? {
                  trackingCorrection: true,
                  trackingId: escrow.trackingId,
                  carrier: escrow.carrier,
                }
              : {}),
          },
          headers: { 'X-Request-ID': requestId },
        });
        providerMessageId = this.extractProviderId(response);
        lastResponseCode = this.extractSuccessCode(response);
        break;
      } catch (error) {
        lastResponseCode = this.extractResponseCode(error);
        if (!this.isRetryableProviderError(lastResponseCode)) {
          this.logger.error(
            `SendGrid ${type} notification failed with non-retryable status ${lastResponseCode} [Request-ID: ${requestId}]`,
            error instanceof Error ? error : new Error(String(error)),
          );
          break;
        }
        if (attemptCount < MAX_ATTEMPTS) {
          const delayMs = 1000 * Math.pow(2, attemptCount - 1);
          this.logger.warn(
            `SendGrid ${type} attempt ${attemptCount}/${MAX_ATTEMPTS} failed ` +
              `(status: ${lastResponseCode ?? 'unknown'}) — retrying in ${delayMs}ms ` +
              `[Request-ID: ${requestId}]`,
          );
          await this.sleep(delayMs);
        } else {
          this.logger.error(
            `SendGrid ${type} notification failed after ${MAX_ATTEMPTS} attempts [Request-ID: ${requestId}]`,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
    }

    await this.createNotification({
      escrowId: escrow.id,
      type,
      channel: 'EMAIL',
      recipientAddress,
      message: this.notificationMessage(type, escrow, options),
      providerMessageId,
      attemptCount,
      lastResponseCode,
    });
  }

  private async dispatchSms(
    type: NotificationType,
    escrow: EscrowRecord,
    recipientAddress: string,
    options?: DispatchOptions,
  ): Promise<void> {
    const requestId = crypto.randomUUID();
    let providerMessageId: string | null = null;
    let attemptCount = 0;
    let lastResponseCode: number | null = null;

    if (isValidStellarPublicKey(recipientAddress)) {
      await this.recordUndeliverable(
        type,
        escrow,
        'SMS',
        recipientAddress,
        `recipient address is a Stellar public key, not a phone number [Request-ID: ${requestId}]`,
      );
      return;
    }

    const statusCallback = this.twilioStatusCallbackUrl();

    while (attemptCount < MAX_ATTEMPTS) {
      attemptCount++;
      try {
        this.logger.log(
          `Dispatching Twilio ${type} [attempt ${attemptCount}/${MAX_ATTEMPTS}, Request-ID: ${requestId}]`,
        );
        const response = await this.twilio.messages.create({
          to: recipientAddress,
          body: this.smsBody(type, escrow, options),
          ...(this.config?.get('TWILIO_FROM_NUMBER')
            ? { from: this.config.get('TWILIO_FROM_NUMBER') }
            : {}),
          ...(statusCallback ? { statusCallback } : {}),
        });
        providerMessageId = response.sid ?? null;
        break;
      } catch (error) {
        lastResponseCode = this.extractResponseCode(error);
        if (!this.isRetryableProviderError(lastResponseCode)) {
          this.logger.error(
            `Twilio ${type} notification failed with non-retryable status ${lastResponseCode} [Request-ID: ${requestId}]`,
            error instanceof Error ? error : new Error(String(error)),
          );
          break;
        }
        if (attemptCount < MAX_ATTEMPTS) {
          const delayMs = 1000 * Math.pow(2, attemptCount - 1);
          this.logger.warn(
            `Twilio ${type} attempt ${attemptCount}/${MAX_ATTEMPTS} failed ` +
              `(status: ${lastResponseCode ?? 'unknown'}) — retrying in ${delayMs}ms ` +
              `[Request-ID: ${requestId}]`,
          );
          await this.sleep(delayMs);
        } else {
          this.logger.error(
            `Twilio ${type} notification failed after ${MAX_ATTEMPTS} attempts [Request-ID: ${requestId}]`,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }
    }

    await this.createNotification({
      escrowId: escrow.id,
      type,
      channel: 'SMS',
      recipientAddress,
      message: this.notificationMessage(type, escrow, options),
      providerMessageId,
      attemptCount,
      lastResponseCode,
    });
  }

  /**
   * #1391 — Builds the SMS body in the recipient's language. English keeps
   * the historical `${type}: ${itemName}` format; supported languages use a
   * translated template; anything else falls back to English.
   */
  private smsBody(
    type: NotificationType,
    escrow: EscrowRecord,
    options?: DispatchOptions,
  ): string {
    if (options?.trackingCorrection) {
      const tracking = escrow.trackingId ?? '';
      const message = `Your shipment tracking number was updated: ${tracking}`;
      return message.length > 160 ? `${message.slice(0, 157)}...` : message;
    }

    const language = (options?.language ?? 'en').toLowerCase();
    const template = SMS_BODIES[language]?.[type];

    if (!template) {
      return options?.paymentUrl
        ? `${type}: ${escrow.itemName} Pay here: ${options.paymentUrl}`
        : `${type}: ${escrow.itemName}`;
    }

    const body = template.replace('{item}', escrow.itemName);
    if (!options?.paymentUrl) {
      return body;
    }
    const label = PAY_LINK_LABELS[language] ?? 'Pay here:';
    return `${body} ${label} ${options.paymentUrl}`;
  }

  private twilioStatusCallbackUrl(): string | null {
    const apiBaseUrl = this.config?.get<string>('API_BASE_URL');
    if (!apiBaseUrl) return null;
    try {
      return new URL('/webhooks/twilio/status', apiBaseUrl).toString();
    } catch {
      this.logger.warn('Invalid API_BASE_URL; cannot build Twilio status callback URL');
      return null;
    }
  }

  private smsBody(type: NotificationType, escrow: EscrowRecord, options?: DispatchOptions): string {
    const base = formatSmsMessage(type, escrow.itemName);
    if (options?.paymentUrl) return `${base} ${options.paymentUrl}`;
    return base;
  }

  private notificationMessage(
    type: NotificationType,
    escrow: EscrowRecord,
    options?: DispatchOptions,
  ): string {
    if (options?.trackingCorrection) {
      return `Tracking number updated: ${escrow.trackingId ?? ''}`;
    }
    return `${type}: ${escrow.itemName}`;
  }

  /** Resolves after `ms` milliseconds. Extracted for test spying. */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Returns false for non-retryable 4xx client errors (e.g. 400 Bad Request,
   * 401, 403, 404, 422). 408 (Request Timeout) and 429 (Too Many Requests)
   * are retryable, as are 5xx server errors and network faults (null status).
   */
  private isRetryableProviderError(statusCode: number | null): boolean {
    if (statusCode === null || statusCode === 408 || statusCode === 429) {
      return true;
    }
    if (statusCode >= 400 && statusCode < 500) {
      return false;
    }
    return true;
  }

  private extractProviderId(response: unknown): string | null {
    if (
      Array.isArray(response) &&
      typeof response[0] === 'object' &&
      response[0] !== null &&
      'headers' in response[0]
    ) {
      const headers = (response[0] as { headers?: Record<string, string> })
        .headers;
      return headers?.['x-message-id'] ?? null;
    }
    return null;
  }

  private extractSuccessCode(response: unknown): number | null {
    if (
      Array.isArray(response) &&
      typeof response[0] === 'object' &&
      response[0] !== null
    ) {
      const r = response[0] as Record<string, unknown>;
      if (typeof r.statusCode === 'number') return r.statusCode;
    }
    return null;
  }

  private extractResponseCode(error: unknown): number | null {
    if (error && typeof error === 'object') {
      const e = error as Record<string, unknown>;
      if (typeof e.code === 'number') return e.code;
      if (typeof e.status === 'number') return e.status;
      const res = e.response;
      if (res && typeof res === 'object') {
        const r = res as Record<string, unknown>;
        if (typeof r.statusCode === 'number') return r.statusCode;
        if (typeof r.status === 'number') return r.status;
      }
    }
    return null;
  }
}
