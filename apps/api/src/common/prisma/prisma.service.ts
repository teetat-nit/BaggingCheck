import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config/app-config.js';
import { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { isTransientDbConnectionError } from './db-errors.js';
import { createPgAdapter } from './pg-adapter.js';

/** Who is asking. Drives PostgreSQL Row-Level Security for the whole transaction. */
export interface RlsContext {
  /** app_user.id (UUID). Never a client-supplied value: always resolved from the token. */
  userId: string;
  /** True only for QA/CS (read-only, all Areas). */
  allAreas: boolean;
}

export type Tx = Prisma.TransactionClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    // No eager $connect(): the first query opens the connection. Cold starts and /health
    // therefore never wake a paused Aurora cluster on their own (section 9).
    super({ adapter: createPgAdapter(config) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Runs `fn` in one transaction with the RLS session context set via
   * set_config(..., is_local => true) — the parameterised form of SET LOCAL — so the values
   * end with the transaction and can never leak to the next request on a pooled connection.
   *
   * Retries once if the connection fails (Aurora resuming from auto-pause, section 8). A
   * failed connection means the transaction never committed, so the retry is safe; writes
   * that might be ambiguous are additionally covered by the Idempotency-Key on POST /versions.
   */
  async withRls<T>(
    ctx: RlsContext,
    fn: (tx: Tx) => Promise<T>,
    options: { isolationLevel?: Prisma.TransactionIsolationLevel; timeoutMs?: number } = {},
  ): Promise<T> {
    if (!UUID_RE.test(ctx.userId)) throw new Error('RLS context requires a UUID userId');
    const run = () =>
      this.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('app.user_id', ${ctx.userId}, true),
                                    set_config('app.all_areas', ${ctx.allAreas ? 'true' : 'false'}, true)`;
          return fn(tx);
        },
        {
          isolationLevel: options.isolationLevel ?? Prisma.TransactionIsolationLevel.ReadCommitted,
          // maxWait covers waiting for a pooled connection, including an Aurora resume.
          maxWait: 30_000,
          timeout: options.timeoutMs ?? 10_000,
        },
      );

    try {
      return await run();
    } catch (err) {
      if (!isTransientDbConnectionError(err)) throw err;
      this.logger.warn('Transient DB connection error; retrying once (possible Aurora resume)');
      return run();
    }
  }
}
