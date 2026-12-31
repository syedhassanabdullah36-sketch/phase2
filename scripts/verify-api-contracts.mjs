/**
 * DISTROVA F1.08 — Zero-Dependency API Contract & Schema Governance Validator.
 *
 * Validates docs/api-contract-governance.json against F1.04 module ownership,
 * F1.06 interaction contracts, F1.07 communication surfaces, actual exported
 * TypeScript declarations on disk, duplicate schema detection, and unsupported
 * contract-format claims.
 *
 * Usage:
 *   node scripts/verify-api-contracts.mjs
 *   node scripts/verify-api-contracts.mjs --json
 *   node scripts/verify-api-contracts.mjs --root <path> [--governance <path>] [--registry <path>] [--contracts <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_SURFACES = new Set([
  'INTERNAL_APPLICATION_INTERFACE',
  'EXTERNAL_REST_API',
  'ASYNCHRONOUS_EVENT_CONTRACT',
]);

const VALID_STATUSES = new Set([
  'IMPLEMENTED',
  'CONTRACT_ONLY',
  'PROPOSED_NOT_IMPLEMENTED',
]);

const ARTIFACT_REQUIRED_FORMATS = new Set([
  'OPENAPI_3',
  'JSON_SCHEMA_DRAFT',
  'PROTOBUF',
  'AVRO',
]);

const VALID_SCHEMA_FORMATS = new Set([
  'TYPESCRIPT_STATIC_CONTRACT',
  ...ARTIFACT_REQUIRED_FORMATS,
]);

const REQUIRED_RULE_IDS = [
  'CG-01',
  'CG-02',
  'CG-03',
  'CG-04',
  'CG-05',
  'CG-06',
  'CG-07',
  'CG-08',
  'CG-09',
  'CG-10',
];

const REQUIRED_EVOLUTION_KEYS = [
  'NON_BREAKING',
  'CONDITIONALLY_BREAKING',
  'BREAKING',
  'unknownFields',
  'deprecatedFields',
  'enumExpansion',
];

const REQUIRED_SCHEMA_FIELDS = [
  'id',
  'schemaName',
  'surface',
  'implementationStatus',
  'schemaFormat',
  'runtimeValidator',
  'ownerModuleId',
  'sourceFile',
  'evolutionPolicy',
  'ownerHandle',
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
  let governancePath = null;
  let registryPath = null;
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
    } else if (arg === '--governance') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --governance');
      governancePath = path.resolve(next);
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    governancePath: governancePath ?? path.join(root, 'docs/api-contract-governance.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    json,
  };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasExportedSymbol(sourceText, symbol) {
  const esc = escapeRegex(symbol);
  const declRe = new RegExp(
    `\\bexport\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:interface|type|class|function|const|let|var|enum)\\s+${esc}\\b`,
  );
  if (declRe.test(sourceText)) return true;
  const namedRe = new RegExp(`\\bexport\\s+(?:type\\s+)?\\{[^}]*\\b${esc}\\b[^}]*\\}`);
  return namedRe.test(sourceText);
}

function isPathCoveredByModule(filePath, declaredPaths) {
  return (declaredPaths || []).some((p) => {
    const norm = p.replace(/\/+$/, '');
    return filePath === norm || filePath.startsWith(`${norm}/`);
  });
}

function emptyFailure(root, checkName, detail) {
  return {
    ok: false,
    root,
    governanceVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      profileCount: 0,
      ruleCount: 0,
      schemaCount: 0,
      surfaceCounts: {},
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

export function validateApiContracts({ root, governancePath, registryPath, contractsPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(governancePath)) {
    return emptyFailure(root, 'governance_exists', `Governance file not found: ${governancePath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(governancePath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'governance_json',
      `Invalid JSON in ${governancePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const profiles = Array.isArray(doc.profiles) ? doc.profiles : [];
  const rules = Array.isArray(doc.schemaRules) ? doc.schemaRules : [];
  const evolution = doc && typeof doc.evolutionRules === 'object' && doc.evolutionRules !== null ? doc.evolutionRules : null;
  const schemas = Array.isArray(doc.contractRegistry) ? doc.contractRegistry : [];
  const gaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Governance policy schema, 3 profiles, CG-01..CG-10, evolution rules
  const policyIssues = [];
  if (typeof doc.governanceVersion !== 'string' || !doc.governanceVersion.trim()) {
    policyIssues.push('missing or empty governanceVersion');
  }
  const seenProfiles = new Set();
  for (const p of profiles) {
    if (!p || typeof p.id !== 'string' || !VALID_SURFACES.has(p.id)) {
      policyIssues.push(`invalid governance profile id "${String(p?.id)}"`);
    } else if (seenProfiles.has(p.id)) {
      policyIssues.push(`duplicate governance profile "${p.id}"`);
    } else {
      seenProfiles.add(p.id);
    }
  }
  for (const requiredSurface of VALID_SURFACES) {
    if (!seenProfiles.has(requiredSurface)) {
      policyIssues.push(`missing governance profile "${requiredSurface}"`);
    }
  }
  const seenRules = new Set();
  for (const r of rules) {
    if (!r || typeof r.id !== 'string' || !r.id.trim()) {
      policyIssues.push('schemaRule missing id');
      continue;
    }
    if (seenRules.has(r.id)) policyIssues.push(`duplicate schemaRule id "${r.id}"`);
    else seenRules.add(r.id);
  }
  for (const reqId of REQUIRED_RULE_IDS) {
    if (!seenRules.has(reqId)) policyIssues.push(`missing required schemaRule "${reqId}"`);
  }
  if (!evolution) {
    policyIssues.push('missing evolutionRules object');
  } else {
    for (const ek of REQUIRED_EVOLUTION_KEYS) {
      const val = evolution[ek];
      const okVal = (Array.isArray(val) && val.length > 0) || (typeof val === 'string' && val.trim().length > 0);
      if (!okVal) policyIssues.push(`evolutionRules missing non-empty "${ek}"`);
    }
  }
  record(
    'governance_schema_and_rules',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `${profiles.length} profiles, ${rules.length} rules (CG-01..CG-10), and evolution policies valid.`
      : policyIssues.join('; '),
  );

  // 2. Contract registry schema, enums, uniqueness & duplicate schema detection
  const regIssues = [];
  const seenIds = new Set();
  const seenDefinitions = new Set();
  const surfaceCounts = {};
  for (const sf of VALID_SURFACES) surfaceCounts[sf] = 0;

  if (schemas.length === 0) regIssues.push('contractRegistry must not be empty');
  for (const sc of schemas) {
    if (!sc || typeof sc !== 'object') {
      regIssues.push('contractRegistry entry must be an object');
      continue;
    }
    for (const f of REQUIRED_SCHEMA_FIELDS) {
      if (typeof sc[f] !== 'string' || !sc[f].trim()) {
        regIssues.push(`schema "${sc.id || '(unknown)'}" missing non-empty string field "${f}"`);
      }
    }
    if (typeof sc.id === 'string' && sc.id.trim()) {
      if (seenIds.has(sc.id)) regIssues.push(`duplicate schema id "${sc.id}"`);
      else seenIds.add(sc.id);
    }
    if (!VALID_SURFACES.has(sc.surface)) {
      regIssues.push(`schema "${sc.id}" has invalid surface "${String(sc.surface)}"`);
    } else {
      surfaceCounts[sc.surface] += 1;
    }
    if (!VALID_STATUSES.has(sc.implementationStatus)) {
      regIssues.push(`schema "${sc.id}" has invalid implementationStatus "${String(sc.implementationStatus)}"`);
    }
    if (!VALID_SCHEMA_FORMATS.has(sc.schemaFormat)) {
      regIssues.push(`schema "${sc.id}" has invalid schemaFormat "${String(sc.schemaFormat)}"`);
    }
    if (!Array.isArray(sc.consumerModuleIds) || sc.consumerModuleIds.length === 0) {
      regIssues.push(`schema "${sc.id}" must declare at least one consumerModuleId`);
    }
    if (!Array.isArray(sc.interactionIds) || sc.interactionIds.length === 0) {
      regIssues.push(`schema "${sc.id}" must link to at least one F1.06 interactionId`);
    }
    if (!Array.isArray(sc.exportedSymbols) || sc.exportedSymbols.length === 0) {
      regIssues.push(`schema "${sc.id}" must declare at least one exportedSymbol`);
    }
    if (sc.surface && sc.sourceFile && sc.schemaName) {
      const defKey = `${sc.surface}|${sc.sourceFile}|${sc.schemaName}`;
      if (seenDefinitions.has(defKey)) {
        regIssues.push(`duplicate schema definition "${sc.schemaName}" on ${sc.surface} (${sc.sourceFile})`);
      } else {
        seenDefinitions.add(defKey);
      }
    }
  }
  record(
    'contract_registry_uniqueness',
    regIssues.length === 0,
    regIssues.length === 0
      ? `${schemas.length} unique contract definitions valid across ${Object.values(surfaceCounts).filter((n) => n > 0).length} profiles.`
      : regIssues.join('; '),
  );

  // 3. No fabricated/AI owner handles
  const ownerIssues = [];
  let pendingHandleCount = 0;
  for (const sc of schemas) {
    const handle = typeof sc?.ownerHandle === 'string' ? sc.ownerHandle.trim() : '';
    if (!handle) {
      ownerIssues.push(`schema "${sc?.id || '(unknown)'}" has empty ownerHandle`);
      continue;
    }
    if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
      continue;
    }
    if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`schema "${sc.id}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${schemas.length} schema contracts awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 4. Ownership (F1.04) & interaction (F1.06) traceability
  const linkIssues = [];
  const moduleById = new Map();
  if (!fs.existsSync(registryPath)) {
    linkIssues.push(`missing F1.04 ownership registry: ${registryPath}`);
  } else {
    try {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      for (const m of Array.isArray(reg.modules) ? reg.modules : []) {
        if (m && typeof m.id === 'string') moduleById.set(m.id, m);
      }
    } catch (err) {
      linkIssues.push(`invalid JSON in ${registryPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const interactionIds = new Set();
  if (!fs.existsSync(contractsPath)) {
    linkIssues.push(`missing F1.06 interaction contracts: ${contractsPath}`);
  } else {
    try {
      const cdoc = JSON.parse(fs.readFileSync(contractsPath, 'utf8'));
      for (const ix of Array.isArray(cdoc.interactions) ? cdoc.interactions : []) {
        if (ix && typeof ix.id === 'string') interactionIds.add(ix.id);
      }
    } catch (err) {
      linkIssues.push(`invalid JSON in ${contractsPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const sc of schemas) {
    if (!sc || typeof sc !== 'object') continue;
    const ownerMod = moduleById.get(sc.ownerModuleId);
    if (!ownerMod) {
      linkIssues.push(`schema "${sc.id}" references unknown ownerModuleId "${sc.ownerModuleId}"`);
    } else if (typeof sc.sourceFile === 'string' && !isPathCoveredByModule(sc.sourceFile, ownerMod.paths)) {
      linkIssues.push(`schema "${sc.id}" sourceFile "${sc.sourceFile}" is not owned by module "${sc.ownerModuleId}"`);
    }
    for (const cId of Array.isArray(sc.consumerModuleIds) ? sc.consumerModuleIds : []) {
      if (!moduleById.has(cId)) {
        linkIssues.push(`schema "${sc.id}" references unknown consumerModuleId "${String(cId)}"`);
      }
    }
    for (const ixId of Array.isArray(sc.interactionIds) ? sc.interactionIds : []) {
      if (!interactionIds.has(ixId)) {
        linkIssues.push(`schema "${sc.id}" references unknown F1.06 interactionId "${String(ixId)}"`);
      }
    }
  }
  record(
    'ownership_and_interaction_traceability',
    linkIssues.length === 0,
    linkIssues.length === 0
      ? `All ${schemas.length} schemas trace to valid F1.04 owners, consumers, and F1.06 interaction IDs.`
      : linkIssues.join('; '),
  );

  // 5. Reject unsupported contract-format claims (OpenAPI/JSON Schema/Protobuf/Avro require disk artifact)
  const formatIssues = [];
  for (const sc of schemas) {
    if (!sc || typeof sc !== 'object') continue;
    if (ARTIFACT_REQUIRED_FORMATS.has(sc.schemaFormat)) {
      if (typeof sc.artifactPath !== 'string' || !sc.artifactPath.trim()) {
        formatIssues.push(`schema "${sc.id}" claims "${sc.schemaFormat}" without an artifactPath`);
      } else if (!fs.existsSync(path.join(root, sc.artifactPath))) {
        formatIssues.push(`schema "${sc.id}" artifactPath missing on disk: "${sc.artifactPath}"`);
      }
    }
  }
  record(
    'no_unsupported_contract_declarations',
    formatIssues.length === 0,
    formatIssues.length === 0
      ? 'Zero unsupported external schema format claims detected.'
      : formatIssues.join('; '),
  );

  // 6. Disk evidence & exported symbols exist for IMPLEMENTED and CONTRACT_ONLY entries
  const exportIssues = [];
  for (const sc of schemas) {
    if (!sc || typeof sc !== 'object') continue;
    if (sc.implementationStatus === 'PROPOSED_NOT_IMPLEMENTED') continue;
    const fullPath = typeof sc.sourceFile === 'string' ? path.join(root, sc.sourceFile) : null;
    if (!fullPath || !fs.existsSync(fullPath)) {
      exportIssues.push(`schema "${sc.id}" sourceFile missing on disk: "${String(sc.sourceFile)}"`);
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const sym of Array.isArray(sc.exportedSymbols) ? sc.exportedSymbols : []) {
      if (typeof sym !== 'string' || !hasExportedSymbol(content, sym)) {
        exportIssues.push(`schema "${sc.id}" exported symbol "${String(sym)}" not found in ${sc.sourceFile}`);
      }
    }
  }
  record(
    'source_evidence_and_exports',
    exportIssues.length === 0,
    exportIssues.length === 0
      ? 'All registered schema source files and exported symbols are evidenced on disk.'
      : exportIssues.join('; '),
  );

  // 7. Core REST & event envelope integrity (when files exist in root)
  const envelopeIssues = [];
  const apiPath = path.join(root, 'src/shared/api.ts');
  if (fs.existsSync(apiPath)) {
    const apiSrc = fs.readFileSync(apiPath, 'utf8');
    for (const sym of ['ApiErrorCode', 'ApiMeta', 'ApiSuccess', 'ApiError', 'ApiResponse']) {
      if (!hasExportedSymbol(apiSrc, sym)) {
        envelopeIssues.push(`REST envelope symbol "${sym}" missing from src/shared/api.ts`);
      }
    }
  }
  const eventsPath = path.join(root, 'src/shared/events.ts');
  if (fs.existsSync(eventsPath)) {
    const evSrc = fs.readFileSync(eventsPath, 'utf8');
    if (!hasExportedSymbol(evSrc, 'DomainEventEnvelope')) {
      envelopeIssues.push('Event envelope symbol "DomainEventEnvelope" missing from src/shared/events.ts');
    }
    for (const field of ['schemaVersion', 'tenantId', 'correlationId', 'idempotencyKey']) {
      if (!evSrc.includes(field)) {
        envelopeIssues.push(`Required event envelope field "${field}" missing from src/shared/events.ts`);
      }
    }
  }
  record(
    'envelope_and_error_consistency',
    envelopeIssues.length === 0,
    envelopeIssues.length === 0
      ? 'REST error/success envelopes and required event envelope metadata fields are intact.'
      : envelopeIssues.join('; '),
  );

  return {
    ok: errors.length === 0,
    root,
    governanceVersion: doc.governanceVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      profileCount: profiles.length,
      ruleCount: rules.length,
      schemaCount: schemas.length,
      surfaceCounts,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateApiContracts(args);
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
      `[verify-api-contracts] ok=${result.ok} profiles=${s.profileCount} rules=${s.ruleCount} schemas=${s.schemaCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
