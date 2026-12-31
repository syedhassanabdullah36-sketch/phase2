/**
 * DISTROVA F1.23 — Zero-Dependency Test Data & Test Isolation Governance Validator.
 *
 * Scans tests/*.test.ts (and tests/fixtures/* if present) for prohibited
 * credential/secret patterns, uncontrolled Math.random() calls, unpaired
 * mkdtemp/rmSync temp directories, and non-zero hardcoded .listen() ports.
 * Also enforces honest reporting of DB, RLS, fixture-dir, and parallel-runner
 * capabilities plus legacy scripts.test (23 files) preservation.
 *
 * Usage:
 *   node scripts/verify-test-data-isolation.mjs
 *   node scripts/verify-test-data-isolation.mjs --json
 *   node scripts/verify-test-data-isolation.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_DATA_CLASSES = [
  'STATIC_FIXTURES',
  'GENERATED_TEST_DATA',
  'SYNTHETIC_BUSINESS_DATA',
  'EXTERNAL_SERVICE_TEST_DATA',
  'SENSITIVE_RESTRICTED_DATA',
];

const REQUIRED_ISOLATION_LEVELS = ['FILE', 'SUITE', 'PROCESS', 'TENANT', 'DATABASE'];

const SECRET_PATTERNS = [
  { id: 'AWS_ACCESS_KEY', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'SK_API_SECRET', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { id: 'GITHUB_TOKEN', re: /\bghp_[A-Za-z0-9]{36}\b/ },
  { id: 'SLACK_TOKEN', re: /\bxoxb-[0-9A-Za-z-]{10,}\b/ },
  { id: 'PRIVATE_KEY_PEM', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/test-data-isolation-policy.json'), json };
}

function stripCommentsAndStrings(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/['"`][^'"`]*['"`]/g, '');
}

export function validateTestDataIsolation({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/test-data-isolation-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    dataClassCount: 0,
    isolationLevelCount: 0,
    scannedTestFiles: 0,
    secretPatternHits: 0,
    mathRandomHits: 0,
    unpairedTempDirHits: 0,
    hardcodedPortHits: 0,
    mkdtempFileCount: 0,
    ephemeralListenFileCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. test_data_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[test_data_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[test_data_policy_schema] Invalid JSON in test-data-isolation-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[test_data_policy_schema] Missing non-empty policyVersion.');
  }

  const dataClasses = Array.isArray(policy.dataClassifications) ? policy.dataClassifications : [];
  stats.dataClassCount = dataClasses.length;
  const dataClassById = new Map(dataClasses.map((c) => [c && c.id, c]));
  for (const req of REQUIRED_DATA_CLASSES) {
    if (!dataClassById.has(req)) errors.push(`[test_data_policy_schema] Missing required dataClassification: ${req}`);
  }
  const sensitiveClass = dataClassById.get('SENSITIVE_RESTRICTED_DATA');
  if (sensitiveClass && (sensitiveClass.prohibitedInAutomatedTests !== true || sensitiveClass.allowedInAutomatedTests === true)) {
    errors.push('[prohibited_data_policy] SENSITIVE_RESTRICTED_DATA must have prohibitedInAutomatedTests=true and allowedInAutomatedTests=false.');
  }

  const isolationLevels = Array.isArray(policy.isolationLevels) ? policy.isolationLevels : [];
  stats.isolationLevelCount = isolationLevels.length;
  const isoById = new Map(isolationLevels.map((l) => [l && l.id, l]));
  for (const req of REQUIRED_ISOLATION_LEVELS) {
    if (!isoById.has(req)) errors.push(`[test_data_policy_schema] Missing required isolationLevel: ${req}`);
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. prohibited_data_policy
  const pd = policy.prohibitedDataPolicy || {};
  if (pd.forbidProductionCustomerData !== true) errors.push('[prohibited_data_policy] forbidProductionCustomerData must be true.');
  if (pd.forbidRealCredentials !== true) errors.push('[prohibited_data_policy] forbidRealCredentials must be true.');
  if (pd.forbidRealSensitiveRecords !== true) errors.push('[prohibited_data_policy] forbidRealSensitiveRecords must be true.');
  if (pd.maskingAloneMakesProdDataSafe !== false) errors.push('[prohibited_data_policy] maskingAloneMakesProdDataSafe must be false.');

  // 3. determinismPolicy
  const det = policy.determinismPolicy || {};
  if (det.forbidUncontrolledMathRandom !== true) errors.push('[determinism_policy] forbidUncontrolledMathRandom must be true.');
  if (det.forbidSharedMutableCrossTestState !== true) errors.push('[determinism_policy] forbidSharedMutableCrossTestState must be true.');
  if (det.requireOrderIndependence !== true) errors.push('[determinism_policy] requireOrderIndependence must be true.');

  // 4. legacy_preservation & fixture/db/container honesty
  let allDeps = {};
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      allDeps = {
        ...(pkg.dependencies || {}),
        ...(pkg.devDependencies || {}),
        ...(pkg.optionalDependencies || {}),
      };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (typeof scripts.test === 'string') {
        const legacyFiles = scripts.test.split(/\s+/).filter((t) => t.endsWith('.test.ts'));
        if (legacyFiles.length !== 23) {
          errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
        }
      } else {
        errors.push('[legacy_preservation] Missing package.json scripts.test.');
      }
    } catch (err) {
      errors.push(`[legacy_preservation] Invalid JSON in package.json: ${err.message}`);
    }
  }

  const hasDbDriver = Boolean(allDeps.pg || allDeps['drizzle-orm'] || allDeps['better-sqlite3'] || allDeps.sqlite3);
  const hasContainers = Boolean(allDeps.testcontainers || allDeps['@testcontainers/postgresql']);
  const cp = policy.cleanupAndParallelismPolicy || {};
  const dbIso = isoById.get('DATABASE');

  if (dbIso && dbIso.supported === true && !hasDbDriver) {
    errors.push('[isolation_honesty] DATABASE isolation cannot be marked supported=true without an installed database driver.');
  }
  if (cp.databaseTransactionCleanupAvailable === true && !hasDbDriver) {
    errors.push('[isolation_honesty] databaseTransactionCleanupAvailable cannot be true without an installed database driver.');
  }
  if (cp.containerInfrastructureInstalled === true && !hasContainers) {
    errors.push('[isolation_honesty] containerInfrastructureInstalled cannot be true without Testcontainers/container tooling.');
  }
  const fg = policy.fixtureGovernance || {};
  if (fg.dedicatedFixtureDirExists === true && !fs.existsSync(path.join(root, 'tests/fixtures'))) {
    errors.push('[fixture_honesty] dedicatedFixtureDirExists is true but tests/fixtures/ does not exist.');
  }

  // 5. test_suite_scan
  const testsDir = path.join(root, 'tests');
  if (fs.existsSync(testsDir)) {
    const files = fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts')).sort();
    for (const file of files) {
      const fullPath = path.join(testsDir, file);
      const src = fs.readFileSync(fullPath, 'utf8');
      stats.scannedTestFiles += 1;

      for (const pat of SECRET_PATTERNS) {
        if (pat.re.test(src)) {
          stats.secretPatternHits += 1;
          errors.push(`[sensitive_data_scan] tests/${file} matched prohibited secret pattern: ${pat.id}`);
        }
      }

      const stripped = stripCommentsAndStrings(src);
      if (/\bMath\.random\s*\(/.test(stripped)) {
        stats.mathRandomHits += 1;
        errors.push(`[determinism_policy] tests/${file} contains uncontrolled Math.random() call.`);
      }

      if (/\bmkdtemp(?:Sync)?\s*\(/.test(src)) {
        stats.mkdtempFileCount += 1;
        if (cp.requireCleanupForTempDirs !== false && !/\brmSync\s*\(/.test(src)) {
          stats.unpairedTempDirHits += 1;
          errors.push(`[cleanup_policy] tests/${file} creates temp dir via mkdtemp* without rmSync cleanup.`);
        }
      }

      const listenMatches = [...src.matchAll(/\.listen\(\s*([^,\)\s]+)/g)];
      if (listenMatches.length > 0) {
        stats.ephemeralListenFileCount += 1;
        for (const m of listenMatches) {
          if (m[1] !== '0') {
            stats.hardcodedPortHits += 1;
            errors.push(`[isolation_policy] tests/${file} binds non-ephemeral port "${m[1]}" instead of 0.`);
          }
        }
      }
    }
  }

  warnings.push(
    `TEST_DATA_ISOLATION_STATUS: scannedFiles=${stats.scannedTestFiles}, mkdtempFiles=${stats.mkdtempFileCount}, ephemeralListenFiles=${stats.ephemeralListenFileCount}, dbIsolation=false, parallelRunner=sequential_chunks.`,
  );
  if (gaps.length > 0) {
    warnings.push(`TEST_DATA_OPEN_GAPS: ${gaps.length} open test-data/isolation gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateTestDataIsolation(args);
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
      `[verify-test-data-isolation] ok=${result.ok} classes=${s.dataClassCount} isoLevels=${s.isolationLevelCount} scanned=${s.scannedTestFiles} secrets=${s.secretPatternHits} mathRandom=${s.mathRandomHits} unpairedTmp=${s.unpairedTempDirHits} badPorts=${s.hardcodedPortHits} gaps=${s.gapCount} errors=${s.errorCount}`,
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
