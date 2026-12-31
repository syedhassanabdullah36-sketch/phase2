import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VALIDATOR = path.join(ROOT, 'scripts/verify-supply-chain.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

function runNode(scriptPath: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err: unknown) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function sha256Hex(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function createSyntheticFixture(tmpDir: string): {
  policyPath: string;
  sbomPath: string;
  provPath: string;
  manifestPath: string;
  distFile: string;
  bunLockSha256: string;
  sourceTreeDigestSha256: string;
  manifestRootSha256: string;
} {
  fs.mkdirSync(path.join(tmpDir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'dist/assets'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'server'), { recursive: true });

  const pkgObj = {
    name: 'synthetic-app',
    version: '1.0.0',
    type: 'module',
    scripts: {
      build: 'vite build',
      test: Array.from({ length: 23 }, (_, i) => `tests/f${i}.test.ts`).join(' '),
    },
    dependencies: { express: '^4.21.2' },
    devDependencies: { typescript: '^7.0.2' },
  };
  const bunLock = '{"lockfileVersion":2,"packages":{"express":["express@4.22.3","",{},""]}}\n';
  const indexHtml = '<!doctype html><html><body></body></html>\n';
  const serverTs = 'export const ok = true;\n';
  const tsconfig = '{"compilerOptions":{"strict":true}}\n';
  const viteConfig = 'export default {};\n';

  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify(pkgObj, null, 2));
  fs.writeFileSync(path.join(tmpDir, 'bun.lock'), bunLock);
  fs.writeFileSync(path.join(tmpDir, 'index.html'), indexHtml);
  fs.writeFileSync(path.join(tmpDir, 'server.ts'), serverTs);
  fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), tsconfig);
  fs.writeFileSync(path.join(tmpDir, 'vite.config.ts'), viteConfig);

  const distFile = path.join(tmpDir, 'dist/server.js');
  const distContent = 'export const built = true;\n';
  fs.writeFileSync(distFile, distContent);
  const distSha = sha256Hex(distContent);
  const distBytes = Buffer.byteLength(distContent, 'utf8');
  const manifestRootSha256 = sha256Hex(`dist/server.js:${distBytes}:${distSha}\n`);

  const bunLockSha256 = sha256Hex(bunLock);
  const inputFiles = ['bun.lock', 'index.html', 'package.json', 'server.ts', 'tsconfig.json', 'vite.config.ts'];
  const sourceLines = inputFiles.map((f) => `${f}:${sha256Hex(fs.readFileSync(path.join(tmpDir, f)))}`);
  const sourceTreeDigestSha256 = sha256Hex(sourceLines.join('\n') + '\n');

  const policy = {
    policyVersion: 'f1.26.v1',
    dependencyEvidenceClassifications: [
      { id: 'DECLARED' },
      { id: 'LOCKED' },
      { id: 'INSTALLED' },
      { id: 'BUNDLED_OR_RUNTIME_REFERENCED' },
    ],
    artifacts: {
      sbomPath: 'docs/sbom.cdx.json',
      provenancePath: 'docs/build-provenance.json',
      artifactManifestPath: 'docs/artifact-manifest.json',
    },
    versioningAndUpdateGovernance: {
      preserveBunLockSha256: bunLockSha256,
    },
    capabilityReality: {
      vcsCommitIdentityAvailable: false,
      cryptographicSigningImplemented: false,
      attestationImplemented: false,
      ciProvenanceActive: false,
      remoteTransparencyLogActive: false,
      reproducibleBuildVerified: false,
    },
    unresolvedGaps: [{ id: 'SC-GAP-01' }],
  };

  const hash512Hex = 'a'.repeat(128);
  const sbom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: 'urn:uuid:11111111-2222-5333-a444-555555555555',
    version: 1,
    metadata: {
      timestamp: '2026-12-30T00:00:00.000Z',
      component: { 'bom-ref': 'pkg:npm/synthetic-app@1.0.0', name: 'synthetic-app', version: '1.0.0' },
    },
    components: [
      {
        type: 'library',
        'bom-ref': 'pkg:npm/express@4.22.3',
        name: 'express',
        version: '4.22.3',
        purl: 'pkg:npm/express@4.22.3',
        licenses: [{ license: { id: 'MIT' } }],
        hashes: [{ alg: 'SHA-512', content: hash512Hex }],
        properties: [
          { name: 'distrova:relationship', value: 'direct_prod' },
          { name: 'distrova:installed', value: 'true' },
        ],
      },
      {
        type: 'library',
        'bom-ref': 'pkg:npm/typescript@7.1.2',
        name: 'typescript',
        version: '7.1.2',
        purl: 'pkg:npm/typescript@7.1.2',
        licenses: [{ license: { id: 'Apache-2.0' } }],
        hashes: [{ alg: 'SHA-512', content: hash512Hex }],
        properties: [
          { name: 'distrova:relationship', value: 'direct_dev' },
          { name: 'distrova:installed', value: 'true' },
        ],
      },
    ],
    dependencies: [
      { ref: 'pkg:npm/synthetic-app@1.0.0', dependsOn: ['pkg:npm/express@4.22.3', 'pkg:npm/typescript@7.1.2'] },
    ],
  };

  const prov = {
    schemaVersion: 'f1.26.provenance.v1',
    policyVersion: 'f1.26.v1',
    sourceIdentity: {
      hasGitRepository: false,
      mode: 'LOCAL_SOURCE_TREE_DIGEST_NO_GIT',
      commitSha: null,
      sourceTreeFileCount: inputFiles.length,
      sourceTreeDigestSha256,
    },
    buildCommand: 'vite build',
    buildConfiguration: { tsconfigStrict: true },
    toolchainVersions: { node: process.version },
    dependencyLockfile: { path: 'bun.lock', sha256: bunLockSha256 },
    buildTimestamp: '2026-12-30T00:00:00.000Z',
    buildResult: 'SUCCESS',
    artifactSummary: { manifestPath: 'docs/artifact-manifest.json', artifactCount: 1, manifestRootSha256 },
    capabilities: {
      cryptographicallySigned: false,
      attestationGenerated: false,
      ciProvenanceActive: false,
      remoteTransparencyLogActive: false,
      reproducibilityVerified: false,
    },
    secretValuesIncluded: false,
  };

  const manifest = {
    schemaVersion: 'f1.26.artifact-manifest.v1',
    policyVersion: 'f1.26.v1',
    algorithm: 'SHA-256',
    buildCommand: 'vite build',
    buildInputSourceTreeDigestSha256: sourceTreeDigestSha256,
    dependencyLockfileSha256: bunLockSha256,
    generatedAt: '2026-12-30T00:00:00.000Z',
    cryptographicallySigned: false,
    artifactCount: 1,
    manifestRootSha256,
    artifacts: [
      {
        path: 'dist/server.js',
        bytes: distBytes,
        sha256: distSha,
        mediaType: 'application/javascript',
        bundleRole: 'server_esm_bundle',
      },
    ],
  };

  const policyPath = path.join(tmpDir, 'docs/supply-chain-integrity-policy.json');
  const sbomPath = path.join(tmpDir, 'docs/sbom.cdx.json');
  const provPath = path.join(tmpDir, 'docs/build-provenance.json');
  const manifestPath = path.join(tmpDir, 'docs/artifact-manifest.json');

  fs.writeFileSync(policyPath, JSON.stringify(policy, null, 2));
  fs.writeFileSync(sbomPath, JSON.stringify(sbom, null, 2));
  fs.writeFileSync(provPath, JSON.stringify(prov, null, 2));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  return { policyPath, sbomPath, provPath, manifestPath, distFile, bunLockSha256, sourceTreeDigestSha256, manifestRootSha256 };
}

