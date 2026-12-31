/**
 * DISTROVA F1.30 — Canonical F1 Integration, Hardening & Acceptance Runner.
 *
 * Zero-dependency orchestrator uniting all F1.01–F1.29 policies, registries,
 * validators (29 verify:* scripts: 25 cascaded inside verify-architecture.mjs +
 * 3 standalone + 1 umbrella), 4 SHA-256 regression baselines, cross-policy
 * honesty/unavailable-infrastructure checks, and gap-register reconciliation.
 *
 * Exports pure testable helpers:
 *   - auditCrossPolicyConsistency({ root })
 *   - collectCanonicalGaps({ root })
 *   - runF1Acceptance({ root, manifestPath, executeValidators })
 *
 * Usage:
 *   node scripts/run-f1-acceptance.mjs
 *   node scripts/run-f1-acceptance.mjs --json
 *   node scripts/run-f1-acceptance.mjs --skip-exec [--json]
 *   node scripts/run-f1-acceptance.mjs --root <path> [--skip-exec] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateGateOutcome } from './verify-ci-gates.mjs';

const STANDALONE_VALIDATORS = new Set([
  'verify-workspace.mjs',
  'verify-governance.mjs',
  'verify-standards.mjs',
]);
const UMBRELLA_VALIDATOR = 'verify-architecture.mjs';
const EXPECTED_LEGACY_TEST_FILES = 23;
const EXPECTED_PROD_DEPS = 9;
const EXPECTED_DEV_DEPS = 9;
const EXPECTED_VERIFY_SCRIPT_COUNT = 29;
const COMPETING_LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];

const F1_PHASE_BY_DOC = {
  'architecture-boundary-policy.json': 'F1.03',
  'module-ownership-registry.json': 'F1.04',
  'engineering-standards-policy.json': 'F1.05',
  'module-interaction-contracts.json': 'F1.06',
  'internal-api-standards.json': 'F1.07',
  'api-contract-governance.json': 'F1.08',
  'api-versioning-compatibility.json': 'F1.09',
  'sync-communication-standards.json': 'F1.10',
  'async-events-standards.json': 'F1.11',
  'transaction-consistency-standards.json': 'F1.12',
  'dependency-governance-policy.json': 'F1.13',
  'type-safety-policy.json': 'F1.14',
  'code-standards-static-analysis-policy.json': 'F1.15',
  'environment-config-policy.json': 'F1.16',
  'toolchain-command-registry.json': 'F1.17',
  'unit-testing-policy.json': 'F1.18',
  'integration-testing-policy.json': 'F1.19',
  'api-contract-testing-policy.json': 'F1.20',
  'api-contract-snapshot.json': 'F1.20',
  'e2e-testing-policy.json': 'F1.21',
  'regression-negative-testing-policy.json': 'F1.22',
  'test-data-isolation-policy.json': 'F1.23',
  'secret-protection-policy.json': 'F1.24',
  'dependency-security-license-policy.json': 'F1.25',
  'supply-chain-integrity-policy.json': 'F1.26',
  'sbom.cdx.json': 'F1.26',
  'build-provenance.json': 'F1.26',
  'artifact-manifest.json': 'F1.26',
  'error-handling-failure-policy.json': 'F1.27',
  'observability-telemetry-policy.json': 'F1.28',
  'ci-quality-gates-policy.json': 'F1.29',
};

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function countLegacyTestFiles(testScript) {
  if (typeof testScript !== 'string' || !testScript.trim()) return 0;
  return testScript
    .trim()
    .split(/\s+/)
    .filter((token) => /^tests\/.+\.test\.ts$/.test(token)).length;
}

/**
 * Collects all unresolved gaps across docs/*.json and assigns globally unique
 * namespaced keys (<phase>:<id>) so cross-policy prefix collisions (e.g., F1.08
 * vs F1.29 CG-GAP-*) are surfaced honestly without mutating accepted artifacts.
 *
 * @param {{ root?: string }} [options]
 */
