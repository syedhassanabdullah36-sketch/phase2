/**
 * DISTROVA F1.14 — Zero-Dependency TypeScript & Type Safety Governance Validator.
 *
 * Validates docs/type-safety-policy.json, tsconfig.json strict compiler options,
 * production unsafe TypeScript pattern ceilings (src/, server/, server.ts), and
 * controlled exception governance. Distinguishes static type checks from runtime
 * validation (typeScriptIsNotRuntimeSecurity === true).
 *
 * Usage:
 *   node scripts/verify-type-safety.mjs
 *   node scripts/verify-type-safety.mjs --json
 *   node scripts/verify-type-safety.mjs --root <path> [--policy <path>] [--tsconfig <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);
const REQUIRED_RULE_IDS = ['TS-01', 'TS-02', 'TS-03', 'TS-04', 'TS-05', 'TS-06', 'TS-07', 'TS-08', 'TS-09'];
const REQUIRED_EXCEPTION_FIELDS = [
  'id',
  'ruleId',
  'filePath',
  'justification',
  'scope',
  'reviewStatus',
  'expiryOrReviewDate',
  'ownerHandle',
];

const FORBIDDEN_OWNER_HANDLES = [
  /^@?todo\b/i,
  /^@?tbd\b/i,
  /^@?changeme\b/i,
  /^@?placeholder\b/i,
  /^@?your[-_]/i,
  /^@?example\b/i,
  /^@?(ai|ai-bot|bot|copilot|gemini|claude|chatgpt|assistant)\b/i,
  /@example\.(com|org|net)$/i,
];

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
  let tsconfigPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --policy');
      policyPath = path.resolve(next);
      i += 1;
    } else if (arg === '--tsconfig') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --tsconfig');
      tsconfigPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    policyPath: policyPath ?? path.join(root, 'docs/type-safety-policy.json'),
    tsconfigPath: tsconfigPath ?? path.join(root, 'tsconfig.json'),
    json,
  };
}

function emptyFailure(root, checkName, detail) {
  return {
    ok: false,
    root,
    policyVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      ruleCount: 0,
      scannedProdTsFiles: 0,
      explicitAnyCount: 0,
      asAnyCount: 0,
      doubleAssertionCount: 0,
      tsIgnoreCount: 0,
      tsExpectErrorCount: 0,
      tsNoCheckCount: 0,
      functionTypeCount: 0,
      exceptionCount: 0,
      gapCount: 0,
    },
  };
}

function stripJsonCommentsAndTrailingCommas(raw) {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1')
    .replace(/,(\s*[}\]])/g, '$1');
}

function stripTsComments(raw) {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function collectTsFiles(root, scopes) {
  const out = [];
  function walk(absPath) {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      if (/\.(ts|tsx)$/.test(absPath)) {
        out.push(path.relative(root, absPath).replace(/\\/g, '/'));
      }
      return;
    }
    if (!stat.isDirectory()) return;
    for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(absPath, entry.name));
      } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
        out.push(path.relative(root, path.join(absPath, entry.name)).replace(/\\/g, '/'));
      }
    }
  }
  for (const sc of scopes) walk(path.join(root, sc));
  return [...new Set(out)].sort();
}

function scanUnsafePatterns(root, relFiles) {
  const counts = {
    explicitAny: 0,
    asAny: 0,
    doubleAssertions: 0,
    tsIgnore: 0,
    tsExpectError: 0,
    tsNoCheck: 0,
    functionType: 0,
  };
  const samples = {
    explicitAny: [],
    asAny: [],
    tsIgnore: [],
    tsExpectError: [],
    tsNoCheck: [],
    functionType: [],
  };

  for (const rel of relFiles) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const rawLines = raw.split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i += 1) {
      const l = rawLines[i];
      if (/@ts-ignore\b/.test(l)) {
        counts.tsIgnore += 1;
        if (samples.tsIgnore.length < 3) samples.tsIgnore.push(`${rel}:${i + 1}`);
      }
      if (/@ts-expect-error\b/.test(l)) {
        counts.tsExpectError += 1;
        if (samples.tsExpectError.length < 3) samples.tsExpectError.push(`${rel}:${i + 1}`);
      }
      if (/@ts-nocheck\b/.test(l)) {
        counts.tsNoCheck += 1;
        if (samples.tsNoCheck.length < 3) samples.tsNoCheck.push(`${rel}:${i + 1}`);
      }
    }
    const cleanLines = stripTsComments(raw).split(/\r?\n/);
    for (let i = 0; i < cleanLines.length; i += 1) {
      const l = cleanLines[i];
      if (/:\s*any\b|<\s*any\s*>|\bany\[\]|Array<\s*any\s*>|Promise<\s*any\s*>|Record<[^>]*,\s*any\s*>/.test(l)) {
        counts.explicitAny += 1;
        if (samples.explicitAny.length < 3) samples.explicitAny.push(`${rel}:${i + 1}`);
      }
      if (/\bas\s+any\b/.test(l)) {
        counts.asAny += 1;
        if (samples.asAny.length < 3) samples.asAny.push(`${rel}:${i + 1}`);
      }
      if (/\bas\s+unknown\s+as\b/.test(l)) {
        counts.doubleAssertions += 1;
      }
      if (/:\s*Function\b/.test(l)) {
        counts.functionType += 1;
        if (samples.functionType.length < 3) samples.functionType.push(`${rel}:${i + 1}`);
      }
    }
  }
  return { counts, samples };
}

export function validateTypeSafety({ root, policyPath, tsconfigPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(policyPath)) {
    return emptyFailure(root, 'type_safety_policy_exists', `Type-safety policy not found: ${policyPath}`);
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'type_safety_policy_json',
      `Invalid JSON in ${policyPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const compilerPolicy = policy.compilerPolicy && typeof policy.compilerPolicy === 'object' ? policy.compilerPolicy : null;
  const rules = Array.isArray(policy.typeSafetyRules) ? policy.typeSafetyRules : [];
  const boundary = policy.staticVsRuntimeBoundary && typeof policy.staticVsRuntimeBoundary === 'object' ? policy.staticVsRuntimeBoundary : null;
  const ceilings = policy.baselinePatternCeilings && typeof policy.baselinePatternCeilings === 'object' ? policy.baselinePatternCeilings : null;
  const exGov = policy.exceptionGovernance && typeof policy.exceptionGovernance === 'object' ? policy.exceptionGovernance : null;
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];

  // 1. Policy schema completeness & static-vs-runtime honesty flag
  const schemaIssues = [];
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    schemaIssues.push('missing or empty policyVersion');
  }
  const seenRuleIds = new Set(rules.map((r) => r?.id).filter((id) => typeof id === 'string'));
  for (const reqId of REQUIRED_RULE_IDS) {
    if (!seenRuleIds.has(reqId)) schemaIssues.push(`missing typeSafetyRule "${reqId}"`);
  }
  if (!boundary || boundary.typeScriptIsNotRuntimeSecurity !== true) {
    schemaIssues.push('staticVsRuntimeBoundary.typeScriptIsNotRuntimeSecurity must be true');
  }
  if (!compilerPolicy?.requiredStrictOptions || typeof compilerPolicy.requiredStrictOptions !== 'object') {
    schemaIssues.push('missing compilerPolicy.requiredStrictOptions');
  }
  if (!ceilings || !Array.isArray(ceilings.scope) || ceilings.scope.length === 0) {
    schemaIssues.push('missing baselinePatternCeilings.scope');
  }
  record(
    'type_safety_policy_schema',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${rules.length} type-safety rules, strict compiler baseline, and runtime-boundary disclaimer valid.`
      : schemaIssues.join('; '),
  );

  // 2. tsconfig.json strict compiler option enforcement
  const tsconfigIssues = [];
  if (!fs.existsSync(tsconfigPath)) {
    tsconfigIssues.push(`tsconfig file not found: ${tsconfigPath}`);
  } else {
    try {
      const tsconfig = JSON.parse(stripJsonCommentsAndTrailingCommas(fs.readFileSync(tsconfigPath, 'utf8')));
      const opts = tsconfig?.compilerOptions && typeof tsconfig.compilerOptions === 'object' ? tsconfig.compilerOptions : {};
      for (const [k, expectedVal] of Object.entries(compilerPolicy?.requiredStrictOptions || {})) {
        if (opts[k] !== expectedVal) {
          tsconfigIssues.push(`compilerOptions.${k} must be ${JSON.stringify(expectedVal)} (found ${JSON.stringify(opts[k])})`);
        }
      }
    } catch (err) {
      tsconfigIssues.push(`failed to parse tsconfig.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'tsconfig_strict_baseline',
    tsconfigIssues.length === 0,
    tsconfigIssues.length === 0
      ? `All ${Object.keys(compilerPolicy?.requiredStrictOptions || {}).length} required strict compilerOptions verified in tsconfig.json.`
      : tsconfigIssues.join('; '),
  );

  // 3. Production unsafe pattern ratchet scan
  const scopes = Array.isArray(ceilings?.scope) ? ceilings.scope : ['src', 'server', 'server.ts'];
  const prodFiles = collectTsFiles(root, scopes);
  const { counts, samples } = scanUnsafePatterns(root, prodFiles);
  const patternIssues = [];

  const checkCeiling = (countVal, maxKey, label, sampleList) => {
    const maxVal = typeof ceilings?.[maxKey] === 'number' ? ceilings[maxKey] : 0;
    if (countVal > maxVal) {
      const where = sampleList && sampleList.length > 0 ? ` (e.g. ${sampleList.join(', ')})` : '';
      patternIssues.push(`${label}=${countVal} exceeds ceiling ${maxKey}=${maxVal}${where}`);
    }
  };
  checkCeiling(counts.explicitAny, 'maxExplicitAny', 'explicitAny', samples.explicitAny);
  checkCeiling(counts.asAny, 'maxAsAny', 'asAny', samples.asAny);
  checkCeiling(counts.doubleAssertions, 'maxDoubleAssertions', 'doubleAssertions (as unknown as)', []);
  checkCeiling(counts.tsIgnore, 'maxTsIgnore', '@ts-ignore', samples.tsIgnore);
  checkCeiling(counts.tsExpectError, 'maxTsExpectError', '@ts-expect-error', samples.tsExpectError);
  checkCeiling(counts.tsNoCheck, 'maxTsNoCheck', '@ts-nocheck', samples.tsNoCheck);
  checkCeiling(counts.functionType, 'maxFunctionType', 'Function type', samples.functionType);

  record(
    'production_unsafe_pattern_ratchet',
    patternIssues.length === 0,
    patternIssues.length === 0
      ? `Scanned ${prodFiles.length} production TS files (any=${counts.explicitAny}, asAny=${counts.asAny}, tsIgnore=${counts.tsIgnore}, tsExpectError=${counts.tsExpectError}, tsNoCheck=${counts.tsNoCheck}, Function=${counts.functionType}, doubleAssertions=${counts.doubleAssertions}/${ceilings?.maxDoubleAssertions ?? 0}).`
      : patternIssues.join('; '),
  );

  // 4. Controlled exception governance
  const exIssues = [];
  const exceptions = Array.isArray(exGov?.exceptions) ? exGov.exceptions : [];
  const allowedStatuses = new Set(Array.isArray(exGov?.allowedReviewStatuses) ? exGov.allowedReviewStatuses : ['APPROVED', 'PENDING_OWNER_REVIEW']);
  const seenExIds = new Set();
  let pendingExCount = 0;

  for (const ex of exceptions) {
    if (!ex || typeof ex !== 'object') {
      exIssues.push('exception entry must be an object');
      continue;
    }
    for (const field of REQUIRED_EXCEPTION_FIELDS) {
      if (typeof ex[field] !== 'string' || !ex[field].trim()) {
        exIssues.push(`exception "${String(ex.id)}" missing required field "${field}"`);
      }
    }
    if (typeof ex.id === 'string' && ex.id.trim()) {
      if (seenExIds.has(ex.id)) exIssues.push(`duplicate exception id "${ex.id}"`);
      else seenExIds.add(ex.id);
    }
    if (typeof ex.ruleId === 'string' && !seenRuleIds.has(ex.ruleId)) {
      exIssues.push(`exception "${String(ex.id)}" references unknown ruleId "${ex.ruleId}"`);
    }
    if (typeof ex.reviewStatus === 'string' && !allowedStatuses.has(ex.reviewStatus)) {
      exIssues.push(`exception "${String(ex.id)}" has invalid reviewStatus "${ex.reviewStatus}"`);
    }
    if (typeof ex.filePath === 'string' && ex.filePath.trim()) {
      if (!fs.existsSync(path.join(root, ex.filePath))) {
        exIssues.push(`exception "${String(ex.id)}" filePath missing on disk: "${ex.filePath}"`);
      }
    }
    const handle = typeof ex.ownerHandle === 'string' ? ex.ownerHandle.trim() : '';
    if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingExCount += 1;
      if (ex.reviewStatus === 'APPROVED') {
        exIssues.push(`exception "${String(ex.id)}" cannot be APPROVED with PENDING_OWNER_ASSIGNMENT`);
      }
    } else if (handle && FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      exIssues.push(`exception "${String(ex.id)}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingExCount > 0) {
    warnings.push(`PENDING_TYPE_SAFETY_EXCEPTIONS: ${pendingExCount}/${exceptions.length} exceptions awaiting human owner assignment.`);
  }
  if (counts.doubleAssertions > 0) {
    warnings.push(`BASELINE_DOUBLE_ASSERTIONS: ${counts.doubleAssertions} pre-existing 'as unknown as' lines capped by ratchet (TS-GAP-02).`);
  }
  record(
    'exception_governance',
    exIssues.length === 0,
    exIssues.length === 0
      ? `${exceptions.length} controlled exceptions validated (0 fabricated approvals).`
      : exIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    policyVersion: policy.policyVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      ruleCount: rules.length,
      scannedProdTsFiles: prodFiles.length,
      explicitAnyCount: counts.explicitAny,
      asAnyCount: counts.asAny,
      doubleAssertionCount: counts.doubleAssertions,
      tsIgnoreCount: counts.tsIgnore,
      tsExpectErrorCount: counts.tsExpectError,
      tsNoCheckCount: counts.tsNoCheck,
      functionTypeCount: counts.functionType,
      exceptionCount: exceptions.length,
      gapCount: gaps.length,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateTypeSafety(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.checks) {
      console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-type-safety] ok=${result.ok} rules=${s.ruleCount} files=${s.scannedProdTsFiles} any=${s.explicitAnyCount} asAny=${s.asAnyCount} doubleAssertions=${s.doubleAssertionCount} tsIgnore=${s.tsIgnoreCount} exceptions=${s.exceptionCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
