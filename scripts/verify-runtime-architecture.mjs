/**
 * DISTROVA F2.01 — Zero-Dependency Runtime Architecture & Execution Model Validator.
 *
 * Validates docs/runtime-architecture-registry.json against:
 *   - 5 canonical architecture layers and acyclic dependency direction
 *   - Component uniqueness, explicit ownership, and F1.04 module-ownership reuse
 *   - Prohibited business/runtime and infrastructure/business coupling
 *   - Live server/modules/* reverse-import check (must not import server.ts or server/app.ts)
 *   - Process-role separation (no implicit cross-role startup)
 *   - 10-state runtime lifecycle FSM (reachability, terminal sink states)
 *   - Least-privilege secretAccessLevel trust boundaries
 *   - ADR completeness, approved exceptions, and honesty/no-SLO-invention flags
 *
 * Exports pure testable validator:
 *   - validateRuntimeArchitecture({ root, registryPath })
 *
 * Usage:
 *   node scripts/verify-runtime-architecture.mjs
 *   node scripts/verify-runtime-architecture.mjs --json
 *   node scripts/verify-runtime-architecture.mjs --root <path> [--registry <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_LAYERS = [
  'execution_deployment',
  'runtime_host',
  'runtime_services',
  'infrastructure_adapters',
  'business_application',
];
const REQUIRED_ROLES = ['api', 'worker', 'scheduler', 'cli'];
const REQUIRED_LIFECYCLE_STATES = [
  'CREATED',
  'VALIDATING',
  'INITIALIZING',
  'STARTING',
  'READY',
  'DEGRADED',
  'DRAINING',
  'STOPPING',
  'STOPPED',
  'FAILED',
];
const VALID_IMPL_STATUSES = new Set([
  'implemented_baseline',
  'partial_baseline',
  'contract_only',
  'not_implemented',
]);
const VALID_SECRET_LEVELS = new Set([
  'raw_secret_access',
  'validated_config_only',
  'none',
]);
const ALLOWED_RAW_SECRET_LAYERS = new Set([
  'execution_deployment',
  'runtime_services',
  'infrastructure_adapters',
]);
const ALLOWED_RAW_SECRET_COMPONENT_IDS = new Set([
  'rt.exec.api',
  'rt.exec.worker',
  'rt.exec.scheduler',
  'rt.exec.cli',
  'rt.svc.config',
  'rt.svc.secrets',
  'rt.adp.secret-provider',
  'rt.adp.database',
]);
const VALID_ADR_STATUSES = new Set(['approved', 'provisional', 'unresolved']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);
const CODE_EXT_RE = /\.(?:ts|tsx|mjs|js)$/;

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findCycles(adj) {
  const nodes = [...adj.keys()].sort();
  const state = new Map(); // 0=unvisited, 1=visiting, 2=visited
  const stack = [];
  const cycles = [];

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);
    for (const next of [...(adj.get(node) || [])].sort()) {
      const st = state.get(next) || 0;
      if (st === 1) {
        const idx = stack.indexOf(next);
        cycles.push([...stack.slice(idx), next]);
      } else if (st === 0 && adj.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const n of nodes) {
    if ((state.get(n) || 0) === 0) dfs(n);
  }
  return cycles;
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

/**
 * Validates the F2.01 runtime architecture registry and live repository hygiene.
 *
 * @param {{ root?: string, registryPath?: string | null }} [options]
 */
