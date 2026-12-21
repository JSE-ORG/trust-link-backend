import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Request, Response } from 'express';
import crypto from 'node:crypto';

function generateETag(body: unknown): string {
  const bodyStr = JSON.stringify(body);
  return `W/"${crypto.createHash('md5').update(bodyStr).digest('hex')}"`;
}

/**
 * Adds ETags to GET responses and handles If-None-Match requests.
 * Returns 304 Not Modified when the ETag matches.
 * Adds Vary: Authorization header when Authorization header is present.
 */
@Injectable()
export class ETagInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    if (request.method !== 'GET') {
      return next.handle();
    }

    return next.handle().pipe(
      map((data) => {
        // Add Vary header if Authorization is present
        if (request.get('Authorization')) {
          response.setHeader('Vary', 'Authorization');
        }

        // Generate ETag
        const etag = generateETag(data);
        response.setHeader('ETag', etag);

        // Check If-None-Match header
        const ifNoneMatch = request.get('If-None-Match');
        if (ifNoneMatch && ifNoneMatch === etag) {
          response.status(HttpStatus.NOT_MODIFIED);
          return null;
        }

        return data;
      }),
    );
  }
}
