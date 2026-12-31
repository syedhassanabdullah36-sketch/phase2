/**
 * DISTROVA F1.04 — Zero-Dependency Module Ownership & Responsibility Validator.
 *
 * Validates docs/module-ownership-registry.json against actual repository files,
 * F1.03 docs/architecture-boundary-policy.json, canonical 5-domain boundaries,
 * authoritative data ownership uniqueness, API provider/consumer evidence, and
 * non-fabricated owner handles.
 *
 * Usage:
 *   node scripts/verify-ownership.mjs
 *   node scripts/verify-ownership.mjs --json
 *   node scripts/verify-ownership.mjs --root <path> [--registry <path>] [--policy <path>] [--json] [--skip-coverage] [--skip-policy]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

const REQUIRED_MODULE_FIELDS = [
  'id',
  'name',
  'paths',
  'implementationStatus',
  'ownerRole',
  'ownerHandle',
  'responsibility',
  'authoritativeData',
  'publicInterfaces',
  'permittedDependencies',
  'sharedContractOwnership',
  'exclusions',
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
  let registryPath = null;
  let policyPath = null;
  let json = false;
  let skipCoverage = false;
  let skipPolicy = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--skip-coverage') skipCoverage = true;
    else if (arg === '--skip-policy') skipPolicy = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--registry') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --registry');
      registryPath = path.resolve(next);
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
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    policyPath: policyPath ?? path.join(root, 'docs/architecture-boundary-policy.json'),
    json,
    skipCoverage,
    skipPolicy,
  };
}

function walkFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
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

function layerForPath(relPath) {
  if (relPath.startsWith('src/shared')) return 'src/shared';
  if (relPath.startsWith('src/components')) return 'src/components';
  if (relPath.startsWith('src/services')) return 'src/services';
  if (relPath.startsWith('src/')) return 'src/app';
  if (relPath.startsWith('server/modules/')) {
    const rest = relPath.slice('server/modules/'.length).replace(/\/+$/, '');
    if (rest === 'index.ts' || rest === 'boundaryFactory.ts') return 'server/modules/_root';
    return `server/modules/${rest.split('/')[0]}`;
  }
  if (relPath.startsWith('server/db')) return 'server/db';
  if (relPath.startsWith('server/sales')) return 'server/sales';
  if (relPath.startsWith('server/warehouse')) return 'server/warehouse';
  if (relPath === 'server.ts' || relPath === 'server/app.ts') return 'server/entry';
  if (relPath.startsWith('server/')) return 'server/infra';
  return 'other';
}

function isPathCovered(filePath, declaredPaths) {
  return declaredPaths.some((p) => {
    const norm = p.replace(/\/+$/, '');
    return filePath === norm || filePath.startsWith(`${norm}/`);
  });
}

function isForbiddenDeclaredDependency(sourceMod, targetMod) {
  const srcLayers = new Set((sourceMod.paths || []).map(layerForPath));
  const tgtLayers = new Set((targetMod.paths || []).map(layerForPath));
  const srcIsShared = srcLayers.has('src/shared');
  const srcIsClient = srcLayers.has('src/components') || srcLayers.has('src/services') || srcLayers.has('src/app');
  const srcIsServices = srcLayers.has('src/services');
  const tgtIsServer = [...tgtLayers].some((l) => l.startsWith('server/'));
  const tgtIsComponentsOrApp = tgtLayers.has('src/components') || tgtLayers.has('src/app');

  if (srcIsShared && !([...tgtLayers].every((l) => l === 'src/shared'))) {
    return `shared module "${sourceMod.id}" cannot depend on non-shared module "${targetMod.id}"`;
  }
  if (srcIsClient && tgtIsServer) {
    return `client module "${sourceMod.id}" cannot declare dependency on server module "${targetMod.id}"`;
  }
  if (srcIsServices && tgtIsComponentsOrApp) {
    return `services module "${sourceMod.id}" cannot reverse-depend on UI module "${targetMod.id}"`;
  }
  if ([...srcLayers].some((l) => l.startsWith('server/')) && (tgtIsComponentsOrApp || tgtLayers.has('src/services'))) {
    return `server module "${sourceMod.id}" cannot depend on client module "${targetMod.id}"`;
  }
  const srcDomainLayers = [...srcLayers].filter((l) => l.startsWith('server/modules/') && l !== 'server/modules/_root');
  const tgtDomainLayers = [...tgtLayers].filter((l) => l.startsWith('server/modules/') && l !== 'server/modules/_root');
  if (srcDomainLayers.length > 0 && tgtDomainLayers.length > 0) {
    for (const sd of srcDomainLayers) {
      for (const td of tgtDomainLayers) {
        if (sd !== td) {
          return `cross-domain runtime dependency declaration from "${sourceMod.id}" (${sd}) to "${targetMod.id}" (${td}) is forbidden`;
        }
      }
    }
  }
  return null;
}

export function validateOwnership({ root, registryPath, policyPath, skipCoverage = false, skipPolicy = false }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(registryPath)) {
    return {
      ok: false,
      root,
      registryVersion: null,
      checks: [{ name: 'registry_exists', ok: false, detail: `Registry not found: ${registryPath}` }],
      errors: [`Registry not found: ${registryPath}`],
      warnings: [],
      stats: { moduleCount: 0, apiRelationshipCount: 0, unresolvedCount: 0 },
    };
  }

  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      root,
      registryVersion: null,
      checks: [{ name: 'registry_json', ok: false, detail: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` }],
      errors: [`Invalid JSON in ${registryPath}`],
      warnings: [],
      stats: { moduleCount: 0, apiRelationshipCount: 0, unresolvedCount: 0 },
    };
  }

  const modules = Array.isArray(registry.modules) ? registry.modules : [];
  const canonicalDomains = new Set(Array.isArray(registry.canonicalDomainIds) ? registry.canonicalDomainIds : []);
  const apiRelationships = Array.isArray(registry.apiRelationships) ? registry.apiRelationships : [];
  const unresolvedOwnership = Array.isArray(registry.unresolvedOwnership) ? registry.unresolvedOwnership : [];

  // 1. Required fields & unique module IDs
  const schemaIssues = [];
  const moduleById = new Map();
  for (const mod of modules) {
    if (!mod || typeof mod !== 'object') {
      schemaIssues.push('module entry must be an object');
      continue;
    }
    for (const field of REQUIRED_MODULE_FIELDS) {
      if (mod[field] === undefined || mod[field] === null) {
        schemaIssues.push(`module "${mod.id || '(unknown)'}" missing required field "${field}"`);
      }
    }
    if (typeof mod.id !== 'string' || !mod.id.trim()) {
      schemaIssues.push('module has empty id');
      continue;
    }
    if (moduleById.has(mod.id)) {
      schemaIssues.push(`duplicate module id "${mod.id}"`);
    } else {
      moduleById.set(mod.id, mod);
    }
    if (mod.domainId !== null && mod.domainId !== undefined && !canonicalDomains.has(mod.domainId)) {
      schemaIssues.push(`module "${mod.id}" references unknown domainId "${String(mod.domainId)}"`);
    }
    if (!Array.isArray(mod.paths) || mod.paths.length === 0) {
      schemaIssues.push(`module "${mod.id}" must declare at least one path`);
    }
  }
  record(
    'registry_schema_and_ids',
    schemaIssues.length === 0 && modules.length > 0,
    schemaIssues.length === 0 && modules.length > 0
      ? `${modules.length} unique module ownership records valid.`
      : schemaIssues.length > 0
        ? schemaIssues.join('; ')
        : 'Registry contains zero modules.',
  );

  // 2. Owner handle integrity (zero fabricated/AI/placeholder handles)
  const ownerIssues = [];
  let pendingHandleCount = 0;
  for (const mod of modules) {
    const handle = typeof mod.ownerHandle === 'string' ? mod.ownerHandle.trim() : '';
    if (!handle) {
      ownerIssues.push(`module "${mod.id}" has empty ownerHandle`);
      continue;
    }
    if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
      continue;
    }
    if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`module "${mod.id}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${modules.length} modules awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 3. Declared paths exist on disk & zero unowned source files
  const pathIssues = [];
  const allDeclaredPaths = [];
  for (const mod of modules) {
    for (const rel of Array.isArray(mod.paths) ? mod.paths : []) {
      allDeclaredPaths.push(rel);
      if (!fs.existsSync(path.join(root, rel))) {
        pathIssues.push(`module "${mod.id}" declares non-existent path "${rel}"`);
      }
    }
  }
  if (!skipCoverage) {
    const diskFiles = [
      ...walkFiles(path.join(root, 'src'), root),
      ...walkFiles(path.join(root, 'server'), root),
      ...(fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : []),
    ].sort();
    const unowned = diskFiles.filter((f) => !isPathCovered(f, allDeclaredPaths));
    if (unowned.length > 0) {
      pathIssues.push(`unowned source file(s) not covered by any module record: ${unowned.slice(0, 10).join(', ')}${unowned.length > 10 ? ` (+${unowned.length - 10} more)` : ''}`);
    }
  }
  record(
    'paths_exist_and_covered',
    pathIssues.length === 0,
    pathIssues.length === 0
      ? 'All declared module paths exist and every source file under src/ and server/ is covered.'
      : pathIssues.join('; '),
  );

  // 4. Authoritative data ownership uniqueness (zero conflicting owners)
  const dataOwnerMap = new Map();
  const dataIssues = [];
  for (const mod of modules) {
    for (const item of Array.isArray(mod.authoritativeData) ? mod.authoritativeData : []) {
      if (!item || typeof item.key !== 'string' || !item.key.trim()) {
        dataIssues.push(`module "${mod.id}" has invalid authoritativeData entry`);
        continue;
      }
      const existing = dataOwnerMap.get(item.key);
      if (existing) {
        dataIssues.push(`conflicting authoritative data ownership for "${item.key}": claimed by both "${existing}" and "${mod.id}"`);
      } else {
        dataOwnerMap.set(item.key, mod.id);
      }
    }
  }
  record(
    'unique_data_ownership',
    dataIssues.length === 0,
    dataIssues.length === 0
      ? `${dataOwnerMap.size} unique authoritative/contract data keys have single explicit owners.`
      : dataIssues.join('; '),
  );

  // 5. Permitted dependency declarations are known & respect boundary directions
  const depIssues = [];
  for (const mod of modules) {
    for (const depId of Array.isArray(mod.permittedDependencies) ? mod.permittedDependencies : []) {
      if (depId === mod.id) {
        depIssues.push(`module "${mod.id}" declares self-dependency`);
        continue;
      }
      const target = moduleById.get(depId);
      if (!target) {
        depIssues.push(`module "${mod.id}" declares unknown permittedDependency "${depId}"`);
        continue;
      }
      const violation = isForbiddenDeclaredDependency(mod, target);
      if (violation) {
        depIssues.push(violation);
      }
    }
  }
  record(
    'permitted_dependencies_valid',
    depIssues.length === 0,
    depIssues.length === 0
      ? 'All declared permittedDependencies resolve to known modules and respect layer/domain directions.'
      : depIssues.join('; '),
  );

  // 6. API provider/consumer relationships are evidenced on disk
  const apiIssues = [];
  const seenMounts = new Set();
  for (const rel of apiRelationships) {
    if (!rel || typeof rel.mountPath !== 'string' || !rel.mountPath.startsWith('/api/')) {
      apiIssues.push(`invalid API mountPath "${String(rel?.mountPath)}"`);
      continue;
    }
    if (seenMounts.has(rel.mountPath)) {
      apiIssues.push(`duplicate API mountPath "${rel.mountPath}"`);
    }
    seenMounts.add(rel.mountPath);
    if (!moduleById.has(rel.providerModuleId)) {
      apiIssues.push(`API "${rel.mountPath}" references unknown providerModuleId "${rel.providerModuleId}"`);
    }
    for (const consumerId of Array.isArray(rel.consumerModuleIds) ? rel.consumerModuleIds : []) {
      if (!moduleById.has(consumerId)) {
        apiIssues.push(`API "${rel.mountPath}" references unknown consumerModuleId "${consumerId}"`);
      }
    }
    const evPath = rel.evidenceFile ? path.join(root, rel.evidenceFile) : null;
    if (!evPath || !fs.existsSync(evPath)) {
      apiIssues.push(`API "${rel.mountPath}" evidenceFile missing: "${String(rel.evidenceFile)}"`);
    } else {
      const evText = fs.readFileSync(evPath, 'utf8');
      const expectedToken = rel.mountPath === '/api/health' ? '/health' : rel.mountPath;
      if (!evText.includes(expectedToken)) {
        apiIssues.push(`API "${rel.mountPath}" not evidenced in ${rel.evidenceFile}`);
      }
    }
  }
  record(
    'api_relationships_evidenced',
    apiIssues.length === 0,
    apiIssues.length === 0
      ? `All ${apiRelationships.length} API provider/consumer entries reference valid modules and verified mount evidence.`
      : apiIssues.join('; '),
  );

  // 7. Alignment with F1.03 architecture boundary policy exceptions & baseline debt
  if (!skipPolicy) {
    const policyIssues = [];
    if (!fs.existsSync(policyPath)) {
      policyIssues.push(`missing F1.03 policy file: ${policyPath}`);
    } else {
      const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
      const approvedIds = new Set((policy.approvedExceptions || []).map((e) => e.id));
      const baselineIds = new Set((policy.baselineViolations || []).map((b) => b.id));
      for (const mod of modules) {
        for (const ae of Array.isArray(mod.approvedTypeExceptions) ? mod.approvedTypeExceptions : []) {
          if (!approvedIds.has(ae)) {
            policyIssues.push(`module "${mod.id}" references unknown approvedTypeException "${ae}"`);
          }
        }
        for (const be of Array.isArray(mod.baselineDebt) ? mod.baselineDebt : []) {
          if (!baselineIds.has(be)) {
            policyIssues.push(`module "${mod.id}" references unknown baselineDebt "${be}"`);
          }
        }
      }
    }
    record(
      'f103_policy_alignment',
      policyIssues.length === 0,
      policyIssues.length === 0
        ? 'All referenced approved exceptions (AE-*) and baseline debt (BE-*) align with F1.03 policy.'
        : policyIssues.join('; '),
    );
  }

  return {
    ok: errors.length === 0,
    root,
    registryVersion: registry.registryVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      moduleCount: modules.length,
      dataKeyCount: dataOwnerMap.size,
      apiRelationshipCount: apiRelationships.length,
      unresolvedCount: unresolvedOwnership.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateOwnership(args);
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
      `[verify-ownership] ok=${result.ok} modules=${result.stats.moduleCount} dataKeys=${result.stats.dataKeyCount} apis=${result.stats.apiRelationshipCount} unresolved=${result.stats.unresolvedCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
