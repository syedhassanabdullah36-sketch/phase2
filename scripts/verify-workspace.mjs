/**
 * DISTROVA F1.01 — Deterministic Repository & Workspace Foundation Validator.
 *
 * Pure zero-dependency Node.js check (compatible with Node 22+, ESM).
 * Verifies single-package modular-monolith layout, absence of conflicting
 * workspace/config files, TypeScript & Vite alias alignment, script targets,
 * .env.example safety, test-discovery hygiene, and preserved boundaries.
 *
 * Usage:
 *   node scripts/verify-workspace.mjs
 *   node scripts/verify-workspace.mjs --json
 *   node scripts/verify-workspace.mjs --root <path> [--json] [--skip-boundaries]
 */

import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_DIRS = [
  'src',
  'src/shared',
  'src/components',
  'src/services',
  'server',
  'server/db',
  'server/modules',
  'tests',
  'scripts',
  'docs',
];

const REQUIRED_FILES = [
  'package.json',
  'tsconfig.json',
  'vite.config.ts',
  'metadata.json',
  'index.html',
  '.gitignore',
  '.env.example',
  '.editorconfig',
];

const CONFLICTING_WORKSPACE_FILES = [
  'pnpm-workspace.yaml',
  'lerna.json',
  'nx.json',
  'turbo.json',
  'rush.json',
  '.yarnrc',
  '.yarnrc.yml',
];

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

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

