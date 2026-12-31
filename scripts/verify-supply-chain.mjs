/**
 * DISTROVA F1.26 — Zero-Dependency SBOM, Build Provenance & Artifact Integrity Validator.
 *
 * Verifies offline:
 *   1. Supply-chain integrity policy schema & honest capability flags (no fabricated signing/attestation/reproducibility).
 *   2. CycloneDX 1.5 SBOM structure, evidence classifications, lockfile SHA-512 hash parity, and dependency graph refs.
 *   3. Build provenance schema, honest NO_GIT_REPO source identity, toolchain versions, bun.lock SHA-256, and build-input digest.
 *   4. Artifact integrity manifest: every file under dist matches SHA-256, byte count, and manifestRootSha256 (detects drift/extra/missing).
 *   5. Secret-safety checks across SBOM, provenance, and artifact manifest (no env dumps, keys, or user emails).
 *   6. Legacy scripts.test (23 files) preservation.
 *
 * Usage:
 *   node scripts/verify-supply-chain.mjs
 *   node scripts/verify-supply-chain.mjs --json
 *   node scripts/verify-supply-chain.mjs --root <path> [--policy <path>] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectDistArtifacts,
  computeArtifactManifestRoot,
  computeBuildInputSourceDigest,
} from './generate-supply-chain.mjs';

const REQUIRED_EVIDENCE_CLASSES = ['DECLARED', 'LOCKED', 'INSTALLED', 'BUNDLED_OR_RUNTIME_REFERENCED'];
const REQUIRED_PROVENANCE_FIELDS = [
  'schemaVersion',
  'sourceIdentity',
  'buildCommand',
  'buildConfiguration',
  'toolchainVersions',
  'dependencyLockfile',
  'buildTimestamp',
  'buildResult',
  'capabilities',
];

const SECRET_PATTERNS = [
  { id: 'PRIVATE_KEY_HEADER', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: 'OPENAI_OR_SK_TOKEN', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { id: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'GITHUB_TOKEN', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { id: 'EMAIL_ADDRESS', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function parseJsonSafe(filePath, label, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`[missing_artifact] Missing ${label}: ${filePath}`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    errors.push(`[invalid_json] Invalid JSON in ${label}: ${err.message}`);
    return null;
  }
}

function scanForSecretsInText(rawText, label, errors) {
  for (const rule of SECRET_PATTERNS) {
    if (rule.re.test(rawText)) {
      errors.push(`[secret_safety] ${label} matched disallowed pattern ${rule.id}.`);
    }
  }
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/supply-chain-integrity-policy.json'), json };
}

export function validateSupplyChain({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/supply-chain-integrity-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    evidenceClassCount: 0,
    sbomComponentCount: 0,
    sbomDeclaredDirectCount: 0,
    sbomInstalledCount: 0,
    sbomLockedWithHashCount: 0,
    sbomDependencyNodeCount: 0,
    artifactCount: 0,
    artifactVerifiedCount: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. Policy schema & honesty checks
  const policy = parseJsonSafe(resolvedPolicyPath, 'supply-chain-integrity-policy.json', errors);
  if (!policy) {
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[supply_chain_policy_schema] Missing non-empty policyVersion.');
  }

  const evClasses = Array.isArray(policy.dependencyEvidenceClassifications) ? policy.dependencyEvidenceClassifications : [];
  stats.evidenceClassCount = evClasses.length;
  const evIds = new Set(evClasses.map((e) => e && e.id));
  for (const req of REQUIRED_EVIDENCE_CLASSES) {
    if (!evIds.has(req)) {
      errors.push(`[supply_chain_policy_schema] Missing required evidence classification: ${req}`);
    }
  }

  const cap = policy.capabilityReality || {};
  for (const flag of [
    'cryptographicSigningImplemented',
    'attestationImplemented',
    'ciProvenanceActive',
    'remoteTransparencyLogActive',
    'reproducibleBuildVerified',
  ]) {
    if (cap[flag] === true) {
      errors.push(`[capability_honesty] ${flag} cannot be true without verified implementation evidence.`);
    }
  }
  const hasGit = fs.existsSync(path.join(root, '.git'));
  if (!hasGit && cap.vcsCommitIdentityAvailable === true) {
    errors.push('[capability_honesty] vcsCommitIdentityAvailable cannot be true when .git is absent.');
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  const artifactPaths = policy.artifacts || {};
  const sbomRel = artifactPaths.sbomPath || 'docs/sbom.cdx.json';
  const provRel = artifactPaths.provenancePath || 'docs/build-provenance.json';
  const manifestRel = artifactPaths.artifactManifestPath || 'docs/artifact-manifest.json';

  const sbomAbs = path.join(root, sbomRel);
  const provAbs = path.join(root, provRel);
  const manifestAbs = path.join(root, manifestRel);

  // 2. Secret-safety checks on raw generated JSON files
  for (const [abs, rel] of [
    [sbomAbs, sbomRel],
    [provAbs, provRel],
    [manifestAbs, manifestRel],
  ]) {
    if (fs.existsSync(abs)) {
      scanForSecretsInText(fs.readFileSync(abs, 'utf8'), rel, errors);
    }
  }

  // 3. CycloneDX 1.5 SBOM verification
  const sbom = parseJsonSafe(sbomAbs, sbomRel, errors);
  if (sbom) {
    if (sbom.bomFormat !== 'CycloneDX') {
      errors.push(`[sbom_format] Expected bomFormat "CycloneDX", got ${String(sbom.bomFormat)}.`);
    }
    if (sbom.specVersion !== '1.5') {
      errors.push(`[sbom_format] Expected specVersion "1.5", got ${String(sbom.specVersion)}.`);
    }
    if (typeof sbom.serialNumber !== 'string' || !/^urn:uuid:[0-9a-f-]{36}$/i.test(sbom.serialNumber)) {
      errors.push('[sbom_format] Missing or invalid CycloneDX serialNumber (urn:uuid:...).');
    }
    if (!sbom.metadata || typeof sbom.metadata.timestamp !== 'string' || !ISO_UTC_RE.test(sbom.metadata.timestamp)) {
      errors.push('[sbom_metadata] Missing or invalid ISO-8601 UTC metadata.timestamp.');
    }

    const components = Array.isArray(sbom.components) ? sbom.components : [];
    stats.sbomComponentCount = components.length;
    if (components.length === 0) {
      errors.push('[sbom_components] SBOM components array must not be empty.');
    }

    const seenRefs = new Set();
    for (const c of components) {
      if (!c || typeof c['bom-ref'] !== 'string' || !c.name || !c.version || !c.purl) {
        errors.push(`[sbom_components] Component missing required identity fields (bom-ref, name, version, purl).`);
        continue;
      }
      if (!c.purl.startsWith('pkg:npm/')) {
        errors.push(`[sbom_components] Component ${c['bom-ref']} has non-npm purl: ${c.purl}`);
      }
      if (seenRefs.has(c['bom-ref'])) {
        errors.push(`[sbom_components] Duplicate bom-ref in SBOM: ${c['bom-ref']}`);
      }
      seenRefs.add(c['bom-ref']);

      const props = Array.isArray(c.properties) ? c.properties : [];
      const rel = props.find((p) => p && p.name === 'distrova:relationship')?.value;
      const installed = props.find((p) => p && p.name === 'distrova:installed')?.value;
      if (rel === 'direct_prod' || rel === 'direct_dev') stats.sbomDeclaredDirectCount += 1;
      if (installed === 'true') stats.sbomInstalledCount += 1;
      if (Array.isArray(c.hashes) && c.hashes.some((h) => h && h.alg === 'SHA-512' && /^[0-9a-f]{128}$/.test(h.content))) {
        stats.sbomLockedWithHashCount += 1;
      }
      if (!Array.isArray(c.licenses) || c.licenses.length === 0) {
        errors.push(`[sbom_components] Component ${c['bom-ref']} must explicitly record license evidence or UNKNOWN_* marker.`);
      }
    }

    const rootRef = sbom.metadata?.component?.['bom-ref'];
    if (rootRef) seenRefs.add(rootRef);
    const depsGraph = Array.isArray(sbom.dependencies) ? sbom.dependencies : [];
    stats.sbomDependencyNodeCount = depsGraph.length;
    for (const node of depsGraph) {
      if (!node || !seenRefs.has(node.ref)) {
        errors.push(`[sbom_dependencies] Dependency graph references unknown ref: ${String(node?.ref)}`);
        continue;
      }
      for (const target of node.dependsOn || []) {
        if (!seenRefs.has(target)) {
          errors.push(`[sbom_dependencies] Dependency edge from ${node.ref} points to unknown ref: ${String(target)}`);
        }
      }
    }

    const pkgPath = path.join(root, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const expectedDirect = Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.devDependencies || {}).length;
      if (stats.sbomDeclaredDirectCount !== expectedDirect) {
        errors.push(`[sbom_parity] Declared direct component count (${stats.sbomDeclaredDirectCount}) !== package.json (${expectedDirect}).`);
      }
      const legacyFiles = (pkg.scripts?.test || '').split(/\s+/).filter((tok) => tok.endsWith('.test.ts'));
      if (legacyFiles.length !== 23) {
        errors.push(`[legacy_preservation] package.json scripts.test file count drifted (${legacyFiles.length} !== 23, OBS-P3713-02).`);
      }
    }
  }

  // 4. Build provenance verification
  const prov = parseJsonSafe(provAbs, provRel, errors);
  const lockAbs = path.join(root, 'bun.lock');
  const currentLockSha = fs.existsSync(lockAbs) ? sha256File(lockAbs) : null;
  const currentSourceDigest = computeBuildInputSourceDigest(root);

  if (prov) {
    for (const field of REQUIRED_PROVENANCE_FIELDS) {
      if (!(field in prov) || prov[field] === undefined || prov[field] === null) {
        errors.push(`[provenance_schema] Missing required provenance field: ${field}`);
      }
    }
    if (prov.schemaVersion !== 'f1.26.provenance.v1') {
      errors.push(`[provenance_schema] Unexpected provenance schemaVersion: ${String(prov.schemaVersion)}`);
    }
    if (typeof prov.buildTimestamp !== 'string' || !ISO_UTC_RE.test(prov.buildTimestamp)) {
      errors.push(`[provenance_schema] buildTimestamp must be a valid ISO-8601 UTC string.`);
    }
    if (prov.secretValuesIncluded !== false) {
      errors.push('[secret_safety] provenance.secretValuesIncluded must be false.');
    }

    const si = prov.sourceIdentity || {};
    if (!hasGit) {
      if (si.hasGitRepository !== false || si.commitSha !== null || si.mode !== 'LOCAL_SOURCE_TREE_DIGEST_NO_GIT') {
        errors.push('[provenance_honesty] Without .git, sourceIdentity must declare hasGitRepository=false, commitSha=null, mode=LOCAL_SOURCE_TREE_DIGEST_NO_GIT.');
      }
    }
    if (si.sourceTreeDigestSha256 !== currentSourceDigest.digestSha256) {
      errors.push(`[provenance_drift] sourceTreeDigestSha256 mismatch (recorded=${si.sourceTreeDigestSha256}, current=${currentSourceDigest.digestSha256}). Run npm run sbom:generate after build.`);
    }

    if (currentLockSha && prov.dependencyLockfile?.sha256 !== currentLockSha) {
      errors.push(`[provenance_drift] bun.lock SHA-256 mismatch (recorded=${prov.dependencyLockfile?.sha256}, current=${currentLockSha}).`);
    }
    const pinnedBunLock = policy.versioningAndUpdateGovernance?.preserveBunLockSha256;
    if (pinnedBunLock && currentLockSha && currentLockSha !== pinnedBunLock) {
      errors.push(`[lockfile_integrity] bun.lock SHA-256 drifted from policy pin (${currentLockSha} !== ${pinnedBunLock}).`);
    }

    const pc = prov.capabilities || {};
    for (const flag of [
      'cryptographicallySigned',
      'attestationGenerated',
      'ciProvenanceActive',
      'remoteTransparencyLogActive',
      'reproducibilityVerified',
    ]) {
      if (pc[flag] === true) {
        errors.push(`[provenance_honesty] provenance.capabilities.${flag} cannot be true without verified implementation.`);
      }
    }
  }

  // 5. Artifact integrity manifest verification against actual dist outputs
  const manifest = parseJsonSafe(manifestAbs, manifestRel, errors);
  if (manifest) {
    if (manifest.schemaVersion !== 'f1.26.artifact-manifest.v1') {
      errors.push(`[artifact_manifest_schema] Unexpected schemaVersion: ${String(manifest.schemaVersion)}`);
    }
    if (manifest.algorithm !== 'SHA-256') {
      errors.push(`[artifact_manifest_schema] Expected algorithm "SHA-256", got ${String(manifest.algorithm)}.`);
    }
    if (manifest.cryptographicallySigned === true) {
      errors.push('[artifact_manifest_honesty] cryptographicallySigned cannot be true without signing implementation.');
    }

    const recordedArtifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
    stats.artifactCount = recordedArtifacts.length;
    if (recordedArtifacts.length === 0) {
      errors.push('[artifact_manifest_schema] Artifact manifest must list at least one production output.');
    }

    const expectedRoot = computeArtifactManifestRoot(recordedArtifacts);
    if (manifest.manifestRootSha256 !== expectedRoot) {
      errors.push(`[artifact_manifest_tamper] manifestRootSha256 mismatch (recorded=${manifest.manifestRootSha256}, recomputed=${expectedRoot}).`);
    }
    if (prov?.artifactSummary?.manifestRootSha256 && prov.artifactSummary.manifestRootSha256 !== manifest.manifestRootSha256) {
      errors.push('[artifact_manifest_tamper] provenance.artifactSummary.manifestRootSha256 does not match docs/artifact-manifest.json.');
    }
    if (currentLockSha && manifest.dependencyLockfileSha256 !== currentLockSha) {
      errors.push('[artifact_manifest_drift] artifact manifest dependencyLockfileSha256 does not match current bun.lock.');
    }
    if (manifest.buildInputSourceTreeDigestSha256 !== currentSourceDigest.digestSha256) {
      errors.push('[artifact_manifest_drift] artifact manifest buildInputSourceTreeDigestSha256 does not match current build inputs.');
    }

    const actualArtifacts = collectDistArtifacts(root);
    const actualByPath = new Map(actualArtifacts.map((a) => [a.path, a]));
    const recordedByPath = new Map(recordedArtifacts.map((a) => [a.path, a]));

    for (const rec of recordedArtifacts) {
      const act = actualByPath.get(rec.path);
      if (!act) {
        errors.push(`[artifact_missing] Production artifact listed in manifest is missing from disk: ${rec.path}`);
        continue;
      }
      if (act.bytes !== rec.bytes || act.sha256 !== rec.sha256) {
        errors.push(`[artifact_hash_mismatch] SHA-256 or byte mismatch for ${rec.path} (expected=${rec.sha256}/${rec.bytes}, actual=${act.sha256}/${act.bytes}).`);
        continue;
      }
      stats.artifactVerifiedCount += 1;
    }

    for (const act of actualArtifacts) {
      if (!recordedByPath.has(act.path)) {
        errors.push(`[artifact_unexpected] Unexpected unmanifested file present in dist output: ${act.path}`);
      }
    }
  }

  warnings.push(
    `SUPPLY_CHAIN_STATUS: format=CycloneDX-1.5 components=${stats.sbomComponentCount} direct=${stats.sbomDeclaredDirectCount} installed=${stats.sbomInstalledCount} sha512=${stats.sbomLockedWithHashCount} artifactsVerified=${stats.artifactVerifiedCount}/${stats.artifactCount} signed=false attested=false reproducibleVerified=false.`,
  );
  if (gaps.length > 0) {
    warnings.push(`SUPPLY_CHAIN_OPEN_GAPS: ${gaps.length} open supply-chain gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateSupplyChain(args);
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
      `[verify-supply-chain] ok=${result.ok} components=${s.sbomComponentCount} direct=${s.sbomDeclaredDirectCount} installed=${s.sbomInstalledCount} sha512=${s.sbomLockedWithHashCount} artifactsVerified=${s.artifactVerifiedCount}/${s.artifactCount} gaps=${s.gapCount} errors=${s.errorCount}`,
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