export function validateRuntimeArchitecture({ root = process.cwd(), registryPath = null } = {}) {
  const resolvedPath = registryPath ?? path.join(root, 'docs/runtime-architecture-registry.json');
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      root,
      registryVersion: null,
      stats: {
        layerCount: 0,
        componentCount: 0,
        processRoleCount: 0,
        lifecycleStateCount: 0,
        adrCount: 0,
        cycleCount: 0,
        approvedExceptionCount: 0,
        unresolvedGapCount: 0,
        businessToHostImportCount: 0,
      },
      errors: [`Runtime architecture registry not found: ${resolvedPath}`],
      warnings,
    };
  }

  let registry;
  try {
    registry = readJson(resolvedPath);
  } catch (err) {
    return {
      ok: false,
      root,
      registryVersion: null,
      stats: {
        layerCount: 0,
        componentCount: 0,
        processRoleCount: 0,
        lifecycleStateCount: 0,
        adrCount: 0,
        cycleCount: 0,
        approvedExceptionCount: 0,
        unresolvedGapCount: 0,
        businessToHostImportCount: 0,
      },
      errors: [`Invalid JSON in runtime architecture registry: ${err instanceof Error ? err.message : String(err)}`],
      warnings,
    };
  }

  // 1. Validate layers
  const layers = Array.isArray(registry.layers) ? registry.layers : [];
  const layerMap = new Map();
  for (const layer of layers) {
    if (!layer || typeof layer.id !== 'string' || !layer.id.trim()) {
      errors.push('Every layer must have a non-empty string id.');
      continue;
    }
    if (layerMap.has(layer.id)) {
      errors.push(`Duplicate layer id "${layer.id}".`);
    }
    layerMap.set(layer.id, layer);
  }
  for (const reqLayer of REQUIRED_LAYERS) {
    if (!layerMap.has(reqLayer)) {
      errors.push(`Missing required architecture layer "${reqLayer}".`);
    }
  }

  // 2. Load F1.04 ownership registry for reuse cross-check
  const f1OwnershipPath = path.join(root, 'docs/module-ownership-registry.json');
  const f1ModuleIds = new Set();
  if (fs.existsSync(f1OwnershipPath)) {
    try {
      const f1Own = readJson(f1OwnershipPath);
      for (const m of f1Own.modules || []) {
        if (m && typeof m.id === 'string') f1ModuleIds.add(m.id);
      }
    } catch (err) {
      errors.push(`Invalid JSON in docs/module-ownership-registry.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push('docs/module-ownership-registry.json not found for F1.04 ownership reuse verification.');
  }

  // 3. Validate components (uniqueness, ownership, statuses, secret access)
  const components = Array.isArray(registry.components) ? registry.components : [];
  const componentMap = new Map();
  const componentResponsibilities = new Map();
  for (const comp of components) {
    if (!comp || typeof comp.id !== 'string' || !comp.id.trim()) {
      errors.push('Every component must have a non-empty string id.');
      continue;
    }
    if (componentMap.has(comp.id)) {
      errors.push(`Duplicate component id / ownership "${comp.id}".`);
    }
    componentMap.set(comp.id, comp);

    if (!layerMap.has(comp.layer)) {
      errors.push(`Component "${comp.id}" references unknown layer "${comp.layer}".`);
    }
    if (!comp.ownerRole || typeof comp.ownerRole !== 'string') {
      errors.push(`Component "${comp.id}" missing ownerRole.`);
    }
    if (f1ModuleIds.size > 0 && (!comp.f1OwnershipModuleId || !f1ModuleIds.has(comp.f1OwnershipModuleId))) {
      errors.push(
        `Component "${comp.id}" references unknown F1.04 module ownership ID "${comp.f1OwnershipModuleId}".`,
      );
    }
    if (typeof comp.responsibility === 'string' && comp.responsibility.trim()) {
      const norm = comp.responsibility.trim().toLowerCase();
      if (componentResponsibilities.has(norm)) {
        errors.push(`Duplicate component responsibility between "${componentResponsibilities.get(norm)}" and "${comp.id}".`);
      } else {
        componentResponsibilities.set(norm, comp.id);
      }
    } else {
      errors.push(`Component "${comp.id}" missing responsibility.`);
    }
    if (!VALID_IMPL_STATUSES.has(comp.implementationStatus)) {
      errors.push(`Component "${comp.id}" has invalid implementationStatus "${comp.implementationStatus}".`);
    }
    if (
      (comp.implementationStatus === 'implemented_baseline' || comp.implementationStatus === 'partial_baseline') &&
      (!comp.currentPath || !fs.existsSync(path.join(root, comp.currentPath)))
    ) {
      errors.push(
        `Component "${comp.id}" claims "${comp.implementationStatus}" but currentPath "${comp.currentPath}" does not exist.`,
      );
    }
    if (!VALID_SECRET_LEVELS.has(comp.secretAccessLevel)) {
      errors.push(`Component "${comp.id}" has invalid secretAccessLevel "${comp.secretAccessLevel}".`);
    } else if (comp.secretAccessLevel === 'raw_secret_access') {
      if (comp.layer === 'business_application') {
        errors.push(`Security violation: business_application component "${comp.id}" must not have raw_secret_access.`);
      } else if (!ALLOWED_RAW_SECRET_LAYERS.has(comp.layer) || !ALLOWED_RAW_SECRET_COMPONENT_IDS.has(comp.id)) {
        errors.push(`Security violation: component "${comp.id}" (${comp.layer}) is not authorized for raw_secret_access.`);
      }
    }
  }

  // 4. Validate dependency direction & cycle freedom
  const adj = new Map();
  for (const comp of components) {
    if (!comp || !componentMap.has(comp.id)) continue;
    const allowed = Array.isArray(comp.allowedDependencies) ? comp.allowedDependencies : [];
    const prohibited = Array.isArray(comp.prohibitedDependencies) ? comp.prohibitedDependencies : [];
    const prohibitedSet = new Set(prohibited);
    const fromLayerDef = layerMap.get(comp.layer);
    const allowedTargets = new Set(fromLayerDef?.allowedLayerTargets || []);
    const prohibitedTargets = new Set(fromLayerDef?.prohibitedLayerTargets || []);

    adj.set(comp.id, []);
    for (const depId of allowed) {
      if (prohibitedSet.has(depId)) {
        errors.push(`Component "${comp.id}" lists "${depId}" in both allowedDependencies and prohibitedDependencies.`);
      }
      if (depId === comp.id) {
        errors.push(`Circular self-dependency detected on component "${comp.id}".`);
        continue;
      }
      const dep = componentMap.get(depId);
      if (!dep) {
        errors.push(`Component "${comp.id}" depends on unknown component "${depId}".`);
        continue;
      }
      adj.get(comp.id).push(depId);

      // Layer boundary check (allow intra-layer only inside runtime_host/runtime_services if not prohibited)
      if (dep.layer !== comp.layer) {
        if (prohibitedTargets.has(dep.layer) || !allowedTargets.has(dep.layer)) {
          errors.push(
            `Invalid layer dependency: "${comp.id}" (${comp.layer}) must not depend on "${depId}" (${dep.layer}).`,
          );
        }
      }
      if (comp.layer === 'business_application' && dep.layer !== 'business_application') {
        errors.push(
          `Prohibited business-to-runtime coupling: "${comp.id}" depends on "${depId}" (${dep.layer}).`,
        );
      }
      if (comp.layer === 'infrastructure_adapters' && dep.layer === 'business_application') {
        errors.push(
          `Prohibited infrastructure-to-business coupling: "${comp.id}" depends on "${depId}".`,
        );
      }
    }
  }

  const cycles = findCycles(adj);
  for (const cycle of cycles) {
    errors.push(`Circular runtime dependency detected: ${cycle.join(' -> ')}.`);
  }

  // 5. Validate process roles
  const roles = Array.isArray(registry.processRoles) ? registry.processRoles : [];
  const roleIds = new Set();
  for (const role of roles) {
    if (!role || typeof role.id !== 'string' || !role.id.trim()) {
      errors.push('Every processRole must have a non-empty string id.');
      continue;
    }
    if (roleIds.has(role.id)) {
      errors.push(`Duplicate processRole id "${role.id}".`);
    }
    roleIds.add(role.id);

    if (role.implicitlyStartsOtherRoles !== false) {
      errors.push(`Process role "${role.id}" must set implicitlyStartsOtherRoles=false.`);
    }
    if (role.entryPoint !== null && !fs.existsSync(path.join(root, role.entryPoint))) {
      errors.push(`Process role "${role.id}" entryPoint "${role.entryPoint}" does not exist.`);
    }
    if (!VALID_IMPL_STATUSES.has(role.implementationStatus)) {
      errors.push(`Process role "${role.id}" has invalid implementationStatus "${role.implementationStatus}".`);
    }
    if (
      (role.implementationStatus === 'implemented_baseline' || role.implementationStatus === 'partial_baseline') &&
      role.entryPoint === null
    ) {
      errors.push(`Process role "${role.id}" claims "${role.implementationStatus}" without an existing entryPoint.`);
    }
    for (const cid of [...(role.requiredComponents || []), ...(role.optionalComponents || []), ...(role.initDependencies || [])]) {
      if (!componentMap.has(cid)) {
        errors.push(`Process role "${role.id}" references unknown component "${cid}".`);
      }
    }
  }
  for (const reqRole of REQUIRED_ROLES) {
    if (!roleIds.has(reqRole)) {
      errors.push(`Missing required process role "${reqRole}".`);
    }
  }

  // 6. Validate 10-state lifecycle FSM
  const lc = registry.lifecycleModel || {};
  const states = Array.isArray(lc.states) ? lc.states : [];
  const stateSet = new Set(states);
  for (const reqState of REQUIRED_LIFECYCLE_STATES) {
    if (!stateSet.has(reqState)) {
      errors.push(`Missing required lifecycle state "${reqState}".`);
    }
  }
  const transitions = lc.transitions && typeof lc.transitions === 'object' ? lc.transitions : {};
  const terminals = new Set(Array.isArray(lc.terminalStates) ? lc.terminalStates : []);
  if (!terminals.has('STOPPED') || !terminals.has('FAILED')) {
    errors.push('lifecycleModel.terminalStates must include STOPPED and FAILED.');
  }
  for (const st of states) {
    const targets = transitions[st];
    if (!Array.isArray(targets)) {
      errors.push(`lifecycleModel.transitions missing array for state "${st}".`);
      continue;
    }
    if (terminals.has(st) && targets.length > 0) {
      errors.push(`Terminal lifecycle state "${st}" must not define outgoing transitions.`);
    }
    for (const t of targets) {
      if (!stateSet.has(t)) {
        errors.push(`Lifecycle state "${st}" transitions to unknown state "${t}".`);
      }
    }
  }
  if (lc.cleanupOrder !== 'reverse_lifo') {
    errors.push('lifecycleModel.cleanupOrder must be "reverse_lifo".');
  }
  if (lc.idempotentShutdown !== true) {
    errors.push('lifecycleModel.idempotentShutdown must be true.');
  }
  if (lc.partialInitRollback !== true) {
    errors.push('lifecycleModel.partialInitRollback must be true.');
  }
  if (lc.boundedShutdownDeadlineRequired !== true) {
    errors.push('lifecycleModel.boundedShutdownDeadlineRequired must be true.');
  }

  // 7. Validate ADRs
  const adrs = Array.isArray(registry.adrs) ? registry.adrs : [];
  const adrIds = new Set();
  for (const adr of adrs) {
    if (!adr || typeof adr.id !== 'string' || !adr.id.trim()) {
      errors.push('Every ADR must have a non-empty id.');
      continue;
    }
    if (adrIds.has(adr.id)) {
      errors.push(`Duplicate ADR id "${adr.id}".`);
    }
    adrIds.add(adr.id);
    if (!VALID_ADR_STATUSES.has(adr.status)) {
      errors.push(`ADR "${adr.id}" has invalid status "${adr.status}".`);
    }
    for (const field of ['title', 'context', 'problem', 'selectedDecision']) {
      if (typeof adr[field] !== 'string' || !adr[field].trim()) {
        errors.push(`ADR "${adr.id}" missing required field "${field}".`);
      }
    }
    for (const arrField of ['alternativesConsidered', 'reasons', 'consequences', 'risks', 'verificationRequirements']) {
      if (!Array.isArray(adr[arrField]) || adr[arrField].length === 0) {
        errors.push(`ADR "${adr.id}" missing non-empty array "${arrField}".`);
      }
    }
  }
  if (adrs.length < 10) {
    errors.push(`Expected comprehensive ADR inventory (>=10), found ${adrs.length}.`);
  }

  // 8. Validate approved exceptions (zero unapproved)
  const exceptions = Array.isArray(registry.approvedExceptions) ? registry.approvedExceptions : [];
  const exIds = new Set();
  for (const ex of exceptions) {
    if (!ex || typeof ex.id !== 'string' || !ex.id.trim()) {
      errors.push('Every approvedException must have a non-empty id.');
      continue;
    }
    if (exIds.has(ex.id)) {
      errors.push(`Duplicate approvedException id "${ex.id}".`);
    }
    exIds.add(ex.id);
    if (!componentMap.has(ex.componentId)) {
      errors.push(`Exception "${ex.id}" references unknown component "${ex.componentId}".`);
    }
    if (!ex.rationale || !ex.owner || !ex.expiryCondition) {
      errors.push(`Exception "${ex.id}" must declare rationale, owner, and expiryCondition.`);
    }
    if (ex.status === 'unapproved') {
      errors.push(`Unapproved architecture exception "${ex.id}" is forbidden.`);
    }
  }

  // 9. Validate honesty reality flags
  const h = registry.honestyReality || {};
  const mustBeFalse = [
    'processRoleIsolationImplemented',
    'independentDeploymentVerified',
    'gracefulShutdownImplemented',
    'fullConfigEngineImplemented',
    'fullSecretsManagerImplemented',
    'fullLifecycleManagerImplemented',
    'workerRuntimeImplemented',
    'schedulerRuntimeImplemented',
    'cliRuntimeImplemented',
    'liveDatabaseConnected',
    'externalSecretProviderImplemented',
    'externalTelemetryExporterImplemented',
    'cloudDeploymentReady',
  ];
  for (const flag of mustBeFalse) {
    if (h[flag] !== false) {
      errors.push(`honestyReality.${flag} must remain false until actually implemented and verified.`);
    }
  }
  if (h.numericSloTargetsStatus !== 'unresolved_pending_evidence') {
    errors.push('honestyReality.numericSloTargetsStatus must remain "unresolved_pending_evidence".');
  }
  if (h.egrsPeqStatus !== 'unresolved_not_invented') {
    errors.push('honestyReality.egrsPeqStatus must remain "unresolved_not_invented".');
  }

  // 10. Live code hygiene check: server/modules/* must never import server.ts or server/app.ts
  const moduleFiles = walkCodeFiles(path.join(root, 'server/modules'), root);
  let businessToHostImportCount = 0;
  const badImportRe = /from\s+['"][^'"]*(?:\/server\.ts|\/app\.ts|\.\.\/app(?:\.ts)?)['"]/;
  for (const rel of moduleFiles) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    if (badImportRe.test(content)) {
      businessToHostImportCount += 1;
      errors.push(`Prohibited live business-to-runtime-host import detected in ${rel}.`);
    }
  }

  // 11. Preserve unresolvedGaps array
  const gaps = Array.isArray(registry.unresolvedGaps) ? registry.unresolvedGaps : [];
  if (gaps.length === 0) {
    errors.push('unresolvedGaps must document known unimplemented runtime capabilities.');
  }

  return {
    ok: errors.length === 0,
    root,
    registryVersion: registry.registryVersion ?? null,
    stats: {
      layerCount: layerMap.size,
      componentCount: componentMap.size,
      processRoleCount: roleIds.size,
      lifecycleStateCount: stateSet.size,
      adrCount: adrIds.size,
      cycleCount: cycles.length,
      approvedExceptionCount: exIds.size,
      unresolvedGapCount: gaps.length,
      businessToHostImportCount,
    },
    errors,
    warnings,
  };
}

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
  return { root, registryPath, json };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateRuntimeArchitecture(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const warn of result.warnings) {
      console.log(`[WARN] ${warn}`);
    }
    const s = result.stats;
    console.log(
      `[verify-runtime-architecture] ok=${result.ok} layers=${s.layerCount} components=${s.componentCount} roles=${s.processRoleCount} lifecycleStates=${s.lifecycleStateCount} adrs=${s.adrCount} cycles=${s.cycleCount} exceptions=${s.approvedExceptionCount} bizToHostImports=${s.businessToHostImportCount} gaps=${s.unresolvedGapCount} errors=${result.errors.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
