/**
 * DISTROVA F1.02 — Deterministic Repository Governance & Access-Control Validator.
 *
 * Pure zero-dependency Node.js check (compatible with Node 22+, ESM).
 * Verifies governance policy docs, .github templates, CODEOWNERS integrity
 * (zero fabricated/placeholder/AI owners), staged CI workflow least-privilege
 * safety, secret/.env hygiene, honest NO_GIT_REPO status (no false active
 * branch-protection claims), and preserved F1.01 / EGRS / PEQ / lock boundaries.
 *
 * Usage:
 *   node scripts/verify-governance.mjs
 *   node scripts/verify-governance.mjs --json
 *   node scripts/verify-governance.mjs --root <path> [--json] [--skip-boundaries]
 */

import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_GOVERNANCE_DOCS = [
  'docs/REPOSITORY-GOVERNANCE.md',
  'docs/REPOSITORY-CONVENTIONS.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
];

const REQUIRED_GITHUB_FILES = [
  '.github/CODEOWNERS',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/ISSUE_TEMPLATE/governance_change.md',
  '.github/ISSUE_TEMPLATE/security_report.md',
  '.github/ISSUE_TEMPLATE/config.yml',
  '.github/workflows/governance-check.yml',
];

const PROTECTED_FILES = [
  'src/shared/index.ts',
  'src/shared/constants.ts',
  'src/shared/domains.ts',
  'src/shared/security.ts',
  'src/shared/securityTenantIsolationContracts.ts',
  'src/shared/deliveryContracts.ts',
  'server/db/unitOfWork.ts',
  'tests/domainDependencyGraph.test.ts',
];

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

const FORBIDDEN_CODEOWNER_PATTERNS = [
  /^@todo\b/i,
  /^@tbd\b/i,
  /^@changeme\b/i,
  /^@placeholder\b/i,
  /^@your[-_]/i,
  /^@example\b/i,
  /^@verified-handle\b/i,
  /^@<.*>$/,
  /^@(owner|admin|team|reviewer|approver)$/i,
  /^@(ai|ai-bot|bot|copilot|gemini|claude|chatgpt|assistant)\b/i,
  /@example\.(com|org|net)$/i,
];

const FORBIDDEN_SECRET_FILENAME = /^(?:\.env(?:\..+)?|.*\.pem|.*\.key|id_rsa|id_ed25519)$/i;

const HARDCODED_TOKEN_PATTERNS = [
  { name: 'GitHub PAT (classic)', regex: /\bghp_[A-Za-z0-9]{20,}\b/ },
  { name: 'GitHub PAT (fine-grained)', regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'OpenAI/sk key', regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'Private key header', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

const FALSE_ACTIVE_BP_REGEX = /\bbranch protection\s+(?:is\s+)?(?:currently\s+)?(?:active|enabled|enforced)\b/i;

function parseArgs(argv) {
  let root = process.cwd();
  let json = false;
  let skipBoundaries = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--skip-boundaries') {
      skipBoundaries = true;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing directory argument after --root');
      }
      root = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, json, skipBoundaries };
}

function walkFiles(dir, rootDir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), rootDir, out);
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, path.join(dir, entry.name)).replace(/\\/g, '/'));
    }
  }
  return out;
}

function isNegatedClaim(line) {
  return /\b(?:not|never|cannot|no|inactive|unavailable|until|pending|when|target|requires?)\b/i.test(line);
}

