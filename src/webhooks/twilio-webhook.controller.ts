import { Body, Controller, Headers, HttpCode, HttpStatus, Post, Req, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import * as Twilio from 'twilio';
import { ConfigService } from '../config/config.service';
import { NotificationRepository } from '../notifications/notification.repository';
import { NotificationsService } from '../notifications/notifications.service';

@ApiTags('Webhooks')
@Controller('webhooks/twilio')
export class TwilioWebhookController {
  constructor(
    private readonly config: ConfigService,
    private readonly notifications: NotificationRepository,
    private readonly notificationService: NotificationsService,
  ) {}

  @ApiOperation({ summary: 'Receive Twilio SMS status callbacks' })
  @SkipThrottle()
  @Post('status')
  @HttpCode(HttpStatus.OK)
  async handle(
    @Req() req: Request,
    @Headers('x-twilio-signature') signature: string | undefined,
    @Body() body: Record<string, string>,
  ): Promise<{ received: true }> {
    this.verify(req, signature, body);

    const sid = body?.MessageSid;
    const status = (body?.MessageStatus || '').toLowerCase();
    if (!sid) return { received: true };

    const notification = await this.notifications.findLatestByProviderMessageId(sid);
    if (!notification) return { received: true };

    if (status === 'delivered') {
      await this.notifications.markDelivered(notification.id);
    } else if (status === 'undelivered' || status === 'failed') {
      await this.notifications.markBounced(notification.id);
      if (notification.channel === 'SMS') {
        await this.notificationService.sendEmailFallbackForFailedSms(notification);
      }
    }
    return { received: true };
  }

  private verify(req: Request, signature: string | undefined, body: Record<string, string>): void {
    const token = this.config.get<string>('TWILIO_AUTH_TOKEN');
    if (!token) {
      if (this.config.isProduction()) {
        throw new UnauthorizedException('Twilio webhook verification not configured');
      }
      if (!signature) throw new UnauthorizedException('Missing Twilio signature');
      return;
    }
    if (!signature) throw new UnauthorizedException('Missing Twilio signature');

    const url = this.fullUrl(req);
    const ok = Twilio.validateRequest(token, signature, url, body || {});
    if (!ok) throw new UnauthorizedException('Invalid Twilio signature');
  }

  private fullUrl(req: Request): string {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol;
    const host = req.get('host') || 'localhost';
    return `${proto}://${host}${req.originalUrl}`;
  }
}
