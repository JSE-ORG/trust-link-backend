import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../common/security/throttle.config';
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

  /**
   * #1376 — Sends a stored delivery again with a fresh timestamp and
   * signature, recording the attempt on the same delivery. Another vendor's
   * delivery is reported as not found.
   */
  @ApiOperation({ summary: 'Redeliver a webhook delivery' })
  @ApiResponse({ status: 200, description: 'Delivery after the new attempt.' })
  @ApiResponse({ status: 400, description: 'No webhook URL configured.' })
  @ApiResponse({ status: 404, description: 'Delivery not found.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Post('deliveries/:id/redeliver')
  @HttpCode(HttpStatus.OK)
  redeliver(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<VendorWebhookService['redeliver']> {
    return this.service.redeliver(user.address, id);
  }
}