export function collectCanonicalGaps({ root = process.cwd() } = {}) {
  const docsDir = path.join(root, 'docs');
  const gaps = [];
  const rawIdMap = new Map();

  if (!fs.existsSync(docsDir)) {
    return { gaps, rawCollisions: [], totalGaps: 0 };
  }

  const jsonFiles = fs.readdirSync(docsDir).filter((f) => f.endsWith('.json')).sort();
  for (const file of jsonFiles) {
    if (!(file in F1_PHASE_BY_DOC)) continue;
    const full = path.join(docsDir, file);
    let data;
    try {
      data = readJson(full);
    } catch {
      continue;
    }
    const list = Array.isArray(data.unresolvedGaps)
      ? data.unresolvedGaps
      : Array.isArray(data.openGaps)
        ? data.openGaps
        : Array.isArray(data.gaps)
          ? data.gaps
          : Array.isArray(data.knownGaps)
            ? data.knownGaps
            : [];
    const phase = F1_PHASE_BY_DOC[file] ?? 'UNKNOWN';
    for (const g of list) {
      const id = typeof g.id === 'string' && g.id.trim() ? g.id.trim() : '(no-id)';
      const canonicalKey = `${phase}:${id}`;
      gaps.push({
        canonicalKey,
        phase,
        sourceFile: `docs/${file}`,
        id,
        severity: String(g.severity || 'unspecified').toLowerCase(),
        status: String(g.status || 'open').toLowerCase(),
        title: String(g.title || g.description || ''),
      });
      rawIdMap.set(id, [...(rawIdMap.get(id) || []), `${phase} (docs/${file})`]);
    }
  }

  const rawCollisions = [...rawIdMap.entries()]
    .filter(([, sources]) => sources.length > 1)
    .map(([rawId, sources]) => ({ rawId, sources }))
    .sort((a, b) => a.rawId.localeCompare(b.rawId));

  return { gaps, rawCollisions, totalGaps: gaps.length };
}

/**
 * Performs cross-policy consistency, anti-weakening, lockfile, connectivity, and
 * honest unavailable-infrastructure checks across F1.01–F1.29.
 *
 * @param {{ root?: string }} [options]
 */
