import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import {
  ErrorCode,
  PROBLEM_CONTENT_TYPE,
  problemType,
  type ProblemDetails,
} from '@bagcheck/contracts';
import type { Response } from 'express';
import { isTransientDbConnectionError } from '../prisma/db-errors.js';
import type { RequestWithCorrelation } from './correlation-id.js';
import { DomainError } from './domain-error.js';

const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  400: ErrorCode.VALIDATION_FAILED,
  401: ErrorCode.UNAUTHENTICATED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  413: ErrorCode.VALIDATION_FAILED,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

const TITLE_BY_CODE: Partial<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: 'Request validation failed',
  UNAUTHENTICATED: 'Authentication required',
  FORBIDDEN: 'Not allowed',
  NOT_FOUND: 'Not found',
  SERVICE_UNAVAILABLE: 'Service temporarily unavailable',
  INTERNAL: 'Unexpected error',
};

/**
 * Turns every error into RFC 9457 problem+json (spec section 5). Unknown errors become a
 * generic 500 with no internals; details go to the log with the correlation id instead.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemDetails');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<RequestWithCorrelation>();
    const res = ctx.getResponse<Response>();
    const traceId = req.correlationId ?? 'unknown';

    const problem = this.toProblem(exception, traceId);

    if (problem.status >= 500) {
      // Log the class and message only: never request bodies, tokens or presigned URLs.
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error({ msg: 'request failed', traceId, error: err.name, detail: err.message });
    }

    if (problem.code === ErrorCode.SERVICE_UNAVAILABLE) {
      // Aurora is resuming: tell the client to retry shortly ("Connecting…" in the UI).
      res.setHeader('Retry-After', '5');
    }
    res.status(problem.status).type(PROBLEM_CONTENT_TYPE).json(problem);
  }

  private toProblem(exception: unknown, traceId: string): ProblemDetails {
    if (exception instanceof DomainError) {
      return {
        type: problemType(exception.code),
        title: TITLE_BY_CODE[exception.code] ?? exception.code,
        status: exception.status,
        code: exception.code,
        ...(exception.detail ? { detail: exception.detail } : {}),
        ...(exception.extensions ? { extensions: exception.extensions } : {}),
        traceId,
      };
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code =
        CODE_BY_STATUS[status] ??
        (status >= 500 ? ErrorCode.INTERNAL : ErrorCode.VALIDATION_FAILED);
      const body = exception.getResponse();
      const messages: unknown =
        typeof body === 'object' && 'message' in body ? body.message : undefined;
      const errors = Array.isArray(messages)
        ? messages.filter((m): m is string => typeof m === 'string')
        : undefined;
      return {
        type: problemType(code),
        title: TITLE_BY_CODE[code] ?? exception.message,
        status,
        code,
        ...(status < 500 && typeof messages === 'string' ? { detail: messages } : {}),
        ...(errors && errors.length > 0 ? { errors } : {}),
        traceId,
      };
    }

    if (isTransientDbConnectionError(exception)) {
      const code = ErrorCode.SERVICE_UNAVAILABLE;
      return {
        type: problemType(code),
        title: TITLE_BY_CODE[code] ?? code,
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code,
        detail: 'The database is starting. Please retry in a few seconds.',
        traceId,
      };
    }

    const code = ErrorCode.INTERNAL;
    return {
      type: problemType(code),
      title: TITLE_BY_CODE[code] ?? code,
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      code,
      traceId,
    };
  }
}
