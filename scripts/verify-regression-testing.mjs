/**
 * DISTROVA F1.22 — Zero-Dependency Regression & Negative Testing Validator.
 *
 * Enforces SHA-256 baseline integrity & anti-weakening governance, full
 * regression/negative classification coverage, traceability to existing
 * contracts/workflows/test files, negative-test quality hygiene, and honest
 * reporting (no mutation-resistance or defect-detection-rate claims).
 *
 * Usage:
 *   node scripts/verify-regression-testing.mjs
 *   node scripts/verify-regression-testing.mjs --json
 *   node scripts/verify-regression-testing.mjs --root <path> [--policy <path>] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_REGRESSION_CLASSES = [
  'UNIT_REGRESSION',
  'INTEGRATION_REGRESSION',
  'API_CONTRACT_REGRESSION',
  'E2E_WORKFLOW_REGRESSION',
  'ARCHITECTURE_GOVERNANCE_REGRESSION',
];

const REQUIRED_NEGATIVE_CLASSES = [
  'INVALID_MALFORMED_INPUT',
  'BOUNDARY_MISSING_VALUE',
  'UNAUTHORIZED_FORBIDDEN_OPERATION',
  'DUPLICATE_REPEATED_OPERATION',
  'INVALID_STATE_TRANSITION',
  'FAILURE_TIMEOUT_PARTIAL_FAILURE',
];

const REQUIRED_QUALITY_RULES = [
  'ASSERT_EXACT_ERROR_CODE_OR_STATUS',
  'NO_EMPTY_ASSERTIONS_OR_SWALLOWED_ERRORS',
  'NO_WEAK_PASS_FOR_WRONG_REASON',
  'FROZEN_BASELINE_NO_SILENT_UPDATE',
  'DETERMINISTIC_CLEANUP_AND_NO_PROD_CALLS',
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/regression-negative-testing-policy.json'), json };
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

export function validateRegressionTesting({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/regression-negative-testing-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    regressionClassCount: 0,
    negativeClassCount: 0,
    qualityRuleCount: 0,
    entryCount: 0,
    coveredRegressionClassCount: 0,
    coveredNegativeClassCount: 0,
    governedBaselineCount: 0,
    verifiedProtectionCount: 0,
    untestedRiskCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. regression_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[regression_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[regression_policy_schema] Invalid JSON in regression-negative-testing-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[regression_policy_schema] Missing non-empty policyVersion.');
  }

  const regClasses = Array.isArray(policy.regressionClassifications) ? policy.regressionClassifications : [];
  stats.regressionClassCount = regClasses.length;
  const regClassIds = new Set(regClasses.map((c) => c && c.id));
  for (const req of REQUIRED_REGRESSION_CLASSES) {
    if (!regClassIds.has(req)) errors.push(`[regression_policy_schema] Missing required regression classification: ${req}`);
  }

  const negClasses = Array.isArray(policy.negativeTestClassifications) ? policy.negativeTestClassifications : [];
  stats.negativeClassCount = negClasses.length;
  const negClassIds = new Set(negClasses.map((c) => c && c.id));
  for (const req of REQUIRED_NEGATIVE_CLASSES) {
    if (!negClassIds.has(req)) errors.push(`[regression_policy_schema] Missing required negative classification: ${req}`);
  }

  const qualityRules = Array.isArray(policy.negativeTestQualityRules) ? policy.negativeTestQualityRules : [];
  stats.qualityRuleCount = qualityRules.length;
  const qualityRuleIds = new Set(qualityRules.map((r) => r && r.id));
  for (const req of REQUIRED_QUALITY_RULES) {
    if (!qualityRuleIds.has(req)) errors.push(`[regression_policy_schema] Missing required negativeTestQualityRule: ${req}`);
  }

  stats.verifiedProtectionCount = Array.isArray(policy.verifiedProtections) ? policy.verifiedProtections.length : 0;
  stats.untestedRiskCount = Array.isArray(policy.documentedUntestedRisks) ? policy.documentedUntestedRisks.length : 0;
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. legacy_preservation & honestyReality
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

  const hasStryker = Boolean(allDeps['@stryker-mutator/core'] || allDeps.stryker);
  const honesty = policy.honestyReality || {};
  if (honesty.mutationTestingInstalled === true && !hasStryker) {
    errors.push('[honesty_reality] mutationTestingInstalled is true but no mutation-testing package is installed.');
  }
  if (honesty.defectDetectionRateClaimed === true && !hasStryker) {
    errors.push('[honesty_reality] defectDetectionRateClaimed cannot be true without executed mutation-testing evidence.');
  }
  if (honesty.testQuantityTreatedAsQuality === true) {
    errors.push('[honesty_reality] testQuantityTreatedAsQuality must be false.');
  }

  // 3. baseline_governance
  const bg = policy.baselineUpdateGovernance || {};
  if (bg.allowSilentRegeneration !== false) {
    errors.push('[baseline_governance] allowSilentRegeneration must be false.');
  }
  if (bg.allowAutoWeakening !== false) {
    errors.push('[baseline_governance] allowAutoWeakening must be false.');
  }
  if (bg.requiresExplicitApproval !== true) {
    errors.push('[baseline_governance] requiresExplicitApproval must be true.');
  }
  if (bg.requiresAuditReason !== true) {
    errors.push('[baseline_governance] requiresAuditReason must be true.');
  }

  const governedBaselines = Array.isArray(bg.governedBaselines) ? bg.governedBaselines : [];
  if (governedBaselines.length === 0) {
    errors.push('[baseline_governance] governedBaselines must contain at least one pinned baseline.');
  }
  const seenBaselineIds = new Set();
  for (const bl of governedBaselines) {
    if (!bl || typeof bl.id !== 'string' || typeof bl.path !== 'string' || typeof bl.sha256 !== 'string') {
      errors.push('[baseline_governance] Governed baseline entry missing id, path, or sha256.');
      continue;
    }
    if (seenBaselineIds.has(bl.id)) {
      errors.push(`[baseline_governance] Duplicate governed baseline id: ${bl.id}`);
      continue;
    }
    seenBaselineIds.add(bl.id);
    stats.governedBaselineCount += 1;

    const fullPath = path.join(root, bl.path);
    if (!fs.existsSync(fullPath)) {
      errors.push(`[baseline_governance] Missing pinned baseline file ${bl.id}: ${bl.path}`);
      continue;
    }
    const actualHash = sha256File(fullPath);
    if (actualHash !== bl.sha256) {
      errors.push(
        `[baseline_governance] Baseline hash mismatch for ${bl.id} (${bl.path}): expected ${bl.sha256}, got ${actualHash}. Silent baseline modification is blocked.`,
      );
    }

    // Anti-weakening ratchet assertions for known JSON baseline ceilings
    if (typeof bl.maxDoubleAssertions === 'number') {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const liveMax = parsed?.baselinePatternCeilings?.maxDoubleAssertions;
      if (typeof liveMax !== 'number' || liveMax > bl.maxDoubleAssertions) {
        errors.push(`[baseline_governance] ${bl.id} maxDoubleAssertions weakened (${String(liveMax)} > ${bl.maxDoubleAssertions}).`);
      }
    }
    if (typeof bl.maxLintSuppressions === 'number') {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const liveMax = parsed?.baselineRatchet?.maxLintSuppressions;
      if (typeof liveMax !== 'number' || liveMax > bl.maxLintSuppressions) {
        errors.push(`[baseline_governance] ${bl.id} maxLintSuppressions weakened (${String(liveMax)} > ${bl.maxLintSuppressions}).`);
      }
    }
    if (typeof bl.maxEmptyCatchBlocks === 'number') {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      const liveMax = parsed?.baselineRatchet?.maxEmptyCatchBlocks;
      if (typeof liveMax !== 'number' || liveMax > bl.maxEmptyCatchBlocks) {
        errors.push(`[baseline_governance] ${bl.id} maxEmptyCatchBlocks weakened (${String(liveMax)} > ${bl.maxEmptyCatchBlocks}).`);
      }
    }
  }

  // 4. Authoritative registries for optional cross-checks
  const f108Path = path.join(root, 'docs/api-contract-governance.json');
  const validContracts = fs.existsSync(f108Path)
    ? new Set((JSON.parse(fs.readFileSync(f108Path, 'utf8')).contractRegistry || []).map((c) => c.id))
    : null;
  const f121Path = path.join(root, 'docs/e2e-testing-policy.json');
  const validWorkflows = fs.existsSync(f121Path)
    ? new Set((JSON.parse(fs.readFileSync(f121Path, 'utf8')).workflowRegistry || []).map((w) => w.id))
    : null;

  // 5. regression_traceability & negative_test_quality
  const entries = Array.isArray(policy.regressionRegistry) ? policy.regressionRegistry : [];
  if (entries.length === 0) {
    errors.push('[regression_traceability] regressionRegistry must contain at least one entry.');
  }
  const seenIds = new Set();
  const coveredReg = new Set();
  const coveredNeg = new Set();
  const checkedQualityFiles = new Set();

  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) {
      errors.push('[regression_traceability] Registry entry missing non-empty id.');
      continue;
    }
    if (seenIds.has(entry.id)) {
      errors.push(`[regression_traceability] Duplicate regressionRegistry id: ${entry.id}`);
      continue;
    }
    seenIds.add(entry.id);
    stats.entryCount += 1;

    if (!regClassIds.has(entry.regressionClass)) {
      errors.push(`[regression_traceability] ${entry.id} has invalid regressionClass: ${String(entry.regressionClass)}`);
    } else {
      coveredReg.add(entry.regressionClass);
    }

    const negList = Array.isArray(entry.negativeClasses) ? entry.negativeClasses : [];
    if (negList.length === 0) {
      errors.push(`[regression_traceability] ${entry.id} must declare at least one negativeClass.`);
    }
    for (const nc of negList) {
      if (!negClassIds.has(nc)) {
        errors.push(`[regression_traceability] ${entry.id} declares unknown negativeClass: ${String(nc)}`);
      } else {
        coveredNeg.add(nc);
      }
    }

    const refs = Array.isArray(entry.acceptanceRefs) ? entry.acceptanceRefs : [];
    if (refs.length === 0) {
      errors.push(`[regression_traceability] ${entry.id} must declare at least one acceptanceRef.`);
    }

    if (validContracts) {
      for (const cid of entry.contractIds || []) {
        if (!validContracts.has(cid)) {
          errors.push(`[regression_traceability] ${entry.id} references unknown contractId: ${String(cid)}`);
        }
      }
    }
    if (validWorkflows) {
      for (const wid of entry.workflowIds || []) {
        if (!validWorkflows.has(wid)) {
          errors.push(`[regression_traceability] ${entry.id} references unknown workflowId: ${String(wid)}`);
        }
      }
    }

    const tFiles = Array.isArray(entry.testFiles) ? entry.testFiles : [];
    if (tFiles.length === 0) {
      errors.push(`[regression_traceability] ${entry.id} must reference at least one test file.`);
    }
    for (const tf of tFiles) {
      const fullPath = path.join(root, tf);
      if (!fs.existsSync(fullPath)) {
        errors.push(`[regression_traceability] Missing test file referenced by ${entry.id}: ${tf}`);
        continue;
      }
      if (!checkedQualityFiles.has(tf)) {
        checkedQualityFiles.add(tf);
        const src = fs.readFileSync(fullPath, 'utf8');
        if (/\b(?:test|describe|it)\.(?:only|skip|todo)\s*\(/.test(src)) {
          errors.push(`[negative_test_quality] Disallowed .only/.skip/.todo marker in ${tf}.`);
        }
        if (!src.includes('node:assert/strict')) {
          errors.push(`[negative_test_quality] Regression test file must use node:assert/strict: ${tf}.`);
        }
      }
    }
  }

  stats.coveredRegressionClassCount = coveredReg.size;
  stats.coveredNegativeClassCount = coveredNeg.size;
  for (const req of REQUIRED_REGRESSION_CLASSES) {
    if (!coveredReg.has(req)) {
      errors.push(`[regression_traceability] Regression classification has no registered coverage: ${req}`);
    }
  }
  for (const req of REQUIRED_NEGATIVE_CLASSES) {
    if (!coveredNeg.has(req)) {
      errors.push(`[regression_traceability] Negative classification has no registered coverage: ${req}`);
    }
  }

  warnings.push(
    `REGRESSION_BASELINE_STATUS: baselines=${stats.governedBaselineCount}, entries=${stats.entryCount}, verifiedProtections=${stats.verifiedProtectionCount}, untestedRisks=${stats.untestedRiskCount}, mutationTesting=false.`,
  );
  if (gaps.length > 0) {
    warnings.push(`REGRESSION_OPEN_GAPS: ${gaps.length} open regression/negative-testing gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateRegressionTesting(args);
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
      `[verify-regression-testing] ok=${result.ok} entries=${s.entryCount} regClasses=${s.coveredRegressionClassCount}/${s.regressionClassCount} negClasses=${s.coveredNegativeClassCount}/${s.negativeClassCount} baselines=${s.governedBaselineCount} qualityRules=${s.qualityRuleCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
