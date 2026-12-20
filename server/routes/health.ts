/**
 * Foundation health-check and architecture overview routes.
 * Reports honest runtime and database readiness status (neither PostgreSQL
 * nor SQLite is connected or verified in P1 Foundation).
 */

import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import {
  API_BASE_PATH,
  DatabaseRole,
  DOMAIN_MANIFESTS,
  PHASE_LABEL,
  PLATFORM_NAME,
  QUANTITY_SCALE,
  type DatabaseReadinessReport,
  type DependencyVersionEntry,
  type FoundationOverviewResponse,
  type HealthCheckResponse,
} from '../../src/shared/index.ts';
import type { ServerEnvConfig } from '../config/env.ts';
import { sendSuccess } from '../middleware/requestContext.ts';

const CHECKED_DATABASE_PACKAGES: readonly string[] = [
  'drizzle-orm',
  'drizzle-kit',
  'pg',
  '@types/pg',
  'better-sqlite3',
  '@types/better-sqlite3',
  'sql.js',
  '@libsql/client',
  'postgres',
];

function readInstalledVersion(rootDir: string, packageName: string): string | null {
  try {
    const pkgJsonPath = path.resolve(rootDir, 'node_modules', packageName, 'package.json');
    const nodeModulesRoot = path.resolve(rootDir, 'node_modules') + path.sep;
    if (!pkgJsonPath.startsWith(nodeModulesRoot) || !fs.existsSync(pkgJsonPath)) {
      return null;
    }
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    return null;
  }
}

function readDependencyReport(rootDir: string = process.cwd()): {
  readonly dependencies: readonly DependencyVersionEntry[];
  readonly uninstalledDatabasePackages: readonly string[];
} {
  let declaredDeps: Record<string, string> = {};
  let declaredDevDeps: Record<string, string> = {};

  try {
    const pkgPath = path.resolve(rootDir, 'package.json');
    const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    declaredDeps = parsed.dependencies ?? {};
    declaredDevDeps = parsed.devDependencies ?? {};
  } catch {
    return {
      dependencies: [],
      uninstalledDatabasePackages: [...CHECKED_DATABASE_PACKAGES],
    };
  }

  const runtimeEntries: DependencyVersionEntry[] = Object.entries(declaredDeps)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, declaredRange]) => ({
      name,
      group: 'runtime',
      declaredRange,
      installedVersion: readInstalledVersion(rootDir, name),
    }));

  const devEntries: DependencyVersionEntry[] = Object.entries(declaredDevDeps)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, declaredRange]) => ({
      name,
      group: 'dev',
      declaredRange,
      installedVersion: readInstalledVersion(rootDir, name),
    }));

  const uninstalledDatabasePackages = CHECKED_DATABASE_PACKAGES.filter(
    (name) => !(name in declaredDeps) && !(name in declaredDevDeps) && readInstalledVersion(rootDir, name) === null,
  );

  return {
    dependencies: [...runtimeEntries, ...devEntries],
    uninstalledDatabasePackages,
  };
}

export function createHealthRouter(env: ServerEnvConfig): Router {
  const router = Router();
  const dependencyReport = readDependencyReport();

  const databases: readonly DatabaseReadinessReport[] = [
    {
      role: DatabaseRole.Authoritative,
      engine: 'postgresql',
      configStatus: 'skeleton_prepared',
      connectionStatus: 'not_connected_unverified',
      drizzleConfigPath: 'server/db/drizzle.postgres.config.ts',
      schemaBoundaryPath: 'server/db/schema/postgres/index.ts',
      note: 'Drizzle skeleton prepared; driver package and reference schema reconciliation pending.',
    },
    {
      role: DatabaseRole.Offline,
      engine: 'sqlite',
      configStatus: 'skeleton_prepared',
      connectionStatus: 'not_connected_unverified',
      drizzleConfigPath: 'server/db/drizzle.sqlite.config.ts',
      schemaBoundaryPath: 'server/db/schema/sqlite/index.ts',
      note: 'Offline SQLite boundary prepared; driver selection and sync schema verification pending.',
    },
  ];

  router.get('/health', (req, res) => {
    const payload: HealthCheckResponse = {
      status: 'ok',
      service: `${PLATFORM_NAME} ${PHASE_LABEL} Foundation`,
      phase: 'P1',
      runtime: {
        nodeVersion: process.version,
        environment: env.nodeEnv,
        uptimeSeconds: Math.floor(process.uptime()),
      },
      precision: {
        monetaryUnit: 'paisa',
        monetaryRepresentation: 'bigint',
        quantityScale: QUANTITY_SCALE,
      },
      aiAuthorityMode: env.aiAuthorityMode,
      databases,
    };
    sendSuccess(req, res, payload);
  });

  router.get(`/${API_BASE_PATH.replace(/^\/api\//, '')}/foundation`, (req, res) => {
    const payload: FoundationOverviewResponse = {
      architectureStyle: 'modular_monolith_event_driven',
      apiBasePath: API_BASE_PATH,
      domains: DOMAIN_MANIFESTS,
      rules: [
        'Monetary calculations use deterministic BigInt integer arithmetic in paisa.',
        'Quantity values preserve QUANTITY_SCALE = 1000 (3 decimal places).',
        'PostgreSQL is designated authoritative; SQLite supports offline operation.',
        'All mutating operations require tenant scope, RBAC verification, and idempotency keys.',
        'AI modules operate strictly as advisory_only and cannot execute unrestricted business writes.',
      ],
      pendingReconciliations: [
        'Original DISTROVA package.json versions for drizzle-orm, drizzle-kit, pg, and SQLite driver.',
        'Existing DISTROVA PostgreSQL schema definitions and migration journal.',
        'Existing authentication, RBAC role taxonomy, and tenant-isolation middleware.',
        'Existing event bus / outbox naming conventions and REST pagination contract.',
      ],
      dependencies: dependencyReport.dependencies,
      uninstalledDatabasePackages: dependencyReport.uninstalledDatabasePackages,
    };
    sendSuccess(req, res, payload);
  });

  return router;
}
