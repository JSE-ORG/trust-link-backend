import { Injectable } from '@nestjs/common';

/**
 * Issue #1422 — In-memory maintenance mode flag. When enabled, all non-GET
 * requests return 503. Admin can toggle it via PUT /admin/maintenance.
 */
@Injectable()
export class MaintenanceService {
  private maintenanceModeEnabled = false;

  isEnabled(): boolean {
    return this.maintenanceModeEnabled;
  }

  enable(): void {
    this.maintenanceModeEnabled = true;
  }

  disable(): void {
    this.maintenanceModeEnabled = false;
  }
}
