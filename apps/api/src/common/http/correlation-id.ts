import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_HEADER = 'x-correlation-id';

/** Accept a caller-supplied id only if it is short and plain, to keep logs injection-safe. */
const SAFE_ID = /^[A-Za-z0-9-]{8,64}$/;

export interface RequestWithCorrelation extends Request {
  correlationId?: string;
}

export const resolveCorrelationId = (incoming: unknown): string =>
  typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : randomUUID();

/** Express middleware: every request gets one id, echoed back so the phone can report it. */
export const correlationIdMiddleware = (
  req: RequestWithCorrelation,
  res: Response,
  next: NextFunction,
): void => {
  const id = resolveCorrelationId(req.header(CORRELATION_HEADER));
  req.correlationId = id;
  res.setHeader(CORRELATION_HEADER, id);
  next();
};
