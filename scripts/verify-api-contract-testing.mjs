/**
 * DISTROVA F1.20 — Zero-Dependency API Contract Testing & Compatibility Validator.
 *
 * Reuses F1.08 (docs/api-contract-governance.json) and F1.09
 * (docs/api-versioning-compatibility.json) as authoritative sources, compares
 * live contract metadata against docs/api-contract-snapshot.json, classifies
 * drift as NON_BREAKING / CONDITIONALLY_BREAKING / BREAKING, and verifies
 * 20/20 contract-to-test traceability without fabricating OpenAPI, JSON Schema,
 * Pact, or CONTRACT_ONLY provider verification claims.
 *
 * Usage:
 *   node scripts/verify-api-contract-testing.mjs
 *   node scripts/verify-api-contract-testing.mjs --json
 *   node scripts/verify-api-contract-testing.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_CLASSIFICATIONS = [
  'SCHEMA_STRUCTURE_VALIDATION',
  'REQUEST_RESPONSE_VALIDATION',
  'PROVIDER_CONTRACT_VERIFICATION',
  'CONSUMER_COMPATIBILITY_VERIFICATION',
  'VERSION_BACKWARD_COMPATIBILITY',
];

const REQUIRED_MODES = ['STATIC_TYPESCRIPT_CONTRACT', 'RUNTIME_HTTP_VERIFICATION'];
const REQUIRED_COMPAT_CLASSES = ['NON_BREAKING', 'CONDITIONALLY_BREAKING', 'BREAKING'];

function parseNumericVersion(raw) {
  if (typeof raw !== 'string') return null;
  const m = /^v?(\d+)$/i.exec(raw.trim());
  return m ? Number.parseInt(m[1], 10) : null;
}

/**
 * Executable snapshot compatibility comparator.
 * Returns { overall: 'NON_BREAKING' | 'CONDITIONALLY_BREAKING' | 'BREAKING', changes: [...] }.
 */
