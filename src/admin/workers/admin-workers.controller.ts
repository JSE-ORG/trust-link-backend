import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { AuthUser } from '../../auth/auth-user';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { AdminWorkersService } from './admin-workers.service';
import { WorkerRunResponseDto } from './dto/worker-run-response.dto';

/**
 * #1424 — POST /admin/workers/:name/run starts one cycle of a background
 * worker now. Only `auto-release` and `tracking-poll` can be run.
 */
@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/workers')
@UseGuards(JwtGuard, AdminGuard)
export class AdminWorkersController {
  constructor(private readonly workers: AdminWorkersService) {}

  /**
   * Starts one worker cycle in the background and returns 202. Each run is
   * written to the audit log.
   *
   * @throws NotFoundException if the worker name is unknown.
   * @throws ConflictException if that worker is already running a cycle.
   */
  @ApiOperation({ summary: 'Run one worker cycle now (admin only)' })
  @ApiParam({
    name: 'name',
    enum: ['auto-release', 'tracking-poll'],
    description: 'The worker to run.',
  })
  @ApiResponse({
    status: 202,
    description: 'Cycle started in the background.',
    type: WorkerRunResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 404, description: 'Unknown worker name.' })
  @ApiResponse({
    status: 409,
    description: 'That worker is already running a cycle.',
  })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 3, ttl: THROTTLE_WINDOW_MS } })
  @Post(':name/run')
  @HttpCode(HttpStatus.ACCEPTED)
  runWorker(
    @Param('name') name: string,
    @CurrentUser() user: AuthUser,
  ): Promise<WorkerRunResponseDto> {
    return this.workers.runCycle(name, user.address);
  }
}
