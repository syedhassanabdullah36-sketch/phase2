/**
 * DISTROVA F1.05 — Zero-Dependency Engineering Standards & Change Governance Validator.
 *
 * Validates docs/engineering-standards-policy.json, unsafe-pattern hygiene across
 * src/ and server/, honest EGRS/PEQ/NO_GIT_REPO disclosures, least-privilege CI
 * integration of all F1.01-F1.05 validators, and preservation of F1.01-F1.04 deliverables.
 *
 * Usage:
 *   node scripts/verify-standards.mjs
 *   node scripts/verify-standards.mjs --json
 *   node scripts/verify-standards.mjs --root <path> [--policy <path>] [--json] [--skip-code-scan] [--skip-ci] [--skip-deliverables]
 */

import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_STANDARD_IDS = ['STD-01', 'STD-02', 'STD-03', 'STD-04', 'STD-05', 'STD-06'];
const REQUIRED_CHANGE_CLASSES = [
  'routine',
  'architectural',
  'security-sensitive',
  'data-model',
  'breaking-contract',
];

const REQUIRED_F1_DELIVERABLES = [
  'docs/REPOSITORY-CONVENTIONS.md',
  'docs/REPOSITORY-GOVERNANCE.md',
  'docs/ARCHITECTURE-BOUNDARIES.md',
  'docs/architecture-boundary-policy.json',
  'docs/MODULE-OWNERSHIP.md',
  'docs/module-ownership-registry.json',
  'docs/ENGINEERING-STANDARDS-AND-CHANGE-GOVERNANCE.md',
  'docs/engineering-standards-policy.json',
  'scripts/verify-workspace.mjs',
  'scripts/verify-governance.mjs',
  'scripts/verify-architecture.mjs',
  'scripts/verify-ownership.mjs',
  'scripts/verify-standards.mjs',
];

const REQUIRED_CI_VALIDATORS = [
  'scripts/verify-workspace.mjs',
  'scripts/verify-governance.mjs',
  'scripts/verify-architecture.mjs',
  'scripts/verify-ownership.mjs',
  'scripts/verify-standards.mjs',
];

const CODE_EXT_RE = /\.(?:ts|tsx)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

const FORBIDDEN_APPROVER_RE = /\b(ai|ai-bot|bot|copilot|gemini|claude|chatgpt|todo|tbd|placeholder|example\.com)\b/i;

const UNSAFE_CODE_PATTERNS = [
  { rule: 'STD-03', label: 'eval()', regex: /\beval\s*\(/ },
  { rule: 'STD-03', label: 'new Function()', regex: /\bnew\s+Function\s*\(/ },
  { rule: 'STD-03', label: 'explicit any', regex: /(?::\s*any\b|\bas\s+any\b)/ },
  { rule: 'STD-03', label: 'dangerouslySetInnerHTML', regex: /\bdangerouslySetInnerHTML\b/ },
  { rule: 'STD-03', label: '.innerHTML =', regex: /\.innerHTML\s*=/ },
  { rule: 'STD-03', label: '.outerHTML =', regex: /\.outerHTML\s*=/ },
  { rule: 'STD-03', label: 'document.write()', regex: /\bdocument\.write\s*\(/ },
  { rule: 'STD-02', label: 'empty catch block', regex: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/ },
  { rule: 'STD-05', label: 'console.log()', regex: /\bconsole\.log\s*\(/ },
];

const TS_SUPPRESSION_RE = /@ts-(?:ignore|nocheck|expect-error)\b/;

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
  let json = false;
  let skipCodeScan = false;
  let skipCi = false;
  let skipDeliverables = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--skip-code-scan') skipCodeScan = true;
    else if (arg === '--skip-ci') skipCi = true;
    else if (arg === '--skip-deliverables') skipDeliverables = true;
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    policyPath: policyPath ?? path.join(root, 'docs/engineering-standards-policy.json'),
    json,
    skipCodeScan,
    skipCi,
    skipDeliverables,
  };
}

function walkCodeFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkCodeFiles(path.join(dir, entry.name), rootDir, out);
    } else if (entry.isFile() && CODE_EXT_RE.test(entry.name)) {
      out.push(path.relative(rootDir, path.join(dir, entry.name)).replace(/\\/g, '/'));
    }
  }
  return out;
}

