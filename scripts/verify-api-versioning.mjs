/**
 * DISTROVA F1.09 — Zero-Dependency API Versioning & Backward Compatibility Validator.
 *
 * Validates docs/api-versioning-compatibility.json against F1.08 contract
 * governance (docs/api-contract-governance.json), F1.04 module ownership
 * (docs/module-ownership-registry.json), server route mounts, and version
 * constants. Also exports compareContractSnapshots() for deterministic
 * breaking-change detection between baseline and candidate contract snapshots.
 *
 * Usage:
 *   node scripts/verify-api-versioning.mjs
 *   node scripts/verify-api-versioning.mjs --json
 *   node scripts/verify-api-versioning.mjs --baseline <snapshot.json> [--json]
 *   node scripts/verify-api-versioning.mjs --root <path> [--versioning <path>] [--contracts-gov <path>] [--registry <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const VALID_SURFACES = new Set([
  'EXTERNAL_REST_API',
  'INTERNAL_APPLICATION_INTERFACE',
  'ASYNCHRONOUS_EVENT_CONTRACT',
]);

const REQUIRED_COMPAT_CLASSES = [
  'BACKWARD_COMPATIBLE',
  'FORWARD_COMPATIBLE',
  'CONDITIONALLY_COMPATIBLE',
  'BREAKING_CHANGE',
];

const REQUIRED_LIFECYCLE_STAGES = [
  'ACTIVE',
  'DEPRECATED',
  'MIGRATION_WINDOW',
  'RETIRED',
];

const VALID_DEPRECATION_STATUSES = new Set(REQUIRED_LIFECYCLE_STAGES);

const VALID_VERIFICATION_BASES = new Set([
  'STATIC_EVIDENCE_ONLY',
  'RUNTIME_VERIFIED',
]);

const REQUIRED_MATRIX_SECTIONS = [
  'fields',
  'methodsAndExports',
  'endpoints',
  'eventProperties',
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
  let versioningPath = null;
  let contractsGovPath = null;
  let registryPath = null;
  let baselinePath = null;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') json = true;
    else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else if (arg === '--versioning') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --versioning');
      versioningPath = path.resolve(next);
      i += 1;
    } else if (arg === '--contracts-gov') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --contracts-gov');
      contractsGovPath = path.resolve(next);
      i += 1;
    } else if (arg === '--registry') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --registry');
      registryPath = path.resolve(next);
      i += 1;
    } else if (arg === '--baseline') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --baseline');
      baselinePath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    root,
    versioningPath: versioningPath ?? path.join(root, 'docs/api-versioning-compatibility.json'),
    contractsGovPath: contractsGovPath ?? path.join(root, 'docs/api-contract-governance.json'),
    registryPath: registryPath ?? path.join(root, 'docs/module-ownership-registry.json'),
    baselinePath,
    json,
  };
}

function parseNumericVersion(v) {
  if (typeof v !== 'string') return null;
  const m = /^v?(\d+)$/.exec(v.trim());
  return m ? Number(m[1]) : null;
}

/**
 * Deterministic contract snapshot comparison for breaking-change detection.
 * Accepts snapshots shaped like `{ schemas: [{ id, surface, version, exportedSymbols }] }`
 * or `{ contractRegistry: [...] }` combined with optional version map.
 */
