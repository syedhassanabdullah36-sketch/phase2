/**
 * DISTROVA F1.25 — Zero-Dependency Dependency Vulnerability & License Controls Validator.
 *
 * Performs offline verification of:
 *   1. Machine-readable vulnerability severity & license classification policy.
 *   2. Honest advisory/scanner reality (never treating missing data as zero CVEs).
 *   3. bun.lock SHA-256 integrity pin and per-entry sha512 integrity hashes.
 *   4. Actual license metadata read from every installed package.json under node_modules.
 *   5. Auditable transitive exceptions for MPL-2.0 / weak-copyleft packages.
 *   6. Legacy scripts.test (23 files) preservation.
 *
 * Never installs, upgrades, downgrades, or removes packages.
 *
 * Usage:
 *   node scripts/verify-dependency-security.mjs
 *   node scripts/verify-dependency-security.mjs --json
 *   node scripts/verify-dependency-security.mjs --root <path> [--policy <path>] [--json]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED_SEVERITIES = ['CRITICAL', 'HIGH', 'MODERATE', 'LOW', 'UNKNOWN'];
const REQUIRED_LICENSE_CLASSES = [
  'PERMISSIVE',
  'WEAK_COPYLEFT',
  'STRONG_COPYLEFT',
  'COMMERCIAL_PROPRIETARY',
  'UNKNOWN_UNVERIFIED',
];

const PERMISSIVE_RE = /^(?:MIT|MIT-0|Apache-2\.0|ISC|BSD-2-Clause|BSD-3-Clause|0BSD|CC0-1\.0|Unlicense|BlueOak-1\.0\.0|Python-2\.0|CC-BY-4\.0)$/i;
const WEAK_COPYLEFT_RE = /^(?:MPL-2\.0|LGPL-2\.1(?:-only|-or-later)?|LGPL-3\.0(?:-only|-or-later)?|EPL-2\.0)$/i;
const STRONG_COPYLEFT_RE = /^(?:GPL-2\.0(?:-only|-or-later)?|GPL-3\.0(?:-only|-or-later)?|AGPL-3\.0(?:-only|-or-later)?)$/i;
const COMMERCIAL_RE = /^(?:Commercial|Proprietary|BUSL-1\.1|SSPL-1\.0)$/i;

function classifyLicense(rawLicense) {
  if (!rawLicense || typeof rawLicense !== 'string' || !rawLicense.trim()) {
    return 'UNKNOWN_UNVERIFIED';
  }
  const lic = rawLicense.trim();
  if (/^SEE LICENSE IN/i.test(lic)) return 'UNKNOWN_UNVERIFIED';
  if (lic.includes(' OR ')) {
    const parts = lic.replace(/[()]/g, '').split(/\s+OR\s+/i).map((s) => s.trim());
    if (parts.some((p) => PERMISSIVE_RE.test(p))) return 'PERMISSIVE';
  }
  if (PERMISSIVE_RE.test(lic)) return 'PERMISSIVE';
  if (WEAK_COPYLEFT_RE.test(lic)) return 'WEAK_COPYLEFT';
  if (STRONG_COPYLEFT_RE.test(lic)) return 'STRONG_COPYLEFT';
  if (COMMERCIAL_RE.test(lic)) return 'COMMERCIAL_PROPRIETARY';
  return 'UNKNOWN_UNVERIFIED';
}

function scanInstalledPackages(root) {
  const results = [];
  function scan(nmDir, depth) {
    if (!fs.existsSync(nmDir) || depth > 2) return;
    for (const ent of fs.readdirSync(nmDir, { withFileTypes: true })) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(nmDir, ent.name);
      if (ent.name.startsWith('@')) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
          const p = path.join(full, sub.name);
          const pj = path.join(p, 'package.json');
          if (fs.existsSync(pj)) {
            const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
            results.push({
              name: j.name || `${ent.name}/${sub.name}`,
              version: j.version || 'UNKNOWN',
              license: typeof j.license === 'string' ? j.license : null,
            });
          }
          scan(path.join(p, 'node_modules'), depth + 1);
        }
      } else {
        const pj = path.join(full, 'package.json');
        if (fs.existsSync(pj)) {
          const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
          results.push({
            name: j.name || ent.name,
            version: j.version || 'UNKNOWN',
            license: typeof j.license === 'string' ? j.license : null,
          });
        }
        scan(path.join(full, 'node_modules'), depth + 1);
      }
    }
  }
  scan(path.join(root, 'node_modules'), 0);
  return results;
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/dependency-security-license-policy.json'), json };
}

export function validateDependencySecurity({ root = process.cwd(), policyPath = null } = {}) {
  const resolvedPolicyPath = policyPath ?? path.join(root, 'docs/dependency-security-license-policy.json');
  const errors = [];
  const warnings = [];

  const stats = {
    severityCount: 0,
    licenseClassCount: 0,
    directProdCount: 0,
    directDevCount: 0,
    directTotalCount: 0,
    installedPackageCount: 0,
    lockfileEntryCount: 0,
    lockfileIntegrityCount: 0,
    permissiveCount: 0,
    weakCopyleftCount: 0,
    strongCopyleftCount: 0,
    commercialCount: 0,
    unknownLicenseCount: 0,
    approvedExceptionMatches: 0,
    unapprovedLicenseFindings: 0,
    gapCount: 0,
    errorCount: 0,
  };

  // 1. dep_security_policy_schema
  if (!fs.existsSync(resolvedPolicyPath)) {
    errors.push(`[dep_security_policy_schema] Missing policy file: ${path.relative(root, resolvedPolicyPath).replace(/\\/g, '/')}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(resolvedPolicyPath, 'utf8'));
  } catch (err) {
    errors.push(`[dep_security_policy_schema] Invalid JSON in dependency-security-license-policy.json: ${err.message}`);
    stats.errorCount = errors.length;
    return { ok: false, policyVersion: null, stats, errors, warnings };
  }

  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    errors.push('[dep_security_policy_schema] Missing non-empty policyVersion.');
  }

  const sevList = Array.isArray(policy.vulnerabilitySeverityClassifications) ? policy.vulnerabilitySeverityClassifications : [];
  stats.severityCount = sevList.length;
  const sevIds = new Set(sevList.map((s) => s && s.id));
  for (const req of REQUIRED_SEVERITIES) {
    if (!sevIds.has(req)) errors.push(`[dep_security_policy_schema] Missing required severity classification: ${req}`);
  }

  const licList = Array.isArray(policy.licenseClassifications) ? policy.licenseClassifications : [];
  stats.licenseClassCount = licList.length;
  const licIds = new Set(licList.map((l) => l && l.id));
  for (const req of REQUIRED_LICENSE_CLASSES) {
    if (!licIds.has(req)) errors.push(`[dep_security_policy_schema] Missing required license classification: ${req}`);
  }

  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];
  stats.gapCount = gaps.length;

  // 2. vulnerability_honesty
  const vr = policy.vulnerabilityAssessmentReality || {};
  if (vr.missingDataTreatedAsZeroVulnerabilities !== false) {
    errors.push('[vulnerability_honesty] missingDataTreatedAsZeroVulnerabilities must be false.');
  }
  if (vr.authoritativeAdvisoryScanExecuted === true) {
    errors.push('[vulnerability_honesty] authoritativeAdvisoryScanExecuted cannot be true without an offline advisory evidence report.');
  }
  const scanners = vr.scannersInstalled || {};
  for (const [name, val] of Object.entries(scanners)) {
    if (val === true) {
      errors.push(`[vulnerability_honesty] Scanner "${name}" cannot be marked installed=true without verified local installation.`);
    }
  }

  // 3. legacy_preservation & direct manifest inventory
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    errors.push('[legacy_preservation] Missing package.json.');
  } else {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const prod = pkg.dependencies || {};
      const dev = pkg.devDependencies || {};
      const opt = pkg.optionalDependencies || {};
      stats.directProdCount = Object.keys(prod).length;
      stats.directDevCount = Object.keys(dev).length;
      stats.directTotalCount = stats.directProdCount + stats.directDevCount + Object.keys(opt).length;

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

  // 4. lockfile_integrity
  const prov = policy.provenanceAndIntegrity || {};
  const lockRel = prov.authoritativeLockfile || 'bun.lock';
  const lockPath = path.join(root, lockRel);
  if (!fs.existsSync(lockPath)) {
    errors.push(`[lockfile_integrity] Missing authoritative lockfile: ${lockRel}`);
  } else {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const actualSha = crypto.createHash('sha256').update(raw).digest('hex');
    if (prov.expectedBunLockSha256 && actualSha !== prov.expectedBunLockSha256) {
      errors.push(`[lockfile_integrity] ${lockRel} SHA-256 mismatch (expected ${prov.expectedBunLockSha256}, got ${actualSha}).`);
    }
    const pkgEntries = (raw.match(/^\s{4}"[^"]+":\s*\[/gm) || []).length;
    const sha512Count = (raw.match(/sha512-[A-Za-z0-9+/=]+/g) || []).length;
    stats.lockfileEntryCount = pkgEntries;
    stats.lockfileIntegrityCount = sha512Count;
    if (prov.requireIntegrityHashPerEntry !== false && sha512Count < pkgEntries) {
      errors.push(`[lockfile_integrity] ${lockRel} has fewer sha512 integrity hashes (${sha512Count}) than package entries (${pkgEntries}).`);
    }
  }

  // 5. inventory_and_license_audit
  const exceptions = Array.isArray(policy.approvedTransitiveExceptions) ? policy.approvedTransitiveExceptions : [];
  const exMap = new Map();
  for (const ex of exceptions) {
    if (ex && typeof ex.package === 'string' && typeof ex.version === 'string' && typeof ex.license === 'string') {
      exMap.set(`${ex.package}@${ex.version}|${ex.license}`, ex.id || 'EX');
    }
  }

  const installed = scanInstalledPackages(root);
  stats.installedPackageCount = installed.length;
  for (const p of installed) {
    const cls = classifyLicense(p.license);
    if (cls === 'PERMISSIVE') stats.permissiveCount += 1;
    else if (cls === 'WEAK_COPYLEFT') stats.weakCopyleftCount += 1;
    else if (cls === 'STRONG_COPYLEFT') stats.strongCopyleftCount += 1;
    else if (cls === 'COMMERCIAL_PROPRIETARY') stats.commercialCount += 1;
    else stats.unknownLicenseCount += 1;

    const exKey = `${p.name}@${p.version}|${p.license ?? ''}`;
    if (cls === 'PERMISSIVE') {
      if (exMap.has(exKey)) stats.approvedExceptionMatches += 1;
      continue;
    }
    if (cls === 'WEAK_COPYLEFT' && exMap.has(exKey)) {
      stats.approvedExceptionMatches += 1;
      continue;
    }
    stats.unapprovedLicenseFindings += 1;
    errors.push(`[license_audit] Unapproved ${cls} license "${p.license ?? 'MISSING'}" for installed package ${p.name}@${p.version}.`);
  }

  warnings.push(
    `DEP_SECURITY_STATUS: direct=${stats.directTotalCount} (prod=${stats.directProdCount}, dev=${stats.directDevCount}), installed=${stats.installedPackageCount}, locked=${stats.lockfileEntryCount}, sha512=${stats.lockfileIntegrityCount}, advisory=UNKNOWN_OFFLINE_NOT_QUERIED.`,
  );
  warnings.push(
    `DEP_LICENSE_SUMMARY: permissive=${stats.permissiveCount}, weakCopyleft=${stats.weakCopyleftCount}, strongCopyleft=${stats.strongCopyleftCount}, commercial=${stats.commercialCount}, unknown=${stats.unknownLicenseCount}, approvedExceptions=${stats.approvedExceptionMatches}.`,
  );
  if (gaps.length > 0) {
    warnings.push(`DEP_SECURITY_OPEN_GAPS: ${gaps.length} open dependency security/license gaps recorded (${gaps.map((g) => g.id).join(', ')}).`);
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
  const result = validateDependencySecurity(args);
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
      `[verify-dependency-security] ok=${result.ok} direct=${s.directTotalCount} installed=${s.installedPackageCount} locked=${s.lockfileEntryCount} sha512=${s.lockfileIntegrityCount} permissive=${s.permissiveCount} weakCopyleft=${s.weakCopyleftCount} strongCopyleft=${s.strongCopyleftCount} unknownLic=${s.unknownLicenseCount} exceptions=${s.approvedExceptionMatches} gaps=${s.gapCount} errors=${s.errorCount}`,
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
