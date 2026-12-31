/**
 * DISTROVA F1.10 — Zero-Dependency Synchronous Communication Standards Validator.
 *
 * Validates docs/sync-communication-standards.json against F1.06 interaction
 * contracts (docs/module-interaction-contracts.json) and real repository
 * source evidence. Rejects fabricated runtime control claims (retries,
 * circuit breakers, global timeouts) without disk evidence.
 *
 * Usage:
 *   node scripts/verify-sync-communication.mjs
 *   node scripts/verify-sync-communication.mjs --json
 *   node scripts/verify-sync-communication.mjs --root <path> [--sync <path>] [--contracts <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_PATTERNS = new Set([
  'INTERNAL_MODULE_CALL',
  'APPLICATION_SERVICE_INTERFACE',
  'EXTERNAL_REST_REQUEST_RESPONSE',
]);

const SYNC_CLASSIFICATIONS = new Set([
  'ALLOWED_DIRECT_DEPENDENCY',
  'CONTROLLED_INTERFACE_DEPENDENCY',
  'READ_ONLY_DATA_ACCESS',
]);

const REQUIRED_LIFECYCLE_KEYS = [
  'requestAndTenantContext',
  'authAndAuthorization',
  'inputValidation',
  'responseContracts',
  'errorClassificationAndPropagation',
  'timeoutAndCancellation',
];

const REQUIRED_RELIABILITY_KEYS = [
  'retryPolicy',
  'idempotency',
  'duplicateRequestProtection',
  'circuitBreaker',
  'timeoutAndCancellation',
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
  let syncPath = null;
  let contractsPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--sync') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --sync');
      syncPath = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts');
      contractsPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    syncPath: syncPath ?? path.join(root, 'docs/sync-communication-standards.json'),
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    json,
  };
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

    for (const w of [...(adj.get(v) || [])].sort()) {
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
      if (scc.length > 1) cycles.push(scc.sort());
      else if (adj.get(v) && adj.get(v).has(v)) cycles.push([v]);
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  return cycles;
}

function emptyFailure(root, checkName, detail) {
  return {
    ok: false,
    root,
    standardsVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      patternCount: 0,
      syncInteractionCount: 0,
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

export function validateSyncCommunication({ root, syncPath, contractsPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(syncPath)) {
    return emptyFailure(root, 'sync_policy_exists', `Sync standards file not found: ${syncPath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'sync_policy_json',
      `Invalid JSON in ${syncPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const patterns = Array.isArray(doc.patterns) ? doc.patterns : [];
  const lifecycle = doc && typeof doc.lifecycleRules === 'object' && doc.lifecycleRules !== null ? doc.lifecycleRules : null;
  const reliability = doc && typeof doc.reliabilityControls === 'object' && doc.reliabilityControls !== null ? doc.reliabilityControls : null;
  const coupling = doc && typeof doc.couplingAndChainRules === 'object' && doc.couplingAndChainRules !== null ? doc.couplingAndChainRules : null;
  const tx = doc && typeof doc.transactionOwnershipRules === 'object' && doc.transactionOwnershipRules !== null ? doc.transactionOwnershipRules : null;
  const syncInteractions = Array.isArray(doc.verifiedSyncInteractions) ? doc.verifiedSyncInteractions : [];
  const gaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Policy schema completeness & invariants
  const policyIssues = [];
  if (typeof doc.standardsVersion !== 'string' || !doc.standardsVersion.trim()) {
    policyIssues.push('missing or empty standardsVersion');
  }
  const seenPatterns = new Set();
  for (const p of patterns) {
    if (!p || !VALID_PATTERNS.has(p.id)) {
      policyIssues.push(`invalid synchronous pattern id "${String(p?.id)}"`);
    } else if (seenPatterns.has(p.id)) {
      policyIssues.push(`duplicate synchronous pattern "${p.id}"`);
    } else {
      seenPatterns.add(p.id);
    }
  }
  for (const reqPat of VALID_PATTERNS) {
    if (!seenPatterns.has(reqPat)) policyIssues.push(`missing synchronous pattern "${reqPat}"`);
  }
  if (!lifecycle) {
    policyIssues.push('missing lifecycleRules object');
  } else {
    for (const k of REQUIRED_LIFECYCLE_KEYS) {
      if (typeof lifecycle[k] !== 'string' || !lifecycle[k].trim()) {
        policyIssues.push(`lifecycleRules missing non-empty "${k}"`);
      }
    }
  }
  if (!reliability) {
    policyIssues.push('missing reliabilityControls object');
  } else {
    for (const k of REQUIRED_RELIABILITY_KEYS) {
      if (!reliability[k] || typeof reliability[k] !== 'object') {
        policyIssues.push(`reliabilityControls missing object "${k}"`);
      }
    }
    const rp = reliability.retryPolicy;
    if (rp && (!Array.isArray(rp.eligibleCases) || rp.eligibleCases.length === 0 || !Array.isArray(rp.prohibitedCases) || rp.prohibitedCases.length === 0)) {
      policyIssues.push('retryPolicy must define non-empty eligibleCases and prohibitedCases');
    }
  }
  if (!coupling || coupling.prohibitCircularSyncChains !== true) {
    policyIssues.push('couplingAndChainRules.prohibitCircularSyncChains must be true');
  }
  if (!tx || tx.distributedAtomicityAllowed !== false || tx.singleModuleWriteAuthority !== true) {
    policyIssues.push('transactionOwnershipRules must set distributedAtomicityAllowed=false and singleModuleWriteAuthority=true');
  }
  record(
    'sync_policy_schema',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `${patterns.length} patterns, 6 lifecycle rules, 5 reliability controls, coupling & transaction invariants valid.`
      : policyIssues.join('; '),
  );

  // 2. Reject fabricated runtime control implementation claims without disk evidence
  const claimIssues = [];
  if (reliability) {
    for (const key of ['retryPolicy', 'idempotency', 'duplicateRequestProtection', 'circuitBreaker', 'timeoutAndCancellation']) {
      const block = reliability[key];
      if (!block || typeof block !== 'object') continue;
      const status = typeof block.implementationStatus === 'string' ? block.implementationStatus : '';
      if (status.startsWith('IMPLEMENTED')) {
        if (typeof block.evidenceFile !== 'string' || !block.evidenceFile.trim()) {
          claimIssues.push(`reliabilityControls.${key} claims "${status}" without evidenceFile`);
        } else {
          const full = path.join(root, block.evidenceFile);
          if (!fs.existsSync(full)) {
            claimIssues.push(`reliabilityControls.${key} evidenceFile missing on disk: "${block.evidenceFile}"`);
          } else if (typeof block.evidenceToken === 'string' && block.evidenceToken.trim()) {
            const text = fs.readFileSync(full, 'utf8');
            if (!text.includes(block.evidenceToken)) {
              claimIssues.push(`reliabilityControls.${key} evidenceToken "${block.evidenceToken}" not found in ${block.evidenceFile}`);
            }
          }
        }
      }
    }
  }
  record(
    'no_fabricated_runtime_controls',
    claimIssues.length === 0,
    claimIssues.length === 0
      ? 'All IMPLEMENTED* reliability control claims are backed by verified source evidence.'
      : claimIssues.join('; '),
  );

  // 3. F1.06 synchronous interaction coverage & cycle check
  const alignIssues = [];
  const seenIds = new Set();
  const f106Map = new Map();
  const directAdj = new Map();

  if (!fs.existsSync(contractsPath)) {
    alignIssues.push(`missing F1.06 interaction contracts: ${contractsPath}`);
  } else {
    try {
      const cdoc = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
      for (const ix of Array.isArray(cdoc.interactions) ? cdoc.interactions : []) {
        if (ix && typeof ix.id === 'string') {
          f106Map.set(ix.id, ix);
          if (ix.classification === 'ALLOWED_DIRECT_DEPENDENCY' && ix.implementationStatus === 'IMPLEMENTED') {
            if (!directAdj.has(ix.consumerModuleId)) directAdj.set(ix.consumerModuleId, new Set());
            directAdj.get(ix.consumerModuleId).add(ix.providerModuleId);
          }
        }
      }
    } catch (err) {
      alignIssues.push(`invalid JSON in ${contractsPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let pendingHandleCount = 0;
  const ownerIssues = [];

  for (const item of syncInteractions) {
    if (!item || typeof item !== 'object') {
      alignIssues.push('verifiedSyncInteractions entry must be an object');
      continue;
    }
    if (typeof item.interactionId !== 'string' || !item.interactionId.trim()) {
      alignIssues.push('verifiedSyncInteractions entry missing interactionId');
      continue;
    }
    if (seenIds.has(item.interactionId)) {
      alignIssues.push(`duplicate interactionId "${item.interactionId}" in verifiedSyncInteractions`);
    } else {
      seenIds.add(item.interactionId);
    }
    if (!VALID_PATTERNS.has(item.pattern)) {
      alignIssues.push(`interaction "${item.interactionId}" has invalid pattern "${String(item.pattern)}"`);
    }
    const f106 = f106Map.get(item.interactionId);
    if (!f106) {
      alignIssues.push(`interaction "${item.interactionId}" does not exist in F1.06 contracts`);
    } else if (!SYNC_CLASSIFICATIONS.has(f106.classification)) {
      alignIssues.push(
        `interaction "${item.interactionId}" has non-synchronous F1.06 classification "${f106.classification}"`,
      );
    }

    const handle = typeof item.ownerHandle === 'string' ? item.ownerHandle.trim() : '';
    if (!handle) {
      ownerIssues.push(`interaction "${item.interactionId}" has empty ownerHandle`);
    } else if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
    } else if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`interaction "${item.interactionId}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }

  for (const [id, ix] of f106Map.entries()) {
    if (SYNC_CLASSIFICATIONS.has(ix.classification) && ix.implementationStatus === 'IMPLEMENTED' && !seenIds.has(id)) {
      alignIssues.push(`implemented synchronous F1.06 interaction "${id}" is missing from verifiedSyncInteractions`);
    }
  }

  record(
    'verified_sync_interactions_alignment',
    alignIssues.length === 0,
    alignIssues.length === 0
      ? `All ${syncInteractions.length} synchronous interactions align 1:1 with implemented F1.06 synchronous records.`
      : alignIssues.join('; '),
  );

  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${syncInteractions.length} synchronous communication entries awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 4. Zero synchronous dependency cycles
  const cycles = findStronglyConnectedCycles(directAdj);
  record(
    'no_sync_dependency_cycles',
    cycles.length === 0,
    cycles.length === 0
      ? 'Zero synchronous circular dependency chains detected.'
      : cycles.map((c) => `synchronous cycle: ${c.join(' -> ')} -> ${c[0]}`).join('; '),
  );

  // 5. Core sync middleware evidence (when files exist in root)
  const coreIssues = [];
  const reqCtxPath = path.join(root, 'server/middleware/requestContext.ts');
  if (fs.existsSync(reqCtxPath)) {
    const src = fs.readFileSync(reqCtxPath, 'utf8');
    for (const sym of ['attachRequestContext', 'requireTenantContext', 'requireIdempotencyKey']) {
      if (!src.includes(sym)) coreIssues.push(`"${sym}" missing from server/middleware/requestContext.ts`);
    }
  }
  const errPath = path.join(root, 'server/middleware/errorHandler.ts');
  if (fs.existsSync(errPath)) {
    const src = fs.readFileSync(errPath, 'utf8');
    if (!src.includes('globalErrorHandler')) {
      coreIssues.push('"globalErrorHandler" missing from server/middleware/errorHandler.ts');
    }
  }
  record(
    'core_sync_middleware_evidence',
    coreIssues.length === 0,
    coreIssues.length === 0
      ? 'Core synchronous request context, tenant/idempotency guards, and error handler verified.'
      : coreIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    standardsVersion: doc.standardsVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      patternCount: patterns.length,
      syncInteractionCount: syncInteractions.length,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateSyncCommunication(args);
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
      `[verify-sync-communication] ok=${result.ok} patterns=${s.patternCount} syncInteractions=${s.syncInteractionCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
