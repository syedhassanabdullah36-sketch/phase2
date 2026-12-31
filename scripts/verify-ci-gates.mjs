/**
 * DISTROVA F1.29 — Zero-Dependency CI Quality Gates & Automated Verification Validator.
 *
 * Exports pure testable governance helpers:
 *   - evaluateGateOutcome({ required, exitCode, blockedReason, applicable })
 *   - validateCiGates({ root, policyPath })
 *
 * Never claims remote GitHub Actions, branch protection, mandatory PR checks,
 * or required reviewers are active in NO_GIT_REPO mode (OD-IR-10).
 *
 * Usage:
 *   node scripts/verify-ci-gates.mjs
 *   node scripts/verify-ci-gates.mjs --json
 *   node scripts/verify-ci-gates.mjs --root <path> [--policy <path>] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_OUTCOMES = ['PASS', 'FAIL', 'BLOCKED', 'NOT_APPLICABLE'];
const REQUIRED_CLASSIFICATIONS = [
  'REPO_ARCHITECTURE_INTEGRITY',
  'TYPESCRIPT_CODE_QUALITY',
  'TESTING_PYRAMID',
  'REGRESSION_TEST_DATA',
  'SECRET_SENSITIVE_DATA',
  'DEPENDENCY_LICENSE',
  'SBOM_PROVENANCE_ARTIFACTS',
  'ERROR_HANDLING_OBSERVABILITY',
];
const BYPASS_PATTERNS = [
  { id: 'OR_TRUE', re: /\|\|\s*true\b/i, label: '|| true bypass' },
  { id: 'CONTINUE_ON_ERROR', re: /continue-on-error\s*:\s*true/i, label: 'continue-on-error: true' },
  { id: 'TLS_DISABLED', re: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0/i, label: 'NODE_TLS_REJECT_UNAUTHORIZED=0' },
  { id: 'SKIP_FLAG', re: /(?:^|\s)--skip(?:[=\s]|$)/i, label: '--skip flag' },
  { id: 'FORCED_AUDIT_FIX', re: /npm\s+audit\s+fix\s+--force/i, label: 'npm audit fix --force' },
];
const EXPECTED_LEGACY_TEST_FILES = 23;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function countLegacyTestFiles(testScript) {
  if (typeof testScript !== 'string' || !testScript.trim()) return 0;
  const tokens = testScript.trim().split(/\s+/);
  return tokens.filter((t) => /^tests\/.+\.test\.ts$/.test(t)).length;
}

/**
 * Evaluates a single CI quality gate execution into one of the four canonical outcomes:
 * PASS | FAIL | BLOCKED | NOT_APPLICABLE
 *
 * @param {{ required?: boolean, exitCode?: number | null, blockedReason?: string | null, applicable?: boolean }} [input]
 */
export function evaluateGateOutcome({
  required = true,
  exitCode = null,
  blockedReason = null,
  applicable = true,
} = {}) {
  if (!applicable) {
    if (required) {
      return {
        outcome: 'FAIL',
        reason: 'Required gate cannot be marked NOT_APPLICABLE.',
      };
    }
    return {
      outcome: 'NOT_APPLICABLE',
      reason: 'Optional gate is not applicable to the current change or environment.',
    };
  }
  if (blockedReason && String(blockedReason).trim().length > 0) {
    return {
      outcome: 'BLOCKED',
      reason: String(blockedReason).trim(),
    };
  }
  if (exitCode === 0) {
    return {
      outcome: 'PASS',
      reason: 'Gate exited with code 0.',
    };
  }
  if (typeof exitCode === 'number' && exitCode !== 0) {
    return {
      outcome: 'FAIL',
      reason: `Gate exited with non-zero code ${exitCode}.`,
    };
  }
  return {
    outcome: 'BLOCKED',
    reason: 'Gate did not produce a numeric exit code.',
  };
}

/**
 * Validates the repository against the F1.29 CI quality gates policy.
 *
 * @param {{ root?: string, policyPath?: string | null }} [options]
 */
