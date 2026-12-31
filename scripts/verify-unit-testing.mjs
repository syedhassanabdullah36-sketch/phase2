/**
 * DISTROVA F1.18 — Zero-Dependency Unit Testing Infrastructure Validator.
 *
 * Validates docs/unit-testing-policy.json, tests/ discovery and naming rules,
 * node:test + node:assert structure, isolation and determinism checks (.only,
 * .skip, .todo, Math.random() calls, external network URLs), scripts.test
 * (23 files, OBS-P3713-02), scripts['test:all'] discovery runner, and honest
 * coverage/mutation-testing metadata.
 *
 * Usage:
 *   node scripts/verify-unit-testing.mjs
 *   node scripts/verify-unit-testing.mjs --json
 *   node scripts/verify-unit-testing.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_SCOPES = [
  'PURE_FUNCTIONS',
  'VALIDATORS_AND_EVALUATORS',
  'DOMAIN_RULES',
  'CALCULATIONS',
  'STATE_TRANSITIONS',
  'ERROR_AND_EDGE_CASES',
];

const REQUIRED_SCENARIOS = ['POSITIVE', 'NEGATIVE', 'BOUNDARY', 'NULL_UNDEFINED', 'MALFORMED_INPUT'];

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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/unit-testing-policy.json'), json };
}

/**
 * Single-pass lexer that strips JS/TS comments and optionally blanks string
 * literal contents while preserving line numbers and avoiding backtracking.
 */
