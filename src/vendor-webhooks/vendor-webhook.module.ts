import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { PrismaModule } from '../prisma/prisma.module';
import { VendorWebhookController } from './vendor-webhook.controller';
import { VendorWebhookRepository } from './vendor-webhook.repository';
import { VendorWebhookService } from './vendor-webhook.service';
@Module({
  imports: [PrismaModule, ConfigModule],
  controllers: [VendorWebhookController],
  providers: [VendorWebhookRepository, VendorWebhookService],
  exports: [VendorWebhookService],
})
export class VendorWebhookModule {}
