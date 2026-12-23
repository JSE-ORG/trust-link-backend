import {
  Controller,
  Get,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { VendorExportRepository } from './vendor-export.repository';

const maskAccountNumber = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value) return null;
  const visible = value.slice(-4);
  return `${'*'.repeat(Math.max(0, value.length - 4))}${visible}`;
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};

@Controller('vendor')
@UseGuards(JwtGuard)
export class VendorExportController {
  constructor(private readonly repository: VendorExportRepository) {}

  @Get('export')
  @Throttle({ default: { limit: 1, ttl: 3600000 } })
  async export(@CurrentUser() user: AuthUser, @Res() response: Response): Promise<void> {
    const profile = record(await this.repository.findProfile(user.address));
    const account = record(profile.accountDetails);
    const tracking = record(profile.trackingSettings);
    delete tracking.webhookSecret;
    delete tracking.trackingApiKey;
    if (account.bankAccountNumber) {
      account.bankAccountNumber = maskAccountNumber(account.bankAccountNumber);
    }
    if (account.bankRoutingNumber) {
      account.bankRoutingNumber = maskAccountNumber(account.bankRoutingNumber);
    }
    delete profile.accountDetails;
    delete profile.trackingSettings;

    response.setHeader('Content-Type', 'application/json');
    response.write(
      `{"profile":${JSON.stringify(profile)},"accountDetails":${JSON.stringify(account)},"trackingSettings":${JSON.stringify(tracking)},"escrows":[`,
    );

    let cursor: string | undefined;
    let first = true;
    while (true) {
      const rows = await this.repository.findEscrows(user.address, cursor);
      for (const row of rows) {
        if (!first) response.write(',');
        response.write(JSON.stringify(row));
        first = false;
      }
      if (rows.length < 100) break;
      cursor = String(record(rows[rows.length - 1]).id ?? '');
    }

    response.write('],"disputes":[');
    cursor = undefined;
    first = true;
    while (true) {
      const rows = await this.repository.findDisputes(user.address, cursor);
      for (const row of rows) {
        if (!first) response.write(',');
        response.write(JSON.stringify(row));
        first = false;
      }
      if (rows.length < 100) break;
      cursor = String(record(rows[rows.length - 1]).id ?? '');
    }

    response.write('],"notifications":[');
    cursor = undefined;
    first = true;
    while (true) {
      const rows = await this.repository.findNotifications(user.address, cursor);
      for (const row of rows) {
        if (!first) response.write(',');
        response.write(JSON.stringify(row));
        first = false;
      }
      if (rows.length < 100) break;
      cursor = String(record(rows[rows.length - 1]).id ?? '');
    }
    response.end(']}');
  }
}
