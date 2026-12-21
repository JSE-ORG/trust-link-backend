import { Controller, Get, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { THROTTLE_WINDOW_MS } from '../../common/security/throttle.config';
import { JwtGuard } from '../../auth/guards/jwt.guard';
import { AdminGuard } from '../guards/admin.guard';
import { QueueDashboardService } from './queue-dashboard.service';
import { QueuesDashboardDto } from './queue-stats.dto';
import { WorkerStatusService } from '../../workers/worker-status.service';
import {
  FIVE_MINUTES_MS,
  TEN_MINUTES_MS,
} from '../../common/constants/time.constants';

/**
 * Issue #75 – GET /admin/queues
 *
 * Returns real-time job counts for every registered BullMQ queue.
 * The endpoint is protected by JwtGuard + AdminGuard so only the configured
 * ADMIN_ADDRESS can access it.
 *
 * Example response:
 * {
 *   "queues": [
 *     {
 *       "name": "auto-release",
 *       "counts": { "waiting": 0, "active": 1, "completed": 42, "failed": 0, "delayed": 0, "paused": 0 },
 *       "isPaused": false
 *     }
 *   ],
 *   "generatedAt": "2026-05-27T10:00:00.000Z"
 * }
 */
@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/queues')
@UseGuards(JwtGuard, AdminGuard)
export class QueueDashboardController {
  constructor(
    private readonly dashboardService: QueueDashboardService,
    private readonly workerStatus: WorkerStatusService,
  ) {}

  /**
   * Returns real-time job counts for all registered BullMQ queues.
   *
   * @returns Dashboard data with per-queue job counts and pause status
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @throws ForbiddenException if caller is not an admin
   * @authentication Requires valid SEP-10 JWT (admin only)
   */
  @ApiOperation({ summary: 'Get real-time BullMQ queue dashboard data' })
  @ApiResponse({
    status: 200,
    description: 'Queue counts returned.',
    type: QueuesDashboardDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  getDashboard(): Promise<QueuesDashboardDto> {
    return this.dashboardService.getDashboard();
  }

  /**
   * Returns the status of background workers (auto-release, tracking-poll).
   *
   * Issue #1423 – Each worker records its last start, last finish, last outcome
   * and items processed in Redis. The stale flag is true when the last finish
   * is older than three intervals.
   *
   * @returns Worker status for each registered worker
   * @throws UnauthorizedException if Bearer token is missing or invalid
   * @throws ForbiddenException if caller is not an admin
   * @authentication Requires valid SEP-10 JWT (admin only)
   */
  @ApiOperation({ summary: 'Get background worker status (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Worker statuses returned.',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get('workers')
  async getWorkerStatus() {
    const statuses = await this.workerStatus.getAllStatuses({
      'auto-release': FIVE_MINUTES_MS,
      'tracking-poll': TEN_MINUTES_MS,
    });
    return {
      workers: Object.entries(statuses).map(([name, status]) => ({
        name,
        lastStart: status.lastStart,
        lastFinish: status.lastFinish,
        lastOutcome: status.lastOutcome,
        itemsProcessed: status.itemsProcessed,
        stale: status.stale,
      })),
      generatedAt: new Date(),
    };
  }
}
