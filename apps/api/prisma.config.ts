import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Prisma Migrate runs as the schema owner (`bagcheck_migrator`), never as the runtime role.
// `prisma generate` does not connect, so a placeholder URL keeps it working without a .env.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url:
      process.env.MIGRATOR_DATABASE_URL ??
      'postgresql://unset:unset@localhost:5432/unset?connect_timeout=1',
  },
});
