/**
 * Authoritative PostgreSQL Drizzle Kit configuration skeleton.
 *
 * NOTE: Original DISTROVA reference files (drizzle.config.ts and package.json)
 * were not supplied in this workspace. Reconcile exact `drizzle-kit` version,
 * schema path, and credential env var names before executing migrations.
 */

import type { DrizzleKitConfigSkeleton } from './types.ts';

const postgresDrizzleConfig: DrizzleKitConfigSkeleton = {
  schema: './server/db/schema/postgres/index.ts',
  out: './server/db/migrations/postgres',
  dialect: 'postgresql',
  dbCredentials: {
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number.parseInt(process.env.POSTGRES_PORT ?? '5432', 10),
    database: process.env.POSTGRES_DB ?? 'distrova_phase2_dev',
    user: process.env.POSTGRES_USER ?? '',
    password: process.env.POSTGRES_PASSWORD ?? '',
    ssl: (process.env.POSTGRES_SSL ?? 'false').toLowerCase() === 'true',
  },
  strict: true,
  verbose: true,
};

export default postgresDrizzleConfig;