export function compareContractCompatibility(baseline, live) {
  const changes = [];
  const baseContracts = new Map((baseline?.contracts || []).map((c) => [c.id, c]));
  const liveContracts = new Map((live?.contracts || []).map((c) => [c.id, c]));

  for (const [id, b] of baseContracts.entries()) {
    const l = liveContracts.get(id);
    if (!l) {
      changes.push({ classification: 'BREAKING', kind: 'REMOVED_CONTRACT', contractId: id, detail: `Contract ${id} was removed.` });
      continue;
    }
    if (b.surface !== l.surface) {
      changes.push({
        classification: 'BREAKING',
        kind: 'SURFACE_CHANGED',
        contractId: id,
        detail: `Contract ${id} surface changed from ${b.surface} to ${l.surface}.`,
      });
    }
    if (b.implementationStatus === 'IMPLEMENTED' && l.implementationStatus === 'CONTRACT_ONLY') {
      changes.push({
        classification: 'BREAKING',
        kind: 'IMPLEMENTATION_REGRESSED',
        contractId: id,
        detail: `Contract ${id} regressed from IMPLEMENTED to CONTRACT_ONLY.`,
      });
    } else if (b.implementationStatus === 'CONTRACT_ONLY' && l.implementationStatus === 'IMPLEMENTED') {
      changes.push({
        classification: 'NON_BREAKING',
        kind: 'IMPLEMENTATION_PROMOTED',
        contractId: id,
        detail: `Contract ${id} promoted from CONTRACT_ONLY to IMPLEMENTED.`,
      });
    }

    const baseSyms = new Set(b.exportedSymbols || []);
    const liveSyms = new Set(l.exportedSymbols || []);
    for (const sym of baseSyms) {
      if (!liveSyms.has(sym)) {
        changes.push({
          classification: 'BREAKING',
          kind: 'REMOVED_EXPORTED_SYMBOL',
          contractId: id,
          detail: `Exported symbol "${sym}" removed from ${id}.`,
        });
      }
    }
    for (const sym of liveSyms) {
      if (!baseSyms.has(sym)) {
        changes.push({
          classification: 'NON_BREAKING',
          kind: 'ADDED_EXPORTED_SYMBOL',
          contractId: id,
          detail: `Exported symbol "${sym}" added to ${id}.`,
        });
      }
    }

    const bVer = parseNumericVersion(b.declaredVersion);
    const lVer = parseNumericVersion(l.declaredVersion);
    const bMin = parseNumericVersion(b.minimumSupportedVersion);
    const lMin = parseNumericVersion(l.minimumSupportedVersion);
    if (bVer !== null && lVer !== null) {
      if (lVer < bVer) {
        changes.push({
          classification: 'BREAKING',
          kind: 'VERSION_DOWNGRADED',
          contractId: id,
          detail: `Contract ${id} version downgraded from ${b.declaredVersion} to ${l.declaredVersion}.`,
        });
      } else if (lVer > bVer) {
        if (lMin !== null && bVer < lMin) {
          changes.push({
            classification: 'BREAKING',
            kind: 'MINIMUM_VERSION_RAISED_UNSUPPORTED',
            contractId: id,
            detail: `Contract ${id} minimumSupportedVersion ${l.minimumSupportedVersion} dropped prior version ${b.declaredVersion}.`,
          });
        } else {
          changes.push({
            classification: 'CONDITIONALLY_BREAKING',
            kind: 'VERSION_MAJOR_BUMPED',
            contractId: id,
            detail: `Contract ${id} bumped from ${b.declaredVersion} to ${l.declaredVersion}.`,
          });
        }
      }
    } else if (bMin !== null && lMin !== null && lMin > bMin) {
      changes.push({
        classification: 'BREAKING',
        kind: 'MINIMUM_VERSION_RAISED_UNSUPPORTED',
        contractId: id,
        detail: `Contract ${id} minimumSupportedVersion raised from ${b.minimumSupportedVersion} to ${l.minimumSupportedVersion}.`,
      });
    }

    if (b.deprecationStatus === 'ACTIVE' && l.deprecationStatus === 'DEPRECATED') {
      changes.push({
        classification: 'CONDITIONALLY_BREAKING',
        kind: 'DEPRECATED_MARKED',
        contractId: id,
        detail: `Contract ${id} transitioned from ACTIVE to DEPRECATED.`,
      });
    }

    // Optional enumMembers support for executable enum-expansion checks
    if (b.enumMembers && l.enumMembers) {
      for (const [enumName, oldMembers] of Object.entries(b.enumMembers)) {
        const newMembers = l.enumMembers[enumName];
        if (!Array.isArray(newMembers)) {
          changes.push({
            classification: 'BREAKING',
            kind: 'REMOVED_ENUM',
            contractId: id,
            detail: `Enum "${enumName}" removed from ${id}.`,
          });
          continue;
        }
        const oldSet = new Set(oldMembers);
        const newSet = new Set(newMembers);
        for (const member of oldSet) {
          if (!newSet.has(member)) {
            changes.push({
              classification: 'BREAKING',
              kind: 'REMOVED_ENUM_MEMBER',
              contractId: id,
              detail: `Enum member "${enumName}.${member}" removed from ${id}.`,
            });
          }
        }
        for (const member of newSet) {
          if (!oldSet.has(member)) {
            changes.push({
              classification: 'CONDITIONALLY_BREAKING',
              kind: 'ENUM_EXPANDED',
              contractId: id,
              detail: `Enum member "${enumName}.${member}" added to ${id} (breaks exhaustive switches).`,
            });
          }
        }
      }
    }
  }

  for (const id of liveContracts.keys()) {
    if (!baseContracts.has(id)) {
      changes.push({ classification: 'NON_BREAKING', kind: 'ADDED_CONTRACT', contractId: id, detail: `Contract ${id} added.` });
    }
  }

  const baseMounts = new Set((baseline?.restMounts || []).map((m) => m.mountPath));
  const liveMounts = new Set((live?.restMounts || []).map((m) => m.mountPath));
  for (const mp of baseMounts) {
    if (!liveMounts.has(mp)) {
      changes.push({ classification: 'BREAKING', kind: 'REST_MOUNT_REMOVED', contractId: mp, detail: `REST mount ${mp} removed.` });
    }
  }
  for (const mp of liveMounts) {
    if (!baseMounts.has(mp)) {
      changes.push({ classification: 'NON_BREAKING', kind: 'ADDED_REST_MOUNT', contractId: mp, detail: `REST mount ${mp} added.` });
    }
  }

  let overall = 'NON_BREAKING';
  if (changes.some((c) => c.classification === 'BREAKING')) overall = 'BREAKING';
  else if (changes.some((c) => c.classification === 'CONDITIONALLY_BREAKING')) overall = 'CONDITIONALLY_BREAKING';

  return { overall, changes };
}