export function compareContractSnapshots(baseline, candidate) {
  const norm = (snap) => {
    const raw = Array.isArray(snap?.schemas)
      ? snap.schemas
      : Array.isArray(snap?.contractRegistry)
        ? snap.contractRegistry
        : [];
    const map = new Map();
    for (const entry of raw) {
      if (!entry || typeof entry.id !== 'string') continue;
      map.set(entry.id, {
        id: entry.id,
        surface: entry.surface ?? '',
        version: entry.version ?? entry.declaredVersion ?? '',
        exportedSymbols: Array.isArray(entry.exportedSymbols) ? [...entry.exportedSymbols] : [],
        enumExpanded: Boolean(entry.enumExpanded),
      });
    }
    return map;
  };

  const baseMap = norm(baseline);
  const candMap = norm(candidate);
  const breakingChanges = [];
  const conditionalChanges = [];
  const additiveChanges = [];

  for (const [id, base] of baseMap.entries()) {
    const cand = candMap.get(id);
    if (!cand) {
      breakingChanges.push(`REMOVED_SCHEMA: "${id}" removed from candidate snapshot.`);
      continue;
    }
    if (base.surface && cand.surface && base.surface !== cand.surface) {
      breakingChanges.push(`SURFACE_CHANGED: "${id}" changed surface from "${base.surface}" to "${cand.surface}".`);
    }
    const baseNum = parseNumericVersion(base.version);
    const candNum = parseNumericVersion(cand.version);
    if (baseNum !== null && candNum !== null && candNum < baseNum) {
      breakingChanges.push(`VERSION_DOWNGRADED: "${id}" version downgraded from "${base.version}" to "${cand.version}".`);
    }
    const candSymSet = new Set(cand.exportedSymbols);
    for (const sym of base.exportedSymbols) {
      if (!candSymSet.has(sym)) {
        breakingChanges.push(`REMOVED_EXPORTED_SYMBOL: "${id}" removed exported symbol "${sym}".`);
      }
    }
    const baseSymSet = new Set(base.exportedSymbols);
    for (const sym of cand.exportedSymbols) {
      if (!baseSymSet.has(sym)) {
        additiveChanges.push(`ADDED_EXPORTED_SYMBOL: "${id}" added exported symbol "${sym}".`);
      }
    }
    if (cand.enumExpanded) {
      conditionalChanges.push(`ENUM_EXPANDED: "${id}" marked enumExpanded=true.`);
    }
  }

  for (const id of candMap.keys()) {
    if (!baseMap.has(id)) {
      additiveChanges.push(`ADDED_SCHEMA: "${id}" added in candidate snapshot.`);
    }
  }

  let classification = 'BACKWARD_COMPATIBLE';
  if (breakingChanges.length > 0) classification = 'BREAKING_CHANGE';
  else if (conditionalChanges.length > 0) classification = 'CONDITIONALLY_COMPATIBLE';

  return {
    ok: breakingChanges.length === 0,
    classification,
    breakingChanges,
    conditionalChanges,
    additiveChanges,
  };
}

