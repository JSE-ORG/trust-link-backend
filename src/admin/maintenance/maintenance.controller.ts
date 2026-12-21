import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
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
import { MaintenanceService } from './maintenance.service';
import {
  MaintenanceModeDto,
  MaintenanceModeResponseDto,
} from './dto/maintenance-mode.dto';

@ApiTags('Admin')
@ApiBearerAuth()
@Controller('admin/maintenance')
@UseGuards(JwtGuard, AdminGuard)
export class MaintenanceController {
  constructor(private readonly maintenanceService: MaintenanceService) {}

  /**
   * Issue #1422 — Returns current maintenance mode status.
   */
  @ApiOperation({ summary: 'Get maintenance mode status (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Current maintenance mode status.',
    type: MaintenanceModeResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @Throttle({ default: { limit: 20, ttl: THROTTLE_WINDOW_MS } })
  @Get()
  getStatus(): MaintenanceModeResponseDto {
    const enabled = this.maintenanceService.isEnabled();
    return {
      enabled,
      message: enabled ? 'Maintenance mode is enabled' : 'Maintenance mode is disabled',
    };
  }

  /**
   * Issue #1422 — Toggles maintenance mode on or off. When enabled, all
   * non-GET requests (except admin routes) return 503.
   */
  @ApiOperation({ summary: 'Toggle maintenance mode (admin only)' })
  @ApiResponse({
    status: 200,
    description: 'Maintenance mode toggled.',
    type: MaintenanceModeResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized.' })
  @ApiResponse({ status: 403, description: 'Admin access required.' })
  @ApiResponse({ status: 429, description: 'Too many requests.' })
  @Throttle({ default: { limit: 10, ttl: THROTTLE_WINDOW_MS } })
  @Put()
  setMaintenanceMode(@Body() dto: MaintenanceModeDto): MaintenanceModeResponseDto {
    if (dto.enabled) {
      this.maintenanceService.enable();
    } else {
      this.maintenanceService.disable();
    }

    return {
      enabled: dto.enabled,
      message: dto.enabled
        ? 'Maintenance mode enabled'
        : 'Maintenance mode disabled',
    };
  }
}
