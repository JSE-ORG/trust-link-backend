import { Module } from '@nestjs/common';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { AdminSearchController } from './admin-search.controller';
import { AdminSearchService } from './admin-search.service';
import { EscrowModule } from '../../escrow/escrow.module';
import { VendorModule } from '../../vendor/vendor.module';
import { DisputeModule } from '../../dispute/dispute.module';

@Module({
  imports: [EscrowModule, VendorModule, DisputeModule],
  controllers: [AdminSearchController],
  providers: [AdminSearchService, AdminGuard, JwtGuard],
})
export class AdminSearchModule {}
