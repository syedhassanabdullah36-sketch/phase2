/**
 * DISTROVA F1.15 — Zero-Dependency Code Standards & Static Analysis Validator.
 *
 * Validates docs/code-standards-static-analysis-policy.json, baseline debt ratchets
 * across src/, server/, and server.ts (.ts/.tsx), .editorconfig formatting hygiene,
 * unsafe suppressions/ignored errors, F1.14 double-assertion ceiling alignment, and
 * exception governance.
 *
 * Usage:
 *   node scripts/verify-code-standards.mjs
 *   node scripts/verify-code-standards.mjs --json
 *   node scripts/verify-code-standards.mjs --root <path> [--policy <path>] [--type-safety-policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);
const REQUIRED_SEVERITIES = new Set(['ERROR', 'WARNING', 'INFORMATION']);
const REQUIRED_RULE_IDS = ['SA-01', 'SA-02', 'SA-03', 'SA-04', 'SA-05', 'SA-06', 'SA-07', 'SA-08'];
const REQUIRED_EXCEPTION_FIELDS = [
  'id',
  'ruleId',
  'filePath',
  'justification',
  'scope',
  'reviewStatus',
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
  let typeSafetyPolicyPath = null;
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
    } else if (arg === '--type-safety-policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --type-safety-policy');
      typeSafetyPolicyPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    policyPath: policyPath ?? path.join(root, 'docs/code-standards-static-analysis-policy.json'),
    typeSafetyPolicyPath: typeSafetyPolicyPath ?? path.join(root, 'docs/type-safety-policy.json'),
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
      debuggerStatements: 0,
      evalOrNewFunction: 0,
      consoleLogCalls: 0,
      lintSuppressions: 0,
      emptyCatchBlocks: 0,
      filesOver1000Lines: 0,
      tabIndentedFiles: 0,
      missingFinalNewlineFiles: 0,
      crlfFiles: 0,
      todoFixmeMarkers: 0,
      exceptionCount: 0,
      gapCount: 0,
    },
  };
}

function stripCommentsPreserveLines(raw) {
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

function scanQualityMetrics(root, relFiles) {
  const counts = {
    debuggerStatements: 0,
    evalOrNewFunction: 0,
    consoleLogCalls: 0,
    lintSuppressions: 0,
    emptyCatchBlocks: 0,
    filesOver1000Lines: 0,
    tabIndentedFiles: 0,
    missingFinalNewlineFiles: 0,
    crlfFiles: 0,
    todoFixmeMarkers: 0,
  };
  const samples = {
    debuggerStatements: [],
    evalOrNewFunction: [],
    consoleLogCalls: [],
    lintSuppressions: [],
    emptyCatchBlocks: [],
    tabIndentedFiles: [],
    missingFinalNewlineFiles: [],
    crlfFiles: [],
    todoFixmeMarkers: [],
  };

  for (const rel of relFiles) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const lines = raw.split(/\r?\n/);
    if (raw.includes('\r\n')) {
      counts.crlfFiles += 1;
      if (samples.crlfFiles.length < 3) samples.crlfFiles.push(rel);
    }
    if (raw.length > 0 && !raw.endsWith('\n')) {
      counts.missingFinalNewlineFiles += 1;
      if (samples.missingFinalNewlineFiles.length < 3) samples.missingFinalNewlineFiles.push(rel);
    }
    if (lines.length > 1000) {
      counts.filesOver1000Lines += 1;
    }
    if (lines.some((l) => /^\t/.test(l))) {
      counts.tabIndentedFiles += 1;
      if (samples.tabIndentedFiles.length < 3) samples.tabIndentedFiles.push(rel);
    }

    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      if (/\b(eslint-disable|eslint-disable-next-line|prettier-ignore|biome-ignore|istanbul ignore|c8 ignore)\b/.test(l)) {
        counts.lintSuppressions += 1;
        if (samples.lintSuppressions.length < 3) samples.lintSuppressions.push(`${rel}:${i + 1}`);
      }
      if (/\b(TODO|FIXME|HACK|XXX)\b/.test(l)) {
        counts.todoFixmeMarkers += 1;
        if (samples.todoFixmeMarkers.length < 3) samples.todoFixmeMarkers.push(`${rel}:${i + 1}`);
      }
    }

    const clean = stripCommentsPreserveLines(raw);
    const cleanLines = clean.split(/\r?\n/);
    for (let i = 0; i < cleanLines.length; i += 1) {
      const l = cleanLines[i];
      if (/\bdebugger\s*;/.test(l) || /^\s*debugger\s*$/.test(l)) {
        counts.debuggerStatements += 1;
        if (samples.debuggerStatements.length < 3) samples.debuggerStatements.push(`${rel}:${i + 1}`);
      }
      if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(l)) {
        counts.evalOrNewFunction += 1;
        if (samples.evalOrNewFunction.length < 3) samples.evalOrNewFunction.push(`${rel}:${i + 1}`);
      }
      if (/\bconsole\.log\s*\(/.test(l)) {
        counts.consoleLogCalls += 1;
        if (samples.consoleLogCalls.length < 3) samples.consoleLogCalls.push(`${rel}:${i + 1}`);
      }
    }
    const emptyCatchRe = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;
    while (emptyCatchRe.exec(clean) !== null) {
      counts.emptyCatchBlocks += 1;
      if (samples.emptyCatchBlocks.length < 3) samples.emptyCatchBlocks.push(rel);
    }
  }
  return { counts, samples };
}

export function validateCodeStandards({ root, policyPath, typeSafetyPolicyPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(policyPath)) {
    return emptyFailure(root, 'quality_policy_exists', `Code-standards policy not found: ${policyPath}`);
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'quality_policy_json',
      `Invalid JSON in ${policyPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const severities = Array.isArray(policy.severityLevels) ? policy.severityLevels : [];
  const rules = Array.isArray(policy.rules) ? policy.rules : [];
  const ratchet = policy.baselineRatchet && typeof policy.baselineRatchet === 'object' ? policy.baselineRatchet : null;
  const exGov = policy.exceptionGovernance && typeof policy.exceptionGovernance === 'object' ? policy.exceptionGovernance : null;
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];

  // 1. Policy schema completeness
  const schemaIssues = [];
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    schemaIssues.push('missing or empty policyVersion');
  }
  const seenSev = new Set();
  for (const s of severities) {
    if (!s || !REQUIRED_SEVERITIES.has(s.id)) schemaIssues.push(`invalid severityLevel "${String(s?.id)}"`);
    else if (seenSev.has(s.id)) schemaIssues.push(`duplicate severityLevel "${s.id}"`);
    else seenSev.add(s.id);
  }
  for (const req of REQUIRED_SEVERITIES) {
    if (!seenSev.has(req)) schemaIssues.push(`missing severityLevel "${req}"`);
  }
  const seenRules = new Set();
  for (const r of rules) {
    if (!r || typeof r.id !== 'string') continue;
    seenRules.add(r.id);
    if (!REQUIRED_SEVERITIES.has(r.severity)) {
      schemaIssues.push(`rule "${r.id}" has invalid severity "${String(r.severity)}"`);
    }
  }
  for (const req of REQUIRED_RULE_IDS) {
    if (!seenRules.has(req)) schemaIssues.push(`missing rule "${req}"`);
  }
  if (!ratchet || !Array.isArray(ratchet.scope) || ratchet.scope.length === 0) {
    schemaIssues.push('missing baselineRatchet.scope');
  }
  record(
    'quality_policy_schema',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${severities.length} severity levels, ${rules.length} rules, and baseline ratchet schema valid.`
      : schemaIssues.join('; '),
  );

  // 2. Production quality & formatting ratchet
  const scopes = Array.isArray(ratchet?.scope) ? ratchet.scope : ['src', 'server', 'server.ts'];
  const prodFiles = collectTsFiles(root, scopes);
  const { counts, samples } = scanQualityMetrics(root, prodFiles);
  const ratchetIssues = [];

  const checkMax = (metric, maxKey, label) => {
    const val = counts[metric];
    const maxVal = typeof ratchet?.[maxKey] === 'number' ? ratchet[maxKey] : 0;
    if (val > maxVal) {
      const sampleList = samples[metric] || [];
      const where = sampleList.length > 0 ? ` (e.g. ${sampleList.join(', ')})` : '';
      ratchetIssues.push(`${label}=${val} exceeds ceiling ${maxKey}=${maxVal}${where}`);
    }
  };
  checkMax('debuggerStatements', 'maxDebuggerStatements', 'debuggerStatements');
  checkMax('evalOrNewFunction', 'maxEvalOrNewFunction', 'evalOrNewFunction');
  checkMax('consoleLogCalls', 'maxConsoleLogCalls', 'consoleLogCalls');
  checkMax('lintSuppressions', 'maxLintSuppressions', 'lintSuppressions');
  checkMax('emptyCatchBlocks', 'maxEmptyCatchBlocks', 'emptyCatchBlocks');
  checkMax('tabIndentedFiles', 'maxTabIndentedFiles', 'tabIndentedFiles');
  checkMax('missingFinalNewlineFiles', 'maxMissingFinalNewlineFiles', 'missingFinalNewlineFiles');
  checkMax('crlfFiles', 'maxCrlfFiles', 'crlfFiles');
  checkMax('filesOver1000Lines', 'maxFilesOver1000Lines', 'filesOver1000Lines');
  checkMax('todoFixmeMarkers', 'maxTodoFixmeMarkers', 'todoFixmeMarkers');

  record(
    'production_quality_ratchet',
    ratchetIssues.length === 0,
    ratchetIssues.length === 0
      ? `Scanned ${prodFiles.length} production TS files (debugger=0, eval=0, consoleLog=0, crlf=0, tabs=0, noNewline=0, suppressions=${counts.lintSuppressions}/${ratchet?.maxLintSuppressions ?? 0}, emptyCatch=${counts.emptyCatchBlocks}/${ratchet?.maxEmptyCatchBlocks ?? 0}, over1000=${counts.filesOver1000Lines}/${ratchet?.maxFilesOver1000Lines ?? 0}).`
      : ratchetIssues.join('; '),
  );

  // 3. F1.14 double-assertion ratchet alignment
  const f114Issues = [];
  if (fs.existsSync(typeSafetyPolicyPath)) {
    try {
      const tsDoc = JSON.parse(fs.readFileSync(typeSafetyPolicyPath, 'utf8'));
      const tsMax = tsDoc?.baselinePatternCeilings?.maxDoubleAssertions;
      const saMax = ratchet?.f114DoubleAssertionCeiling;
      if (typeof tsMax === 'number' && typeof saMax === 'number' && saMax !== tsMax) {
        f114Issues.push(`f114DoubleAssertionCeiling (${saMax}) disagrees with F1.14 maxDoubleAssertions (${tsMax})`);
      }
    } catch (err) {
      f114Issues.push(`failed to read F1.14 policy ${typeSafetyPolicyPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'f114_ratchet_alignment',
    f114Issues.length === 0,
    f114Issues.length === 0
      ? `Preserves F1.14 double-assertion ratchet (${ratchet?.f114DoubleAssertionCeiling ?? 'N/A'}).`
      : f114Issues.join('; '),
  );

  // 4. Exception governance
  const exIssues = [];
  const exceptions = Array.isArray(exGov?.exceptions) ? exGov.exceptions : [];
  const allowedStatuses = new Set(Array.isArray(exGov?.allowedReviewStatuses) ? exGov.allowedReviewStatuses : ['APPROVED', 'PENDING_OWNER_REVIEW']);
  const seenExIds = new Set();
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
    if (typeof ex.ruleId === 'string' && !seenRules.has(ex.ruleId)) {
      exIssues.push(`exception "${String(ex.id)}" references unknown ruleId "${ex.ruleId}"`);
    }
    if (typeof ex.reviewStatus === 'string' && !allowedStatuses.has(ex.reviewStatus)) {
      exIssues.push(`exception "${String(ex.id)}" has invalid reviewStatus "${ex.reviewStatus}"`);
    }
    if (typeof ex.filePath === 'string' && ex.filePath.trim() && !fs.existsSync(path.join(root, ex.filePath))) {
      exIssues.push(`exception "${String(ex.id)}" filePath missing on disk: "${ex.filePath}"`);
    }
    const handle = typeof ex.ownerHandle === 'string' ? ex.ownerHandle.trim() : '';
    if (handle === 'PENDING_OWNER_ASSIGNMENT' && ex.reviewStatus === 'APPROVED') {
      exIssues.push(`exception "${String(ex.id)}" cannot be APPROVED with PENDING_OWNER_ASSIGNMENT`);
    } else if (handle && FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      exIssues.push(`exception "${String(ex.id)}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  record(
    'quality_exception_governance',
    exIssues.length === 0,
    exIssues.length === 0
      ? `${exceptions.length} static-analysis exceptions validated (0 fabricated approvals).`
      : exIssues.join('; '),
  );

  if (counts.lintSuppressions > 0 || counts.emptyCatchBlocks > 0 || counts.filesOver1000Lines > 0) {
    warnings.push(
      `BASELINE_QUALITY_DEBT: suppressions=${counts.lintSuppressions}, commentOnlyEmptyCatch=${counts.emptyCatchBlocks}, filesOver1000Lines=${counts.filesOver1000Lines} (SA-GAP-02/03).`,
    );
  }
  if (policy.existingToolingStatus?.thirdPartyLinters?.eslintInstalled === false) {
    warnings.push('NO_THIRD_PARTY_AST_LINTER: ESLint/Prettier/Biome not installed; AST complexity & import sorting await approved tooling (SA-GAP-01).');
  }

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
      ...counts,
      exceptionCount: exceptions.length,
      gapCount: gaps.length,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateCodeStandards(args);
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
      `[verify-code-standards] ok=${result.ok} rules=${s.ruleCount} files=${s.scannedProdTsFiles} suppressions=${s.lintSuppressions} emptyCatch=${s.emptyCatchBlocks} over1000=${s.filesOver1000Lines} exceptions=${s.exceptionCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
