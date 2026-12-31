/**
 * DISTROVA F1.07 — Zero-Dependency Internal API Design Standards Validator.
 *
 * Validates docs/internal-api-standards.json against F1.04 module ownership
 * (docs/module-ownership-registry.json), F1.06 interaction contracts
 * (docs/module-interaction-contracts.json), F1.03 boundary policy
 * (docs/architecture-boundary-policy.json), and actual repository source exports.
 *
 * Usage:
 *   node scripts/verify-internal-apis.mjs
 *   node scripts/verify-internal-apis.mjs --json
 *   node scripts/verify-internal-apis.mjs --root <path> [--standards <path>] [--registry <path>] [--contracts <path>] [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_SURFACES = new Set([
  'INTERNAL_APPLICATION_INTERFACE',
  'EXTERNAL_REST_API',
  'ASYNCHRONOUS_EVENT_CONTRACT',
]);

const VALID_IMPLEMENTATION_STATUSES = new Set([
  'IMPLEMENTED',
  'PROPOSED_NOT_IMPLEMENTED',
  'STUB_501',
]);

const REQUIRED_STANDARD_IDS = [
  'IAS-01',
  'IAS-02',
  'IAS-03',
  'IAS-04',
  'IAS-05',
  'IAS-06',
  'IAS-07',
  'IAS-08',
  'IAS-09',
  'IAS-10',
];

const REQUIRED_STANDARD_FIELDS = ['id', 'title', 'category', 'requirement', 'enforcement'];

const REQUIRED_INTERFACE_FIELDS = [
  'id',
  'surface',
  'implementationStatus',
  'ownerModuleId',
  'sourceFile',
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

const CORE_CONTRACT_CHECKS = [
  {
    file: 'src/shared/api.ts',
    symbols: ['ApiErrorCode', 'ApiMeta', 'ApiSuccess', 'ApiError', 'ApiResponse'],
  },
  {
    file: 'server/middleware/requestContext.ts',
    symbols: ['RequestContext', 'attachRequestContext', 'sendSuccess', 'sendError', 'requireTenantContext', 'requireIdempotencyKey'],
  },
  {
    file: 'server/middleware/errorHandler.ts',
    symbols: ['apiNotFoundHandler', 'globalErrorHandler'],
  },
];

function parseArgs(argv) {
  let root = process.cwd();
  let standardsPath = null;
  let registryPath = null;
  let contractsPath = null;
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
    } else if (arg === '--standards') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --standards');
      standardsPath = path.resolve(next);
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
    standardsPath: standardsPath ?? path.join(root, 'docs/internal-api-standards.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    contractsPath: contractsPath ?? path.join(root, 'docs/module-interaction-contracts.json'),
    policyPath: policyPath ?? path.join(root, 'docs/architecture-boundary-policy.json'),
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
    standardsVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      standardCount: 0,
      surfaceCount: 0,
      interfaceCount: 0,
      coveredExceptionCount: 0,
      unresolvedGapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

export function validateInternalApis({ root, standardsPath, registryPath, contractsPath, policyPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(standardsPath)) {
    return emptyFailure(root, 'standards_exists', `Standards file not found: ${standardsPath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(standardsPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'standards_json',
      `Invalid JSON in ${standardsPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const surfaces = Array.isArray(doc.surfaceDefinitions) ? doc.surfaceDefinitions : [];
  const standards = Array.isArray(doc.standards) ? doc.standards : [];
  const interfaces = Array.isArray(doc.verifiedInterfaces) ? doc.verifiedInterfaces : [];
  const unresolvedGaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Standards schema & required IAS-01..IAS-10 rules
  const schemaIssues = [];
  if (typeof doc.standardsVersion !== 'string' || !doc.standardsVersion.trim()) {
    schemaIssues.push('missing or empty standardsVersion');
  }
  const seenStandardIds = new Set();
  for (const s of standards) {
    if (!s || typeof s !== 'object') {
      schemaIssues.push('standard entry must be an object');
      continue;
    }
    for (const f of REQUIRED_STANDARD_FIELDS) {
      if (typeof s[f] !== 'string' || !s[f].trim()) {
        schemaIssues.push(`standard "${s.id || '(unknown)'}" missing non-empty string field "${f}"`);
      }
    }
    if (typeof s.id === 'string' && s.id.trim()) {
      if (seenStandardIds.has(s.id)) schemaIssues.push(`duplicate standard id "${s.id}"`);
      else seenStandardIds.add(s.id);
    }
  }
  for (const reqId of REQUIRED_STANDARD_IDS) {
    if (!seenStandardIds.has(reqId)) {
      schemaIssues.push(`missing required standard "${reqId}"`);
    }
  }
  if (interfaces.length === 0) {
    schemaIssues.push('verifiedInterfaces array must not be empty');
  }
  record(
    'standards_schema_and_rules',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${standards.length} standards (IAS-01..IAS-10) and ${interfaces.length} interface entries valid.`
      : schemaIssues.join('; '),
  );

  // 2. Surface separation & interface enum/ID checks
  const surfaceIssues = [];
  const definedSurfaceIds = new Set();
  for (const sf of surfaces) {
    if (!sf || typeof sf.id !== 'string' || !VALID_SURFACES.has(sf.id)) {
      surfaceIssues.push(`invalid surfaceDefinition id "${String(sf?.id)}"`);
    } else {
      definedSurfaceIds.add(sf.id);
    }
  }
  for (const requiredSurface of VALID_SURFACES) {
    if (!definedSurfaceIds.has(requiredSurface)) {
      surfaceIssues.push(`missing surfaceDefinition "${requiredSurface}"`);
    }
  }
  const seenIfIds = new Set();
  for (const iface of interfaces) {
    if (!iface || typeof iface !== 'object') {
      surfaceIssues.push('interface entry must be an object');
      continue;
    }
    for (const f of REQUIRED_INTERFACE_FIELDS) {
      if (typeof iface[f] !== 'string' || !iface[f].trim()) {
        surfaceIssues.push(`interface "${iface.id || '(unknown)'}" missing non-empty string field "${f}"`);
      }
    }
    if (typeof iface.id === 'string' && iface.id.trim()) {
      if (seenIfIds.has(iface.id)) surfaceIssues.push(`duplicate interface id "${iface.id}"`);
      else seenIfIds.add(iface.id);
    }
    if (!VALID_SURFACES.has(iface.surface)) {
      surfaceIssues.push(`interface "${iface.id}" has invalid surface "${String(iface.surface)}"`);
    }
    if (!VALID_IMPLEMENTATION_STATUSES.has(iface.implementationStatus)) {
      surfaceIssues.push(`interface "${iface.id}" has invalid implementationStatus "${String(iface.implementationStatus)}"`);
    }
    if (!Array.isArray(iface.exportedSymbols) || iface.exportedSymbols.length === 0) {
      surfaceIssues.push(`interface "${iface.id}" must declare at least one exportedSymbol`);
    }
    if (!Array.isArray(iface.interactionIds) || iface.interactionIds.length === 0) {
      surfaceIssues.push(`interface "${iface.id}" must link to at least one F1.06 interactionId`);
    }
  }
  record(
    'surface_separation_and_enums',
    surfaceIssues.length === 0,
    surfaceIssues.length === 0
      ? `All ${surfaces.length} communication surfaces distinct and all ${interfaces.length} interface entries valid.`
      : surfaceIssues.join('; '),
  );

  // 3. Owner handle integrity (no fabricated/AI handles)
  const ownerIssues = [];
  let pendingHandleCount = 0;
  for (const iface of interfaces) {
    const handle = typeof iface?.ownerHandle === 'string' ? iface.ownerHandle.trim() : '';
    if (!handle) {
      ownerIssues.push(`interface "${iface?.id || '(unknown)'}" has empty ownerHandle`);
      continue;
    }
    if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
      continue;
    }
    if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      ownerIssues.push(`interface "${iface.id}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${interfaces.length} internal API entries awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_owners',
    ownerIssues.length === 0,
    ownerIssues.length === 0
      ? `Zero fabricated/AI owner handles (${pendingHandleCount} explicitly pending).`
      : ownerIssues.join('; '),
  );

  // 4. Ownership (F1.04), interaction (F1.06), and F1.03 AE-* linkage + path ownership check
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

  const approvedIds = new Set();
  const coveredExceptionIds = new Set();
  if (!fs.existsSync(policyPath)) {
    linkIssues.push(`missing F1.03 boundary policy: ${policyPath}`);
  } else {
    try {
      const pdoc = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
      for (const ex of Array.isArray(pdoc.approvedExceptions) ? pdoc.approvedExceptions : []) {
        if (ex && typeof ex.id === 'string') approvedIds.add(ex.id);
      }
    } catch (err) {
      linkIssues.push(`invalid JSON in ${policyPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const iface of interfaces) {
    if (!iface || typeof iface !== 'object') continue;
    const ownerMod = moduleById.get(iface.ownerModuleId);
    if (!ownerMod) {
      linkIssues.push(`interface "${iface.id}" references unknown ownerModuleId "${iface.ownerModuleId}"`);
    } else if (typeof iface.sourceFile === 'string' && !isPathCoveredByModule(iface.sourceFile, ownerMod.paths)) {
      linkIssues.push(
        `interface "${iface.id}" sourceFile "${iface.sourceFile}" is not owned by module "${iface.ownerModuleId}"`,
      );
    }
    for (const ixId of Array.isArray(iface.interactionIds) ? iface.interactionIds : []) {
      if (!interactionIds.has(ixId)) {
        linkIssues.push(`interface "${iface.id}" references unknown F1.06 interactionId "${String(ixId)}"`);
      }
    }
    for (const aeId of Array.isArray(iface.linkedExceptions) ? iface.linkedExceptions : []) {
      if (!approvedIds.has(aeId)) {
        linkIssues.push(`interface "${iface.id}" references unknown F1.03 exception "${String(aeId)}"`);
      } else {
        coveredExceptionIds.add(aeId);
      }
    }
  }
  for (const aeId of approvedIds) {
    if (!coveredExceptionIds.has(aeId)) {
      linkIssues.push(`F1.03 approved exception "${aeId}" is not linked to any verified interface entry`);
    }
  }
  record(
    'ownership_interaction_and_exception_links',
    linkIssues.length === 0,
    linkIssues.length === 0
      ? `All ${interfaces.length} interfaces trace to F1.04 owners, F1.06 interactions, and ${coveredExceptionIds.size}/${approvedIds.size} F1.03 exceptions.`
      : linkIssues.join('; '),
  );

  // 5. Source files exist & declared exported symbols are evidenced on disk
  const exportIssues = [];
  for (const iface of interfaces) {
    if (!iface || typeof iface !== 'object') continue;
    if (iface.implementationStatus !== 'IMPLEMENTED') continue;
    const fullPath = typeof iface.sourceFile === 'string' ? path.join(root, iface.sourceFile) : null;
    if (!fullPath || !fs.existsSync(fullPath)) {
      exportIssues.push(`interface "${iface.id}" sourceFile missing on disk: "${String(iface.sourceFile)}"`);
      continue;
    }
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const sym of Array.isArray(iface.exportedSymbols) ? iface.exportedSymbols : []) {
      if (typeof sym !== 'string' || !hasExportedSymbol(content, sym)) {
        exportIssues.push(`interface "${iface.id}" exported symbol "${String(sym)}" not found in ${iface.sourceFile}`);
      }
    }
  }
  record(
    'source_evidence_and_exports',
    exportIssues.length === 0,
    exportIssues.length === 0
      ? 'All IMPLEMENTED interface source files and declared exported symbols are evidenced on disk.'
      : exportIssues.join('; '),
  );

  // 6. Core REST/context/error envelope contract presence (when those files exist in root)
  const coreIssues = [];
  for (const entry of CORE_CONTRACT_CHECKS) {
    const fullPath = path.join(root, entry.file);
    if (!fs.existsSync(fullPath)) continue;
    const content = fs.readFileSync(fullPath, 'utf8');
    for (const sym of entry.symbols) {
      if (!hasExportedSymbol(content, sym)) {
        coreIssues.push(`core contract symbol "${sym}" missing from ${entry.file}`);
      }
    }
  }
  record(
    'core_envelope_contracts',
    coreIssues.length === 0,
    coreIssues.length === 0
      ? 'Core REST envelope, RequestContext, tenant/idempotency guards, and error handler contracts are intact.'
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
      standardCount: standards.length,
      surfaceCount: surfaces.length,
      interfaceCount: interfaces.length,
      coveredExceptionCount: coveredExceptionIds.size,
      unresolvedGapCount: unresolvedGaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateInternalApis(args);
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
      `[verify-internal-apis] ok=${result.ok} standards=${s.standardCount} surfaces=${s.surfaceCount} interfaces=${s.interfaceCount} exceptions=${s.coveredExceptionCount} gaps=${s.unresolvedGapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
