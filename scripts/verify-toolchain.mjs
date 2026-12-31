/**
 * DISTROVA F1.17 — Zero-Dependency Development Commands & Toolchain Validator.
 *
 * Validates docs/toolchain-command-registry.json against package.json scripts,
 * script files under scripts/, lockfile hygiene (bun.lock), installed tool
 * binaries, Node.js major version compatibility, missing-tool honesty, and
 * prohibited unsafe shell operations.
 *
 * Usage:
 *   node scripts/verify-toolchain.mjs
 *   node scripts/verify-toolchain.mjs --json
 *   node scripts/verify-toolchain.mjs --root <path> [--registry <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_CATEGORIES = [
  'DEVELOPMENT_STARTUP',
  'PRODUCTION_BUILD',
  'TYPESCRIPT_CHECK',
  'LINT_STATIC_ANALYSIS',
  'UNIT_INTEGRATION_TESTS',
  'FULL_TEST_DISCOVERY',
  'ARCHITECTURE_GOVERNANCE',
  'SECURITY_DEPENDENCY',
];

const ALLOWED_SCOPES = new Set(['local_dev', 'verification', 'ci', 'production_ops']);

const UNSAFE_SCRIPT_PATTERNS = [
  { id: 'git_destructive', re: /\bgit\s+(?:reset\s+--hard|clean\s+-[^\s]*f|push\s+(?:--force|-f)\b)/i },
  { id: 'sql_destructive', re: /\b(?:DROP\s+(?:DATABASE|TABLE)|TRUNCATE\s+TABLE)\b/i },
  { id: 'remote_pipe_to_shell', re: /\b(?:curl|wget)\b[^|]*\|\s*(?:sh|bash|zsh)\b/i },
  { id: 'sudo_or_forced_audit_fix', re: /(?:^|\s)sudo\s|\bnpm\s+audit\s+fix\s+--force\b/i },
  { id: 'tls_verification_disabled', re: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0\b/i },
];

function parseArgs(argv) {
  let root = process.cwd();
  let registryPath = null;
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
    } else if (arg === '--registry') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --registry');
      registryPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, registryPath: registryPath ?? path.join(root, 'docs/toolchain-command-registry.json'), json };
}

export function validateToolchain({ root = process.cwd(), registryPath = null } = {}) {
  const resolvedRegistryPath = registryPath ?? path.join(root, 'docs/toolchain-command-registry.json');
  const errors = [];
  const warnings = [];

  const stats = {
    categoryCount: 0,
    commandCount: 0,
    verifyScriptCount: 0,
    installedToolCount: 0,
    missingToolCount: 0,
    legacyTestFileCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. toolchain_registry_schema
  if (!fs.existsSync(resolvedRegistryPath)) {
    errors.push(`[toolchain_registry_schema] Missing registry file: ${path.relative(root, resolvedRegistryPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, registryVersion: null, stats, errors, warnings };
  }

  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(resolvedRegistryPath, 'utf8'));
  } catch (err) {
    errors.push(`[toolchain_registry_schema] Invalid JSON in toolchain-command-registry.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, registryVersion: null, stats, errors, warnings };
  }

  if (typeof registry.registryVersion !== 'string' || !registry.registryVersion.trim()) {
    errors.push('[toolchain_registry_schema] Missing non-empty registryVersion.');
  }

  const runtime = registry.runtimeAndPackageManager;
  if (!runtime || typeof runtime !== 'object' || !runtime.node || !runtime.lockfilePolicy) {
    errors.push('[toolchain_registry_schema] Missing runtimeAndPackageManager metadata (node, lockfilePolicy).');
  }

  const categories = Array.isArray(registry.canonicalCategories) ? registry.canonicalCategories : [];
  stats.categoryCount = categories.length;
  const categoryIds = new Set(categories.map((c) => c && c.id));
  for (const reqCat of REQUIRED_CATEGORIES) {
    if (!categoryIds.has(reqCat)) {
      errors.push(`[toolchain_registry_schema] Missing required canonical category: ${reqCat}`);
    }
  }

  const commands = Array.isArray(registry.commands) ? registry.commands : [];
  stats.commandCount = commands.length;
  if (commands.length === 0) {
    errors.push('[toolchain_registry_schema] commands list must not be empty.');
  }

  const commandsByName = new Map();
  for (const cmd of commands) {
    if (!cmd || typeof cmd.name !== 'string' || !cmd.name.trim()) {
      errors.push('[toolchain_registry_schema] Command entry is missing a valid name.');
      continue;
    }
    if (commandsByName.has(cmd.name)) {
      errors.push(`[toolchain_registry_schema] Duplicate command entry in registry: ${cmd.name}`);
      continue;
    }
    commandsByName.set(cmd.name, cmd);
    if (!categoryIds.has(cmd.category)) {
      errors.push(`[toolchain_registry_schema] Command ${cmd.name} references unknown category: ${String(cmd.category)}`);
    }
    if (!ALLOWED_SCOPES.has(cmd.scope)) {
      errors.push(`[toolchain_registry_schema] Command ${cmd.name} has invalid scope: ${String(cmd.scope)}`);
    }
    if (cmd.name.startsWith('verify:')) stats.verifyScriptCount += 1;
  }

  if (!Array.isArray(registry.developerVerificationWorkflow) || registry.developerVerificationWorkflow.length < 3) {
    errors.push('[toolchain_registry_schema] developerVerificationWorkflow must define ordered verification steps.');
  }
  if (!registry.environmentSeparation?.localDevelopment || !registry.environmentSeparation?.ciVerification || !registry.environmentSeparation?.productionOperations) {
    errors.push('[toolchain_registry_schema] environmentSeparation must define localDevelopment, ciVerification, and productionOperations.');
  }

  const installedTools = Array.isArray(registry.installedTools) ? registry.installedTools : [];
  const missingTools = Array.isArray(registry.missingTools) ? registry.missingTools : [];
  stats.installedToolCount = installedTools.length;
  stats.missingToolCount = missingTools.length;

  const gaps = Array.isArray(registry.unresolvedGaps) ? registry.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. script_declarations_and_consistency & 5. prohibited_unsafe_operations
  const pkgPath = path.join(root, 'package.json');
  let pkg = null;
  if (!fs.existsSync(pkgPath)) {
    errors.push('[script_declarations_and_consistency] Missing package.json.');
  } else {
    try {
      pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    } catch (err) {
      errors.push(`[script_declarations_and_consistency] Invalid JSON in package.json: ${err.message}`);
    }
  }

  if (pkg) {
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};

    if (pkg.type !== 'module') {
      errors.push('[lockfile_and_manager_hygiene] package.json must keep "type": "module".');
    }

    for (const [name, cmd] of commandsByName.entries()) {
      if (!(name in scripts)) {
        errors.push(`[script_declarations_and_consistency] Registered command missing from package.json scripts: ${name}`);
        continue;
      }
      if (typeof cmd.expectedScript === 'string' && scripts[name] !== cmd.expectedScript) {
        errors.push(`[script_declarations_and_consistency] Script mismatch for "${name}" between package.json and registry.`);
      }
      if (typeof cmd.scriptFile === 'string') {
        const scriptFull = path.join(root, cmd.scriptFile);
        if (!fs.existsSync(scriptFull)) {
          errors.push(`[script_declarations_and_consistency] Missing script file referenced by "${name}": ${cmd.scriptFile}`);
        }
      }
    }

    // Reject unregistered verify:* scripts so command governance cannot drift silently.
    for (const scriptName of Object.keys(scripts)) {
      if (scriptName.startsWith('verify:') && !commandsByName.has(scriptName)) {
        errors.push(`[script_declarations_and_consistency] Unregistered verify:* script in package.json: ${scriptName}`);
      }
    }

    // OBS-P3713-02: preserve scripts.test file count
    const requiredLegacyCount = registry.prohibitedUnsafeOperations?.requiredLegacyTestFileCount ?? 23;
    if (typeof scripts.test === 'string') {
      const legacyFiles = scripts.test.split(/\s+/).filter((tok) => tok.endsWith('.test.ts'));
      stats.legacyTestFileCount = legacyFiles.length;
      if (legacyFiles.length !== requiredLegacyCount) {
        errors.push(
          `[script_declarations_and_consistency] package.json scripts.test file count drifted (${legacyFiles.length} !== ${requiredLegacyCount}, OBS-P3713-02).`,
        );
      }
    } else {
      errors.push('[script_declarations_and_consistency] package.json is missing scripts.test.');
    }

    if (typeof scripts['test:all'] !== 'string' || !scripts['test:all'].includes('scripts/run-all-tests.mjs')) {
      errors.push('[script_declarations_and_consistency] package.json scripts["test:all"] must invoke scripts/run-all-tests.mjs.');
    }

    // Unsafe script checks across ALL package.json scripts (registered or not).
    const allowlist = registry.prohibitedUnsafeOperations?.allowlistedPreExistingScripts || {};
    for (const [scriptName, scriptValue] of Object.entries(scripts)) {
      if (typeof scriptValue !== 'string') continue;
      if (/\brm\s+-[^\s]*r[^\s]*f|\brm\s+-rf\b|\brm\s+-fr\b/i.test(scriptValue)) {
        if (allowlist[scriptName] !== scriptValue) {
          errors.push(`[prohibited_unsafe_operations] Script "${scriptName}" contains disallowed destructive rm -rf command.`);
        }
      }
      for (const pat of UNSAFE_SCRIPT_PATTERNS) {
        if (pat.re.test(scriptValue)) {
          errors.push(`[prohibited_unsafe_operations] Script "${scriptName}" matched prohibited pattern: ${pat.id}`);
        }
      }
    }

    // 6. missing_tools_honesty
    const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const installedNames = new Set(installedTools.map((t) => t && t.name));
    for (const mt of missingTools) {
      if (!mt || typeof mt.name !== 'string') continue;
      if (mt.installed === true) {
        errors.push(`[missing_tools_honesty] missingTools entry ${mt.name} must have installed=false.`);
      }
      if (installedNames.has(mt.name)) {
        errors.push(`[missing_tools_honesty] Tool ${mt.name} appears in both installedTools and missingTools.`);
      }
      if (mt.name in allDeps) {
        errors.push(`[missing_tools_honesty] Tool ${mt.name} is declared in package.json but still listed in missingTools.`);
      }
    }
  }

  // 3. lockfile_and_manager_hygiene
  const authoritativeLockfile = runtime?.lockfilePolicy?.authoritativeLockfile ?? 'bun.lock';
  if (!fs.existsSync(path.join(root, authoritativeLockfile))) {
    errors.push(`[lockfile_and_manager_hygiene] Missing authoritative lockfile: ${authoritativeLockfile}`);
  }
  const prohibitedLockfiles = runtime?.lockfilePolicy?.prohibitedCompetingLockfiles ?? [
    'package-lock.json',
    'yarn.lock',
    'pnpm-lock.yaml',
  ];
  for (const lf of prohibitedLockfiles) {
    if (fs.existsSync(path.join(root, lf))) {
      errors.push(`[lockfile_and_manager_hygiene] Competing lockfile detected: ${lf} (authoritative is ${authoritativeLockfile}).`);
    }
  }

  // 4. required_tools_availability
  const requiredNodeMajor = runtime?.node?.requiredMajor;
  const activeNodeMajor = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (Number.isInteger(requiredNodeMajor) && activeNodeMajor < requiredNodeMajor) {
    errors.push(`[required_tools_availability] Active Node.js major (${activeNodeMajor}) is below required major (${requiredNodeMajor}).`);
  }

  const nodeModulesDir = path.join(root, 'node_modules');
  const checkBins = fs.existsSync(nodeModulesDir);
  if (checkBins) {
    const binDir = path.join(nodeModulesDir, '.bin');
    for (const tool of installedTools) {
      if (!tool || typeof tool.bin !== 'string') continue;
      if (tool.installed !== true) {
        errors.push(`[required_tools_availability] installedTools entry ${tool.name} must have installed=true.`);
        continue;
      }
      if (!fs.existsSync(path.join(binDir, tool.bin))) {
        errors.push(`[required_tools_availability] Required tool binary missing from node_modules/.bin: ${tool.bin} (${tool.name})`);
      }
    }
  }

  if (missingTools.length > 0) {
    warnings.push(`TOOLCHAIN_MISSING_TOOLS: ${missingTools.map((m) => m.name).join(', ')} not installed (recorded honestly).`);
  }
  if (gaps.length > 0) {
    warnings.push(`TOOLCHAIN_OPEN_GAPS: ${gaps.length} open toolchain gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    registryVersion: registry.registryVersion ?? null,
    stats,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateToolchain(args);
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
      `[verify-toolchain] ok=${result.ok} categories=${s.categoryCount} commands=${s.commandCount} verifyScripts=${s.verifyScriptCount} installedTools=${s.installedToolCount} missingTools=${s.missingToolCount} legacyTests=${s.legacyTestFileCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