export function auditCrossPolicyConsistency({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const recordCheck = (id, description, ok, detail) => {
    checks.push({
      id,
      description,
      outcome: ok ? 'PASS' : 'FAIL',
      detail,
    });
    if (!ok) {
      errors.push(`${id}: ${detail}`);
    }
  };

  // 1. package.json invariants
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    recordCheck('F1-PKG', 'package.json exists', false, 'package.json is missing.');
    return { ok: false, checks, errors, warnings, stats: {} };
  }
  const pkg = readJson(pkgPath);
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const verifyScripts = Object.keys(scripts).filter((k) => k.startsWith('verify:')).sort();
  const prodDeps = Object.keys(pkg.dependencies || {}).length;
  const devDeps = Object.keys(pkg.devDependencies || {}).length;
  const legacyCount = countLegacyTestFiles(scripts.test);

  recordCheck(
    'F1-VERIFY-COUNT',
    'All 29 F1 verify:* scripts present',
    verifyScripts.length === EXPECTED_VERIFY_SCRIPT_COUNT,
    `Expected ${EXPECTED_VERIFY_SCRIPT_COUNT} verify:* scripts, found ${verifyScripts.length}.`,
  );
  recordCheck(
    'F1-DEPS-FROZEN',
    'Zero new production or dev dependencies added',
    prodDeps === EXPECTED_PROD_DEPS && devDeps === EXPECTED_DEV_DEPS,
    `Expected dependencies=${EXPECTED_PROD_DEPS} devDependencies=${EXPECTED_DEV_DEPS}; found ${prodDeps}/${devDeps}.`,
  );
  recordCheck(
    'F1-LEGACY-TEST-PIN',
    'scripts.test preserves exact 23 legacy test files (OBS-P3713-02)',
    legacyCount === EXPECTED_LEGACY_TEST_FILES,
    `Expected ${EXPECTED_LEGACY_TEST_FILES} legacy test files, found ${legacyCount}.`,
  );

  // 2. Lockfile hygiene (OD-IR-08)
  const hasBunLock = fs.existsSync(path.join(root, 'bun.lock'));
  const presentCompeting = COMPETING_LOCKFILES.filter((f) => fs.existsSync(path.join(root, f)));
  recordCheck(
    'F1-LOCKFILE',
    'Authoritative bun.lock preserved with zero competing lockfiles',
    hasBunLock && presentCompeting.length === 0,
    hasBunLock
      ? presentCompeting.length > 0
        ? `Competing lockfiles found: ${presentCompeting.join(', ')}.`
        : 'bun.lock present and 0 competing lockfiles.'
      : 'Authoritative bun.lock is missing.',
  );

  // 3. Validator connectivity (3 standalone + 1 umbrella + 25 cascaded = 29)
  const archPath = path.join(root, 'scripts', UMBRELLA_VALIDATOR);
  let cascadedFiles = [];
  if (fs.existsSync(archPath)) {
    const archSrc = fs.readFileSync(archPath, 'utf8');
    cascadedFiles = [...archSrc.matchAll(/import\s+\{[^}]+\}\s+from\s+['"]\.\/([^'"]+)['"];/g)].map((m) => m[1]);
  }
  const cascadedSet = new Set(cascadedFiles);
  const disconnected = [];
  for (const vs of verifyScripts) {
    const cmd = scripts[vs] || '';
    const match = cmd.match(/node\s+scripts\/([^\s]+)/);
    const scriptFile = match ? match[1] : null;
    if (!scriptFile || !fs.existsSync(path.join(root, 'scripts', scriptFile))) {
      disconnected.push(`${vs} (missing script file ${scriptFile})`);
      continue;
    }
    if (
      scriptFile !== UMBRELLA_VALIDATOR &&
      !STANDALONE_VALIDATORS.has(scriptFile) &&
      !cascadedSet.has(scriptFile)
    ) {
      disconnected.push(`${vs} (${scriptFile} not cascaded by ${UMBRELLA_VALIDATOR})`);
    }
  }
  recordCheck(
    'F1-CONNECTIVITY',
    'Every verify:* validator is connected (standalone, umbrella, or cascaded)',
    disconnected.length === 0 && cascadedFiles.length === 25,
    disconnected.length === 0
      ? `25 cascaded + 3 standalone + 1 umbrella = ${verifyScripts.length} connected.`
      : `Disconnected validators: ${disconnected.join('; ')}.`,
  );

  // 4. All 4 SHA-256 regression baselines intact (F1.22)
  const regPolicyPath = path.join(root, 'docs/regression-negative-testing-policy.json');
  let baselineMatches = 0;
  let baselineTotal = 0;
  if (!fs.existsSync(regPolicyPath)) {
    recordCheck('F1-BASELINES', 'All 4 F1.22 SHA-256 regression baselines intact', false, 'Missing regression policy.');
  } else {
    const regPolicy = readJson(regPolicyPath);
    const baselines = regPolicy.baselineUpdateGovernance?.governedBaselines || [];
    baselineTotal = baselines.length;
    const mismatches = [];
    for (const bl of baselines) {
      const full = path.join(root, bl.path || '');
      if (!bl.path || !fs.existsSync(full)) {
        mismatches.push(`${bl.id}: missing ${bl.path}`);
        continue;
      }
      const actual = sha256File(full);
      if (actual !== bl.sha256) {
        mismatches.push(`${bl.id}: SHA-256 mismatch on ${bl.path}`);
      } else {
        baselineMatches += 1;
      }
    }
    recordCheck(
      'F1-BASELINES',
      'All 4 F1.22 SHA-256 regression baselines intact',
      baselineTotal === 4 && mismatches.length === 0,
      mismatches.length === 0
        ? `${baselineMatches}/${baselineTotal} SHA-256 baselines verified.`
        : mismatches.join('; '),
    );
  }

  // 5. Staged CI workflow hash pinned and untouched (F1.29)
  const ciPolicyPath = path.join(root, 'docs/ci-quality-gates-policy.json');
  if (!fs.existsSync(ciPolicyPath)) {
    recordCheck('F1-WORKFLOW-PIN', 'Staged CI workflow hash verified', false, 'Missing ci-quality-gates-policy.json.');
  } else {
    const ciPolicy = readJson(ciPolicyPath);
    const wfRel = ciPolicy.stagedWorkflowInventory?.workflowPath || '.github/workflows/governance-check.yml';
    const expectedHash = ciPolicy.stagedWorkflowInventory?.expectedSha256;
    const wfFull = path.join(root, wfRel);
    const ok = fs.existsSync(wfFull) && typeof expectedHash === 'string' && sha256File(wfFull) === expectedHash;
    recordCheck(
      'F1-WORKFLOW-PIN',
      'Staged CI workflow hash matches F1.29 pin',
      ok,
      ok ? `${wfRel} SHA-256 verified untouched.` : `${wfRel} missing or SHA-256 mismatch.`,
    );
  }

  // 6. All 29 predecessor reports present
  const missingReports = [];
  for (let i = 1; i <= 29; i += 1) {
    const prefix = `F1.${String(i).padStart(2, '0')}-`;
    const found = fs.readdirSync(root).some((name) => name.startsWith(prefix) && name.endsWith('-REPORT.md'));
    if (!found) missingReports.push(prefix);
  }
  recordCheck(
    'F1-REPORTS',
    'All 29 predecessor reports (F1.01–F1.29) exist',
    missingReports.length === 0,
    missingReports.length === 0
      ? '29/29 F1 reports present.'
      : `Missing reports for: ${missingReports.join(', ')}.`,
  );

  // 7. Cross-policy honesty consistency (unavailable infrastructure never claimed active)
  const honestyIssues = [];
  const checkFlag = (relPath, getter, expected, label) => {
    const full = path.join(root, relPath);
    if (!fs.existsSync(full)) {
      honestyIssues.push(`${relPath} missing`);
      return;
    }
    const val = getter(readJson(full));
    if (val !== expected) {
      honestyIssues.push(`${label} expected ${JSON.stringify(expected)}, got ${JSON.stringify(val)}`);
    }
  };

  checkFlag('docs/e2e-testing-policy.json', (d) => d.toolingReality?.browserE2ECount, 0, 'F1.21 browserE2ECount');
  checkFlag('docs/e2e-testing-policy.json', (d) => d.toolingReality?.mobileE2ECount, 0, 'F1.21 mobileE2ECount');
  checkFlag('docs/regression-negative-testing-policy.json', (d) => d.honestyReality?.mutationTestingInstalled, false, 'F1.22 mutationTestingInstalled');
  checkFlag('docs/dependency-security-license-policy.json', (d) => d.vulnerabilityAssessmentReality?.authoritativeAdvisoryScanExecuted, false, 'F1.25 authoritativeAdvisoryScanExecuted');
  checkFlag('docs/dependency-security-license-policy.json', (d) => d.vulnerabilityAssessmentReality?.currentAdvisoryStatus, 'UNKNOWN_OFFLINE_NOT_QUERIED', 'F1.25 currentAdvisoryStatus');
  checkFlag('docs/supply-chain-integrity-policy.json', (d) => d.capabilityReality?.cryptographicSigningImplemented, false, 'F1.26 cryptographicSigningImplemented');
  checkFlag('docs/supply-chain-integrity-policy.json', (d) => d.capabilityReality?.reproducibleBuildVerified, false, 'F1.26 reproducibleBuildVerified');
  checkFlag('docs/build-provenance.json', (d) => d.sourceIdentity?.hasGitRepository, false, 'F1.26 hasGitRepository');
  checkFlag('docs/build-provenance.json', (d) => d.sourceIdentity?.commitSha, null, 'F1.26 commitSha');
  checkFlag('docs/observability-telemetry-policy.json', (d) => d.implementationReality?.openTelemetryActive, false, 'F1.28 openTelemetryActive');
  checkFlag('docs/observability-telemetry-policy.json', (d) => d.implementationReality?.prometheusExporterActive, false, 'F1.28 prometheusExporterActive');
  checkFlag('docs/observability-telemetry-policy.json', (d) => d.implementationReality?.grafanaDashboardsConfigured, false, 'F1.28 grafanaDashboardsConfigured');
  checkFlag('docs/observability-telemetry-policy.json', (d) => d.implementationReality?.externalMonitoringActive, false, 'F1.28 externalMonitoringActive');
  checkFlag('docs/observability-telemetry-policy.json', (d) => d.implementationReality?.egrsPeqStatus, 'unresolved_not_invented', 'F1.28 egrsPeqStatus');
  checkFlag('docs/ci-quality-gates-policy.json', (d) => d.hostingAndEnforcementReality?.remoteCiActive, false, 'F1.29 remoteCiActive');
  checkFlag('docs/ci-quality-gates-policy.json', (d) => d.hostingAndEnforcementReality?.branchProtectionActive, false, 'F1.29 branchProtectionActive');
  checkFlag('docs/ci-quality-gates-policy.json', (d) => d.hostingAndEnforcementReality?.mandatoryPrChecksActive, false, 'F1.29 mandatoryPrChecksActive');
  checkFlag('docs/ci-quality-gates-policy.json', (d) => d.hostingAndEnforcementReality?.requiredReviewersEnforced, false, 'F1.29 requiredReviewersEnforced');
  checkFlag('docs/ci-quality-gates-policy.json', (d) => d.hostingAndEnforcementReality?.egrsPeqStatus, 'unresolved_not_invented', 'F1.29 egrsPeqStatus');

  recordCheck(
    'F1-HONESTY',
    'Cross-policy unavailable-infrastructure & EGRS/PEQ honesty flags consistent',
    honestyIssues.length === 0,
    honestyIssues.length === 0
      ? 'All 19 cross-policy honesty assertions passed.'
      : honestyIssues.join('; '),
  );

  // 8. Gap reconciliation (surface raw ID collisions transparently as warnings, never hide them)
  const { gaps, rawCollisions, totalGaps } = collectCanonicalGaps({ root });
  if (rawCollisions.length > 0) {
    warnings.push(
      `RAW_GAP_ID_COLLISION: ${rawCollisions.length} raw gap IDs overlap across predecessor files (namespaced via <phase>:<id> in F1.30 manifest): ${rawCollisions.map((c) => c.rawId).join(', ')}.`,
    );
  }

  return {
    ok: errors.length === 0,
    checks,
    errors,
    warnings,
    stats: {
      verifyScriptCount: verifyScripts.length,
      cascadedValidatorCount: cascadedFiles.length,
      standaloneValidatorCount: STANDALONE_VALIDATORS.size,
      baselineCountVerified: baselineMatches,
      baselineTotal,
      prodDependencies: prodDeps,
      devDependencies: devDeps,
      legacyTestFiles: legacyCount,
      totalGaps,
      uniqueCanonicalGapKeys: new Set(gaps.map((g) => g.canonicalKey)).size,
      rawGapIdCollisionCount: rawCollisions.length,
    },
    rawCollisions,
    gaps,
  };
}

