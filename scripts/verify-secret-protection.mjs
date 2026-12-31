/**
 * DISTROVA F1.24 — Zero-Dependency Secret & Sensitive Data Protection Validator.
 *
 * Scans source code, config, docs, scripts, and tests for high-confidence
 * secret/credential patterns WITHOUT ever printing, copying, or returning
 * matched secret values. Validates .gitignore exclusions, .env.example
 * placeholder-only safety, absence of committed .env files, auditable
 * exceptions, honest hosting-control flags, and legacy scripts.test (23 files).
 *
 * Usage:
 *   node scripts/verify-secret-protection.mjs
 *   node scripts/verify-secret-protection.mjs --json
 *   node scripts/verify-secret-protection.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const TEXT_EXT_RE = /\.(?:ts|tsx|js|mjs|cjs|json|md|yml|yaml|html|css|txt|example|gitignore|env)$/i;

const REQUIRED_DATA_CLASSES = [
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'SECRET',
  'RESTRICTED_PERSONAL_BUSINESS_DATA',
];

const DETECTION_RULES = [
  { id: 'AWS_ACCESS_KEY', classification: 'SECRET', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'GOOGLE_API_KEY', classification: 'SECRET', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'OPENAI_SK_TOKEN', classification: 'SECRET', re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'GITHUB_TOKEN', classification: 'SECRET', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b/g },
  { id: 'SLACK_TOKEN', classification: 'SECRET', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { id: 'STRIPE_LIVE_KEY', classification: 'SECRET', re: /\b(?:sk_live|rk_live)_[0-9A-Za-z]{16,}\b/g },
  { id: 'PRIVATE_KEY_PEM', classification: 'SECRET', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'JWT_LITERAL', classification: 'SECRET', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { id: 'DB_URL_WITH_CREDS', classification: 'SECRET', re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s\/]+:[^@\s\/]+@/g },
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/secret-protection-policy.json'), json };
}

function walkFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

export function validateSecretProtection({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/secret-protection-policy.json');
  const errors = [];
  const warnings = [];
  const findingsByRule = {};

  const stats = {
    classificationCount: 0,
    detectionRuleCount: DETECTION_RULES.length,
    scannedFiles: 0,
    totalFindings: 0,
    approvedExceptionCount: 0,
    approvedExceptionMatches: 0,
    unapprovedFindings: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. secret_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[secret_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, findingsByRule, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[secret_policy_schema] Invalid JSON in secret-protection-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, findingsByRule, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[secret_policy_schema] Missing non-empty policyVersion.');
  }

  const classes = Array.isArray(policy.dataClassifications) ? policy.dataClassifications : [];
  stats.classificationCount = classes.length;
  const classIds = new Set(classes.map((c) => c && c.id));
  for (const req of REQUIRED_DATA_CLASSES) {
    if (!classIds.has(req)) errors.push(`[secret_policy_schema] Missing required dataClassification: ${req}`);
  }

  const logPolicy = policy.loggingAndRedactionPolicy || {};
  if (logPolicy.neverLogSecretValues !== true) errors.push('[logging_policy] neverLogSecretValues must be true.');
  if (logPolicy.neverExposeSecretsInErrors !== true) errors.push('[logging_policy] neverExposeSecretsInErrors must be true.');
  if (logPolicy.neverPrintDiscoveredSecretsInReports !== true) {
    errors.push('[logging_policy] neverPrintDiscoveredSecretsInReports must be true.');
  }

  const lifecycle = policy.lifecycleGovernance || {};
  const hasGit = fs.existsSync(path.join(root, '.git'));
  const hosting = policy.hostingControlReality || {};
  if (hosting.githubSecretScanningActive === true && !hasGit) {
    errors.push('[hosting_honesty] githubSecretScanningActive cannot be true when no Git repository exists.');
  }
  if (hosting.githubPushProtectionActive === true && !hasGit) {
    errors.push('[hosting_honesty] githubPushProtectionActive cannot be true when no Git repository exists.');
  }
  if (hosting.remoteVaultOrKmsIntegrated === true) {
    errors.push('[hosting_honesty] remoteVaultOrKmsIntegrated cannot be claimed without verified vault/KMS integration.');
  }
  if (hosting.serverSideSecretRotationActive === true || lifecycle.automatedRotationSystemImplemented === true) {
    errors.push('[hosting_honesty] Automated secret rotation cannot be claimed without an operational rotation system.');
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. legacy_preservation
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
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

  // 3. gitignore_protection & env_example_safety
  const giReq = policy.gitignoreRequirements || {};
  const requiredGi = Array.isArray(giReq.requiredPatterns) ? giReq.requiredPatterns : ['.env*', '!.env.example', '*.log', 'node_modules/', 'dist/'];
  const giPath = path.join(root, '.gitignore');
  if (!fs.existsSync(giPath)) {
    errors.push('[gitignore_protection] Missing .gitignore file.');
  } else {
    const giLines = new Set(fs.readFileSync(giPath, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    for (const pat of requiredGi) {
      if (!giLines.has(pat)) {
        errors.push(`[gitignore_protection] .gitignore is missing required exclusion pattern: ${pat}`);
      }
    }
  }

  const forbiddenEnvFiles = Array.isArray(giReq.forbiddenCommittedEnvFiles)
    ? giReq.forbiddenCommittedEnvFiles
    : ['.env', '.env.local', '.env.development', '.env.staging', '.env.production', '.env.test'];
  for (const ef of forbiddenEnvFiles) {
    if (fs.existsSync(path.join(root, ef))) {
      errors.push(`[env_example_safety] Unexpected environment file present in workspace: ${ef} (value not read or logged).`);
    }
  }

  const envExPolicy = policy.envExamplePolicy || {};
  const envExPath = path.join(root, envExPolicy.path || '.env.example');
  if (!fs.existsSync(envExPath)) {
    errors.push('[env_example_safety] Missing .env.example file.');
  } else if (envExPolicy.requireEmptyValues !== false) {
    const lines = fs.readFileSync(envExPath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      if (val.length > 0) {
        errors.push(`[env_example_safety] .env.example key "${key}" on line ${i + 1} must be empty placeholder (value redacted).`);
      }
    }
  }

  // 4. Auditable exceptions lookup (never stores secret values)
  const exceptions = Array.isArray(policy.approvedExceptions) ? policy.approvedExceptions : [];
  stats.approvedExceptionCount = exceptions.length;
  const exceptionMap = new Map();
  for (const ex of exceptions) {
    if (!ex || typeof ex.id !== 'string' || typeof ex.file !== 'string' || typeof ex.rule !== 'string' || typeof ex.line !== 'number' || typeof ex.rationale !== 'string' || !ex.rationale.trim()) {
      errors.push('[exception_governance] approvedExceptions entry missing required id/file/rule/line/rationale.');
      continue;
    }
    const key = `${ex.file}|${ex.rule}|${ex.line}`;
    exceptionMap.set(key, ex.id);
  }

  // 5. secret_scan (value-redacted)
  const allFiles = walkFiles(root, root).sort();
  for (const rel of allFiles) {
    const base = path.basename(rel);
    if (!TEXT_EXT_RE.test(rel) && !base.startsWith('.env') && base !== '.gitignore') continue;
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    stats.scannedFiles += 1;

    const lines = content.split(/\r?\n/);
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      const lineText = lines[lineIdx];
      for (const rule of DETECTION_RULES) {
        rule.re.lastIndex = 0;
        if (rule.re.test(lineText)) {
          stats.totalFindings += 1;
          findingsByRule[rule.id] = (findingsByRule[rule.id] || 0) + 1;
          const exKey = `${rel}|${rule.id}|${lineIdx + 1}`;
          if (exceptionMap.has(exKey)) {
            stats.approvedExceptionMatches += 1;
          } else {
            stats.unapprovedFindings += 1;
            // NEVER include matched text or line content in error output!
            errors.push(`[secret_scan] Unapproved ${rule.id} (${rule.classification}) finding at ${rel}:${lineIdx + 1} [VALUE_REDACTED].`);
          }
        }
      }
    }
  }

  warnings.push(
    `SECRET_SCAN_STATUS: scannedFiles=${stats.scannedFiles}, totalFindings=${stats.totalFindings}, approvedExceptions=${stats.approvedExceptionMatches}, unapproved=${stats.unapprovedFindings}, remoteScanning=false.`,
  );
  if (gaps.length > 0) {
    warnings.push(`SECRET_PROTECTION_OPEN_GAPS: ${gaps.length} open secret-protection gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    policyVersion: policy.policyVersion ?? null,
    stats,
    findingsByRule,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateSecretProtection(args);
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
      `[verify-secret-protection] ok=${result.ok} classes=${s.classificationCount} scanned=${s.scannedFiles} findings=${s.totalFindings} approved=${s.approvedExceptionMatches} unapproved=${s.unapprovedFindings} gaps=${s.gapCount} errors=${s.errorCount}`,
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
