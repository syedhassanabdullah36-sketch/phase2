/**
 * DISTROVA F1.06 — Zero-Dependency Module Interaction & Dependency Validator.
 *
 * Validates docs/module-interaction-contracts.json against the F1.04 module
 * ownership registry (docs/module-ownership-registry.json), the F1.03
 * architecture boundary policy (docs/architecture-boundary-policy.json),
 * repository evidence files, dependency direction rules, and runtime cycle
 * freedom.
 *
 * Usage:
 *   node scripts/verify-interactions.mjs
 *   node scripts/verify-interactions.mjs --json
 *   node scripts/verify-interactions.mjs --root <path> [--contracts <path>] [--registry <path>] [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_CLASSIFICATIONS = new Set([
  'ALLOWED_DIRECT_DEPENDENCY',
  'CONTROLLED_INTERFACE_DEPENDENCY',
  'EVENT_BASED_INTERACTION',
  'READ_ONLY_DATA_ACCESS',
  'PROHIBITED_DEPENDENCY',
  'UNRESOLVED_RELATIONSHIP',
]);

const VALID_IMPLEMENTATION_STATUSES = new Set([
  'IMPLEMENTED',
  'PROPOSED_NOT_IMPLEMENTED',
  'PROHIBITED',
  'UNRESOLVED',
]);

const REQUIRED_INTERACTION_FIELDS = [
  'id',
  'classification',
  'implementationStatus',
  'providerModuleId',
  'consumerModuleId',
  'interfaceOrChannel',
  'crossModuleDataAccess',
  'failureBoundary',
  'timeoutBoundary',
  'evidenceNote',
  'ownerHandle',
];

const REQUIRED_RULE_KEYS = [
  'providerResponsibility',
  'consumerResponsibility',
  'crossModuleDataAccess',
  'dependencyDirection',
  'failureAndTimeoutBoundaries',
  'circularDependencyPrevention',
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
  let contractsPath = null;
  let registryPath = null;
  let policyPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts');
      contractsPath = path.resolve(next);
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
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    policyPath: policyPath ?? path.join(root, 'docs/architecture-boundary-policy.json'),
    json,
  };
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

function checkDirectDirectionViolation(consumerMod, providerMod) {
  const srcLayers = new Set((consumerMod.paths || []).map(layerForPath));
  const tgtLayers = new Set((providerMod.paths || []).map(layerForPath));
  const srcIsShared = srcLayers.has('src/shared');
  const srcIsClient = srcLayers.has('src/components') || srcLayers.has('src/services') || srcLayers.has('src/app');
  const srcIsServices = srcLayers.has('src/services');
  const tgtIsServer = [...tgtLayers].some((l) => l.startsWith('server/'));
  const tgtIsComponentsOrApp = tgtLayers.has('src/components') || tgtLayers.has('src/app');

  if (srcIsShared && ![...tgtLayers].every((l) => l === 'src/shared')) {
    return `shared module "${consumerMod.id}" cannot directly depend on non-shared module "${providerMod.id}"`;
  }
  if (srcIsClient && tgtIsServer) {
    return `client module "${consumerMod.id}" cannot directly depend on server module "${providerMod.id}"`;
  }
  if (srcIsServices && tgtIsComponentsOrApp) {
    return `services module "${consumerMod.id}" cannot reverse-depend on UI module "${providerMod.id}"`;
  }
  if ([...srcLayers].some((l) => l.startsWith('server/')) && (tgtIsComponentsOrApp || tgtLayers.has('src/services'))) {
    return `server module "${consumerMod.id}" cannot directly depend on client module "${providerMod.id}"`;
  }
  const srcDomainLayers = [...srcLayers].filter((l) => l.startsWith('server/modules/') && l !== 'server/modules/_root');
  const tgtDomainLayers = [...tgtLayers].filter((l) => l.startsWith('server/modules/') && l !== 'server/modules/_root');
  if (srcDomainLayers.length > 0 && tgtDomainLayers.length > 0) {
    for (const sd of srcDomainLayers) {
      for (const td of tgtDomainLayers) {
        if (sd !== td) {
          return `cross-domain direct dependency from "${consumerMod.id}" (${sd}) to "${providerMod.id}" (${td}) is forbidden`;
        }
      }
    }
  }
  return null;
}

function findStronglyConnectedCycles(adj) {
  const nodes = [...adj.keys()].sort();
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adj.get(v) || [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) {
        cycles.push(scc.sort());
      } else if (adj.get(v) && adj.get(v).has(v)) {
        cycles.push([v]);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  cycles.sort((a, b) => a.join('->').localeCompare(b.join('->')));
  return cycles;
}

function emptyFailure(root, checkName, detail, contractsPath) {
  return {
    ok: false,
    root,
    contractVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      interactionCount: 0,
      classificationCounts: {},
      coveredExceptionCount: 0,
      coveredBaselineEdgeCount: 0,
      runtimeCycleCount: 0,
      pendingHandleCount: 0,
      contractsPath,
    },
  };
}

export function validateInteractions({ root, contractsPath, registryPath, policyPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(contractsPath)) {
    return emptyFailure(root, 'contracts_exists', `Contracts file not found: ${contractsPath}`, contractsPath);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'contracts_json',
      `Invalid JSON in ${contractsPath}: ${err instanceof Error ? err.message : String(err)}`,
      contractsPath,
    );
  }

  const interactions = Array.isArray(doc.interactions) ? doc.interactions : [];
  const rules = doc && typeof doc.interactionRules === 'object' && doc.interactionRules !== null ? doc.interactionRules : null;

  // 1. Schema, version, rules block, unique IDs, valid enums
  const schemaIssues = [];
  const seenIds = new Set();
  const classificationCounts = {};
  for (const cls of VALID_CLASSIFICATIONS) classificationCounts[cls] = 0;

  if (typeof doc.contractVersion !== 'string' || !doc.contractVersion.trim()) {
    schemaIssues.push('missing or empty contractVersion');
  }
  if (!rules) {
    schemaIssues.push('missing interactionRules object');
  } else {
    for (const rk of REQUIRED_RULE_KEYS) {
      if (typeof rules[rk] !== 'string' || !rules[rk].trim()) {
        schemaIssues.push(`interactionRules missing required key "${rk}"`);
      }
    }
  }
  if (interactions.length === 0) {
    schemaIssues.push('interactions array must not be empty');
  }

  for (const ix of interactions) {
    if (!ix || typeof ix !== 'object') {
      schemaIssues.push('interaction entry must be an object');
      continue;
    }
    for (const field of REQUIRED_INTERACTION_FIELDS) {
      if (typeof ix[field] !== 'string' || !ix[field].trim()) {
        schemaIssues.push(`interaction "${ix.id || '(unknown)'}" missing non-empty string field "${field}"`);
      }
    }
    if (typeof ix.id === 'string' && ix.id.trim()) {
      if (seenIds.has(ix.id)) {
        schemaIssues.push(`duplicate interaction id "${ix.id}"`);
      } else {
        seenIds.add(ix.id);
      }
    }
    if (!VALID_CLASSIFICATIONS.has(ix.classification)) {
      schemaIssues.push(`interaction "${ix.id}" has invalid classification "${String(ix.classification)}"`);
    } else {
      classificationCounts[ix.classification] += 1;
    }
    if (!VALID_IMPLEMENTATION_STATUSES.has(ix.implementationStatus)) {
      schemaIssues.push(`interaction "${ix.id}" has invalid implementationStatus "${String(ix.implementationStatus)}"`);
    }
  }
  record(
    'contracts_schema_and_enums',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${interactions.length} unique interaction records valid across ${Object.values(classificationCounts).filter((n) => n > 0).length} classifications.`
      : schemaIssues.join('; '),
  );

  // 2. Status vs classification consistency
  const statusIssues = [];
  for (const ix of interactions) {
    if (!ix || typeof ix !== 'object') continue;
    if (ix.classification === 'PROHIBITED_DEPENDENCY' && ix.implementationStatus !== 'PROHIBITED') {
      statusIssues.push(`interaction "${ix.id}" (PROHIBITED_DEPENDENCY) must have implementationStatus "PROHIBITED" (got "${ix.implementationStatus}")`);
    } else if (ix.classification === 'UNRESOLVED_RELATIONSHIP' && ix.implementationStatus !== 'UNRESOLVED') {
      statusIssues.push(`interaction "${ix.id}" (UNRESOLVED_RELATIONSHIP) must have implementationStatus "UNRESOLVED" (got "${ix.implementationStatus}")`);
    } else if (
      ix.classification !== 'PROHIBITED_DEPENDENCY' &&
      ix.classification !== 'UNRESOLVED_RELATIONSHIP' &&
      VALID_CLASSIFICATIONS.has(ix.classification) &&
      ix.implementationStatus !== 'IMPLEMENTED' &&
      ix.implementationStatus !== 'PROPOSED_NOT_IMPLEMENTED'
    ) {
      statusIssues.push(`interaction "${ix.id}" (${ix.classification}) cannot have implementationStatus "${ix.implementationStatus}"`);
    }
  }
  record(
    'status_classification_consistency',
    statusIssues.length === 0,
    statusIssues.length === 0
      ? 'All interaction implementationStatus values match their classification.'
      : statusIssues.join('; '),
  );

  // 3. Owner handle integrity (no fabricated/AI handles)
  const ownerIssues = [];
  let pendingHandleCount = 0;
  for (const ix of interactions) {
    const handle = typeof ix?.ownerHandle === 'string' ? ix.ownerHandle.trim() : '';
    if (!handle) {
      ownerIssues.push(`interaction "${ix?.id || '(unknown)'}" has empty ownerHandle`);
      continue;
    }
    if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
      continue;
    }
    if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`interaction "${ix.id}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${interactions.length} interaction contracts awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 4. Module references exist in F1.04 registry & zero self-interactions
  const moduleById = new Map();
  const refIssues = [];
  if (!fs.existsSync(registryPath)) {
    refIssues.push(`missing F1.04 ownership registry: ${registryPath}`);
  } else {
    try {
      const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      for (const mod of Array.isArray(registry.modules) ? registry.modules : []) {
        if (mod && typeof mod.id === 'string') {
          moduleById.set(mod.id, mod);
        }
      }
      for (const ix of interactions) {
        if (!ix || typeof ix !== 'object') continue;
        if (ix.consumerModuleId === ix.providerModuleId) {
          refIssues.push(`interaction "${ix.id}" is a self-interaction on "${ix.consumerModuleId}"`);
        }
        if (!moduleById.has(ix.consumerModuleId)) {
          refIssues.push(`interaction "${ix.id}" references unknown consumerModuleId "${ix.consumerModuleId}"`);
        }
        if (!moduleById.has(ix.providerModuleId)) {
          refIssues.push(`interaction "${ix.id}" references unknown providerModuleId "${ix.providerModuleId}"`);
        }
      }
    } catch (err) {
      refIssues.push(`invalid JSON in ${registryPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'module_refs_and_no_self',
    refIssues.length === 0,
    refIssues.length === 0
      ? `All interaction module references resolve in F1.04 registry (${moduleById.size} modules) with zero self-interactions.`
      : refIssues.join('; '),
  );

  // 5. Evidence files exist on disk for IMPLEMENTED interactions
  const evidenceIssues = [];
  for (const ix of interactions) {
    if (!ix || typeof ix !== 'object') continue;
    if (ix.implementationStatus === 'IMPLEMENTED') {
      if (typeof ix.evidenceFile !== 'string' || !ix.evidenceFile.trim()) {
        evidenceIssues.push(`IMPLEMENTED interaction "${ix.id}" missing evidenceFile`);
      } else if (!fs.existsSync(path.join(root, ix.evidenceFile))) {
        evidenceIssues.push(`interaction "${ix.id}" evidenceFile missing on disk: "${ix.evidenceFile}"`);
      }
    }
  }
  record(
    'evidence_files_exist',
    evidenceIssues.length === 0,
    evidenceIssues.length === 0
      ? 'All IMPLEMENTED interaction evidence files exist on disk.'
      : evidenceIssues.join('; '),
  );

  // 6. Alignment & coverage against F1.03 policy (AE-* approved exceptions & non-cycle BE-* baseline debt)
  const policyIssues = [];
  const coveredExceptionIds = new Set();
  const coveredBaselineEdgeIds = new Set();
  if (!fs.existsSync(policyPath)) {
    policyIssues.push(`missing F1.03 policy file: ${policyPath}`);
  } else {
    try {
      const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
      const approvedIds = new Set((policy.approvedExceptions || []).map((e) => e.id));
      const baselineList = Array.isArray(policy.baselineViolations) ? policy.baselineViolations : [];
      const baselineIds = new Set(baselineList.map((b) => b.id));
      const baselineEdgeIds = new Set(baselineList.filter((b) => !Array.isArray(b.cycle)).map((b) => b.id));

      for (const ix of interactions) {
        if (!ix || typeof ix !== 'object') continue;
        if (ix.linkedExceptionId !== undefined && ix.linkedExceptionId !== null) {
          if (!approvedIds.has(ix.linkedExceptionId)) {
            policyIssues.push(`interaction "${ix.id}" references unknown linkedExceptionId "${String(ix.linkedExceptionId)}"`);
          } else {
            coveredExceptionIds.add(ix.linkedExceptionId);
          }
        }
        if (ix.linkedBaselineDebtId !== undefined && ix.linkedBaselineDebtId !== null) {
          if (!baselineIds.has(ix.linkedBaselineDebtId)) {
            policyIssues.push(`interaction "${ix.id}" references unknown linkedBaselineDebtId "${String(ix.linkedBaselineDebtId)}"`);
          } else if (baselineEdgeIds.has(ix.linkedBaselineDebtId)) {
            coveredBaselineEdgeIds.add(ix.linkedBaselineDebtId);
          }
        }
      }

      for (const aeId of approvedIds) {
        if (!coveredExceptionIds.has(aeId)) {
          policyIssues.push(`F1.03 approved exception "${aeId}" is not covered by any interaction contract`);
        }
      }
      for (const beId of baselineEdgeIds) {
        if (!coveredBaselineEdgeIds.has(beId)) {
          policyIssues.push(`F1.03 baseline edge debt "${beId}" is not covered by any interaction contract`);
        }
      }
    } catch (err) {
      policyIssues.push(`invalid JSON in ${policyPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'f103_alignment_and_coverage',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `All F1.03 approved exceptions (${coveredExceptionIds.size}) and baseline edge debt entries (${coveredBaselineEdgeIds.size}) are covered.`
      : policyIssues.join('; '),
  );

  // 7. Layer direction validation for ALLOWED_DIRECT_DEPENDENCY + IMPLEMENTED
  const directionIssues = [];
  const directAdj = new Map();
  for (const ix of interactions) {
    if (!ix || typeof ix !== 'object') continue;
    if (ix.classification !== 'ALLOWED_DIRECT_DEPENDENCY' || ix.implementationStatus !== 'IMPLEMENTED') continue;
    const consumer = moduleById.get(ix.consumerModuleId);
    const provider = moduleById.get(ix.providerModuleId);
    if (!consumer || !provider) continue;

    if (!directAdj.has(consumer.id)) directAdj.set(consumer.id, new Set());
    directAdj.get(consumer.id).add(provider.id);

    const violation = checkDirectDirectionViolation(consumer, provider);
    if (violation) {
      directionIssues.push(`interaction "${ix.id}": ${violation}`);
    }
  }
  record(
    'allowed_direct_direction',
    directionIssues.length === 0,
    directionIssues.length === 0
      ? 'All implemented ALLOWED_DIRECT_DEPENDENCY interactions respect architectural layer/domain directions.'
      : directionIssues.join('; '),
  );

  // 8. Zero runtime interaction cycles across ALLOWED_DIRECT_DEPENDENCY + IMPLEMENTED
  const runtimeCycles = findStronglyConnectedCycles(directAdj);
  const cycleIssues = runtimeCycles.map(
    (cycle) => `runtime interaction cycle detected: ${cycle.join(' -> ')} -> ${cycle[0]}`,
  );
  record(
    'no_runtime_interaction_cycles',
    cycleIssues.length === 0,
    cycleIssues.length === 0
      ? 'Zero runtime cycles detected across ALLOWED_DIRECT_DEPENDENCY interactions.'
      : cycleIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    contractVersion: doc.contractVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      interactionCount: interactions.length,
      classificationCounts,
      coveredExceptionCount: coveredExceptionIds.size,
      coveredBaselineEdgeCount: coveredBaselineEdgeIds.size,
      runtimeCycleCount: runtimeCycles.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateInteractions(args);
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
      `[verify-interactions] ok=${result.ok} interactions=${s.interactionCount} exceptions=${s.coveredExceptionCount} baselineEdges=${s.coveredBaselineEdgeCount} runtimeCycles=${s.runtimeCycleCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
