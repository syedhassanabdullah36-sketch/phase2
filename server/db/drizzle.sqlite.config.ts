/**
 * Offline SQLite Drizzle Kit configuration skeleton.
 *
 * NOTE: Original DISTROVA SQLite driver choice (e.g. better-sqlite3, sql.js,
 * node:sqlite, or libsql) was not supplied in this workspace. Reconcile the
 * driver and pinned `drizzle-kit` version before running offline migrations.
 */

import type { DrizzleKitConfigSkeleton } from './types.ts';

const sqliteDrizzleConfig: DrizzleKitConfigSkeleton = {
  schema: './server/db/schema/sqlite/index.ts',
  out: './server/db/migrations/sqlite',
  dialect: 'sqlite',
  dbCredentials: {
    url: process.env.SQLITE_OFFLINE_PATH ?? './data/distrova-offline.sqlite',
  },
  strict: true,
  verbose: true,
};

export default sqliteDrizzleConfig;
