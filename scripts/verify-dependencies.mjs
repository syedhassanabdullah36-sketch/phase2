/**
 * DISTROVA F1.13 — Zero-Dependency Package & Dependency Governance Validator.
 *
 * Validates package.json and lockfile evidence against docs/dependency-governance-policy.json.
 * Detects unauthorized direct dependency additions/removals/version drift, duplicates,
 * prohibited packages, unsafe specifiers, competing unsanctioned lockfiles (OD-IR-08),
 * bun.lock spec mismatches, and disallowed licenses (when node_modules is present).
 *
 * Usage:
 *   node scripts/verify-dependencies.mjs
 *   node scripts/verify-dependencies.mjs --json
 *   node scripts/verify-dependencies.mjs --root <path> [--policy <path>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED_CLASSIFICATIONS = new Set([
  'PRODUCTION',
  'DEVELOPMENT',
  'OPTIONAL',
  'PROHIBITED',
]);

const REQUIRED_CHANGE_ACTIONS = ['add', 'upgrade', 'remove', 'replace'];
const DEP_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];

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
    policyPath: policyPath ?? path.join(root, 'docs/dependency-governance-policy.json'),
    json,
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
      classificationCount: 0,
      productionDependencyCount: 0,
      devDependencyCount: 0,
      optionalDependencyCount: 0,
      approvedDirectDependencyCount: 0,
      bunLockPackageEntryCount: 0,
      licensesCheckedCount: 0,
      gapCount: 0,
      pendingHandleCount: 0,
    },
  };
}

function parseJsonc(text) {
  const withoutTrailingCommas = text.replace(/,(\s*[}\]])/g, '$1');
  return JSON.parse(withoutTrailingCommas);
}

export function validateDependencies({ root, policyPath }) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail) => {
    checks.push({ name, ok, detail });
    if (!ok) errors.push(`${name}: ${detail}`);
  };

  if (!fs.existsSync(policyPath)) {
    return emptyFailure(root, 'dependency_policy_exists', `Dependency governance policy not found: ${policyPath}`);
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'dependency_policy_json',
      `Invalid JSON in ${policyPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return emptyFailure(root, 'package_json_exists', `package.json not found in ${root}`);
  }

  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch (err) {
    return emptyFailure(
      root,
      'package_json_parse',
      `Invalid JSON in package.json: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const classifications = Array.isArray(policy.dependencyClassifications) ? policy.dependencyClassifications : [];
  const approved = policy.approvedDirectManifest && typeof policy.approvedDirectManifest === 'object'
    ? policy.approvedDirectManifest
    : null;
  const prohibitedPolicy = policy.prohibitedPolicy && typeof policy.prohibitedPolicy === 'object'
    ? policy.prohibitedPolicy
    : null;
  const changeControl = policy.changeControlAndApprovals && typeof policy.changeControlAndApprovals === 'object'
    ? policy.changeControlAndApprovals
    : null;
  const govPolicies = policy.governancePolicies && typeof policy.governancePolicies === 'object'
    ? policy.governancePolicies
    : null;
  const gaps = Array.isArray(policy.unresolvedGaps) ? policy.unresolvedGaps : [];

  // 1. Policy schema completeness & non-fabricated approvals
  const schemaIssues = [];
  let pendingHandleCount = 0;
  if (typeof policy.policyVersion !== 'string' || !policy.policyVersion.trim()) {
    schemaIssues.push('missing or empty policyVersion');
  }
  const seenCls = new Set();
  for (const c of classifications) {
    if (!c || !REQUIRED_CLASSIFICATIONS.has(c.id)) {
      schemaIssues.push(`invalid dependencyClassification "${String(c?.id)}"`);
    } else if (seenCls.has(c.id)) {
      schemaIssues.push(`duplicate dependencyClassification "${c.id}"`);
    } else {
      seenCls.add(c.id);
    }
  }
  for (const req of REQUIRED_CLASSIFICATIONS) {
    if (!seenCls.has(req)) schemaIssues.push(`missing dependencyClassification "${req}"`);
  }
  if (!approved) {
    schemaIssues.push('missing approvedDirectManifest object');
  }
  if (!changeControl) {
    schemaIssues.push('missing changeControlAndApprovals object');
  } else {
    for (const action of REQUIRED_CHANGE_ACTIONS) {
      const entry = changeControl[action];
      if (!entry || typeof entry !== 'object') {
        schemaIssues.push(`changeControlAndApprovals missing "${action}"`);
        continue;
      }
      if (!Array.isArray(entry.requiredEvidence) || entry.requiredEvidence.length === 0) {
        schemaIssues.push(`changeControlAndApprovals.${action} requires non-empty requiredEvidence`);
      }
      const handle = typeof entry.ownerApproval === 'string' ? entry.ownerApproval.trim() : '';
      if (!handle) schemaIssues.push(`changeControlAndApprovals.${action} has empty ownerApproval`);
      else if (handle === 'PENDING_OWNER_ASSIGNMENT') pendingHandleCount += 1;
      else if (FORBIDDEN_OWNER_HANDLES.some((re) => re.test(handle))) {
        schemaIssues.push(`changeControlAndApprovals.${action} uses forbidden placeholder/AI ownerApproval "${handle}"`);
      }
    }
  }
  if (!govPolicies?.licenseRestrictions || !Array.isArray(govPolicies.licenseRestrictions.allowedLicenses) || govPolicies.licenseRestrictions.allowedLicenses.length === 0) {
    schemaIssues.push('governancePolicies.licenseRestrictions.allowedLicenses must be a non-empty array');
  }
  record(
    'dependency_policy_schema',
    schemaIssues.length === 0,
    schemaIssues.length === 0
      ? `${classifications.length} classifications, ${REQUIRED_CHANGE_ACTIONS.length} change-control actions, and license rules valid.`
      : schemaIssues.join('; '),
  );

  // 2. Approved manifest baseline & duplicate detection
  const manifestIssues = [];
  const seenInSection = new Map();
  let prodCount = 0;
  let devCount = 0;
  let optCount = 0;
  let approvedTotal = 0;

  for (const section of DEP_SECTIONS) {
    const actualMap = pkg[section] && typeof pkg[section] === 'object' ? pkg[section] : {};
    const approvedMap = approved?.[section] && typeof approved[section] === 'object' ? approved[section] : {};
    const actualKeys = Object.keys(actualMap);
    const approvedKeys = Object.keys(approvedMap);
    if (section === 'dependencies') prodCount = actualKeys.length;
    if (section === 'devDependencies') devCount = actualKeys.length;
    if (section === 'optionalDependencies') optCount = actualKeys.length;
    approvedTotal += approvedKeys.length;

    for (const name of actualKeys) {
      if (seenInSection.has(name)) {
        manifestIssues.push(`duplicate direct dependency "${name}" in both ${seenInSection.get(name)} and ${section}`);
      } else {
        seenInSection.set(name, section);
      }
      if (!(name in approvedMap)) {
        manifestIssues.push(`unapproved direct dependency "${name}" (${String(actualMap[name])}) added to ${section}`);
      } else if (actualMap[name] !== approvedMap[name]) {
        manifestIssues.push(
          `unapproved version drift for "${name}" in ${section}: package.json has "${String(actualMap[name])}", policy approves "${String(approvedMap[name])}"`,
        );
      }
    }
    for (const name of approvedKeys) {
      if (!(name in actualMap)) {
        manifestIssues.push(`approved direct dependency "${name}" missing/removed from ${section}`);
      }
    }
  }
  record(
    'approved_manifest_and_duplicates',
    manifestIssues.length === 0,
    manifestIssues.length === 0
      ? `package.json matches approved baseline (${prodCount} prod, ${devCount} dev, ${optCount} optional; 0 duplicates).`
      : manifestIssues.join('; '),
  );

  // 3. Prohibited packages & unsafe specifiers
  const prohibitedIssues = [];
  const disallowedPkgs = new Set(Array.isArray(prohibitedPolicy?.disallowedPackages) ? prohibitedPolicy.disallowedPackages : []);
  const disallowedRegexes = (Array.isArray(prohibitedPolicy?.disallowedSpecPatterns) ? prohibitedPolicy.disallowedSpecPatterns : [])
    .map((p) => {
      try {
        return { pattern: p, re: new RegExp(p, 'i') };
      } catch {
        prohibitedIssues.push(`invalid disallowedSpecPattern regex "${p}"`);
        return null;
      }
    })
    .filter(Boolean);

  for (const section of DEP_SECTIONS) {
    const map = pkg[section] && typeof pkg[section] === 'object' ? pkg[section] : {};
    for (const [name, spec] of Object.entries(map)) {
      if (disallowedPkgs.has(name)) {
        prohibitedIssues.push(`prohibited package "${name}" found in ${section}`);
      }
      const specStr = typeof spec === 'string' ? spec.trim() : '';
      if (!specStr) {
        prohibitedIssues.push(`empty version spec for "${name}" in ${section}`);
        continue;
      }
      for (const { pattern, re } of disallowedRegexes) {
        if (re.test(specStr)) {
          prohibitedIssues.push(`disallowed spec "${specStr}" for "${name}" in ${section} (matches /${pattern}/)`);
        }
      }
    }
  }
  record(
    'prohibited_packages_and_specs',
    prohibitedIssues.length === 0,
    prohibitedIssues.length === 0
      ? `Zero prohibited packages or unsafe version specifiers across ${prodCount + devCount + optCount} direct dependencies.`
      : prohibitedIssues.join('; '),
  );

  // 4. Lockfile alignment (OD-IR-08)
  const lockIssues = [];
  let bunLockPackageEntryCount = 0;
  const lockPolicy = govPolicies?.lockfileAndReproducibility;
  const forbiddenLockfiles = Array.isArray(lockPolicy?.forbiddenUnsanctionedLockfiles)
    ? lockPolicy.forbiddenUnsanctionedLockfiles
    : ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'];

  for (const lf of forbiddenLockfiles) {
    if (fs.existsSync(path.join(root, lf))) {
      lockIssues.push(`unsanctioned competing lockfile "${lf}" present while OD-IR-08 remains open`);
    }
  }

  const bunLockPath = path.join(root, 'bun.lock');
  if (!fs.existsSync(bunLockPath)) {
    lockIssues.push('expected baseline lockfile "bun.lock" missing');
  } else {
    try {
      const bun = parseJsonc(fs.readFileSync(bunLockPath, 'utf8'));
      bunLockPackageEntryCount = Object.keys(bun?.packages || {}).length;
      const rootWs = bun?.workspaces?.[''];
      if (!rootWs || typeof rootWs !== 'object') {
        lockIssues.push('bun.lock missing workspaces[""] root entry');
      } else {
        for (const section of DEP_SECTIONS) {
          const pkgMap = pkg[section] && typeof pkg[section] === 'object' ? pkg[section] : {};
          const lockMap = rootWs[section] && typeof rootWs[section] === 'object' ? rootWs[section] : {};
          for (const [name, spec] of Object.entries(pkgMap)) {
            if (lockMap[name] !== spec) {
              lockIssues.push(
                `bun.lock mismatch for "${name}" in ${section}: package.json has "${String(spec)}", bun.lock has "${String(lockMap[name])}"`,
              );
            }
          }
        }
      }
    } catch (err) {
      lockIssues.push(`failed to parse bun.lock: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  record(
    'lockfile_consistency',
    lockIssues.length === 0,
    lockIssues.length === 0
      ? `bun.lock consistent with package.json (${bunLockPackageEntryCount} locked entries; 0 competing lockfiles; OD-IR-08 preserved).`
      : lockIssues.join('; '),
  );

  // 5. License compliance for installed direct dependencies (when node_modules exists)
  const licenseIssues = [];
  const allowedLicenses = new Set(Array.isArray(govPolicies?.licenseRestrictions?.allowedLicenses) ? govPolicies.licenseRestrictions.allowedLicenses : []);
  let licensesCheckedCount = 0;
  const nodeModulesDir = path.join(root, 'node_modules');
  if (fs.existsSync(nodeModulesDir)) {
    for (const section of DEP_SECTIONS) {
      const map = pkg[section] && typeof pkg[section] === 'object' ? pkg[section] : {};
      for (const name of Object.keys(map)) {
        const depPkgPath = path.join(nodeModulesDir, name, 'package.json');
        if (!fs.existsSync(depPkgPath)) continue;
        try {
          const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf8'));
          const lic = typeof depPkg.license === 'string' ? depPkg.license.trim() : '';
          licensesCheckedCount += 1;
          if (!lic || !allowedLicenses.has(lic)) {
            licenseIssues.push(`dependency "${name}" has disallowed/unknown license "${lic || 'UNKNOWN'}"`);
          }
        } catch (err) {
          licenseIssues.push(`failed to read license metadata for "${name}": ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }
  record(
    'license_compliance',
    licenseIssues.length === 0,
    licenseIssues.length === 0
      ? licensesCheckedCount > 0
        ? `${licensesCheckedCount} installed direct package licenses verified against allowedLicenses.`
        : 'Skipped installed license scan (node_modules absent in fixture).'
      : licenseIssues.join('; '),
  );

  if (pendingHandleCount > 0) {
    warnings.push(
      `PENDING_OWNER_HANDLES: ${pendingHandleCount}/${REQUIRED_CHANGE_ACTIONS.length} dependency change-control actions awaiting verified human approval assignment (OD-IR-10).`,
    );
  }

  return {
    ok: errors.length === 0,
    root,
    policyVersion: policy.policyVersion ?? null,
    checks,
    errors,
    warnings,
    stats: {
      classificationCount: classifications.length,
      productionDependencyCount: prodCount,
      devDependencyCount: devCount,
      optionalDependencyCount: optCount,
      approvedDirectDependencyCount: approvedTotal,
      bunLockPackageEntryCount,
      licensesCheckedCount,
      gapCount: gaps.length,
      pendingHandleCount,
    },
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateDependencies(args);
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
      `[verify-dependencies] ok=${result.ok} prod=${s.productionDependencyCount} dev=${s.devDependencyCount} opt=${s.optionalDependencyCount} approved=${s.approvedDirectDependencyCount} bunEntries=${s.bunLockPackageEntryCount} licensesChecked=${s.licensesCheckedCount} gaps=${s.gapCount} errors=${result.errors.length} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
