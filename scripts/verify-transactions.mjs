/**
 * DISTROVA F1.12 — Zero-Dependency Cross-Module Transaction & Data Consistency Validator.
 *
 * Validates docs/transaction-consistency-standards.json against F1.04 module ownership
 * (including 100% authoritativeData coverage), F1.06 interaction contracts, F1.11 async
 * events standards (outbox/inbox alignment), and verified source evidence. Rejects
 * fabricated PostgreSQL ACID, 2PC, outbox/inbox, tax-engine, or live financial claims.
 *
 * Usage:
 *   node scripts/verify-transactions.mjs
 *   node scripts/verify-transactions.mjs --json
 *   node scripts/verify-transactions.mjs --root <path> [--transactions <path>] [--registry <path>] [--contracts <path>] [--events <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED_CONSISTENCY_MODELS = new Set([
  'STRONG_WITHIN_TRANSACTION',
  'EVENTUAL_ASYNC_BOUNDARY',
  'READ_MODEL_PROJECTION',
]);

const REQUIRED_TX_RULES = ['TC-01', 'TC-02', 'TC-03', 'TC-04', 'TC-05', 'TC-06'];
const REQUIRED_FI_RULES = ['FI-01', 'FI-02', 'FI-03', 'FI-04', 'FI-05'];

const RUNTIME_STATUS_KEYS = [
  'inMemoryEventBus',
  'unitOfWorkSkeleton',
  'transactionalOutbox',
  'consumerInboxDedupe',
  'livePostgresAcid',
  'durableIdempotencyStore',
  'invoiceAndFinancialPostingPersistence',
  'liveTaxDeterminationEngine',
];

const PROHIBITED_FALSE_FLAGS = [
  'distributedTwoPhaseCommitAllowed',
  'crossModuleAcidClaimAllowed',
  'crossRepositoryAtomicClaimAllowed',
  'realPostgresVerified',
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
  let txPath = null;
  let registryPath = null;
  let contractsPath = null;
  let eventsPath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--transactions') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --transactions');
      txPath = path.resolve(next);
      i += 1;
    } else if (arg === '--registry') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --registry');
      registryPath = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts');
      contractsPath = path.resolve(next);
      i += 1;
    } else if (arg === '--events') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --events');
      eventsPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    txPath: txPath ?? path.join(root, 'docs/transaction-consistency-standards.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    eventsPath: eventsPath ?? path.join(root, 'docs/async-events-standards.json'),
    json,
  };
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
      boundaryCount: 0,
      coordinationCount: 0,
      consistencyModelCount: 0,
      transactionRuleCount: 0,
      financialIntegrityRuleCount: 0,
      dataOwnershipCount: 0,
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

function checkEvidence(root, label, evidenceFile, evidenceToken, issues) {
  if (typeof evidenceFile !== 'string' || !evidenceFile.trim()) {
    issues.push(`${label} missing evidenceFile`);
    return;
  }
  const full = path.join(root, evidenceFile);
  if (!fs.existsSync(full)) {
    issues.push(`${label} evidenceFile missing on disk: "${evidenceFile}"`);
    return;
  }
  if (typeof evidenceToken === 'string' && evidenceToken.trim()) {
    const content = fs.readFileSync(full, 'utf8');
    if (!content.includes(evidenceToken)) {
      issues.push(`${label} evidenceToken "${evidenceToken}" not found in ${evidenceFile}`);
    }
  }
}

export function validateTransactions({
  root,
  txPath,
  registryPath,
  contractsPath,
  eventsPath,
}) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(txPath)) {
    return emptyFailure(root, 'transactions_policy_exists', `Transaction standards file not found: ${txPath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(txPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'transactions_policy_json',
      `Invalid JSON in ${txPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const ownership = doc && typeof doc.transactionOwnership === 'object' && doc.transactionOwnership !== null ? doc.transactionOwnership : null;
  const boundaries = Array.isArray(ownership?.singleModuleBoundaries) ? ownership.singleModuleBoundaries : [];
  const coordinations = Array.isArray(ownership?.permittedCrossModuleCoordination) ? ownership.permittedCrossModuleCoordination : [];
  const prohibited = ownership && typeof ownership.prohibitedAssumptions === 'object' && ownership.prohibitedAssumptions !== null ? ownership.prohibitedAssumptions : null;
  const consistencyModels = Array.isArray(doc.consistencyModels) ? doc.consistencyModels : [];
  const txRules = Array.isArray(doc.transactionRules) ? doc.transactionRules : [];
  const fiRules = Array.isArray(doc.financialAndInventoryIntegrity) ? doc.financialAndInventoryIntegrity : [];
  const runtimeStatus = doc && typeof doc.outboxInboxAndRuntimeStatus === 'object' && doc.outboxInboxAndRuntimeStatus !== null ? doc.outboxInboxAndRuntimeStatus : null;
  const dataMatrix = Array.isArray(doc.dataOwnershipMatrix) ? doc.dataOwnershipMatrix : [];
  const gaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Policy schema, consistency models, rules & prohibited distributed assumptions
  const policyIssues = [];
  if (typeof doc.standardsVersion !== 'string' || !doc.standardsVersion.trim()) {
    policyIssues.push('missing or empty standardsVersion');
  }
  const seenModels = new Set();
  for (const m of consistencyModels) {
    if (!m || !REQUIRED_CONSISTENCY_MODELS.has(m.id)) {
      policyIssues.push(`invalid consistencyModel "${String(m?.id)}"`);
    } else if (seenModels.has(m.id)) {
      policyIssues.push(`duplicate consistencyModel "${m.id}"`);
    } else {
      seenModels.add(m.id);
    }
  }
  for (const req of REQUIRED_CONSISTENCY_MODELS) {
    if (!seenModels.has(req)) policyIssues.push(`missing consistencyModel "${req}"`);
  }

  const seenTxRules = new Set(txRules.map((r) => r?.id).filter((id) => typeof id === 'string'));
  for (const req of REQUIRED_TX_RULES) {
    if (!seenTxRules.has(req)) policyIssues.push(`missing transactionRule "${req}"`);
  }

  const seenFiRules = new Set();
  for (const fi of fiRules) {
    if (!fi || typeof fi.id !== 'string') {
      policyIssues.push('financialAndInventoryIntegrity entry missing id');
      continue;
    }
    if (seenFiRules.has(fi.id)) policyIssues.push(`duplicate financialAndInventoryIntegrity id "${fi.id}"`);
    seenFiRules.add(fi.id);
    checkEvidence(root, `integrity rule "${fi.id}"`, fi.evidenceFile, fi.evidenceToken, policyIssues);
  }
  for (const req of REQUIRED_FI_RULES) {
    if (!seenFiRules.has(req)) policyIssues.push(`missing financialAndInventoryIntegrity rule "${req}"`);
  }

  if (!prohibited) {
    policyIssues.push('missing transactionOwnership.prohibitedAssumptions');
  } else {
    for (const flag of PROHIBITED_FALSE_FLAGS) {
      if (prohibited[flag] !== false) {
        policyIssues.push(`transactionOwnership.prohibitedAssumptions.${flag} must be false`);
      }
    }
  }

  record(
    'transaction_policy_schema',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `${consistencyModels.length} consistency models, ${txRules.length} transaction rules, ${fiRules.length} financial/inventory rules, and prohibited assumptions valid.`
      : policyIssues.join('; '),
  );

  // 2. Reject fabricated transaction / outbox / inbox / PG / tax infrastructure claims + F1.11 alignment
  const infraIssues = [];
  if (!runtimeStatus) {
    infraIssues.push('missing outboxInboxAndRuntimeStatus object');
  } else {
    for (const key of RUNTIME_STATUS_KEYS) {
      const blk = runtimeStatus[key];
      if (!blk || typeof blk !== 'object') {
        infraIssues.push(`outboxInboxAndRuntimeStatus missing "${key}"`);
        continue;
      }
      const status = typeof blk.implementationStatus === 'string' ? blk.implementationStatus : '';
      if (status.startsWith('IMPLEMENTED')) {
        checkEvidence(root, `outboxInboxAndRuntimeStatus.${key} (${status})`, blk.evidenceFile, blk.evidenceToken, infraIssues);
      }
    }
  }
  if (fs.existsSync(eventsPath) && runtimeStatus) {
    try {
      const evDoc = JSON.parse(fs.readFileSync(eventsPath, 'utf8'));
      const evPatterns = evDoc?.patternsAndRuntimeStatus ?? {};
      for (const sharedKey of ['inMemoryEventBus', 'transactionalOutbox', 'consumerInboxDedupe']) {
        const txSt = runtimeStatus[sharedKey]?.implementationStatus;
        const evSt = evPatterns[sharedKey]?.implementationStatus;
        if (txSt && evSt && txSt !== evSt) {
          infraIssues.push(
            `outboxInboxAndRuntimeStatus.${sharedKey} ("${txSt}") contradicts F1.11 async-events-standards ("${evSt}")`,
          );
        }
      }
    } catch (err) {
      infraIssues.push(`invalid JSON in F1.11 events file ${eventsPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'no_fabricated_tx_infra_claims',
    infraIssues.length === 0,
    infraIssues.length === 0
      ? 'All IMPLEMENTED* transaction/outbox/inbox statuses are evidenced and aligned with F1.11.'
      : infraIssues.join('; '),
  );

  // Load F1.04 registry & F1.06 interactions
  const moduleIds = new Set();
  const authoritativeDataByKey = new Map();
  if (fs.existsSync(registryPath)) {
    try {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      for (const m of Array.isArray(reg.modules) ? reg.modules : []) {
        if (m && typeof m.id === 'string') {
          moduleIds.add(m.id);
          for (const d of Array.isArray(m.authoritativeData) ? m.authoritativeData : []) {
            if (d && typeof d.key === 'string') {
              authoritativeDataByKey.set(d.key, {
                ownerModuleId: m.id,
                authorityLevel: d.authorityLevel,
              });
            }
          }
        }
      }
    } catch (err) {
      errors.push(`invalid JSON in ${registryPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push(`missing F1.04 ownership registry: ${registryPath}`);
  }

  const interactionIds = new Set();
  if (fs.existsSync(contractsPath)) {
    try {
      const cdoc = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
      for (const ix of Array.isArray(cdoc.interactions) ? cdoc.interactions : []) {
        if (ix && typeof ix.id === 'string') interactionIds.add(ix.id);
      }
    } catch (err) {
      errors.push(`invalid JSON in ${contractsPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    errors.push(`missing F1.06 interaction contracts: ${contractsPath}`);
  }

  // 3. Single-module boundaries & permitted cross-module coordination
  const boundaryIssues = [];
  const ownerIssues = [];
  const seenBoundaryIds = new Set();
  const seenCoordIds = new Set();
  let pendingHandleCount = 0;

  const validateHandle = (label, handleRaw) => {
    const handle = typeof handleRaw === 'string' ? handleRaw.trim() : '';
    if (!handle) ownerIssues.push(`${label} has empty ownerHandle`);
    else if (handle === 'PENDING_OWNER_ASSIGNMENT') pendingHandleCount += 1;
    else if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`${label} uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  };

  if (boundaries.length === 0) boundaryIssues.push('singleModuleBoundaries must not be empty');
  for (const b of boundaries) {
    if (!b || typeof b.id !== 'string' || !b.id.trim()) {
      boundaryIssues.push('singleModuleBoundaries entry missing id');
      continue;
    }
    if (seenBoundaryIds.has(b.id)) boundaryIssues.push(`duplicate boundary id "${b.id}"`);
    else seenBoundaryIds.add(b.id);

    if (!moduleIds.has(b.ownerModuleId)) {
      boundaryIssues.push(`boundary "${b.id}" references unknown F1.04 ownerModuleId "${String(b.ownerModuleId)}"`);
    }
    if (!REQUIRED_CONSISTENCY_MODELS.has(b.consistencyModel)) {
      boundaryIssues.push(`boundary "${b.id}" has invalid consistencyModel "${String(b.consistencyModel)}"`);
    }
    checkEvidence(root, `boundary "${b.id}"`, b.evidenceFile, b.evidenceToken, boundaryIssues);
    validateHandle(`boundary "${b.id}"`, b.ownerHandle);
  }

  for (const c of coordinations) {
    if (!c || typeof c.id !== 'string' || !c.id.trim()) {
      boundaryIssues.push('permittedCrossModuleCoordination entry missing id');
      continue;
    }
    if (seenCoordIds.has(c.id)) boundaryIssues.push(`duplicate coordination id "${c.id}"`);
    else seenCoordIds.add(c.id);

    if (!moduleIds.has(c.sourceModuleId)) {
      boundaryIssues.push(`coordination "${c.id}" references unknown sourceModuleId "${String(c.sourceModuleId)}"`);
    }
    if (!moduleIds.has(c.targetModuleId)) {
      boundaryIssues.push(`coordination "${c.id}" references unknown targetModuleId "${String(c.targetModuleId)}"`);
    }
    if (c.interactionId !== undefined && !interactionIds.has(c.interactionId)) {
      boundaryIssues.push(`coordination "${c.id}" references unknown F1.06 interactionId "${String(c.interactionId)}"`);
    }
    checkEvidence(root, `coordination "${c.id}"`, c.evidenceFile, c.evidenceToken, boundaryIssues);
  }

  record(
    'transaction_boundaries_and_coordination',
    boundaryIssues.length === 0,
    boundaryIssues.length === 0
      ? `${boundaries.length} single-module boundaries and ${coordinations.length} permitted coordination patterns evidenced.`
      : boundaryIssues.join('; '),
  );

  // 4. Data ownership matrix alignment with 100% of F1.04 authoritativeData keys
  const dataIssues = [];
  const seenDataKeys = new Set();
  for (const entry of dataMatrix) {
    if (!entry || typeof entry.dataKey !== 'string' || !entry.dataKey.trim()) {
      dataIssues.push('dataOwnershipMatrix entry missing dataKey');
      continue;
    }
    if (seenDataKeys.has(entry.dataKey)) {
      dataIssues.push(`duplicate dataOwnershipMatrix key "${entry.dataKey}"`);
      continue;
    }
    seenDataKeys.add(entry.dataKey);

    const expected = authoritativeDataByKey.get(entry.dataKey);
    if (!expected) {
      dataIssues.push(`dataOwnershipMatrix key "${entry.dataKey}" not found in F1.04 authoritativeData`);
    } else {
      if (entry.ownerModuleId !== expected.ownerModuleId) {
        dataIssues.push(
          `dataKey "${entry.dataKey}" ownerModuleId "${String(entry.ownerModuleId)}" mismatches F1.04 owner "${expected.ownerModuleId}"`,
        );
      }
      if (entry.authorityLevel !== expected.authorityLevel) {
        dataIssues.push(
          `dataKey "${entry.dataKey}" authorityLevel "${String(entry.authorityLevel)}" mismatches F1.04 level "${expected.authorityLevel}"`,
        );
      }
    }
    if (!REQUIRED_CONSISTENCY_MODELS.has(entry.consistencyModel)) {
      dataIssues.push(`dataKey "${entry.dataKey}" has invalid consistencyModel "${String(entry.consistencyModel)}"`);
    }
    validateHandle(`dataKey "${entry.dataKey}"`, entry.ownerHandle);
  }

  for (const [key] of authoritativeDataByKey.entries()) {
    if (!seenDataKeys.has(key)) {
      dataIssues.push(`F1.04 authoritativeData key "${key}" is missing from dataOwnershipMatrix`);
    }
  }

  record(
    'data_ownership_alignment',
    dataIssues.length === 0,
    dataIssues.length === 0
      ? `${seenDataKeys.size}/${authoritativeDataByKey.size} F1.04 authoritativeData keys aligned with ownership and consistency models.`
      : dataIssues.join('; '),
  );

  // 5. No fabricated or AI owner handles
  const totalOwnedRecords = boundaries.length + dataMatrix.length;
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${totalOwnedRecords} transaction & data-ownership entries awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    standardsVersion: doc.standardsVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      boundaryCount: boundaries.length,
      coordinationCount: coordinations.length,
      consistencyModelCount: consistencyModels.length,
      transactionRuleCount: txRules.length,
      financialIntegrityRuleCount: fiRules.length,
      dataOwnershipCount: dataMatrix.length,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateTransactions(args);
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
      `[verify-transactions] ok=${result.ok} boundaries=${s.boundaryCount} coords=${s.coordinationCount} models=${s.consistencyModelCount} txRules=${s.transactionRuleCount} fiRules=${s.financialIntegrityRuleCount} dataKeys=${s.dataOwnershipCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
