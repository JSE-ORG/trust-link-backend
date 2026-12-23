import { Body, Controller, Headers, HttpCode, HttpStatus, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import * as crypto from 'crypto';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from '../notifications/notification.repository';
import { VendorProfileRepository } from '../vendor/vendor-profile.repository';
import { PrismaService } from '../prisma/prisma.service';

type SendGridEvent = {
  event?: string;
  sg_message_id?: string;
  timestamp?: number;
};

@ApiTags('Webhooks')
@Controller('webhooks/sendgrid')
export class SendGridWebhookController {
  constructor(
    private readonly config: ConfigService,
    private readonly notifications: NotificationRepository,
    private readonly vendorProfiles: VendorProfileRepository,
    private readonly prisma: PrismaService,
  ) {}

  @ApiOperation({ summary: 'Receive SendGrid delivery events' })
  @SkipThrottle()
  @Post()
  @HttpCode(HttpStatus.OK)
  async handle(
    @Req() req: Request,
    @Headers('x-twilio-email-event-webhook-signature') signature: string | undefined,
    @Headers('x-twilio-email-event-webhook-timestamp') timestamp: string | undefined,
    @Body() body: unknown,
  ): Promise<{ received: true }> {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(body ?? []));
    this.verify(raw, signature, timestamp);

    const events = Array.isArray(body) ? (body as SendGridEvent[]) : [];
    for (const event of events) {
      const messageId = this.normalizeMessageId(event.sg_message_id);
      if (!messageId) continue;
      const notification = await this.notifications.findLatestByProviderMessageId(messageId);
      if (!notification) continue;

      if (event.event === 'delivered') {
        await this.notifications.markDelivered(notification.id, this.eventDate(event.timestamp));
      } else if (event.event === 'bounce' || event.event === 'dropped') {
        await this.notifications.markBounced(notification.id, this.eventDate(event.timestamp));
        if (event.event === 'bounce' && notification.channel === 'EMAIL') {
          await this.markVendorEmailBouncing(notification.recipientAddress, this.eventDate(event.timestamp));
        }
      }
    }

    return { received: true };
  }

  private normalizeMessageId(value?: string): string | null {
    if (!value) return null;
    return value.split('.')[0].trim() || null;
  }

  private eventDate(ts?: number): Date {
    return typeof ts === 'number' && Number.isFinite(ts) ? new Date(ts * 1000) : new Date();
  }

  private async markVendorEmailBouncing(email: string, bouncedAt: Date): Promise<void> {
    const normalized = email.trim().toLowerCase();
    const profiles = await this.prisma.vendorProfile.findMany({
      where: { email: { equals: normalized, mode: 'insensitive' } },
      select: { address: true },
    });
    await Promise.all(
      profiles.map((p) =>
        this.vendorProfiles.markEmailBouncing(p.address, bouncedAt),
      ),
    );
  }

  private verify(rawBody: Buffer, signature?: string, timestamp?: string): void {
    if (!signature || !timestamp) {
      throw new UnauthorizedException('Missing SendGrid signature');
    }
    const key = this.config.get<string>('SENDGRID_EVENT_WEBHOOK_PUBLIC_KEY');
    if (!key) {
      throw new UnauthorizedException('SendGrid webhook verification not configured');
    }
    const payload = Buffer.concat([Buffer.from(timestamp), rawBody]);
    const verifier = crypto.createVerify('sha256');
    verifier.update(payload);
    verifier.end();
    const ok = verifier.verify(key, signature, 'base64');
    if (!ok) throw new UnauthorizedException('Invalid SendGrid signature');
  }
}