export function validateCiGates({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/ci-quality-gates-policy.json');
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(resolvedPolicyPath)) {
    return {
      ok: false,
      root,
      policyVersion: null,
      stats: {
        classificationCount: 0,
        canonicalGateCount: 0,
        verifyScriptCount: 0,
        baselineCountVerified: 0,
        workflowHashVerified: false,
        unresolvedGapCount: 0,
      },
      errors: [`CI quality gates policy file not found: ${resolvedPolicyPath}`],
      warnings,
    };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      root,
      policyVersion: null,
      stats: {
        classificationCount: 0,
        canonicalGateCount: 0,
        verifyScriptCount: 0,
        baselineCountVerified: 0,
        workflowHashVerified: false,
        unresolvedGapCount: 0,
      },
      errors: [`Invalid JSON in CI quality gates policy: ${err instanceof Error ? err.message : String(err)}`],
      warnings,
    };
  }

  // 1. Validate gateOutcomes
  const outcomes = Array.isArray(policy.gateOutcomes) ? policy.gateOutcomes : [];
  for (const outcome of REQUIRED_OUTCOMES) {
    if (!outcomes.includes(outcome)) {
      errors.push(`Missing required gate outcome "${outcome}" in gateOutcomes.`);
    }
  }
  if (outcomes.length !== REQUIRED_OUTCOMES.length) {
    errors.push(`Expected exactly ${REQUIRED_OUTCOMES.length} gateOutcomes, found ${outcomes.length}.`);
  }

  // 2. Validate executionPolicy
  const exec = policy.executionPolicy || {};
  if (exec.deterministicOrderRequired !== true) {
    errors.push('executionPolicy.deterministicOrderRequired must be true.');
  }
  if (exec.failFast !== true) {
    errors.push('executionPolicy.failFast must be true.');
  }
  if (exec.allowSkippingRequiredGates !== false) {
    errors.push('executionPolicy.allowSkippingRequiredGates must be false.');
  }
  if (exec.allowContinueOnError !== false) {
    errors.push('executionPolicy.allowContinueOnError must be false.');
  }
  if (exec.allowOrTrueBypass !== false) {
    errors.push('executionPolicy.allowOrTrueBypass must be false.');
  }
  if (exec.preserveCommandEvidence !== true) {
    errors.push('executionPolicy.preserveCommandEvidence must be true.');
  }

  // 3. Validate gateClassifications
  const classifications = Array.isArray(policy.gateClassifications) ? policy.gateClassifications : [];
  const classificationIds = new Set();
  for (const cls of classifications) {
    if (!cls || typeof cls.id !== 'string' || !cls.id.trim()) {
      errors.push('Each entry in gateClassifications must have a non-empty string id.');
      continue;
    }
    if (classificationIds.has(cls.id)) {
      errors.push(`Duplicate gate classification id "${cls.id}".`);
    }
    classificationIds.add(cls.id);
  }
  for (const reqId of REQUIRED_CLASSIFICATIONS) {
    if (!classificationIds.has(reqId)) {
      errors.push(`Missing required gate classification "${reqId}".`);
    }
  }

  // 4. Validate package.json scripts
  const pkgPath = path.join(root, 'package.json');
  let scripts = {};
  if (!fs.existsSync(pkgPath)) {
    errors.push(`package.json not found under ${root}.`);
  } else {
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (err) {
      errors.push(`Invalid JSON in package.json: ${err instanceof Error ? err.message : String(err)}`);
      pkg = null;
    }
    scripts = pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};

    // Check bypass patterns across all package.json scripts
    for (const [name, cmd] of Object.entries(scripts)) {
      if (typeof cmd !== 'string') continue;
      for (const pat of BYPASS_PATTERNS) {
        if (pat.re.test(cmd)) {
          errors.push(`package.json script "${name}" contains disallowed ${pat.label}.`);
        }
      }
    }

    // Preserve OBS-P3713-02 legacy test file count
    const legacyCount = countLegacyTestFiles(scripts.test);
    if (legacyCount !== EXPECTED_LEGACY_TEST_FILES) {
      errors.push(
        `package.json scripts.test must preserve exactly ${EXPECTED_LEGACY_TEST_FILES} legacy test files (OBS-P3713-02); found ${legacyCount}.`,
      );
    }
  }

  // 5. Validate canonicalVerificationGates
  const gates = Array.isArray(policy.canonicalVerificationGates) ? policy.canonicalVerificationGates : [];
  if (gates.length === 0) {
    errors.push('canonicalVerificationGates must contain at least one gate.');
  }
  const seenGateIds = new Set();
  const seenCommands = new Set();
  let prevOrder = 0;
  for (const gate of gates) {
    const label = gate && gate.id ? gate.id : '(unnamed)';
    if (!gate || typeof gate.id !== 'string' || !gate.id.trim()) {
      errors.push('Every gate in canonicalVerificationGates must have a non-empty id.');
      continue;
    }
    if (seenGateIds.has(gate.id)) {
      errors.push(`Duplicate gate id "${gate.id}" in canonicalVerificationGates.`);
    }
    seenGateIds.add(gate.id);

    if (typeof gate.order !== 'number' || !Number.isInteger(gate.order) || gate.order <= prevOrder) {
      errors.push(`Gate "${label}" order (${gate.order}) must be strictly increasing (previous: ${prevOrder}).`);
    } else {
      prevOrder = gate.order;
    }

    if (typeof gate.command !== 'string' || !gate.command.trim()) {
      errors.push(`Gate "${label}" must specify a non-empty command.`);
    } else {
      if (seenCommands.has(gate.command)) {
        errors.push(`Duplicate command "${gate.command}" in canonicalVerificationGates.`);
      }
      seenCommands.add(gate.command);
      if (Object.keys(scripts).length > 0 && !(gate.command in scripts)) {
        errors.push(`Gate "${label}" references missing package.json script "${gate.command}".`);
      }
    }

    if (!classificationIds.has(gate.classification)) {
      errors.push(`Gate "${label}" references unknown classification "${gate.classification}".`);
    }
    if (gate.required !== true) {
      errors.push(`Canonical gate "${label}" (${gate.command}) must have required: true.`);
    }
    if (gate.enabled !== true) {
      errors.push(`Canonical gate "${label}" (${gate.command}) is disabled (enabled must be true).`);
    }
  }

  // Ensure every verify:* script in package.json is registered as a canonical gate
  const verifyScripts = Object.keys(scripts).filter((k) => k.startsWith('verify:')).sort();
  for (const vs of verifyScripts) {
    if (!seenCommands.has(vs)) {
      errors.push(`package.json verify script "${vs}" is not registered in canonicalVerificationGates.`);
    }
  }

  // 6. Validate staged CI workflow integrity (anti-weakening)
  const wfPolicy = policy.stagedWorkflowInventory || {};
  const wfRel = typeof wfPolicy.workflowPath === 'string'
    ? wfPolicy.workflowPath
    : '.github/workflows/governance-check.yml';
  const wfFull = path.join(root, wfRel);
  let workflowHashVerified = false;
  if (fs.existsSync(wfFull)) {
    const wfText = fs.readFileSync(wfFull, 'utf8');
    const actualHash = sha256File(wfFull);
    if (typeof wfPolicy.expectedSha256 === 'string' && wfPolicy.expectedSha256.length === 64) {
      if (actualHash !== wfPolicy.expectedSha256) {
        errors.push(
          `Staged workflow "${wfRel}" SHA-256 mismatch (expected ${wfPolicy.expectedSha256}, got ${actualHash}).`,
        );
      } else {
        workflowHashVerified = true;
      }
    } else {
      errors.push('stagedWorkflowInventory.expectedSha256 must be a valid 64-char SHA-256 hex digest.');
    }

    if (!/permissions:\s*\r?\n\s*contents:\s*read\b/.test(wfText)) {
      errors.push(`Staged workflow "${wfRel}" must declare least-privilege "permissions: contents: read".`);
    }
    if (/permissions:\s*write-all\b/i.test(wfText)) {
      errors.push(`Staged workflow "${wfRel}" must not declare "permissions: write-all".`);
    }
    if (wfPolicy.requiresTimeoutMinutes !== false && !/\btimeout-minutes:\s*\d+/.test(wfText)) {
      errors.push(`Staged workflow "${wfRel}" must declare timeout-minutes.`);
    }
    for (const pat of BYPASS_PATTERNS) {
      if (pat.re.test(wfText)) {
        errors.push(`Staged workflow "${wfRel}" contains disallowed ${pat.label}.`);
      }
    }
  } else {
    errors.push(`Staged CI workflow not found: ${wfRel}.`);
  }

  // 7. Validate F1.22 regression SHA-256 baselines intact
  const dataPolicy = policy.ciSafeDataHandling || {};
  if (dataPolicy.allowProductionSecretsInCiLogs !== false) {
    errors.push('ciSafeDataHandling.allowProductionSecretsInCiLogs must be false.');
  }
  if (dataPolicy.allowProductionCustomerDataInTests !== false) {
    errors.push('ciSafeDataHandling.allowProductionCustomerDataInTests must be false.');
  }
  if (dataPolicy.allowUnredactedEnvDumps !== false) {
    errors.push('ciSafeDataHandling.allowUnredactedEnvDumps must be false.');
  }
  if (dataPolicy.postBuildArtifactIntegrityRequired !== true) {
    errors.push('ciSafeDataHandling.postBuildArtifactIntegrityRequired must be true.');
  }

  const requiredBaselines = typeof dataPolicy.regressionBaselineCountPinned === 'number'
    ? dataPolicy.regressionBaselineCountPinned
    : 4;
  let baselineCountVerified = 0;
  const regPolicyPath = path.join(root, 'docs/regression-negative-testing-policy.json');
  if (fs.existsSync(regPolicyPath)) {
    let regPolicy;
    try {
      regPolicy = JSON.parse(fs.readFileSync(regPolicyPath, 'utf8'));
    } catch (err) {
      errors.push(`Invalid JSON in docs/regression-negative-testing-policy.json: ${err instanceof Error ? err.message : String(err)}`);
      regPolicy = null;
    }
    const baselines = regPolicy && regPolicy.baselineUpdateGovernance && Array.isArray(regPolicy.baselineUpdateGovernance.governedBaselines)
      ? regPolicy.baselineUpdateGovernance.governedBaselines
      : [];
    if (baselines.length < requiredBaselines) {
      errors.push(
        `Expected at least ${requiredBaselines} governed F1.22 baselines, found ${baselines.length}.`,
      );
    }
    for (const bl of baselines) {
      const blPath = path.join(root, bl.path || '');
      if (!bl.path || !fs.existsSync(blPath)) {
        errors.push(`Governed baseline "${bl.id}" file missing: ${bl.path}.`);
        continue;
      }
      const actualHash = sha256File(blPath);
      if (actualHash !== bl.sha256) {
        errors.push(`Governed baseline "${bl.id}" (${bl.path}) SHA-256 mismatch (expected ${bl.sha256}, got ${actualHash}).`);
      } else {
        baselineCountVerified += 1;
      }
    }
  } else {
    errors.push('docs/regression-negative-testing-policy.json not found for baseline verification.');
  }

  // 8. Validate honest local vs remote enforcement flags
  const reality = policy.hostingAndEnforcementReality || {};
  if (reality.localVerificationAvailable !== true) {
    errors.push('hostingAndEnforcementReality.localVerificationAvailable must be true.');
  }
  if (reality.remoteCiActive !== false) {
    errors.push('hostingAndEnforcementReality.remoteCiActive must be false in NO_GIT_REPO mode (OD-IR-10).');
  }
  if (reality.githubActionsVerified !== false) {
    errors.push('hostingAndEnforcementReality.githubActionsVerified must be false in NO_GIT_REPO mode.');
  }
  if (reality.branchProtectionActive !== false) {
    errors.push('hostingAndEnforcementReality.branchProtectionActive must be false in NO_GIT_REPO mode.');
  }
  if (reality.mandatoryPrChecksActive !== false) {
    errors.push('hostingAndEnforcementReality.mandatoryPrChecksActive must be false in NO_GIT_REPO mode.');
  }
  if (reality.requiredReviewersEnforced !== false) {
    errors.push('hostingAndEnforcementReality.requiredReviewersEnforced must be false in NO_GIT_REPO mode.');
  }
  if (reality.egrsPeqStatus !== 'unresolved_not_invented') {
    errors.push('hostingAndEnforcementReality.egrsPeqStatus must remain "unresolved_not_invented".');
  }

  // 9. Validate unresolvedGaps
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  const gapIds = new Set();
  for (const gap of gaps) {
    if (!gap || typeof gap.id !== 'string' || !gap.id.trim()) {
      errors.push('Every entry in unresolvedGaps must have a non-empty id.');
      continue;
    }
    if (gapIds.has(gap.id)) {
      errors.push(`Duplicate gap id "${gap.id}" in unresolvedGaps.`);
    }
    gapIds.add(gap.id);
  }
  if (gaps.length === 0) {
    errors.push('unresolvedGaps must document known local/remote CI limitations.');
  }

  return {
    ok: errors.length === 0,
    root,
    policyVersion: policy.policyVersion ?? null,
    stats: {
      classificationCount: classificationIds.size,
      canonicalGateCount: gates.length,
      verifyScriptCount: verifyScripts.length,
      baselineCountVerified,
      workflowHashVerified,
      unresolvedGapCount: gaps.length,
    },
    errors,
    warnings,
  };
}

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
  return { root, policyPath, json };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateCiGates(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const warn of result.warnings) {
      console.log(`[WARN] ${warn}`);
    }
    const s = result.stats;
    console.log(
      `[verify-ci-gates] ok=${result.ok} classifications=${s.classificationCount} gates=${s.canonicalGateCount} verifyScripts=${s.verifyScriptCount} baselines=${s.baselineCountVerified} workflowHashOk=${s.workflowHashVerified} remoteCiActive=false gaps=${s.unresolvedGapCount} errors=${result.errors.length}`,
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
