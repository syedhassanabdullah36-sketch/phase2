/**
 * DISTROVA F1.16 — Zero-Dependency Secure Configuration & Environment Validator.
 *
 * Validates docs/environment-config-policy.json, .env.example safety, .gitignore
 * hygiene, stray root .env* files, frontend/Vite secret boundaries, source secret
 * leakage patterns, and server/config/env.ts fail-fast loader integrity.
 *
 * Security rule: NEVER print matched secret values or populated env values in
 * error messages or JSON output — report only file:line / key name and rule ID.
 *
 * Usage:
 *   node scripts/verify-env-config.mjs
 *   node scripts/verify-env-config.mjs --json
 *   node scripts/verify-env-config.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_EXT_RE = /\.(?:ts|tsx|mjs|js)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);
const REQUIRED_ENVIRONMENTS = ['DEVELOPMENT', 'TEST', 'STAGING', 'PRODUCTION'];
const ALLOWED_CLASSIFICATIONS = new Set(['PUBLIC_CONFIG', 'NON_SECRET_CONFIG', 'SECRET']);
const SECRET_KEY_RE = /(?:SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|TOKEN|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)/i;

const SECRET_LITERALS = [
  { id: 'GOOGLE_API_KEY_LITERAL', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'PROVIDER_SK_KEY_LITERAL', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { id: 'PRIVATE_KEY_HEADER', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  {
    id: 'HARDCODED_POSTGRES_URL_CREDENTIAL',
    re: /postgres(?:ql)?:\/\/[^:\s'"`]+:(?!<|YOUR_|PLACEHOLDER|PASSWORD|CHANGE_ME|\$\{)[^@\s'"`]{6,}@/i,
  },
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/environment-config-policy.json'), json };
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

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function validateEnvConfig({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/environment-config-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    environmentCount: 0,
    variableCount: 0,
    envExampleKeyCount: 0,
    loadedByServerEnvCount: 0,
    secretVariableCount: 0,
    deprecatedVariableCount: 0,
    gapCount: 0,
    scannedSourceFiles: 0,
    errorCount: 0,
  };

  // 1. env_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[env_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[env_policy_schema] Invalid JSON in environment-config-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[env_policy_schema] Missing non-empty policyVersion.');
  }

  const environments = Array.isArray(policy.environments) ? policy.environments : [];
  stats.environmentCount = environments.length;
  const envIds = new Set(environments.map((e) => e && e.id));
  for (const reqEnv of REQUIRED_ENVIRONMENTS) {
    if (!envIds.has(reqEnv)) {
      errors.push(`[env_policy_schema] Missing required environment classification: ${reqEnv}`);
    }
  }

  const precedence = policy.loadingOrderAndPrecedence;
  if (!precedence || !Array.isArray(precedence.sourcesHighestToLowest) || precedence.sourcesHighestToLowest.length < 2) {
    errors.push('[env_policy_schema] loadingOrderAndPrecedence.sourcesHighestToLowest must define precedence order.');
  }

  const secretRules = policy.secretHandlingRules;
  if (!secretRules || typeof secretRules !== 'object') {
    errors.push('[env_policy_schema] Missing secretHandlingRules object.');
  } else {
    if (secretRules.frontendSecretExposureAllowed !== false) {
      errors.push('[env_policy_schema] secretHandlingRules.frontendSecretExposureAllowed must be strictly false.');
    }
    if (secretRules.allowPopulatedEnvExampleValues !== false) {
      errors.push('[env_policy_schema] secretHandlingRules.allowPopulatedEnvExampleValues must be strictly false.');
    }
  }

  const registry = Array.isArray(policy.variableRegistry) ? policy.variableRegistry : [];
  stats.variableCount = registry.length;
  const registryByName = new Map();
  const deprecatedVars = new Set(
    Array.isArray(policy.unknownAndDeprecatedPolicy?.deprecatedVariables)
      ? policy.unknownAndDeprecatedPolicy.deprecatedVariables
      : [],
  );

  for (const entry of registry) {
    if (!entry || typeof entry.name !== 'string' || !entry.name.trim()) {
      errors.push('[env_policy_schema] variableRegistry entry is missing a valid name.');
      continue;
    }
    if (registryByName.has(entry.name)) {
      errors.push(`[env_policy_schema] Duplicate variableRegistry entry: ${entry.name}`);
      continue;
    }
    registryByName.set(entry.name, entry);

    if (!ALLOWED_CLASSIFICATIONS.has(entry.classification)) {
      errors.push(`[env_policy_schema] Invalid classification for ${entry.name}: ${String(entry.classification)}`);
    }
    if (entry.classification === 'SECRET') {
      stats.secretVariableCount += 1;
      if (entry.frontendAllowed !== false) {
        errors.push(`[env_policy_schema] SECRET variable ${entry.name} must have frontendAllowed=false.`);
      }
    }
    if (entry.loadedByServerEnv === true) stats.loadedByServerEnvCount += 1;
    if (entry.deprecated === true) {
      stats.deprecatedVariableCount += 1;
      deprecatedVars.add(entry.name);
    }
  }

  if (registry.length === 0) {
    errors.push('[env_policy_schema] variableRegistry must not be empty.');
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. env_example_safety
  const envExamplePath = path.join(root, '.env.example');
  const seenExampleKeys = new Set();
  if (!fs.existsSync(envExamplePath)) {
    errors.push('[env_example_safety] Missing .env.example file.');
  } else {
    const rawLines = fs.readFileSync(envExamplePath, 'utf8').split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i += 1) {
      const lineNo = i + 1;
      const trimmed = rawLines[i].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) {
        errors.push(`[env_example_safety] Malformed line at .env.example:${lineNo} (expected KEY=).`);
        continue;
      }
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed.slice(eqIdx + 1).trim();
      if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
        errors.push(`[env_example_safety] Invalid env variable key format at .env.example:${lineNo}: ${key}`);
        continue;
      }
      if (seenExampleKeys.has(key)) {
        errors.push(`[env_example_safety] Duplicate key in .env.example:${lineNo}: ${key}`);
        continue;
      }
      seenExampleKeys.add(key);

      if (val.length > 0) {
        errors.push(`[env_example_safety] Populated value prohibited in .env.example:${lineNo} for key ${key} (value redacted).`);
      }
      if (!registryByName.has(key)) {
        errors.push(`[env_example_safety] Unregistered key in .env.example:${lineNo}: ${key}`);
      }
      if (deprecatedVars.has(key)) {
        errors.push(`[env_example_safety] Deprecated key in .env.example:${lineNo}: ${key}`);
      }
    }
    stats.envExampleKeyCount = seenExampleKeys.size;

    for (const [name, entry] of registryByName.entries()) {
      if (entry.inEnvExample === true && !seenExampleKeys.has(name)) {
        errors.push(`[env_example_safety] Registered inEnvExample=true key missing from .env.example: ${name}`);
      }
      if (entry.inEnvExample === false && seenExampleKeys.has(name)) {
        errors.push(`[env_example_safety] Key marked inEnvExample=false unexpectedly present in .env.example: ${name}`);
      }
    }
  }

  // 3. gitignore_and_env_hygiene
  const gitignorePath = path.join(root, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    errors.push('[gitignore_and_env_hygiene] Missing .gitignore file.');
  } else {
    const lines = fs
      .readFileSync(gitignorePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    const hasEnvIgnore = lines.some((l) => l === '.env*' || l === '/.env*');
    const hasExampleException = lines.some((l) => l === '!.env.example' || l === '!/.env.example');
    if (!hasEnvIgnore) {
      errors.push('[gitignore_and_env_hygiene] .gitignore must ignore .env* files.');
    }
    if (!hasExampleException) {
      errors.push('[gitignore_and_env_hygiene] .gitignore must retain !.env.example exception.');
    }
  }

  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && /^\.env(\..+)?$/.test(entry.name) && entry.name !== '.env.example') {
        errors.push(`[gitignore_and_env_hygiene] Stray environment file detected in workspace root: ${entry.name}`);
      }
    }
  }

  // 4. frontend_secret_boundary & 5. source_secret_leakage_scan
  const srcFiles = walkCodeFiles(path.join(root, 'src'), root).sort();
  const serverFiles = walkCodeFiles(path.join(root, 'server'), root).sort();
  const rootFiles = [];
  if (fs.existsSync(path.join(root, 'server.ts'))) rootFiles.push('server.ts');
  if (fs.existsSync(path.join(root, 'vite.config.ts'))) rootFiles.push('vite.config.ts');

  const secretVarNames = new Set(
    [...registryByName.values()].filter((v) => v.classification === 'SECRET').map((v) => v.name),
  );
  const prohibitedViteDefineKeys = Array.isArray(secretRules?.prohibitedViteDefineKeys)
    ? secretRules.prohibitedViteDefineKeys
    : ['GEMINI_API_KEY', 'SESSION_SIGNING_SECRET', 'POSTGRES_PASSWORD'];

  for (const rel of srcFiles) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const clean = stripCommentsPreserveLines(raw);

    const procEnvRe = /\bprocess\.env(?:\.([A-Za-z0-9_]+)|\[['"]([^'"]+)['"]\])?/g;
    let m;
    while ((m = procEnvRe.exec(clean)) !== null) {
      const key = m[1] || m[2] || 'process.env';
      errors.push(`[frontend_secret_boundary] ${rel}:${lineNumberAt(clean, m.index)} references ${key} via process.env in client code.`);
    }

    const metaEnvRe = /\bimport\.meta\.env\.([A-Za-z0-9_]+)/g;
    while ((m = metaEnvRe.exec(clean)) !== null) {
      const key = m[1];
      const line = lineNumberAt(clean, m.index);
      const strippedVite = key.startsWith('VITE_') ? key.slice('VITE_'.length) : key;
      if (secretVarNames.has(key) || secretVarNames.has(strippedVite) || SECRET_KEY_RE.test(key)) {
        errors.push(`[frontend_secret_boundary] ${rel}:${line} exposes secret-classified variable ${key} via import.meta.env.`);
      } else if (!key.startsWith('VITE_') && !['MODE', 'BASE_URL', 'PROD', 'DEV', 'SSR'].includes(key)) {
        errors.push(`[frontend_secret_boundary] ${rel}:${line} references non-VITE_ variable ${key} via import.meta.env.`);
      }
    }
  }

  const viteConfigPath = path.join(root, 'vite.config.ts');
  if (fs.existsSync(viteConfigPath)) {
    const cleanVite = stripCommentsPreserveLines(fs.readFileSync(viteConfigPath, 'utf8'));
    if (/\bdefine\s*:/.test(cleanVite)) {
      for (const key of prohibitedViteDefineKeys) {
        const keyRe = new RegExp(`\\b${key}\\b`);
        const match = keyRe.exec(cleanVite);
        if (match) {
          errors.push(
            `[frontend_secret_boundary] vite.config.ts:${lineNumberAt(cleanVite, match.index)} references prohibited secret key ${key} alongside define.`,
          );
        }
      }
    }
  }

  const allSourceFiles = [...srcFiles, ...serverFiles, ...rootFiles];
  stats.scannedSourceFiles = allSourceFiles.length;
  for (const rel of allSourceFiles) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const clean = stripCommentsPreserveLines(raw);
    for (const pattern of SECRET_LITERALS) {
      const match = pattern.re.exec(clean);
      if (match) {
        errors.push(
          `[source_secret_leakage_scan] ${rel}:${lineNumberAt(clean, match.index)} matched ${pattern.id} (matched value redacted).`,
        );
      }
    }
  }

  // 6. server_env_loader_integrity
  const loaderPath = path.join(root, 'server/config/env.ts');
  if (!fs.existsSync(loaderPath)) {
    errors.push('[server_env_loader_integrity] Missing server/config/env.ts.');
  } else {
    const loaderSrc = stripCommentsPreserveLines(fs.readFileSync(loaderPath, 'utf8'));
    if (!/\bexport\s+function\s+loadServerEnv\b/.test(loaderSrc)) {
      errors.push('[server_env_loader_integrity] server/config/env.ts must export loadServerEnv().');
    }
    if (!loaderSrc.includes('AI_AUTHORITY_MODE')) {
      errors.push('[server_env_loader_integrity] server/config/env.ts must validate AI_AUTHORITY_MODE.');
    }
    if (!loaderSrc.includes('passwordConfigured')) {
      errors.push('[server_env_loader_integrity] server/config/env.ts must expose passwordConfigured boolean only.');
    }
    if (!/\bthrow\s+new\s+Error\b/.test(loaderSrc)) {
      errors.push('[server_env_loader_integrity] server/config/env.ts must fail fast with throw new Error.');
    }
    if (/\bpassword\s*:\s*pgPassword\b/.test(loaderSrc)) {
      errors.push('[server_env_loader_integrity] server/config/env.ts must not return raw POSTGRES_PASSWORD.');
    }
  }

  const serverEntryPath = path.join(root, 'server.ts');
  if (fs.existsSync(serverEntryPath)) {
    const entrySrc = stripCommentsPreserveLines(fs.readFileSync(serverEntryPath, 'utf8'));
    if (!/\bloadServerEnv\s*\(/.test(entrySrc)) {
      errors.push('[server_env_loader_integrity] server.ts must call loadServerEnv() before starting the server.');
    }
  }

  const runtimeOnlyVars = [...registryByName.values()].filter((v) => v.inEnvExample === false).map((v) => v.name);
  if (runtimeOnlyVars.length > 0) {
    warnings.push(`ENV_RUNTIME_ONLY_VARS: ${runtimeOnlyVars.join(', ')} are documented in policy without .env.example entries.`);
  }
  if (gaps.length > 0) {
    warnings.push(`ENV_OPEN_GAPS: ${gaps.length} open configuration/environment gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateEnvConfig(args);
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
      `[verify-env-config] ok=${result.ok} envs=${s.environmentCount} vars=${s.variableCount} envExampleKeys=${s.envExampleKeyCount} secrets=${s.secretVariableCount} loadedByServerEnv=${s.loadedByServerEnvCount} gaps=${s.gapCount} scannedFiles=${s.scannedSourceFiles} errors=${s.errorCount}`,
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