function stripCommentsPreserveLines(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function validateStandards({ root, policyPath, skipCodeScan, skipCi, skipDeliverables }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(policyPath)) {
    return {
      ok: false,
      root,
      policyVersion: null,
      checks: [{ name: 'policy_exists', ok: false, detail: `Policy not found: ${policyPath}` }],
      errors: [`Policy not found: ${policyPath}`],
      warnings: [],
      stats: { scannedFiles: 0, standardCount: 0, changeClassCount: 0 },
    };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      root,
      policyVersion: null,
      checks: [{ name: 'policy_json', ok: false, detail: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }],
      errors: [`Invalid JSON in ${policyPath}`],
      warnings: [],
      stats: { scannedFiles: 0, standardCount: 0, changeClassCount: 0 },
    };
  }

  const standards = Array.isArray(policy.standards) ? policy.standards : [];
  const changeClasses = Array.isArray(policy.changeClasses) ? policy.changeClasses : [];
  const unresolvedDeps = Array.isArray(policy.unresolvedDependencies) ? policy.unresolvedDependencies : [];
  const hasGit = fs.existsSync(path.join(root, '.git'));

  // 1. Policy schema: standards & change classes
  const schemaIssues = [];
  const stdIds = new Set(standards.map((s) => s && s.id).filter(Boolean));
  for (const id of REQUIRED_STANDARD_IDS) {
    if (!stdIds.has(id)) schemaIssues.push(`missing required standard "${id}"`);
  }

  const classMap = new Map();
  for (const cls of changeClasses) {
    if (!cls || typeof cls !== 'object' || typeof cls.id !== 'string' || !cls.id.trim()) {
      schemaIssues.push('changeClass entry missing valid id');
      continue;
    }
    if (classMap.has(cls.id)) schemaIssues.push(`duplicate changeClass "${cls.id}"`);
    classMap.set(cls.id, cls);

    if (!Array.isArray(cls.requiredChecks) || cls.requiredChecks.length === 0) {
      schemaIssues.push(`changeClass "${cls.id}" must define requiredChecks`);
    }
    if (!Array.isArray(cls.requiredEvidence) || cls.requiredEvidence.length === 0) {
      schemaIssues.push(`changeClass "${cls.id}" must define requiredEvidence`);
    }
    if (!Array.isArray(cls.compatibilityChecks) || cls.compatibilityChecks.length === 0) {
      schemaIssues.push(`changeClass "${cls.id}" must define compatibilityChecks`);
    }
    if (typeof cls.minimumIndependentHumanApprovals !== 'number' || cls.minimumIndependentHumanApprovals < 1) {
      schemaIssues.push(`changeClass "${cls.id}" requires minimumIndependentHumanApprovals >= 1`);
    }
    if (cls.aiCanApprove !== false) {
      schemaIssues.push(`changeClass "${cls.id}" must set aiCanApprove: false`);
    }
    if (!Array.isArray(cls.requiredApproverRoles) || cls.requiredApproverRoles.length === 0) {
      schemaIssues.push(`changeClass "${cls.id}" must define requiredApproverRoles`);
    }
  }
  for (const reqId of REQUIRED_CHANGE_CLASSES) {
    if (!classMap.has(reqId)) schemaIssues.push(`missing required changeClass "${reqId}"`);
  }
  record(
    'policy_schema_valid',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${standards.length} standards and ${changeClasses.length} change classes valid.`
      : schemaIssues.join('; '),
  );

  // 2. No fabricated approvals or AI approvers
  const approvalIssues = [];
  let pendingApprovalCount = 0;
  for (const cls of changeClasses) {
    if (!cls || typeof cls !== 'object') continue;
    const status = String(cls.approvalStatus ?? '');
    if (!status) {
      approvalIssues.push(`changeClass "${cls.id}" missing approvalStatus`);
    } else if (status === 'PENDING_OWNER_ASSIGNMENT') {
      pendingApprovalCount += 1;
    } else if (/\b(APPROVED|RATIFIED|ACTIVE)\b/i.test(status)) {
      approvalIssues.push(`changeClass "${cls.id}" claims "${status}" without verified owner registry`);
    }
    for (const role of Array.isArray(cls.requiredApproverRoles) ? cls.requiredApproverRoles : []) {
      if (FORBIDDEN_APPROVER_RE.test(String(role))) {
        approvalIssues.push(`changeClass "${cls.id}" contains invalid/AI/placeholder approver role "${role}"`);
      }
    }
  }
  if (pendingApprovalCount > 0) {
    warnings.push(
      `PENDING_APPROVAL_OWNERS: ${pendingApprovalCount}/${changeClasses.length} change classes await authorized owner assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_approvals',
    approvalIssues.length === 0,
    approvalIssues.length === 0
      ? `Zero fabricated approvals or AI approver roles (${pendingApprovalCount} pending owner assignment).`
      : approvalIssues.join('; '),
  );

  // 3. Honest EGRS / PEQ / NO_GIT_REPO disclosures
  const depIssues = [];
  const depIds = new Set(unresolvedDeps.map((d) => d && d.id).filter(Boolean));
  if (!depIds.has('EGRS')) depIssues.push('unresolvedDependencies must record missing standalone EGRS spec');
  if (!depIds.has('PEQ')) depIssues.push('unresolvedDependencies must record missing standalone PEQ spec');
  if (!hasGit) {
    if (!depIds.has('NO_GIT_REPO')) depIssues.push('unresolvedDependencies must record NO_GIT_REPO while .git is absent');
    if (policy.hostingEnforcementActive !== false) {
      depIssues.push('hostingEnforcementActive must be false while .git is absent');
    }
    warnings.push('NO_GIT_REPO: hosting-level change-governance enforcement is NOT active (OD-IR-10).');
  }
  record(
    'honest_unresolved_deps',
    depIssues.length === 0,
    depIssues.length === 0
      ? 'EGRS, PEQ, and hosting status are honestly disclosed without invented requirements.'
      : depIssues.join('; '),
  );

  // 4. Static code standards & unsafe-pattern hygiene across src/ and server/
  let scannedFiles = 0;
  if (!skipCodeScan) {
    const codeFiles = [
      ...walkCodeFiles(path.join(root, 'src'), root),
      ...walkCodeFiles(path.join(root, 'server'), root),
      ...(fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : []),
    ].sort();
    scannedFiles = codeFiles.length;
    const codeIssues = [];

    for (const rel of codeFiles) {
      const raw = fs.readFileSync(path.join(root, rel), 'utf8');
      // Check TS suppression directives in raw lines (they live in comments!)
      raw.split(/\r?\n/).forEach((line, idx) => {
        if (TS_SUPPRESSION_RE.test(line)) {
          codeIssues.push(`${rel}:${idx + 1} uses prohibited TypeScript suppression directive (STD-03)`);
        }
      });

      const stripped = stripCommentsPreserveLines(raw);
      stripped.split(/\r?\n/).forEach((line, idx) => {
        // Mask string literals lightly so prose containing "eval(" or "console.log(" does not false-positive
        const masked = line
          .replace(/'(?:\\.|[^'\\])*'/g, "''")
          .replace(/"(?:\\.|[^"\\])*"/g, '""');
        for (const pat of UNSAFE_CODE_PATTERNS) {
          if (pat.regex.test(masked)) {
            codeIssues.push(`${rel}:${idx + 1} violates ${pat.rule} (${pat.label})`);
          }
        }
      });
    }

    record(
      'code_standards_hygiene',
      codeIssues.length === 0,
      codeIssues.length === 0
        ? `${scannedFiles} TypeScript files pass STD-02/STD-03/STD-05 hygiene checks (0 unsafe patterns).`
        : codeIssues.slice(0, 15).join('; ') + (codeIssues.length > 15 ? ` (+${codeIssues.length - 15} more)` : ''),
    );
  }

  // 5. Staged CI workflow runs ALL 5 F1 validators with least-privilege permissions
  if (!skipCi) {
    const wfPath = path.join(root, '.github/workflows/governance-check.yml');
    const ciIssues = [];
    if (!fs.existsSync(wfPath)) {
      ciIssues.push('missing .github/workflows/governance-check.yml');
    } else {
      const wf = fs.readFileSync(wfPath, 'utf8');
      if (/\bpull_request_target\b/.test(wf)) ciIssues.push('workflow must not use pull_request_target');
      if (!/permissions:\s*\r?\n\s+contents:\s*read\b/.test(wf)) {
        ciIssues.push('workflow must retain least-privilege permissions: contents: read');
      }
      if (/contents:\s*write\b|packages:\s*write\b|id-token:\s*write\b|actions:\s*write\b/.test(wf)) {
        ciIssues.push('workflow must not grant write permissions');
      }
      for (const rel of REQUIRED_CI_VALIDATORS) {
        if (!wf.includes(rel)) ciIssues.push(`workflow missing validator "${rel}"`);
      }
      if (!wf.includes('npm run lint')) ciIssues.push('workflow missing "npm run lint"');
      if (!wf.includes('npm run build')) ciIssues.push('workflow missing "npm run build"');
      for (const tf of [
        'tests/workspaceFoundation.test.ts',
        'tests/repositoryGovernance.test.ts',
        'tests/architectureBoundaries.test.ts',
        'tests/moduleOwnership.test.ts',
        'tests/engineeringStandards.test.ts',
        'tests/domainDependencyGraph.test.ts',
      ]) {
        if (!wf.includes(tf)) ciIssues.push(`workflow missing test file "${tf}"`);
      }
    }
    record(
      'ci_workflow_f1_integration',
      ciIssues.length === 0,
      ciIssues.length === 0
        ? 'Staged CI workflow integrates all 5 F1 validators, lint, build, and all F1 tests under contents: read.'
        : ciIssues.join('; '),
    );
  }

  // 6. Preserved F1.01-F1.04 deliverables and package.json scripts
  if (!skipDeliverables) {
    const delivIssues = [];
    for (const rel of REQUIRED_F1_DELIVERABLES) {
      if (!fs.existsSync(path.join(root, rel))) delivIssues.push(`missing deliverable "${rel}"`);
    }
    const pkgPath = path.join(root, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      for (const [k, v] of [
        ['verify:workspace', 'node scripts/verify-workspace.mjs'],
        ['verify:governance', 'node scripts/verify-governance.mjs'],
        ['verify:architecture', 'node scripts/verify-architecture.mjs'],
        ['verify:ownership', 'node scripts/verify-ownership.mjs'],
        ['verify:standards', 'node scripts/verify-standards.mjs'],
      ]) {
        if (scripts[k] !== v) delivIssues.push(`package.json script "${k}" missing or altered`);
      }
      const testsDir = path.join(root, 'tests');
      if (fs.existsSync(testsDir) && typeof scripts.test === 'string') {
        const covered = fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts') && scripts.test.includes(f));
        if (covered.length !== 23) {
          delivIssues.push(`OBS-P3713-02: expected 23 files in scripts.test, got ${covered.length}`);
        }
      }
    } else {
      delivIssues.push('missing package.json');
    }
    record(
      'preserves_f1_deliverables',
      delivIssues.length === 0,
      delivIssues.length === 0
        ? 'All F1.01-F1.05 deliverables, scripts, and OBS-P3713-02 (23 files) preserved.'
        : delivIssues.join('; '),
    );
  }

  return {
    ok: errors.length === 0,
    root,
    policyVersion: policy.policyVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      scannedFiles,
      standardCount: standards.length,
      changeClassCount: changeClasses.length,
      pendingApprovalCount,
      hostingEnforcementActive: false,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateStandards(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const c of result.checks) {
      console.log(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
    for (const w of result.warnings) {
      console.log(`[INFO] ${w}`);
    }
    console.log(
      `[verify-standards] ok=${result.ok} checks=${result.checks.length} files=${result.stats.scannedFiles} standards=${result.stats.standardCount} changeClasses=${result.stats.changeClassCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

main();
