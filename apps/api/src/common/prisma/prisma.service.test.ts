import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../config/app-config.js';
import { PrismaService } from './prisma.service.js';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://nobody:nothing@127.0.0.1:1/none',
  DB_SSL_MODE: 'disable',
  CORS_ALLOWED_ORIGINS: 'http://localhost:5173',
});

const USER = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('PrismaService.withRls', () => {
  const svc = new PrismaService(config);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Fake interactive transaction: records the SQL it is asked to run. */
  const fakeTx = () => {
    const calls: unknown[][] = [];
    const tx = {
      $queryRaw: vi.fn((...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve([]);
      }),
    };
    return { tx, calls };
  };

  it('sets app.user_id and app.all_areas as transaction-local settings first', async () => {
    const { tx, calls } = fakeTx();
    vi.spyOn(svc, '$transaction').mockImplementation(((fn: (t: unknown) => Promise<unknown>) =>
      fn(tx)) as never);

    const out = await svc.withRls({ userId: USER, allAreas: true }, () => Promise.resolve(42));

    expect(out).toBe(42);
    const [strings, ...values] = calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(strings.join('?')).toMatch(/set_config\('app\.user_id', \?, true\)/);
    expect(strings.join('?')).toMatch(/set_config\('app\.all_areas', \?, true\)/);
    // Values are bound parameters, never interpolated into SQL text.
    expect(values).toEqual([USER, 'true']);
  });

  it('retries exactly once when Aurora is resuming', async () => {
    const { tx } = fakeTx();
    const spy = vi
      .spyOn(svc, '$transaction')
      .mockRejectedValueOnce(Object.assign(new Error('unreachable'), { code: 'P1001' }))
      .mockImplementation(((fn: (t: unknown) => Promise<unknown>) => fn(tx)) as never);

    await expect(
      svc.withRls({ userId: USER, allAreas: false }, () => Promise.resolve('ok')),
    ).resolves.toBe('ok');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('gives up after the single retry', async () => {
    const err = Object.assign(new Error('unreachable'), { code: 'P1001' });
    const spy = vi.spyOn(svc, '$transaction').mockRejectedValue(err);
    await expect(
      svc.withRls({ userId: USER, allAreas: false }, () => Promise.resolve(1)),
    ).rejects.toBe(err);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('never retries business errors', async () => {
    const err = Object.assign(new Error('dup'), { code: 'P2002' });
    const spy = vi.spyOn(svc, '$transaction').mockRejectedValue(err);
    await expect(
      svc.withRls({ userId: USER, allAreas: false }, () => Promise.resolve(1)),
    ).rejects.toBe(err);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('refuses a non-UUID user id before touching the DB', async () => {
    const spy = vi.spyOn(svc, '$transaction');
    await expect(
      svc.withRls({ userId: "x', true); DROP TABLE area; --", allAreas: false }, () =>
        Promise.resolve(1),
      ),
    ).rejects.toThrow(/UUID/);
    expect(spy).not.toHaveBeenCalled();
  });
});