function readJsonSafe(filePath, label, errors) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    errors.push(`Invalid JSON in ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function validateWorkspace({ root, skipBoundaries }) {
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

  // 1. Required directories
  const missingDirs = REQUIRED_DIRS.filter((d) => {
    const full = path.join(root, d);
    return !fs.existsSync(full) || !fs.statSync(full).isDirectory();
  });
  record(
    'required_directories',
    missingDirs.length === 0,
    missingDirs.length === 0
      ? `All ${REQUIRED_DIRS.length} required directories present.`
      : `Missing required directories: ${missingDirs.join(', ')}`,
  );

  // 2. Required root files
  const missingFiles = REQUIRED_FILES.filter((f) => {
    const full = path.join(root, f);
    return !fs.existsSync(full) || !fs.statSync(full).isFile();
  });
  record(
    'required_root_files',
    missingFiles.length === 0,
    missingFiles.length === 0
      ? `All ${REQUIRED_FILES.length} required root config files present.`
      : `Missing required root files: ${missingFiles.join(', ')}`,
  );

  // 3. Conflicting workspace/config definitions
  const allFiles = walkFiles(root, root).sort();
  const nestedPackages = allFiles.filter((f) => f !== 'package.json' && path.posix.basename(f) === 'package.json');
  const duplicateTsconfigs = allFiles.filter((f) => /^tsconfig.*\.json$/.test(path.posix.basename(f)) && f !== 'tsconfig.json');
  const duplicateViteConfigs = allFiles.filter((f) => /^vite\.config\./.test(path.posix.basename(f)) && f !== 'vite.config.ts');
  const conflictingManifests = CONFLICTING_WORKSPACE_FILES.filter((f) => fs.existsSync(path.join(root, f)));

  const conflicts = [
    ...nestedPackages.map((f) => `nested package.json: ${f}`),
    ...duplicateTsconfigs.map((f) => `extra tsconfig: ${f}`),
    ...duplicateViteConfigs.map((f) => `extra vite config: ${f}`),
    ...conflictingManifests.map((f) => `conflicting workspace file: ${f}`),
  ];
  record(
    'no_conflicting_configs',
    conflicts.length === 0,
    conflicts.length === 0
      ? 'Single root package.json, tsconfig.json, and vite.config.ts with zero conflicting workspace manifests.'
      : conflicts.join('; '),
  );

  // 4. package.json validation
  const pkgPath = path.join(root, 'package.json');
  const pkg = fs.existsSync(pkgPath) ? readJsonSafe(pkgPath, 'package.json', errors) : null;
  if (pkg) {
    const pkgIssues = [];
    if (pkg.private !== true) pkgIssues.push('expected "private": true');
    if (pkg.type !== 'module') pkgIssues.push('expected "type": "module"');
    const requiredScripts = ['dev', 'build', 'start', 'lint', 'test', 'test:all', 'verify:workspace'];
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    for (const key of requiredScripts) {
      if (typeof scripts[key] !== 'string' || scripts[key].trim().length === 0) {
        pkgIssues.push(`missing script "${key}"`);
      }
    }
    const targetFiles = ['server.ts', 'scripts/run-all-tests.mjs', 'scripts/verify-workspace.mjs'];
    for (const rel of targetFiles) {
      if (!fs.existsSync(path.join(root, rel))) {
        pkgIssues.push(`missing script target file "${rel}"`);
      }
    }
    if (pkg.workspaces !== undefined) {
      pkgIssues.push('unexpected "workspaces" field conflicts with single-package modular monolith layout');
    }
    record(
      'package_json_valid',
      pkgIssues.length === 0,
      pkgIssues.length === 0 ? 'package.json scripts, module type, and target files verified.' : pkgIssues.join('; '),
    );
  }

  // 5. tsconfig.json & vite.config.ts alias parity
  const tscPath = path.join(root, 'tsconfig.json');
  const vitePath = path.join(root, 'vite.config.ts');
  const tsc = fs.existsSync(tscPath) ? readJsonSafe(tscPath, 'tsconfig.json', errors) : null;
  if (tsc) {
    const co = tsc.compilerOptions && typeof tsc.compilerOptions === 'object' ? tsc.compilerOptions : {};
    const tscIssues = [];
    if (co.strict !== true) tscIssues.push('compilerOptions.strict must be true');
    if (co.noEmit !== true) tscIssues.push('compilerOptions.noEmit must be true');
    if (co.allowImportingTsExtensions !== true) {
      tscIssues.push('compilerOptions.allowImportingTsExtensions must be true');
    }
    const atPath = co.paths && Array.isArray(co.paths['@/*']) ? co.paths['@/*'] : null;
    if (!atPath || atPath.length !== 1 || atPath[0] !== './*') {
      tscIssues.push('compilerOptions.paths["@/*"] must equal ["./*"]');
    }
    const includes = Array.isArray(tsc.include) ? tsc.include : [];
    for (const entry of includes) {
      if (!fs.existsSync(path.join(root, entry))) {
        tscIssues.push(`tsconfig include target missing: ${entry}`);
      }
    }
    if (fs.existsSync(vitePath)) {
      const viteText = fs.readFileSync(vitePath, 'utf8');
      if (!/['"]@['"]\s*:\s*path\.resolve\(__dirname,\s*['"]\.['"]\)/.test(viteText)) {
        tscIssues.push('vite.config.ts resolve.alias["@"] does not match tsconfig.json paths["@/*"] -> ["./*"]');
      }
    }
    record(
      'tsconfig_vite_alignment',
      tscIssues.length === 0,
      tscIssues.length === 0
        ? 'tsconfig.json options, include paths, and vite.config.ts "@" alias align.'
        : tscIssues.join('; '),
    );
  }

  // 6. .env.example safety (no secret values committed)
  const envExamplePath = path.join(root, '.env.example');
  if (fs.existsSync(envExamplePath)) {
    const lines = fs.readFileSync(envExamplePath, 'utf8').split(/\r?\n/);
    const nonEmptyKeys = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) {
        nonEmptyKeys.push(`malformed line "${line}"`);
        continue;
      }
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (val.length > 0) {
        nonEmptyKeys.push(`${key} has non-empty value`);
      }
    }
    record(
      'env_example_clean',
      nonEmptyKeys.length === 0,
      nonEmptyKeys.length === 0
        ? '.env.example contains keys only with zero secret values.'
        : `.env.example safety issue: ${nonEmptyKeys.join('; ')}`,
    );
  }

  // 7. Test discovery hygiene
  const testsDir = path.join(root, 'tests');
  const discoveredTests = fs.existsSync(testsDir)
    ? fs.readdirSync(testsDir).filter((f) => f.endsWith('.test.ts')).sort()
    : [];
  const strayTests = allFiles.filter(
    (f) => f.endsWith('.test.ts') && !f.startsWith('tests/'),
  );
  record(
    'test_discovery_hygiene',
    discoveredTests.length > 0 && strayTests.length === 0,
    discoveredTests.length === 0
      ? 'No tests/*.test.ts files discovered.'
      : strayTests.length > 0
        ? `Stray test files outside tests/: ${strayTests.join(', ')}`
        : `${discoveredTests.length} test files cleanly isolated in tests/.`,
  );

  // 8. Preserved architectural boundaries (skipped only for minimal temp fixtures)
  if (!skipBoundaries) {
    const boundaryIssues = [];
    const dcPath = path.join(root, 'src/shared/deliveryContracts.ts');
    if (!fs.existsSync(dcPath)) {
      boundaryIssues.push('missing src/shared/deliveryContracts.ts');
    } else if (!/DELIVERY_LOCK_SUB_TIER\s*=\s*['"]5\.75['"]/.test(fs.readFileSync(dcPath, 'utf8'))) {
      boundaryIssues.push("DELIVERY_LOCK_SUB_TIER !== '5.75'");
    }
    const idxPath = path.join(root, 'src/shared/index.ts');
    if (!fs.existsSync(idxPath)) {
      boundaryIssues.push('missing src/shared/index.ts');
    }
    const uowPath = path.join(root, 'server/db/unitOfWork.ts');
    if (!fs.existsSync(uowPath)) {
      boundaryIssues.push('missing server/db/unitOfWork.ts');
    } else if (!/realPostgresVerified\s*[:=]\s*false/.test(fs.readFileSync(uowPath, 'utf8'))) {
      boundaryIssues.push('server/db/unitOfWork.ts realPostgresVerified is not false');
    }
    const domainsPath = path.join(root, 'src/shared/domains.ts');
    if (!fs.existsSync(domainsPath)) {
      boundaryIssues.push('missing src/shared/domains.ts');
    }
    record(
      'preserved_boundaries',
      boundaryIssues.length === 0,
      boundaryIssues.length === 0
        ? 'Shared barrel, 5-domain manifest, P8 delivery lock 5.75, and unitOfWork status preserved.'
        : boundaryIssues.join('; '),
    );
  }

  // Informational observations (never silently changed)
  const hasGit = fs.existsSync(path.join(root, '.git'));
  const hasBunLock = fs.existsSync(path.join(root, 'bun.lock'));
  const hasNpmLock = fs.existsSync(path.join(root, 'package-lock.json'));
  const hasPnpmLock = fs.existsSync(path.join(root, 'pnpm-lock.yaml'));
  const hasYarnLock = fs.existsSync(path.join(root, 'yarn.lock'));
  const lockfiles = [
    hasBunLock && 'bun.lock',
    hasNpmLock && 'package-lock.json',
    hasPnpmLock && 'pnpm-lock.yaml',
    hasYarnLock && 'yarn.lock',
  ].filter(Boolean);

  if (!hasGit) warnings.push('NO_GIT_REPO: .git directory absent (tracked via IR-00.02 OD-IR-10).');
  if (hasBunLock && !hasNpmLock) {
    warnings.push('LOCKFILE_ALIGNMENT: bun.lock present without package-lock.json (tracked via IR-00.02 OD-IR-08).');
  }
  if (lockfiles.length > 1) {
    warnings.push(`MULTIPLE_LOCKFILES: ${lockfiles.join(', ')} (resolve via OD-IR-08).`);
  }

  return {
    ok: errors.length === 0,
    root,
    checks,
    errors,
    warnings,
    info: {
      hasGit,
      lockfiles,
      discoveredTestCount: discoveredTests.length,
      nestedPackageCount: nestedPackages.length,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateWorkspace(args);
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
      `[verify-workspace] ok=${result.ok} checks=${result.checks.length} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

main();