function stripCode(src, { blankStrings = false } = {}) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    // String / template literals
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += blankStrings ? quote : ch;
      i += 1;
      while (i < n) {
        const c = src[i];
        if (c === '\\') {
          if (!blankStrings) out += src.slice(i, i + 2);
          else if (src[i + 1] === '\n') out += '\n';
          i += 2;
          continue;
        }
        if (c === quote) {
          out += quote;
          i += 1;
          break;
        }
        if (c === '\n') out += '\n';
        else if (!blankStrings) out += c;
        i += 1;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function validateUnitTesting({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/unit-testing-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    scopeCount: 0,
    scenarioCount: 0,
    testFileCount: 0,
    nodeTestImportCount: 0,
    assertStrictImportCount: 0,
    onlyCount: 0,
    skipCount: 0,
    todoCount: 0,
    mathRandomCallCount: 0,
    externalNetworkCallCount: 0,
    legacyScriptsTestCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. unit_test_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[unit_test_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[unit_test_policy_schema] Invalid JSON in unit-testing-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[unit_test_policy_schema] Missing non-empty policyVersion.');
  }

  const scopes = Array.isArray(policy.unitTestingScope) ? policy.unitTestingScope : [];
  stats.scopeCount = scopes.length;
  const scopeIds = new Set(scopes.map((s) => s && s.id));
  for (const req of REQUIRED_SCOPES) {
    if (!scopeIds.has(req)) {
      errors.push(`[unit_test_policy_schema] Missing required unit-testing scope: ${req}`);
    }
  }

  const scenarios = Array.isArray(policy.requiredScenarioMatrix) ? policy.requiredScenarioMatrix : [];
  stats.scenarioCount = scenarios.length;
  const scenarioIds = new Set(scenarios.map((s) => s && s.id));
  for (const req of REQUIRED_SCENARIOS) {
    if (!scenarioIds.has(req)) {
      errors.push(`[unit_test_policy_schema] Missing required scenario dimension: ${req}`);
    }
  }

  const isolation = policy.isolationAndDeterminismRules;
  if (!isolation || typeof isolation !== 'object') {
    errors.push('[unit_test_policy_schema] Missing isolationAndDeterminismRules object.');
  }

  // 5. coverage_and_mutation_honesty
  const covMut = policy.coverageAndMutationPolicy;
  if (!covMut || typeof covMut !== 'object') {
    errors.push('[coverage_and_mutation_honesty] Missing coverageAndMutationPolicy object.');
  } else {
    if (covMut.mutationResistanceClaimed === true && covMut.mutationTestingToolInstalled !== true) {
      errors.push('[coverage_and_mutation_honesty] mutationResistanceClaimed cannot be true without an installed mutation-testing tool.');
    }
    if (covMut.repoWideCoverageBaselineMeasured === true) {
      const reportPath = covMut.baselineReportFile ? path.join(root, covMut.baselineReportFile) : null;
      if (!reportPath || !fs.existsSync(reportPath)) {
        errors.push('[coverage_and_mutation_honesty] repoWideCoverageBaselineMeasured is true but no baselineReportFile exists.');
      }
    }
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. test_discovery_and_naming
  const pkgPath = path.join(root, 'package.json');
  const requiredLegacyCount = policy.discoveryAndRatchets?.legacyScriptsTestFileCount ?? 23;
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (typeof scripts.test === 'string') {
        const legacyFiles = scripts.test.split(/\s+/).filter((tok) => tok.endsWith('.test.ts'));
        stats.legacyScriptsTestCount = legacyFiles.length;
        if (legacyFiles.length !== requiredLegacyCount) {
          errors.push(
            `[test_discovery_and_naming] package.json scripts.test file count drifted (${legacyFiles.length} !== ${requiredLegacyCount}, OBS-P3713-02).`,
          );
        }
      } else {
        errors.push('[test_discovery_and_naming] package.json is missing scripts.test.');
      }
      if (typeof scripts['test:all'] !== 'string' || !scripts['test:all'].includes('scripts/run-all-tests.mjs')) {
        errors.push('[test_discovery_and_naming] package.json scripts["test:all"] must invoke scripts/run-all-tests.mjs.');
      }
    } catch (err) {
      errors.push(`[test_discovery_and_naming] Invalid JSON in package.json: ${err.message}`);
    }
  } else {
    errors.push('[test_discovery_and_naming] Missing package.json.');
  }

  const runnerPath = path.join(root, 'scripts/run-all-tests.mjs');
  if (!fs.existsSync(runnerPath)) {
    errors.push('[test_discovery_and_naming] Missing dynamic discovery runner scripts/run-all-tests.mjs.');
  } else {
    const runnerSrc = fs.readFileSync(runnerPath, 'utf8');
    if (!runnerSrc.includes('compareCodeUnit') || !runnerSrc.includes('.sort(')) {
      errors.push('[test_discovery_and_naming] scripts/run-all-tests.mjs must sort discovered tests deterministically.');
    }
  }

  const filenameRe = new RegExp(policy.testStructureAndConventions?.filenamePattern ?? '^[a-zA-Z0-9][a-zA-Z0-9._-]*\\.test\\.ts$');
  const allowedHosts = new Set(
    Array.isArray(isolation?.allowedLocalHosts)
      ? isolation.allowedLocalHosts
      : ['127.0.0.1', 'localhost', 'example.com', 'example.invalid'],
  );

  const testsDir = path.join(root, policy.testStructureAndConventions?.testDirectory ?? 'tests');
  if (!fs.existsSync(testsDir) || !fs.statSync(testsDir).isDirectory()) {
    errors.push('[test_discovery_and_naming] Missing tests/ directory.');
  } else {
    const entries = fs.readdirSync(testsDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const testFiles = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (policy.testStructureAndConventions?.disallowNonTestFilesInTestsDir !== false) {
          errors.push(`[test_discovery_and_naming] Unexpected subdirectory in tests/: ${entry.name}`);
        }
        continue;
      }
      if (!entry.isFile()) continue;
      if (!filenameRe.test(entry.name)) {
        errors.push(`[test_discovery_and_naming] File in tests/ violates naming pattern: ${entry.name}`);
        continue;
      }
      testFiles.push(entry.name);
    }

    stats.testFileCount = testFiles.length;
    const minFiles = policy.discoveryAndRatchets?.minimumTestFileCount ?? 1;
    if (testFiles.length < minFiles) {
      errors.push(`[test_discovery_and_naming] Test file count (${testFiles.length}) dropped below ratchet minimum (${minFiles}).`);
    }

    // 3. test_structure_and_assertions & 4. test_isolation_and_determinism
    const urlRe = /\bhttps?:\/\/([A-Za-z0-9.-]+)/gi;
    for (const fileName of testFiles) {
      const rel = `tests/${fileName}`;
      const raw = fs.readFileSync(path.join(testsDir, fileName), 'utf8');
      if (!raw.trim()) {
        errors.push(`[test_structure_and_assertions] Empty test file: ${rel}`);
        continue;
      }

      if (/from\s+['"]node:test['"]/.test(raw)) {
        stats.nodeTestImportCount += 1;
      } else {
        errors.push(`[test_structure_and_assertions] ${rel} must import from "node:test".`);
      }

      if (/from\s+['"]node:assert\/strict['"]/.test(raw)) {
        stats.assertStrictImportCount += 1;
      } else if (!/from\s+['"]node:assert['"]/.test(raw)) {
        errors.push(`[test_structure_and_assertions] ${rel} must import from "node:assert/strict" or "node:assert".`);
      }

      const codeNoComments = stripCode(raw, { blankStrings: false });
      const codeNoStrings = stripCode(raw, { blankStrings: true });

      if (!/\bassert\b/.test(codeNoStrings)) {
        errors.push(`[test_structure_and_assertions] ${rel} contains no assert reference.`);
      }

      if (isolation?.forbidTestOnly !== false && /\b(?:test|it|describe)\.only\s*\(/.test(codeNoStrings)) {
        stats.onlyCount += 1;
        errors.push(`[test_isolation_and_determinism] ${rel} contains forbidden .only(...) focus call.`);
      }
      if (isolation?.forbidTestSkip !== false && /\b(?:test|it|describe)\.skip\s*\(/.test(codeNoStrings)) {
        stats.skipCount += 1;
        errors.push(`[test_isolation_and_determinism] ${rel} contains forbidden .skip(...) call.`);
      }
      if (isolation?.forbidTestTodo !== false && /\b(?:test|it)\.todo\s*\(/.test(codeNoStrings)) {
        stats.todoCount += 1;
        errors.push(`[test_isolation_and_determinism] ${rel} contains forbidden .todo(...) call.`);
      }
      if (isolation?.forbidMathRandomCalls !== false && /\bMath\.random\s*\(/.test(codeNoStrings)) {
        stats.mathRandomCallCount += 1;
        errors.push(`[test_isolation_and_determinism] ${rel} contains non-deterministic Math.random() call.`);
      }
      if (isolation?.forbidExternalNetworkCalls !== false) {
        urlRe.lastIndex = 0;
        let match;
        while ((match = urlRe.exec(codeNoComments)) !== null) {
          const host = match[1].toLowerCase();
          if (!allowedHosts.has(host) && !host.endsWith('.example.com')) {
            stats.externalNetworkCallCount += 1;
            errors.push(`[test_isolation_and_determinism] ${rel} references disallowed external network host: ${host}`);
          }
        }
      }
    }
  }

  warnings.push('UNIT_TEST_COVERAGE_STATUS: Node 22 --experimental-test-coverage verified on single-file probe only; no repo-wide threshold enforced (UT-GAP-02).');
  if (gaps.length > 0) {
    warnings.push(`UNIT_TEST_OPEN_GAPS: ${gaps.length} open unit-testing gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateUnitTesting(args);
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
      `[verify-unit-testing] ok=${result.ok} scopes=${s.scopeCount} scenarios=${s.scenarioCount} testFiles=${s.testFileCount} nodeTest=${s.nodeTestImportCount} assertStrict=${s.assertStrictImportCount} only=${s.onlyCount} skip=${s.skipCount} todo=${s.todoCount} mathRandom=${s.mathRandomCallCount} extNet=${s.externalNetworkCallCount} legacyTests=${s.legacyScriptsTestCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