function buildLiveSnapshot(f108, f109) {
  const vrById = new Map((f109.versionRegistry || []).map((v) => [v.schemaId, v]));
  return {
    restMounts: (f109.restMountVersioning || [])
      .map((m) => ({
        mountPath: m.mountPath,
        urlVersioned: m.urlVersioned,
        envelopeVersion: m.envelopeVersion,
      }))
      .sort((a, b) => a.mountPath.localeCompare(b.mountPath)),
    contracts: (f108.contractRegistry || [])
      .map((c) => {
        const v = vrById.get(c.id);
        return {
          id: c.id,
          schemaName: c.schemaName,
          surface: c.surface,
          implementationStatus: c.implementationStatus,
          ownerModuleId: c.ownerModuleId,
          sourceFile: c.sourceFile,
          exportedSymbols: [...(c.exportedSymbols || [])].sort(),
          declaredVersion: v ? v.declaredVersion : 'UNSPECIFIED',
          minimumSupportedVersion: v ? v.minimumSupportedVersion : 'UNSPECIFIED',
          deprecationStatus: v ? v.deprecationStatus : 'ACTIVE',
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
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
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing file argument after --policy');
      policyPath = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, policyPath: policyPath ?? path.join(root, 'docs/api-contract-testing-policy.json'), json };
}

export function validateApiContractTesting({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/api-contract-testing-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    classificationCount: 0,
    contractCount: 0,
    tracedContractCount: 0,
    runtimeHttpCount: 0,
    staticContractCount: 0,
    providerVerifiedCount: 0,
    contractOnlyCount: 0,
    restMountCount: 0,
    compatibilityStatus: 'UNKNOWN',
    snapshotChangeCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. contract_test_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[contract_test_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[contract_test_policy_schema] Invalid JSON in api-contract-testing-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[contract_test_policy_schema] Missing non-empty policyVersion.');
  }

  const classifications = Array.isArray(policy.classifications) ? policy.classifications : [];
  stats.classificationCount = classifications.length;
  const classIds = new Set(classifications.map((c) => c && c.id));
  for (const req of REQUIRED_CLASSIFICATIONS) {
    if (!classIds.has(req)) errors.push(`[contract_test_policy_schema] Missing required classification: ${req}`);
  }

  const modes = new Set((policy.verificationModes || []).map((m) => m && m.id));
  for (const req of REQUIRED_MODES) {
    if (!modes.has(req)) errors.push(`[contract_test_policy_schema] Missing required verificationMode: ${req}`);
  }

  const compatIds = new Set((policy.compatibilityClassifications || []).map((c) => c && c.id));
  for (const req of REQUIRED_COMPAT_CLASSES) {
    if (!compatIds.has(req)) errors.push(`[contract_test_policy_schema] Missing required compatibilityClassification: ${req}`);
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. artifact_honesty & 5. legacy_preservation
  const pkgPath = path.join(root, 'package.json');
  let allDeps = {};
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
      if (typeof scripts.test === 'string') {
        const legacyFiles = scripts.test.split(/\s+/).filter((t) => t.endsWith('.test.ts'));
        if (legacyFiles.length !== 23) {
          errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
        }
      } else {
        errors.push('[legacy_preservation] Missing package.json scripts.test.');
      }
    } catch (err) {
      errors.push(`[legacy_preservation] Invalid JSON in package.json: ${err.message}`);
    }
  }

  const reality = policy.artifactReality || {};
  const hasSchemaLib = Boolean(allDeps.zod || allDeps.ajv || allDeps.joi || allDeps.yup);
  const hasPact = Boolean(allDeps['@pact-foundation/pact']);
  if (reality.runtimeSchemaLibraryInstalled === true && !hasSchemaLib) {
    errors.push('[artifact_honesty] runtimeSchemaLibraryInstalled is true but no Zod/Ajv/Joi/Yup dependency is installed.');
  }
  if (reality.pactInstalled === true && !hasPact) {
    errors.push('[artifact_honesty] pactInstalled is true but @pact-foundation/pact is not installed.');
  }
  if (reality.openApiPresent === true) {
    const hasOpenApi = fs.existsSync(path.join(root, 'openapi.json')) || fs.existsSync(path.join(root, 'docs/openapi.json'));
    if (!hasOpenApi) errors.push('[artifact_honesty] openApiPresent is true but no openapi.json exists.');
  }

  // 3. snapshot_compatibility & 4. contract_test_traceability
  const f108Path = path.join(root, 'docs/api-contract-governance.json');
  const f109Path = path.join(root, 'docs/api-versioning-compatibility.json');
  const snapshotRel = policy.snapshotFile || 'docs/api-contract-snapshot.json';
  const snapshotPath = path.join(root, snapshotRel);

  if (!fs.existsSync(f108Path)) {
    errors.push('[contract_test_traceability] Missing docs/api-contract-governance.json (F1.08).');
  }
  if (!fs.existsSync(f109Path)) {
    errors.push('[contract_test_traceability] Missing docs/api-versioning-compatibility.json (F1.09).');
  }
  if (!fs.existsSync(snapshotPath)) {
    errors.push(`[snapshot_compatibility] Missing contract snapshot file: ${snapshotRel}`);
  }

  if (fs.existsSync(f108Path) && fs.existsSync(f109Path) && fs.existsSync(snapshotPath)) {
    const f108 = JSON.parse(fs.readFileSync(f108Path, 'utf8'));
    const f109 = JSON.parse(fs.readFileSync(f109Path, 'utf8'));
    const baseline = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    const live = buildLiveSnapshot(f108, f109);

    stats.contractCount = live.contracts.length;
    stats.restMountCount = live.restMounts.length;

    const compat = compareContractCompatibility(baseline, live);
    stats.compatibilityStatus = compat.overall;
    stats.snapshotChangeCount = compat.changes.length;
    for (const ch of compat.changes) {
      if (ch.classification === 'BREAKING') {
        errors.push(`[snapshot_compatibility] BREAKING (${ch.kind}): ${ch.detail}`);
      } else {
        warnings.push(`CONTRACT_COMPAT_${ch.classification}: (${ch.kind}) ${ch.detail}`);
      }
    }

    const contractById = new Map((f108.contractRegistry || []).map((c) => [c.id, c]));
    const regEntries = Array.isArray(policy.contractTestRegistry) ? policy.contractTestRegistry : [];
    const seenIds = new Set();

    for (const entry of regEntries) {
      if (!entry || typeof entry.contractId !== 'string') {
        errors.push('[contract_test_traceability] Registry entry missing contractId.');
        continue;
      }
      if (seenIds.has(entry.contractId)) {
        errors.push(`[contract_test_traceability] Duplicate contractTestRegistry entry: ${entry.contractId}`);
        continue;
      }
      seenIds.add(entry.contractId);

      const contract = contractById.get(entry.contractId);
      if (!contract) {
        errors.push(`[contract_test_traceability] Unknown contractId not found in F1.08: ${entry.contractId}`);
        continue;
      }
      if (entry.ownerModuleId !== contract.ownerModuleId) {
        errors.push(
          `[contract_test_traceability] ownerModuleId mismatch for ${entry.contractId}: ${entry.ownerModuleId} !== ${contract.ownerModuleId}`,
        );
      }
      if (!modes.has(entry.verificationMode)) {
        errors.push(`[contract_test_traceability] Invalid verificationMode for ${entry.contractId}: ${String(entry.verificationMode)}`);
      }
      if (entry.verificationMode === 'RUNTIME_HTTP_VERIFICATION') stats.runtimeHttpCount += 1;
      if (entry.verificationMode === 'STATIC_TYPESCRIPT_CONTRACT') stats.staticContractCount += 1;

      if (contract.implementationStatus === 'CONTRACT_ONLY') {
        stats.contractOnlyCount += 1;
        if (entry.providerVerified === true) {
          errors.push(
            `[artifact_honesty] CONTRACT_ONLY contract ${entry.contractId} cannot claim providerVerified=true without an executable provider.`,
          );
        }
      }
      if (entry.providerVerified === true) stats.providerVerifiedCount += 1;

      const tFiles = Array.isArray(entry.testFiles) ? entry.testFiles : [];
      if (tFiles.length === 0) {
        errors.push(`[contract_test_traceability] ${entry.contractId} must reference at least one test file.`);
      }
      for (const tf of tFiles) {
        if (!fs.existsSync(path.join(root, tf))) {
          errors.push(`[contract_test_traceability] Missing test file referenced by ${entry.contractId}: ${tf}`);
        }
      }
      stats.tracedContractCount += 1;
    }

    for (const id of contractById.keys()) {
      if (!seenIds.has(id)) {
        errors.push(`[contract_test_traceability] F1.08 contract ${id} is missing from contractTestRegistry.`);
      }
    }
  }

  warnings.push(
    `CONTRACT_TEST_MODE_SPLIT: runtimeHttp=${stats.runtimeHttpCount}, staticTs=${stats.staticContractCount}, contractOnlyUnverified=${stats.contractOnlyCount} (ACT-GAP-01/02/03).`,
  );
  if (gaps.length > 0) {
    warnings.push(`CONTRACT_TEST_OPEN_GAPS: ${gaps.length} open API contract-testing gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
  }

  stats.errorCount = errors.length;
  return {
    ok: errors.length === 0,
    policyVersion: policy.policyVersion ?? null,
    stats,
    errors,
    warnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateApiContractTesting(args);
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
      `[verify-api-contract-testing] ok=${result.ok} contracts=${s.contractCount} traced=${s.tracedContractCount} runtimeHttp=${s.runtimeHttpCount} staticTs=${s.staticContractCount} providerVerified=${s.providerVerifiedCount} contractOnly=${s.contractOnlyCount} restMounts=${s.restMountCount} compat=${s.compatibilityStatus} changes=${s.snapshotChangeCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
