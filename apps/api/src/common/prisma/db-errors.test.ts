import { describe, expect, it } from 'vitest';
import {
  isPermissionDenied,
  isSerializationFailure,
  isTransientDbConnectionError,
  isUniqueViolation,
} from './db-errors.js';

describe('isTransientDbConnectionError', () => {
  it.each([
    { code: 'P1001' },
    { code: 'P1017' },
    { code: 'P2010', meta: { driverAdapterError: { cause: { kind: 'DatabaseNotReachable' } } } },
    { name: 'DriverAdapterError', cause: { kind: 'ConnectionClosed' } },
    { message: 'x', cause: { code: 'ECONNREFUSED', syscall: 'connect', errno: -4078 } },
    { cause: { code: '57P03', message: 'the database system is starting up' } },
  ])('treats %j as transient (Aurora resume)', (err) => {
    expect(isTransientDbConnectionError(err)).toBe(true);
  });

  it.each([
    new Error('boom'),
    { code: 'P2002' },
    { cause: { code: '42501' } },
    null,
    'string error',
  ])('does not retry %j', (err) => {
    expect(isTransientDbConnectionError(err)).toBe(false);
  });

  it('survives cyclic cause chains', () => {
    const a: Record<string, unknown> = { code: 'X' };
    a.cause = a;
    expect(isTransientDbConnectionError(a)).toBe(false);
  });
});

describe('SQLSTATE helpers', () => {
  it('detects permission denied, serialization failure and unique violation', () => {
    expect(isPermissionDenied({ cause: { code: '42501' } })).toBe(true);
    expect(isSerializationFailure({ meta: { cause: { code: '40001' } } })).toBe(true);
    expect(isUniqueViolation({ code: 'P2002' })).toBe(true);
    expect(isUniqueViolation({ cause: { code: '23505' } })).toBe(true);
    expect(isUniqueViolation({ code: 'P1001' })).toBe(false);
  });
});