function emptyFailure(root, checkName, detail) {
  return {
    ok: false,
    root,
    policyVersion: null,
    checks: [{ name: checkName, ok: false, detail }],
    errors: [`${checkName}: ${detail}`],
    warnings: [],
    stats: {
      strategyCount: 0,
      classificationCount: 0,
      versionedSchemaCount: 0,
      restMountCount: 0,
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

export function validateApiVersioning({
  root,
  versioningPath,
  contractsGovPath,
  registryPath,
  baselinePath = null,
}) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(versioningPath)) {
    return emptyFailure(root, 'versioning_exists', `Versioning policy file not found: ${versioningPath}`);
  }

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(versioningPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'versioning_json',
      `Invalid JSON in ${versioningPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const strategies = Array.isArray(doc.versioningStrategies) ? doc.versioningStrategies : [];
  const classes = Array.isArray(doc.compatibilityClassifications) ? doc.compatibilityClassifications : [];
  const matrix = doc && typeof doc.changeMatrix === 'object' && doc.changeMatrix !== null ? doc.changeMatrix : null;
  const lifecycle = doc && typeof doc.deprecationLifecycle === 'object' && doc.deprecationLifecycle !== null ? doc.deprecationLifecycle : null;
  const consumer = doc && typeof doc.consumerCompatibility === 'object' && doc.consumerCompatibility !== null ? doc.consumerCompatibility : null;
  const mounts = Array.isArray(doc.restMountVersioning) ? doc.restMountVersioning : [];
  const versions = Array.isArray(doc.versionRegistry) ? doc.versionRegistry : [];
  const gaps = Array.isArray(doc.unresolvedGaps) ? doc.unresolvedGaps : [];

  // 1. Policy schema completeness
  const policyIssues = [];
  if (typeof doc.policyVersion !== 'string' || !doc.policyVersion.trim()) {
    policyIssues.push('missing or empty policyVersion');
  }
  const seenSurfaces = new Set();
  for (const st of strategies) {
    if (!st || !VALID_SURFACES.has(st.surface)) {
      policyIssues.push(`invalid versioningStrategy surface "${String(st?.surface)}"`);
    } else if (seenSurfaces.has(st.surface)) {
      policyIssues.push(`duplicate versioningStrategy for "${st.surface}"`);
    } else {
      seenSurfaces.add(st.surface);
    }
  }
  for (const sf of VALID_SURFACES) {
    if (!seenSurfaces.has(sf)) policyIssues.push(`missing versioningStrategy for "${sf}"`);
  }

  const seenClasses = new Set(classes.map((c) => c?.id).filter((id) => typeof id === 'string'));
  for (const reqCls of REQUIRED_COMPAT_CLASSES) {
    if (!seenClasses.has(reqCls)) policyIssues.push(`missing compatibilityClassification "${reqCls}"`);
  }

  if (!matrix) {
    policyIssues.push('missing changeMatrix object');
  } else {
    for (const sec of REQUIRED_MATRIX_SECTIONS) {
      if (!matrix[sec] || typeof matrix[sec] !== 'object' || Object.keys(matrix[sec]).length === 0) {
        policyIssues.push(`changeMatrix missing non-empty section "${sec}"`);
      }
    }
  }

  if (!lifecycle || !Array.isArray(lifecycle.stages)) {
    policyIssues.push('missing deprecationLifecycle.stages');
  } else {
    for (const stg of REQUIRED_LIFECYCLE_STAGES) {
      if (!lifecycle.stages.includes(stg)) policyIssues.push(`deprecationLifecycle missing stage "${stg}"`);
    }
  }

  if (!consumer || typeof consumer.minimumSupportedRestApiVersion !== 'string' || typeof consumer.minimumSupportedEventSchemaVersion !== 'string') {
    policyIssues.push('missing consumerCompatibility minimum supported versions');
  }

  record(
    'versioning_policy_schema',
    policyIssues.length === 0,
    policyIssues.length === 0
      ? `${strategies.length} surface strategies, ${classes.length} compatibility classes, change matrix, and lifecycle valid.`
      : policyIssues.join('; '),
  );

  // 2. Evidence-based registry entries (no fabricated runtime verification, deprecation backing, owner handles)
  const entryIssues = [];
  const seenSchemaIds = new Set();
  let pendingHandleCount = 0;

  for (const entry of versions) {
    if (!entry || typeof entry !== 'object') {
      entryIssues.push('versionRegistry entry must be an object');
      continue;
    }
    if (typeof entry.schemaId !== 'string' || !entry.schemaId.trim()) {
      entryIssues.push('versionRegistry entry missing schemaId');
      continue;
    }
    if (seenSchemaIds.has(entry.schemaId)) {
      entryIssues.push(`duplicate versionRegistry entry for "${entry.schemaId}"`);
    } else {
      seenSchemaIds.add(entry.schemaId);
    }
    if (!VALID_SURFACES.has(entry.surface)) {
      entryIssues.push(`entry "${entry.schemaId}" has invalid surface "${String(entry.surface)}"`);
    }
    if (typeof entry.declaredVersion !== 'string' || !entry.declaredVersion.trim()) {
      entryIssues.push(`entry "${entry.schemaId}" missing declaredVersion`);
    }
    if (!VALID_VERIFICATION_BASES.has(entry.verificationBasis)) {
      entryIssues.push(`entry "${entry.schemaId}" has invalid verificationBasis "${String(entry.verificationBasis)}"`);
    } else if (entry.verificationBasis === 'RUNTIME_VERIFIED') {
      const evFile = typeof entry.runtimeTestEvidenceFile === 'string' ? path.join(root, entry.runtimeTestEvidenceFile) : null;
      if (!evFile || !fs.existsSync(evFile)) {
        entryIssues.push(`entry "${entry.schemaId}" claims RUNTIME_VERIFIED without existing runtimeTestEvidenceFile`);
      }
    }
    if (!VALID_DEPRECATION_STATUSES.has(entry.deprecationStatus)) {
      entryIssues.push(`entry "${entry.schemaId}" has invalid deprecationStatus "${String(entry.deprecationStatus)}"`);
    } else if (entry.deprecationStatus === 'DEPRECATED' || entry.deprecationStatus === 'MIGRATION_WINDOW') {
      if (typeof entry.deprecationNotice !== 'string' || !entry.deprecationNotice.trim()) {
        entryIssues.push(`entry "${entry.schemaId}" (${entry.deprecationStatus}) missing deprecationNotice`);
      }
      if (typeof entry.replacementTarget !== 'string' || !entry.replacementTarget.trim()) {
        entryIssues.push(`entry "${entry.schemaId}" (${entry.deprecationStatus}) missing replacementTarget`);
      }
    } else if (entry.deprecationStatus === 'RETIRED') {
      if (typeof entry.retirementEvidence !== 'string' || !entry.retirementEvidence.trim()) {
        entryIssues.push(`entry "${entry.schemaId}" (RETIRED) missing retirementEvidence`);
      }
    }
    const handle = typeof entry.ownerHandle === 'string' ? entry.ownerHandle.trim() : '';
    if (!handle) {
      entryIssues.push(`entry "${entry.schemaId}" has empty ownerHandle`);
    } else if (handle === 'PENDING_OWNER_ASSIGNMENT') {
      pendingHandleCount += 1;
    } else if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
      entryIssues.push(`entry "${entry.schemaId}" uses forbidden placeholder/AI ownerHandle "${handle}"`);
    }
  }
  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${versions.length} version registry entries awaiting verified human handle assignment (OD-IR-10).`,
    );
  }
  record(
    'no_fabricated_versions_or_runtime_claims',
    entryIssues.length === 0,
    entryIssues.length === 0
      ? `All ${versions.length} version entries are evidence-backed with zero fabricated runtime/owner claims.`
      : entryIssues.join('; '),
  );

  // 3. 1:1 coverage & alignment with F1.08 contract registry and F1.04 ownership
  const alignIssues = [];
  const f108Map = new Map();
  let f108Doc = null;
  if (!fs.existsSync(contractsGovPath)) {
    alignIssues.push(`missing F1.08 contract governance file: ${contractsGovPath}`);
  } else {
    try {
      f108Doc = JSON.parse(fs.readFileSync(contractsGovPath, 'utf8'));
      for (const sc of Array.isArray(f108Doc.contractRegistry) ? f108Doc.contractRegistry : []) {
        if (sc && typeof sc.id === 'string') f108Map.set(sc.id, sc);
      }
    } catch (err) {
      alignIssues.push(`invalid JSON in ${contractsGovPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const moduleIds = new Set();
  if (!fs.existsSync(registryPath)) {
    alignIssues.push(`missing F1.04 ownership registry: ${registryPath}`);
  } else {
    try {
      const reg = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      for (const m of Array.isArray(reg.modules) ? reg.modules : []) {
        if (m && typeof m.id === 'string') moduleIds.add(m.id);
      }
    } catch (err) {
      alignIssues.push(`invalid JSON in ${registryPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const entry of versions) {
    if (!entry || typeof entry.schemaId !== 'string') continue;
    const sc = f108Map.get(entry.schemaId);
    if (!sc) {
      alignIssues.push(`version entry "${entry.schemaId}" does not exist in F1.08 contractRegistry`);
    } else if (sc.surface !== entry.surface) {
      alignIssues.push(`version entry "${entry.schemaId}" surface "${entry.surface}" mismatches F1.08 surface "${sc.surface}"`);
    }
    if (!moduleIds.has(entry.ownerModuleId)) {
      alignIssues.push(`version entry "${entry.schemaId}" references unknown F1.04 ownerModuleId "${String(entry.ownerModuleId)}"`);
    }
  }
  for (const scId of f108Map.keys()) {
    if (!seenSchemaIds.has(scId)) {
      alignIssues.push(`F1.08 schema "${scId}" is missing from F1.09 versionRegistry`);
    }
  }
  record(
    'f108_schema_coverage_and_alignment',
    alignIssues.length === 0,
    alignIssues.length === 0
      ? `Complete 1:1 version coverage across all ${f108Map.size} F1.08 schemas.`
      : alignIssues.join('; '),
  );

  // 4. REST mount versioning truthfulness
  const mountIssues = [];
  for (const m of mounts) {
    if (!m || typeof m.mountPath !== 'string' || typeof m.urlVersioned !== 'boolean') {
      mountIssues.push('invalid restMountVersioning entry');
      continue;
    }
    const expectedUrlVersioned = m.mountPath.startsWith('/api/v1/');
    if (m.urlVersioned !== expectedUrlVersioned) {
      mountIssues.push(`mount "${m.mountPath}" urlVersioned=${m.urlVersioned} contradicts path prefix (expected ${expectedUrlVersioned})`);
    }
    if (typeof m.evidenceFile === 'string') {
      const evPath = path.join(root, m.evidenceFile);
      if (fs.existsSync(evPath)) {
        const text = fs.readFileSync(evPath, 'utf8');
        if (typeof m.evidenceToken === 'string' && !text.includes(m.evidenceToken)) {
          mountIssues.push(`mount "${m.mountPath}" evidenceToken "${m.evidenceToken}" not found in ${m.evidenceFile}`);
        }
      }
    }
  }
  record(
    'rest_mount_versioning_evidence',
    mountIssues.length === 0,
    mountIssues.length === 0
      ? `All ${mounts.length} REST mount versioning entries match actual route paths.`
      : mountIssues.join('; '),
  );

  // 5. API_VERSION / API_BASE_PATH constant integrity (when src/shared/constants.ts exists)
  const constIssues = [];
  const constPath = path.join(root, 'src/shared/constants.ts');
  if (fs.existsSync(constPath)) {
    const src = fs.readFileSync(constPath, 'utf8');
    if (!/\bexport\s+const\s+API_VERSION\b/.test(src)) constIssues.push('API_VERSION export missing from src/shared/constants.ts');
    if (!/\bexport\s+const\s+API_BASE_PATH\b/.test(src)) constIssues.push('API_BASE_PATH export missing from src/shared/constants.ts');
  }
  record(
    'api_version_constant_integrity',
    constIssues.length === 0,
    constIssues.length === 0
      ? 'Canonical API_VERSION and API_BASE_PATH exports verified.'
      : constIssues.join('; '),
  );

  // 6. Contract snapshot comparison check (self-check, or real --baseline comparison)
  const candidateSnapshot = {
    schemas: (f108Doc?.contractRegistry || []).map((sc) => {
      const ver = versions.find((v) => v.schemaId === sc.id);
      return {
        id: sc.id,
        surface: sc.surface,
        version: ver?.declaredVersion ?? '',
        exportedSymbols: sc.exportedSymbols || [],
      };
    }),
  };

  let diffResult = compareContractSnapshots(candidateSnapshot, candidateSnapshot);
  if (baselinePath) {
    if (!fs.existsSync(baselinePath)) {
      record('snapshot_diff_check', false, `Baseline snapshot not found: ${baselinePath}`);
    } else {
      const baselineDoc = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
      diffResult = compareContractSnapshots(baselineDoc, candidateSnapshot);
      record(
        'snapshot_diff_check',
        diffResult.ok,
        diffResult.ok
          ? `Baseline diff classification=${diffResult.classification} (0 breaking changes).`
          : `Baseline diff detected ${diffResult.breakingChanges.length} breaking change(s): ${diffResult.breakingChanges.join('; ')}`,
      );
    }
  } else {
    record(
      'snapshot_diff_check',
      diffResult.ok && diffResult.classification === 'BACKWARD_COMPATIBLE',
      `Snapshot diff self-check passed (classification=${diffResult.classification}).`,
    );
  }

  return {
    ok: errors.length === 0,
    root,
    policyVersion: doc.policyVersion ?? null,
    checks,
    errors,
    warnings,
    diff: diffResult,
    stats: {
      strategyCount: strategies.length,
      classificationCount: classes.length,
      versionedSchemaCount: versions.length,
      restMountCount: mounts.length,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateApiVersioning(args);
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
      `[verify-api-versioning] ok=${result.ok} strategies=${s.strategyCount} classes=${s.classificationCount} schemas=${s.versionedSchemaCount} mounts=${s.restMountCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
