import { Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth-user';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { VendorWebhookService } from './vendor-webhook.service';
import { VendorWebhookQueryDto } from './vendor-webhook-query.dto';
@ApiTags('Vendor Webhooks')
@ApiBearerAuth()
@Controller('vendor/webhooks')
@UseGuards(JwtGuard)
export class VendorWebhookController {
  constructor(private readonly service: VendorWebhookService) {}
  @Get('deliveries') list(
    @CurrentUser() user: AuthUser,
    @Query() query: VendorWebhookQueryDto,
  ): ReturnType<VendorWebhookService['list']> {
    return this.service.list(user.address, query);
  }
  @Post('test') test(
    @CurrentUser() user: AuthUser,
  ): ReturnType<VendorWebhookService['sendTest']> {
    return this.service.sendTest(user.address);
  }
}