/**
 * Executes the full canonical F1 acceptance suite (consistency checks + all 29
 * verify:* validators in canonical F1.29 order when executeValidators=true).
 *
 * @param {{ root?: string, executeValidators?: boolean }} [options]
 */
export function runF1Acceptance({ root = process.cwd(), executeValidators = true } = {}) {
  const consistency = auditCrossPolicyConsistency({ root });
  const gateResults = [];

  if (executeValidators) {
    const ciPolicyPath = path.join(root, 'docs/ci-quality-gates-policy.json');
    const ciPolicy = fs.existsSync(ciPolicyPath) ? readJson(ciPolicyPath) : { canonicalVerificationGates: [] };
    const verifyGates = (ciPolicy.canonicalVerificationGates || []).filter(
      (g) => typeof g.command === 'string' && g.command.startsWith('verify:'),
    );

    for (const gate of verifyGates) {
      const startMs = Date.now();
      let exitCode = 0;
      let summary = '';
      try {
        const out = execFileSync('npm', ['run', gate.command, '--silent'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        summary = (out.trim().split('\n').pop() || '').slice(0, 180);
      } catch (err) {
        const e = err && typeof err === 'object' ? err : {};
        exitCode = typeof e.status === 'number' ? e.status : 1;
        summary = String(e.stderr || e.stdout || err).trim().slice(0, 220);
      }
      const evaluation = evaluateGateOutcome({ required: true, exitCode, applicable: true });
      gateResults.push({
        id: gate.id,
        order: gate.order,
        command: gate.command,
        classification: gate.classification,
        exitCode,
        outcome: evaluation.outcome,
        durationMs: Date.now() - startMs,
        summary,
      });
    }
  }

  const unavailableInfra = [
    { capability: 'REMOTE_GIT_REPO', outcome: 'BLOCKED', reason: 'NO_GIT_REPO mode (OD-IR-10); no authoritative .git remote.' },
    { capability: 'REMOTE_CI_GITHUB_ACTIONS', outcome: 'BLOCKED', reason: 'Staged workflow inactive without connected GitHub repository.' },
    { capability: 'BRANCH_PROTECTION_AND_PR_CHECKS', outcome: 'BLOCKED', reason: 'Requires hosting-level GitHub repository administration.' },
    { capability: 'LIVE_POSTGRESQL_AND_RLS', outcome: 'BLOCKED', reason: 'No live PostgreSQL instance or container DB available locally.' },
    { capability: 'BROWSER_AND_MOBILE_E2E', outcome: 'NOT_APPLICABLE', reason: 'Playwright/Cypress/Appium/Maestro not installed in this runtime.' },
    { capability: 'LIVE_CVE_ADVISORY_SCANNING', outcome: 'BLOCKED', reason: 'Offline workspace; advisory status UNKNOWN_OFFLINE_NOT_QUERIED.' },
    { capability: 'CRYPTOGRAPHIC_SIGNING_AND_ATTESTATION', outcome: 'BLOCKED', reason: 'No cosign/Sigstore/GPG keyring configured.' },
    { capability: 'EXTERNAL_OBSERVABILITY_STACK', outcome: 'BLOCKED', reason: 'No OpenTelemetry, Prometheus, Grafana, or centralized log sink.' },
    { capability: 'MUTATION_TESTING', outcome: 'NOT_APPLICABLE', reason: 'No mutation-testing tool (e.g. Stryker) installed.' },
    { capability: 'EGRS_PEQ_SPECIFICATIONS', outcome: 'BLOCKED', reason: 'Unresolved external specifications; nothing invented.' },
  ];

  const failedGates = gateResults.filter((g) => g.outcome === 'FAIL').length;
  const passedGates = gateResults.filter((g) => g.outcome === 'PASS').length;
  const status = !consistency.ok || failedGates > 0 ? 'FAIL' : 'ACCEPTED / PASS';

  return {
    ok: status === 'ACCEPTED / PASS',
    status,
    task: 'F1.30 — F1 Integration, Hardening & Acceptance',
    executeValidators,
    stats: {
      ...consistency.stats,
      executedGateCount: gateResults.length,
      passedGateCount: passedGates,
      failedGateCount: failedGates,
      consistencyCheckCount: consistency.checks.length,
      consistencyFailures: consistency.errors.length,
      unavailableCapabilityCount: unavailableInfra.length,
    },
    consistencyChecks: consistency.checks,
    gateResults,
    unavailableInfra,
    rawGapCollisions: consistency.rawCollisions,
    errors: consistency.errors,
    warnings: consistency.warnings,
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  let json = false;
  let executeValidators = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--skip-exec') {
      executeValidators = false;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, json, executeValidators };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = runF1Acceptance(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.consistencyChecks) {
      console.log(`[${c.outcome}] ${c.id}: ${c.detail}`);
    }
    for (const g of result.gateResults) {
      console.log(`[${g.outcome}] ${g.id} ${g.command} (${g.durationMs}ms)`);
    }
    for (const w of result.warnings) {
      console.log(`[WARN] ${w}`);
    }
    for (const e of result.errors) {
      console.log(`[FAIL] ${e}`);
    }
    const s = result.stats;
    console.log(
      `[f1:verify] status="${result.status}" ok=${result.ok} checks=${s.consistencyCheckCount} gates=${s.passedGateCount}/${s.executedGateCount} verifyScripts=${s.verifyScriptCount} baselines=${s.baselineCountVerified}/${s.baselineTotal} totalGaps=${s.totalGaps} rawCollisions=${s.rawGapIdCollisionCount} warnings=${result.warnings.length} errors=${result.errors.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