describe('F1.26 — SBOM, Build Provenance & Artifact Integrity', () => {
  it('validates real repository CycloneDX 1.5 SBOM, provenance, and dist SHA-256 manifest', () => {
    const res = runNode(VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.policyVersion, 'f1.26.v1');
    assert.equal(data.stats.evidenceClassCount, 4);
    assert.equal(data.stats.sbomDeclaredDirectCount, 18);
    assert.equal(data.stats.sbomInstalledCount, 183);
    assert.equal(data.stats.sbomLockedWithHashCount, 291);
    assert.equal(data.stats.sbomComponentCount, 294);
    assert.equal(data.stats.artifactCount, 4);
    assert.equal(data.stats.artifactVerifiedCount, 4);
    assert.equal(data.stats.gapCount, 7);
    assert.equal(data.stats.errorCount, 0);
  });

  it('cascades supply-chain validation inside verify-architecture.mjs and preserves F1.22 baselines', () => {
    const res = runNode(ARCH_VALIDATOR, ['--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.stats.supplyChainValidated, true);
    assert.equal(data.stats.sbomComponentCount, 294);
    assert.equal(data.stats.artifactVerifiedCount, 4);
    assert.equal(data.stats.governedBaselineCount, 4);
    assert.equal(data.warnings.length, 0);
  });

  it('preserves package.json dependencies (9/9) and honest capability flags', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.equal(Object.keys(pkg.dependencies).length, 9);
    assert.equal(Object.keys(pkg.devDependencies).length, 9);
    const prov = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/build-provenance.json'), 'utf8'));
    assert.equal(prov.sourceIdentity.hasGitRepository, false);
    assert.equal(prov.sourceIdentity.commitSha, null);
    assert.equal(prov.capabilities.cryptographicallySigned, false);
    assert.equal(prov.capabilities.attestationGenerated, false);
    assert.equal(prov.capabilities.ciProvenanceActive, false);
    assert.equal(prov.capabilities.reproducibilityVerified, false);
    assert.equal(prov.secretValuesIncluded, false);
  });

  it('accepts a valid synthetic fixture and detects tampered dist artifact hash', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f126-'));
    try {
      const fx = createSyntheticFixture(tmp);
      const okRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(okRes.status, 0, okRes.stdout);
      assert.equal(JSON.parse(okRes.stdout).ok, true);

      fs.writeFileSync(fx.distFile, 'export const tampered = true;\n');
      const badRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(badRes.status, 1);
      const bad = JSON.parse(badRes.stdout);
      assert.ok(bad.errors.some((e: string) => e.includes('[artifact_hash_mismatch]')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects missing artifact, unexpected extra dist file, and tampered manifestRootSha256', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f126-dist-'));
    try {
      const fx = createSyntheticFixture(tmp);
      fs.rmSync(fx.distFile);
      fs.writeFileSync(path.join(tmp, 'dist/extra.js'), 'export {};\n');
      const manifest = JSON.parse(fs.readFileSync(fx.manifestPath, 'utf8'));
      manifest.manifestRootSha256 = '0'.repeat(64);
      fs.writeFileSync(fx.manifestPath, JSON.stringify(manifest, null, 2));

      const res = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(res.status, 1);
      const data = JSON.parse(res.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('[artifact_missing]')));
      assert.ok(data.errors.some((e: string) => e.includes('[artifact_unexpected]')));
      assert.ok(data.errors.some((e: string) => e.includes('[artifact_manifest_tamper]')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects fabricated signing, attestation, reproducibility, commitSha, and lockfile/source drift', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f126-honesty-'));
    try {
      const fx = createSyntheticFixture(tmp);
      const policy = JSON.parse(fs.readFileSync(fx.policyPath, 'utf8'));
      policy.capabilityReality.cryptographicSigningImplemented = true;
      policy.capabilityReality.reproducibleBuildVerified = true;
      fs.writeFileSync(fx.policyPath, JSON.stringify(policy, null, 2));

      const prov = JSON.parse(fs.readFileSync(fx.provPath, 'utf8'));
      prov.sourceIdentity.commitSha = 'deadbeef';
      prov.capabilities.attestationGenerated = true;
      fs.writeFileSync(fx.provPath, JSON.stringify(prov, null, 2));

      fs.writeFileSync(path.join(tmp, 'server.ts'), 'export const modified = true;\n');

      const res = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(res.status, 1);
      const data = JSON.parse(res.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('cryptographicSigningImplemented')));
      assert.ok(data.errors.some((e: string) => e.includes('reproducibleBuildVerified')));
      assert.ok(data.errors.some((e: string) => e.includes('[provenance_honesty]')));
      assert.ok(data.errors.some((e: string) => e.includes('[provenance_drift]')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects malformed CycloneDX SBOM, secret/email leakage, missing policy, and scripts.test drift', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f126-sec-'));
    try {
      const fx = createSyntheticFixture(tmp);
      const sbom = JSON.parse(fs.readFileSync(fx.sbomPath, 'utf8'));
      sbom.bomFormat = 'NotCycloneDX';
      sbom.metadata.leak = ['demo', 'user', '@', 'example.org'].join('');
      sbom.metadata.keyHint = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
      sbom.dependencies.push({ ref: 'pkg:npm/express@4.22.3', dependsOn: ['pkg:npm/ghost@0.0.0'] });
      fs.writeFileSync(fx.sbomPath, JSON.stringify(sbom, null, 2));

      const pkg = JSON.parse(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8'));
      pkg.scripts.test = 'tests/only-one.test.ts';
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify(pkg, null, 2));

      const res = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(res.status, 1);
      const data = JSON.parse(res.stdout);
      assert.ok(data.errors.some((e: string) => e.includes('[sbom_format]')));
      assert.ok(data.errors.some((e: string) => e.includes('[secret_safety]')));
      assert.ok(data.errors.some((e: string) => e.includes('[sbom_dependencies]')));
      assert.ok(data.errors.some((e: string) => e.includes('[legacy_preservation]')));

      fs.rmSync(fx.policyPath);
      const missingRes = runNode(VALIDATOR, ['--root', tmp, '--json']);
      assert.equal(missingRes.status, 1);
      assert.ok(JSON.parse(missingRes.stdout).errors.some((e: string) => e.includes('[missing_artifact]')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
