import * as crypto from 'crypto';
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { EscrowRecord, NotificationType } from '../prisma/prisma.service';
import { WEBHOOK_RETRY_DELAYS_MS } from './vendor-webhook.constants';
import { PaginatedEnvelope } from '../common/pagination/pagination.helper';
import {
  VendorWebhookDeliveryRow,
  VendorWebhookRepository,
} from './vendor-webhook.repository';

/** Stored delivery body: `{ type, createdAt, data }`. */
type WebhookPayload = Record<string, unknown>;

/** Result of `POST /vendor/webhooks/test`. */
export interface WebhookTestResult {
  ok: boolean;
  statusCode: number;
  durationMs: number;
}

@Injectable()
export class VendorWebhookService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VendorWebhookService.name);
  private timer?: NodeJS.Timeout;
  constructor(
    private readonly repository: VendorWebhookRepository,
    private readonly config: ConfigService,
  ) {}
  onModuleInit(): void {
    this.timer = setInterval(() => void this.processDue(), 60_000);
    void this.processDue();
  }
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async dispatch(type: NotificationType, escrow: EscrowRecord): Promise<void> {
    const settings = await this.repository.findSettings(escrow.vendorAddress);
    if (
      !settings?.webhookUrl ||
      (settings.webhookEvents.length > 0 &&
        !settings.webhookEvents.includes(type))
    )
      return;
    const payload = {
      type: type.toLowerCase(),
      createdAt: new Date().toISOString(),
      data: {
        escrowId: escrow.id,
        itemName: escrow.itemName,
        vendorAddress: escrow.vendorAddress,
        buyerAddress: escrow.buyerAddress,
        state: escrow.state,
      },
    };
    const delivery = await this.repository.create({
      vendor: { connect: { address: escrow.vendorAddress } },
      escrow: { connect: { id: escrow.id } },
      eventType: type.toLowerCase(),
      payload,
      nextAttemptAt: new Date(),
    });
    await this.attempt(
      delivery.id,
      settings.webhookUrl,
      settings.webhookSecret,
      payload,
      delivery.attemptCount,
    );
  }

  async sendTest(vendorAddress: string): Promise<WebhookTestResult> {
    const settings = await this.repository.findSettings(vendorAddress);
    if (!settings?.webhookUrl)
      throw new BadRequestException(
        'Configure a webhook URL before sending a test webhook',
      );
    const payload = {
      type: 'test',
      createdAt: new Date().toISOString(),
      data: { vendorAddress },
    };
    const started = Date.now();
    try {
      const response = await this.request(
        settings.webhookUrl,
        settings.webhookSecret,
        payload,
      );
      const result = {
        ok: response.ok,
        statusCode: response.status,
        durationMs: Date.now() - started,
      };
      if (!response.ok)
        throw new BadGatewayException({
          message: 'Webhook endpoint returned a non-2xx response',
          ...result,
        });
      return result;
    } catch (error) {
      if (error instanceof BadGatewayException) throw error;
      throw new BadGatewayException({
        message: 'Webhook endpoint could not be reached',
        durationMs: Date.now() - started,
      });
    }
  }

  /**
   * #1376 — Sends a stored delivery again, for a vendor who fixed their
   * endpoint and does not want to wait for the next event or retry.
   *
   * The stored payload is sent with a fresh `createdAt`, so the body and its
   * HMAC signature are new. The attempt is recorded on the same delivery
   * (attempt count, status, response code, error). A failure follows the
   * normal retry schedule for the new attempt count.
   *
   * @throws NotFoundException if the delivery does not exist or belongs to
   *   another vendor.
   * @throws BadRequestException if the vendor has no webhook URL configured.
   */
  async redeliver(
    vendorAddress: string,
    deliveryId: string,
  ): Promise<VendorWebhookDeliveryRow> {
    const delivery = await this.repository.findForVendor(
      deliveryId,
      vendorAddress,
    );
    if (!delivery) {
      throw new NotFoundException('Webhook delivery not found');
    }
    const settings = await this.repository.findSettings(vendorAddress);
    if (!settings?.webhookUrl) {
      throw new BadRequestException(
        'Configure a webhook URL before redelivering a webhook',
      );
    }
    const stored =
      delivery.payload && typeof delivery.payload === 'object'
        ? (delivery.payload as WebhookPayload)
        : {};
    const payload: WebhookPayload = {
      ...stored,
      createdAt: new Date().toISOString(),
    };
    return this.attempt(
      delivery.id,
      settings.webhookUrl,
      settings.webhookSecret,
      payload,
      delivery.attemptCount,
    );
  }

  list(
    vendorAddress: string,
    query: {
      page?: number;
      limit?: number;
      status?: 'PENDING' | 'SUCCEEDED' | 'FAILED';
      escrowId?: string;
    },
  ): Promise<PaginatedEnvelope<VendorWebhookDeliveryRow>> {
    return this.repository.list(vendorAddress, query);
  }

  private async processDue() {
    try {
      const rows = await this.repository.findDue(new Date());
      for (const row of rows) {
        const settings = await this.repository.findSettings(row.vendorAddress);
        if (settings?.webhookUrl)
          await this.attempt(
            row.id,
            settings.webhookUrl,
            settings.webhookSecret,
            row.payload as WebhookPayload,
            row.attemptCount,
          );
      }
      const days =
        this.config.get<number>('WEBHOOK_DELIVERY_RETENTION_DAYS') ?? 30;
      await this.repository.prune(new Date(Date.now() - days * 86_400_000));
    } catch (error) {
      this.logger.error(
        `Vendor webhook worker failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async attempt(
    id: string,
    url: string,
    secret: string | null,
    payload: WebhookPayload,
    previousAttempts: number,
  ): Promise<VendorWebhookDeliveryRow> {
    const attempts = previousAttempts + 1;
    try {
      const response = await this.request(url, secret, payload);
      if (response.ok)
        return this.repository.update(id, {
          status: 'SUCCEEDED',
          attemptCount: attempts,
          lastStatusCode: response.status,
          nextAttemptAt: null,
          lastError: null,
        });
      return this.failedAttempt(
        id,
        attempts,
        response.status,
        `HTTP ${response.status}`,
      );
    } catch (error) {
      return this.failedAttempt(
        id,
        attempts,
        null,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async failedAttempt(
    id: string,
    attempts: number,
    status: number | null,
    error: string,
  ): Promise<VendorWebhookDeliveryRow> {
    const delay = WEBHOOK_RETRY_DELAYS_MS[attempts - 1];
    return this.repository.update(id, {
      status: delay ? 'PENDING' : 'FAILED',
      attemptCount: attempts,
      lastStatusCode: status,
      lastError: error,
      nextAttemptAt: delay ? new Date(Date.now() + delay) : null,
    });
  }

  private request(url: string, secret: string | null, payload: WebhookPayload) {
    const body = JSON.stringify(payload);
    const signature = crypto
      .createHmac('sha256', secret ?? '')
      .update(body)
      .digest('hex');
    return fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-trustlink-webhook-event': String(payload.type),
        'x-trustlink-webhook-signature': signature,
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
  }
}
