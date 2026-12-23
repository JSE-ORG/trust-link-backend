import { Module } from '@nestjs/common';
import { AuditLogModule } from '../../audit-log/audit-log.module';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { WorkersModule } from '../../workers/workers.module';
import { AdminGuard } from '../guards/admin.guard';
import { AdminWorkersController } from './admin-workers.controller';
import { AdminWorkersService } from './admin-workers.service';

@Module({
  imports: [WorkersModule, AuditLogModule],
  controllers: [AdminWorkersController],
  providers: [AdminWorkersService, AdminGuard, JwtGuard],
})
export class AdminWorkersModule {}
