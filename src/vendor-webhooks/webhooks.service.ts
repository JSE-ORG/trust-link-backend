import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import { resolve } from 'dns';
import { promisify } from 'util';
import { PrismaService } from '../prisma/prisma.service';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';

const dnsResolve = promisify(resolve);

const dnsResolvePromise = promisify(dnsResolve);

type PrivateAddress = 'loopback' | 'linklocal' | 'private';

function isPrivateAddress(host: string): boolean {
  const ipv4PrivateReg =
    /^10\./ ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./ ||
    /^192\.168\./;
  const ipv6LinkLocal = /^fe80:/;
  const ipv6UniqueLocal = /^fc00:/;

  if (ipv6LinkLocal.test(host) || ipv6UniqueLocal.test(host)) {
    return true;
  }

  if (/^127\./.test(host) || host === 'localhost') {
    return true;
  }

  if (ipv4PrivateReg.test(host)) {
    return true;
  }

  return false;
}

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly vendorProfiles?: VendorProfileRepository,
  ) {}

  async dispatchEscrowEvent(
    vendorAddress: string,
    eventType: string,
    escrow: {
      id: string;
      state: string;
      amount: any;
      currency: string;
      itemRef?: string;
      trackingId?: string;
    },
  ): Promise<void> {
    const settings = await this.prisma.vendorTrackingSettings.findUnique({
      where: { vendorAddress },
    });

    if (!settings?.webhookUrl) {
      this.logger.log(
        `No webhook URL configured for vendor ${vendorAddress}, skipping dispatch`,
      );
      return;
    }

    const webhookUrl = settings.webhookUrl;
    const webhookSecret = settings.webhookSecret;

    // Validate URL protocol
    try {
      const url = new URL(webhookUrl);
      if (url.protocol !== 'https:') {
        this.logger.warn(
          `Webhook URL ${webhookUrl} is not HTTPS, rejecting`,
        );
        return;
      }

      // Validate host is not private/loopback/link-local
      if (isPrivateAddress(url.host)) {
        this.logger.warn(
          `Webhook URL host ${url.host} is a private/loopback address, rejecting`,
        );
        return;
      }

      // Optionally do a DNS resolution check for link-local
      try {
        await dnsResolvePromise(url.hostname);
      } catch {
        this.logger.warn(
          `Failed to resolve webhook host ${url.hostname}, rejecting`,
        );
        return;
      }
    } catch (err) {
      this.logger.error(
        `Invalid webhook URL: ${webhookUrl}`,
        err instanceof Error ? err : new Error(String(err)),
      );
      return;
    }

    const occurredAt = new Date().toISOString();
    const body = {
      id: escrow.id,
      type: eventType,
      occurredAt,
      escrow: {
        id: escrow.id,
        state: escrow.state,
        amount: escrow.amount,
        currency: escrow.currency,
        itemRef: escrow.itemRef,
        trackingId: escrow.trackingId,
      },
    };

    const aborted = new AbortController();

    const timeoutMs = 5_000;
    const timeoutId = setTimeout(() => {
      aborted.abort();
    }, timeoutMs);

    try {
      const fetch = await import('node-fetch');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-TrustLink-Timestamp': occurredAt,
      };

      if (webhookSecret) {
        const signature = crypto
          .createHmac('sha256', webhookSecret)
          .update(`${occurredAt}.${JSON.stringify(body)}`)
          .digest('hex');
        headers['X-TrustLink-Signature'] = `sha256=${signature}`;
      }

      const response = await fetch.default(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: aborted.signal,
        timeout: timeoutMs,
      });

      this.logger.log(
        `Webhook dispatched for escrow ${escrow.id} type ${eventType}, status: ${response.status}`,
      );
    } catch (err: unknown) {
      const error =
        err instanceof Error
          ? err
          : new Error(String(err));
      if (error.name !== 'AbortError') {
        this.logger.error(
          `Webhook failed for escrow ${escrow.id} type ${eventType}: ${error.message}`,
          error,
        );
      }
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
