/**
 * DISTROVA F1.19 — Zero-Dependency Integration Testing Infrastructure Validator.
 *
 * Validates docs/integration-testing-policy.json against real installed packages,
 * F1.06-F1.12 contract files, registered integration suites, external-service
 * isolation rules, startup.test.ts teardown integrity, and F1.18 runner/legacy
 * scripts.test invariants.
 *
 * Usage:
 *   node scripts/verify-integration-testing.mjs
 *   node scripts/verify-integration-testing.mjs --json
 *   node scripts/verify-integration-testing.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_CLASSIFICATIONS = [
  'MODULE_TO_MODULE',
  'SERVICE_BOUNDARY',
  'PERSISTENCE_BOUNDARY',
  'CONFIG_AND_INFRASTRUCTURE',
];

const ALLOWED_FIDELITIES = new Set([
  'REAL_RUNTIME_VERIFIED',
  'IN_PROCESS_REAL_MODULE',
  'CONTROLLED_TEST_DOUBLE',
  'UNAVAILABLE_FAIL_CLOSED',
  'REAL_DATABASE_INTEGRATION',
]);

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --policy');
      policyPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, policyPath: policyPath ?? path.join(root, 'docs/integration-testing-policy.json'), json };
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

export function validateIntegrationTesting({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/integration-testing-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    classificationCount: 0,
    registeredSuiteCount: 0,
    moduleToModuleCount: 0,
    serviceBoundaryCount: 0,
    configInfraCount: 0,
    realRuntimeVerifiedCount: 0,
    realDatabaseTestCount: 0,
    contractRefCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. integration_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[integration_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[integration_policy_schema] Invalid JSON in integration-testing-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[integration_policy_schema] Missing non-empty policyVersion.');
  }

  const classifications = Array.isArray(policy.classifications) ? policy.classifications : [];
  stats.classificationCount = classifications.length;
  const classIds = new Set(classifications.map((c) => c && c.id));
  for (const req of REQUIRED_CLASSIFICATIONS) {
    if (!classIds.has(req)) {
      errors.push(`[integration_policy_schema] Missing required classification: ${req}`);
    }
  }

  const isolation = policy.setupTeardownAndIsolationPolicy;
  if (!isolation || typeof isolation !== 'object') {
    errors.push('[integration_policy_schema] Missing setupTeardownAndIsolationPolicy object.');
  } else if (isolation.forbidProductionServiceCalls !== true) {
    errors.push('[legacy_and_runner_preservation] setupTeardownAndIsolationPolicy.forbidProductionServiceCalls must be strictly true.');
  }

  if (!Array.isArray(policy.boundaryFidelityLevels) || policy.boundaryFidelityLevels.length < 3) {
    errors.push('[integration_policy_schema] Missing boundaryFidelityLevels definitions.');
  }
  if (!Array.isArray(policy.failureAndResilienceScenarios) || policy.failureAndResilienceScenarios.length < 4) {
    errors.push('[integration_policy_schema] Missing failureAndResilienceScenarios definitions.');
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. infrastructure_honesty_and_fidelity & 6. legacy_and_runner_preservation
  const pkgPath = path.join(root, 'package.json');
  let allDeps = {};
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_and_runner_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};

      const reqLegacy = isolation?.legacyScriptsTestFileCount ?? 23;
      if (typeof scripts.test === 'string') {
        const legacyFiles = scripts.test.split(/\s+/).filter((t) => t.endsWith('.test.ts'));
        if (legacyFiles.length !== reqLegacy) {
          errors.push(
            `[legacy_and_runner_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== ${reqLegacy}, OBS-P3713-02).`,
          );
        }
      } else {
        errors.push('[legacy_and_runner_preservation] package.json missing scripts.test.');
      }
      if (typeof scripts['test:all'] !== 'string' || !scripts['test:all'].includes('scripts/run-all-tests.mjs')) {
        errors.push('[legacy_and_runner_preservation] package.json scripts["test:all"] must invoke scripts/run-all-tests.mjs.');
      }
    } catch (err) {
      errors.push(`[legacy_and_runner_preservation] Invalid JSON in package.json: ${err.message}`);
    }
  }

  const hasPg = Boolean(allDeps.pg || allDeps['@types/pg'] || allDeps['drizzle-orm']);
  const hasSqlite = Boolean(allDeps['better-sqlite3'] || allDeps.sqlite3);
  const hasRedis = Boolean(allDeps.redis || allDeps.ioredis);
  const hasDbDriver = hasPg || hasSqlite;

  const reality = policy.infrastructureReality || {};
  if (reality.postgresInstalled === true && !hasPg) {
    errors.push('[infrastructure_honesty_and_fidelity] postgresInstalled is true but no PostgreSQL driver is declared in package.json.');
  }
  if (reality.sqliteDriverInstalled === true && !hasSqlite) {
    errors.push('[infrastructure_honesty_and_fidelity] sqliteDriverInstalled is true but no SQLite driver is declared in package.json.');
  }
  if (reality.redisInstalled === true && !hasRedis) {
    errors.push('[infrastructure_honesty_and_fidelity] redisInstalled is true but no Redis client is declared in package.json.');
  }

  const realDbTests = Array.isArray(policy.realDatabaseIntegrationTests) ? policy.realDatabaseIntegrationTests : [];
  stats.realDatabaseTestCount = realDbTests.length;
  if (realDbTests.length > 0 && !hasDbDriver) {
    errors.push('[infrastructure_honesty_and_fidelity] realDatabaseIntegrationTests cannot be non-empty when no database driver is installed.');
  }

  // 3. contract_traceability
  const contractRefs = Array.isArray(policy.contractTraceability) ? policy.contractTraceability : [];
  stats.contractRefCount = contractRefs.length;
  if (contractRefs.length === 0) {
    errors.push('[contract_traceability] contractTraceability must reference F1.06-F1.12 standards.');
  }
  for (const ref of contractRefs) {
    if (!ref || typeof ref.file !== 'string' || !ref.file.trim()) {
      errors.push('[contract_traceability] contractTraceability entry is missing file path.');
      continue;
    }
    if (!fs.existsSync(path.join(root, ref.file))) {
      errors.push(`[contract_traceability] Missing referenced contract file (${ref.standard}): ${ref.file}`);
    }
  }

  // 4. registered_suite_integrity & 5. external_service_and_isolation_safety
  const suites = Array.isArray(policy.registeredSuites) ? policy.registeredSuites : [];
  stats.registeredSuiteCount = suites.length;
  if (suites.length === 0) {
    errors.push('[registered_suite_integrity] registeredSuites must not be empty.');
  }

  const allowedHosts = new Set(
    Array.isArray(isolation?.allowedLocalHosts)
      ? isolation.allowedLocalHosts
      : ['127.0.0.1', 'localhost', 'example.com', 'example.invalid'],
  );
  const seenFiles = new Set();
  const urlRe = /\bhttps?:\/\/([A-Za-z0-9.-]+)/gi;

  for (const suite of suites) {
    if (!suite || typeof suite.file !== 'string' || !suite.file.trim()) {
      errors.push('[registered_suite_integrity] Suite entry missing file path.');
      continue;
    }
    if (seenFiles.has(suite.file)) {
      errors.push(`[registered_suite_integrity] Duplicate registered suite: ${suite.file}`);
      continue;
    }
    seenFiles.add(suite.file);

    if (!/^tests\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.test\.ts$/.test(suite.file)) {
      errors.push(`[registered_suite_integrity] Invalid suite path format: ${suite.file}`);
    }
    if (!classIds.has(suite.classification)) {
      errors.push(`[registered_suite_integrity] Unknown classification for ${suite.file}: ${String(suite.classification)}`);
    }
    if (!ALLOWED_FIDELITIES.has(suite.fidelity)) {
      errors.push(`[registered_suite_integrity] Invalid fidelity label for ${suite.file}: ${String(suite.fidelity)}`);
    }
    if (suite.fidelity === 'REAL_DATABASE_INTEGRATION' && !hasDbDriver) {
      errors.push(`[infrastructure_honesty_and_fidelity] ${suite.file} claims REAL_DATABASE_INTEGRATION without an installed DB driver.`);
    }

    if (suite.classification === 'MODULE_TO_MODULE') stats.moduleToModuleCount += 1;
    if (suite.classification === 'SERVICE_BOUNDARY') stats.serviceBoundaryCount += 1;
    if (suite.classification === 'CONFIG_AND_INFRASTRUCTURE') stats.configInfraCount += 1;
    if (suite.fidelity === 'REAL_RUNTIME_VERIFIED') stats.realRuntimeVerifiedCount += 1;

    const fullPath = path.join(root, suite.file);
    if (!fs.existsSync(fullPath)) {
      errors.push(`[registered_suite_integrity] Registered suite file does not exist: ${suite.file}`);
      continue;
    }

    const clean = stripComments(fs.readFileSync(fullPath, 'utf8'));
    urlRe.lastIndex = 0;
    let m;
    while ((m = urlRe.exec(clean)) !== null) {
      const host = m[1].toLowerCase();
      if (!allowedHosts.has(host) && !host.endsWith('.example.com')) {
        errors.push(`[external_service_and_isolation_safety] ${suite.file} references disallowed external host: ${host}`);
      }
    }

    if (suite.file === 'tests/startup.test.ts') {
      if (!clean.includes('127.0.0.1') || !clean.includes('SIGTERM')) {
        errors.push('[external_service_and_isolation_safety] tests/startup.test.ts must bind 127.0.0.1 and tear down via SIGTERM.');
      }
      if (!clean.includes('not_connected_unverified')) {
        errors.push('[infrastructure_honesty_and_fidelity] tests/startup.test.ts must keep not_connected_unverified database check.');
      }
    }
  }

  warnings.push(`INTEGRATION_DB_STATUS: realDatabaseIntegrationTests=${realDbTests.length} (no PostgreSQL/SQLite/Redis/broker drivers installed; IT-GAP-01/02/03).`);
  if (gaps.length > 0) {
    warnings.push(`INTEGRATION_OPEN_GAPS: ${gaps.length} open integration-testing gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    policyVersion: policy.policyVersion ?? null,
    stats,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateIntegrationTesting(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-integration-testing] ok=${result.ok} classifications=${s.classificationCount} suites=${s.registeredSuiteCount} modToMod=${s.moduleToModuleCount} service=${s.serviceBoundaryCount} configInfra=${s.configInfraCount} realRuntime=${s.realRuntimeVerifiedCount} realDbTests=${s.realDatabaseTestCount} contractRefs=${s.contractRefCount} gaps=${s.gapCount} errors=${s.errorCount}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