function readText(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function validateGovernance({ root, skipBoundaries }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return {
      ok: false,
      root,
      checks: [{ name: 'root_exists', ok: false, detail: `Directory not found: ${root}` }],
      errors: [`Directory not found: ${root}`],
      warnings: [],
      info: {},
    };
  }

  const hasGit = fs.existsSync(path.join(root, '.git'));
  const allFiles = walkFiles(root, root).sort();

  // 1. Required governance docs
  const missingDocs = REQUIRED_GOVERNANCE_DOCS.filter((rel) => {
    const full = path.join(root, rel);
    return !fs.existsSync(full) || !fs.statSync(full).isFile() || fs.readFileSync(full, 'utf8').trim().length === 0;
  });
  record(
    'governance_docs_present',
    missingDocs.length === 0,
    missingDocs.length === 0
      ? `All ${REQUIRED_GOVERNANCE_DOCS.length} required governance documents present and non-empty.`
      : `Missing or empty governance documents: ${missingDocs.join(', ')}`,
  );

  // 2. Governance policy completeness (role-based, hosting distinction, EGRS/PEQ)
  const govPath = path.join(root, 'docs/REPOSITORY-GOVERNANCE.md');
  if (fs.existsSync(govPath)) {
    const govText = readText(root, 'docs/REPOSITORY-GOVERNANCE.md');
    const missingSections = [];
    if (!/Authorized Changes/i.test(govText)) missingSections.push('Authorized Changes');
    if (!/Protected Branches/i.test(govText)) missingSections.push('Protected Branches');
    if (!/Pull Request Review/i.test(govText)) missingSections.push('Pull Request Review');
    if (!/Traceability/i.test(govText)) missingSections.push('Traceability');
    if (!/Sensitive|Security-Critical/i.test(govText)) missingSections.push('Sensitive/Security-Critical Paths');
    if (!/Locally Enforceable/i.test(govText) || !/Hosting-Dependent/i.test(govText)) {
      missingSections.push('Local vs. Hosting-Dependent Matrix');
    }
    if (!/EGRS/.test(govText) || !/PEQ/.test(govText)) {
      missingSections.push('EGRS/PEQ preservation');
    }
    if (!hasGit && !/NO_GIT_REPO/.test(govText)) {
      missingSections.push('NO_GIT_REPO disclosure');
    }
    record(
      'governance_policy_complete',
      missingSections.length === 0,
      missingSections.length === 0
        ? 'Governance policy covers authorization, branch protection, review, traceability, sensitive paths, local/hosting split, and EGRS/PEQ.'
        : `Missing required governance policy content: ${missingSections.join(', ')}`,
    );
  }

  // 3. Required .github governance/template files
  const missingGh = REQUIRED_GITHUB_FILES.filter((rel) => {
    const full = path.join(root, rel);
    return !fs.existsSync(full) || !fs.statSync(full).isFile() || fs.readFileSync(full, 'utf8').trim().length === 0;
  });
  record(
    'github_templates_present',
    missingGh.length === 0,
    missingGh.length === 0
      ? `All ${REQUIRED_GITHUB_FILES.length} required .github governance and template files present.`
      : `Missing or empty .github files: ${missingGh.join(', ')}`,
  );

  // 4. CODEOWNERS integrity (valid syntax, no placeholders, no AI/bot owners, no duplicate patterns)
  let activeCodeownerCount = 0;
  const codeownersPath = path.join(root, '.github/CODEOWNERS');
  if (fs.existsSync(codeownersPath)) {
    const issues = [];
    const seenPatterns = new Set();
    const lines = readText(root, '.github/CODEOWNERS').split(/\r?\n/);

    lines.forEach((rawLine, idx) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      activeCodeownerCount += 1;
      const lineNo = idx + 1;
      const parts = line.split(/\s+/);
      if (parts.length < 2) {
        issues.push(`line ${lineNo}: rule "${line}" must specify a path pattern and at least one owner`);
        return;
      }
      const [pattern, ...owners] = parts;
      if (seenPatterns.has(pattern)) {
        issues.push(`line ${lineNo}: duplicate CODEOWNERS pattern "${pattern}"`);
      }
      seenPatterns.add(pattern);

      for (const owner of owners) {
        if (!/^@[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/.test(owner) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner)) {
          issues.push(`line ${lineNo}: invalid owner syntax "${owner}"`);
          continue;
        }
        if (FORBIDDEN_CODEOWNER_PATTERNS.some((re) => re.test(owner))) {
          issues.push(`line ${lineNo}: forbidden placeholder/AI/unverified owner "${owner}"`);
        }
      }
    });

    if (activeCodeownerCount === 0) {
      warnings.push(
        'CODEOWNERS_NO_ACTIVE_OWNERS: .github/CODEOWNERS is intentionally comment-only pending verified handles (OD-IR-10).',
      );
    }

    record(
      'codeowners_integrity',
      issues.length === 0,
      issues.length === 0
        ? activeCodeownerCount === 0
          ? 'CODEOWNERS template valid with 0 active rules (no fabricated owners).'
          : `CODEOWNERS valid with ${activeCodeownerCount} active rule(s).`
        : issues.join('; '),
    );
  }

  // 5. PR & Issue template controls
  const prPath = path.join(root, '.github/PULL_REQUEST_TEMPLATE.md');
  const issueGovPath = path.join(root, '.github/ISSUE_TEMPLATE/governance_change.md');
  const issueSecPath = path.join(root, '.github/ISSUE_TEMPLATE/security_report.md');
  const issueCfgPath = path.join(root, '.github/ISSUE_TEMPLATE/config.yml');
  if (
    fs.existsSync(prPath) &&
    fs.existsSync(issueGovPath) &&
    fs.existsSync(issueSecPath) &&
    fs.existsSync(issueCfgPath)
  ) {
    const templateIssues = [];
    const prText = readText(root, '.github/PULL_REQUEST_TEMPLATE.md');
    if (!/Task\s*\/\s*Work Package ID|Decision/i.test(prText)) {
      templateIssues.push('PR template missing task/decision traceability field');
    }
    if (!/Protected Paths|Security/i.test(prText)) {
      templateIssues.push('PR template missing protected/security-critical paths checklist');
    }
    if (!/verify:workspace/.test(prText) || !/verify:governance/.test(prText)) {
      templateIssues.push('PR template missing verify:workspace / verify:governance commands');
    }
    if (!/independent human review|will NOT self-approve/i.test(prText)) {
      templateIssues.push('PR template missing independent human review / no-self-approval safeguard');
    }
    if (!/EGRS|PEQ/.test(prText)) {
      templateIssues.push('PR template missing EGRS/PEQ preservation check');
    }

    for (const rel of ['.github/ISSUE_TEMPLATE/governance_change.md', '.github/ISSUE_TEMPLATE/security_report.md']) {
      const txt = readText(root, rel);
      const fmMatch = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) {
        templateIssues.push(`${rel} missing YAML frontmatter`);
      } else {
        const fm = fmMatch[1];
        if (!/^name:\s*\S+/m.test(fm) || !/^about:\s*\S+/m.test(fm) || !/^title:\s*\S+/m.test(fm)) {
          templateIssues.push(`${rel} frontmatter must include name, about, and title`);
        }
      }
    }

    const cfgText = readText(root, '.github/ISSUE_TEMPLATE/config.yml');
    if (/example\.(com|org|net)|\bTODO\b|\bTBD\b/i.test(cfgText)) {
      templateIssues.push('.github/ISSUE_TEMPLATE/config.yml contains placeholder URL or TODO/TBD');
    }

    record(
      'templates_controls_valid',
      templateIssues.length === 0,
      templateIssues.length === 0
        ? 'PR and issue templates enforce traceability, protected-path review, verification evidence, and EGRS/PEQ checks.'
        : templateIssues.join('; '),
    );
  }

  // 6. Staged CI workflow least-privilege & secret safety
  const wfPath = path.join(root, '.github/workflows/governance-check.yml');
  if (fs.existsSync(wfPath)) {
    const wfIssues = [];
    const wfText = readText(root, '.github/workflows/governance-check.yml');
    if (/\bpull_request_target\b/.test(wfText)) {
      wfIssues.push('workflow must not use unsafe pull_request_target trigger');
    }
    if (/permissions:\s*(?:write-all|read-all)\b/.test(wfText)) {
      wfIssues.push('workflow must declare explicit least-privilege permissions (not write-all/read-all)');
    }
    if (!/permissions:\s*\r?\n\s+contents:\s*read\b/.test(wfText)) {
      wfIssues.push('workflow must declare "permissions: contents: read"');
    }
    if (/contents:\s*write\b|packages:\s*write\b|id-token:\s*write\b|actions:\s*write\b/.test(wfText)) {
      wfIssues.push('workflow must not request write permissions');
    }
    if (!/scripts\/verify-workspace\.mjs/.test(wfText)) {
      wfIssues.push('workflow missing scripts/verify-workspace.mjs check');
    }
    if (!/scripts\/verify-governance\.mjs/.test(wfText)) {
      wfIssues.push('workflow missing scripts/verify-governance.mjs check');
    }
    if (!/npm run lint/.test(wfText)) {
      wfIssues.push('workflow missing npm run lint check');
    }
    if (/curl\s+[^|\n]+\|\s*(?:ba)?sh\b/i.test(wfText)) {
      wfIssues.push('workflow must not execute unpinned curl | sh');
    }
    for (const pat of HARDCODED_TOKEN_PATTERNS) {
      if (pat.regex.test(wfText)) {
        wfIssues.push(`workflow appears to contain hardcoded secret (${pat.name})`);
      }
    }
    record(
      'ci_workflow_safety',
      wfIssues.length === 0,
      wfIssues.length === 0
        ? 'Staged CI workflow uses least-privilege permissions, zero secrets, and runs workspace/governance/lint checks.'
        : wfIssues.join('; '),
    );
  }

  // 7. Secret hygiene (.gitignore, .env.example, stray secret/key files)
  const secretIssues = [];
  const gitignorePath = path.join(root, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    secretIssues.push('missing .gitignore');
  } else {
    const gi = readText(root, '.gitignore');
    if (!/^\.env\*?\s*$/m.test(gi)) secretIssues.push('.gitignore does not ignore .env / .env*');
    if (!/^!\.env\.example\s*$/m.test(gi)) secretIssues.push('.gitignore must re-include !.env.example');
  }

  const envExPath = path.join(root, '.env.example');
  if (!fs.existsSync(envExPath)) {
    secretIssues.push('missing .env.example');
  } else {
    for (const raw of readText(root, '.env.example').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) {
        secretIssues.push(`.env.example malformed line "${line}"`);
      } else if (line.slice(eq + 1).trim().length > 0) {
        secretIssues.push(`.env.example key "${line.slice(0, eq).trim()}" has non-empty value`);
      }
    }
  }

  const straySecrets = allFiles.filter((f) => {
    const base = path.posix.basename(f);
    if (base === '.env.example') return false;
    return FORBIDDEN_SECRET_FILENAME.test(base);
  });
  for (const s of straySecrets) {
    secretIssues.push(`forbidden secret/env/key file in repository: ${s}`);
  }

  record(
    'secret_and_env_hygiene',
    secretIssues.length === 0,
    secretIssues.length === 0
      ? '.gitignore excludes .env*, .env.example has empty values only, and zero stray secret/key files found.'
      : secretIssues.join('; '),
  );

  // 8. Honest branch-protection reporting when NO_GIT_REPO
  if (!hasGit) {
    const falseClaims = [];
    for (const rel of ['docs/REPOSITORY-GOVERNANCE.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
      if (!fs.existsSync(path.join(root, rel))) continue;
      const lines = readText(root, rel).split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (FALSE_ACTIVE_BP_REGEX.test(line) && !isNegatedClaim(line)) {
          falseClaims.push(`${rel}:${idx + 1}: "${line.trim()}"`);
        }
      });
    }
    warnings.push('NO_GIT_REPO: .git directory absent; hosting-dependent controls are NOT active (OD-IR-10).');
    record(
      'honest_hosting_status',
      falseClaims.length === 0,
      falseClaims.length === 0
        ? 'No false claim of active branch protection while NO_GIT_REPO persists.'
        : `False active branch-protection claim while .git absent: ${falseClaims.join('; ')}`,
    );
  } else {
    record('honest_hosting_status', true, '.git directory present; hosting branch-protection status must still be verified via hosting admin.');
  }

  // 9. Preserved repository, F1.01, and lock boundaries
  if (!skipBoundaries) {
    const boundaryIssues = [];
    for (const rel of PROTECTED_FILES) {
      if (!fs.existsSync(path.join(root, rel))) {
        boundaryIssues.push(`missing protected file: ${rel}`);
      }
    }
    const pkgPath = path.join(root, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readText(root, 'package.json'));
        const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
        if (scripts['verify:workspace'] !== 'node scripts/verify-workspace.mjs') {
          boundaryIssues.push('package.json scripts["verify:workspace"] missing or altered');
        }
        if (scripts['verify:governance'] !== 'node scripts/verify-governance.mjs') {
          boundaryIssues.push('package.json scripts["verify:governance"] missing or altered');
        }
        const testsDir = path.join(root, 'tests');
        if (fs.existsSync(testsDir) && typeof scripts.test === 'string') {
          const allTests = fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts'));
          const covered = allTests.filter((f) => scripts.test.includes(f));
          if (covered.length !== 23) {
            boundaryIssues.push(`OBS-P3713-02: expected 23 covered files in scripts.test, got ${covered.length}`);
          }
        }
      } catch (err) {
        boundaryIssues.push(`invalid package.json: ${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      boundaryIssues.push('missing package.json');
    }

    const dcPath = path.join(root, 'src/shared/deliveryContracts.ts');
    if (fs.existsSync(dcPath) && !/DELIVERY_LOCK_SUB_TIER\s*=\s*['"]5\.75['"]/.test(readText(root, 'src/shared/deliveryContracts.ts'))) {
      boundaryIssues.push("DELIVERY_LOCK_SUB_TIER !== '5.75'");
    }
    const uowPath = path.join(root, 'server/db/unitOfWork.ts');
    if (fs.existsSync(uowPath) && !/realPostgresVerified\s*[:=]\s*false/.test(readText(root, 'server/db/unitOfWork.ts'))) {
      boundaryIssues.push('server/db/unitOfWork.ts realPostgresVerified is not false');
    }
    record(
      'preserved_governance_boundaries',
      boundaryIssues.length === 0,
      boundaryIssues.length === 0
        ? 'Protected paths, F1.01/F1.02 scripts, OBS-P3713-02 (23 files), delivery lock 5.75, and unitOfWork status preserved.'
        : boundaryIssues.join('; '),
    );
  }

  return {
    ok: errors.length === 0,
    root,
    checks,
    errors,
    warnings,
    info: {
      hasGit,
      activeCodeownerCount,
      hostingEnforcementActive: false,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateGovernance(args);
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
      `[verify-governance] ok=${result.ok} checks=${result.checks.length} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

main();
