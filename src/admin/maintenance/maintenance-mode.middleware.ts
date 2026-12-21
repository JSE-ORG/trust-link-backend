import {
  Injectable,
  NestMiddleware,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { MaintenanceService } from './maintenance.service';

/**
 * Issue #1422 — Middleware that returns 503 for non-GET requests when
 * maintenance mode is enabled. Applied globally except to admin routes.
 */
@Injectable()
export class MaintenanceModeMiddleware implements NestMiddleware {
  constructor(private readonly maintenanceService: MaintenanceService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    // Skip check for GET requests
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      return next();
    }

    // Skip check for admin routes (so admins can disable maintenance mode)
    if (req.path.startsWith('/admin')) {
      return next();
    }

    if (this.maintenanceService.isEnabled()) {
      throw new ServiceUnavailableException(
        'Service is temporarily unavailable due to maintenance',
      );
    }

    next();
  }
}
