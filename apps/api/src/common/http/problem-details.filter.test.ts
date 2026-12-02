import { BadRequestException, type ArgumentsHost } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { DomainError } from './domain-error.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';

const run = (exception: unknown) => {
  const res = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: undefined as unknown,
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    type(t: string) {
      this.headers['content-type'] = t;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-12345678' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const filter = new ProblemDetailsFilter();
  vi.spyOn(filter['logger'], 'error').mockImplementation(() => undefined);
  filter.catch(exception, host);
  return res;
};

describe('ProblemDetailsFilter', () => {
  it('maps a DomainError to its stable code and status', () => {
    const res = run(new DomainError('VERSION_CONFLICT', 'Lot was updated', { currentVersion: 3 }));
    expect(res.statusCode).toBe(409);
    expect(res.headers['content-type']).toBe('application/problem+json');
    expect(res.body).toMatchObject({
      code: 'VERSION_CONFLICT',
      status: 409,
      detail: 'Lot was updated',
      extensions: { currentVersion: 3 },
      traceId: 'corr-12345678',
    });
  });

  it('lists validation messages', () => {
    const res = run(new BadRequestException(['lotNo must match pattern']));
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: ['lotNo must match pattern'],
    });
  });

  it('turns an Aurora resume into 503 + Retry-After', () => {
    const res = run({ code: 'P1001', message: "Can't reach database server" });
    expect(res.statusCode).toBe(503);
    expect(res.headers['Retry-After']).toBe('5');
    expect(res.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('hides internals of unknown errors', () => {
    const res = run(new Error('relation "secret_table" does not exist'));
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret_table');
    expect(res.body).toMatchObject({ code: 'INTERNAL' });
  });
});
