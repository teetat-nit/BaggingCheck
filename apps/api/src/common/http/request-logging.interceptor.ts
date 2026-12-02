import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { type Observable, tap } from 'rxjs';
import type { RequestWithCorrelation } from './correlation-id.js';

/**
 * One structured line per request (section 12): correlationId, route template, status and
 * latency. Deliberately omits query strings, bodies, headers and email (SEC-14), because
 * those can carry tokens, presigned URLs or personal data. userId / areaCode / lotNo are
 * added once auth lands (M2).
 */
@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<RequestWithCorrelation>();
    const res = http.getResponse<Response>();
    const started = performance.now();
    const route = `${req.method} ${(req.route as { path?: string } | undefined)?.path ?? 'unknown'}`;

    const log = (status: number) => {
      this.logger.log({
        msg: 'request',
        correlationId: req.correlationId,
        route,
        status,
        latencyMs: Math.round(performance.now() - started),
      });
    };

    return next.handle().pipe(
      tap({
        next: () => {
          log(res.statusCode);
        },
        error: (err: unknown) => {
          const status =
            typeof err === 'object' &&
            err !== null &&
            'status' in err &&
            typeof err.status === 'number'
              ? err.status
              : 500;
          log(status);
        },
      }),
    );
  }
}
