import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { DisputeMessageRepository } from './dispute-message.repository';
import { DisputeMessageService } from './dispute-message.service';
import { DisputeRepository } from './dispute.repository';

@Module({
  imports: [PrismaModule],
  providers: [
    DisputeRepository,
    DisputeMessageRepository,
    DisputeMessageService,
  ],
  exports: [DisputeRepository, DisputeMessageService],
})
export class DisputeModule {}
