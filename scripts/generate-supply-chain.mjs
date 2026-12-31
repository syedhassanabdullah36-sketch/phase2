/**
 * DISTROVA F1.26 — Zero-Dependency CycloneDX 1.5 SBOM, Build Provenance & Artifact Manifest Generator.
 *
 * Reads only local authoritative evidence (package.json, bun.lock, installed node_modules
 * package.json metadata, build-input source files, toolchain versions, and dist outputs).
 * Never installs or mutates dependencies/lockfiles, never fabricates VCS commits or signing,
 * and never reads or emits secret/environment values.
 *
 * Usage:
 *   node scripts/generate-supply-chain.mjs
 *   node scripts/generate-supply-chain.mjs --root <path>
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function stripJsoncTrailingCommas(input) {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (input[j] === '}' || input[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function parseBunLock(lockText) {
  return JSON.parse(stripJsoncTrailingCommas(lockText));
}

function splitNameVersion(spec) {
  if (typeof spec !== 'string') return { name: 'unknown', version: '0.0.0' };
  const idx = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@');
  if (idx === -1) return { name: spec, version: '0.0.0' };
  return { name: spec.slice(0, idx), version: spec.slice(idx + 1) };
}

function toPurl(name, version) {
  if (name.startsWith('@')) {
    const [scope, pkg] = name.split('/');
    return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}@${version}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${version}`;
}

function sha512Base64ToHex(integrity) {
  if (typeof integrity !== 'string' || !integrity.startsWith('sha512-')) return null;
  const raw = integrity.slice('sha512-'.length);
  try {
    return Buffer.from(raw, 'base64').toString('hex');
  } catch {
    return null;
  }
}

function deterministicUuidFromHex(hex) {
  const h = hex.slice(0, 32).padEnd(32, '0');
  const v = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return `urn:uuid:${v}`;
}

function scanInstalledPackages(root) {
  const instances = [];
  function scan(nmDir, depth) {
    if (!fs.existsSync(nmDir) || depth > 2) return;
    const entries = fs.readdirSync(nmDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.')) continue;
      const full = path.join(nmDir, ent.name);
      if (ent.name.startsWith('@')) {
        const subEntries = fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const sub of subEntries) {
          if (!sub.isDirectory() && !sub.isSymbolicLink()) continue;
          const p = path.join(full, sub.name);
          const pj = path.join(p, 'package.json');
          if (fs.existsSync(pj)) {
            const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
            instances.push({
              name: j.name || `${ent.name}/${sub.name}`,
              version: j.version || 'UNKNOWN',
              license: typeof j.license === 'string' && j.license.trim() ? j.license.trim() : null,
              nestedDepth: depth,
              location: path.relative(root, p).replace(/\\/g, '/'),
            });
          }
          scan(path.join(p, 'node_modules'), depth + 1);
        }
      } else {
        const pj = path.join(full, 'package.json');
        if (fs.existsSync(pj)) {
          const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
          instances.push({
            name: j.name || ent.name,
            version: j.version || 'UNKNOWN',
            license: typeof j.license === 'string' && j.license.trim() ? j.license.trim() : null,
            nestedDepth: depth,
            location: path.relative(root, full).replace(/\\/g, '/'),
          });
        }
        scan(path.join(full, 'node_modules'), depth + 1);
      }
    }
  }
  scan(path.join(root, 'node_modules'), 0);
  return instances;
}

function collectFilesRecursive(root, relDir, out = []) {
  const fullDir = path.join(root, relDir);
  if (!fs.existsSync(fullDir)) return out;
  const entries = fs.readdirSync(fullDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'dist') continue;
    const rel = path.posix.join(relDir, ent.name);
    const full = path.join(root, rel);
    if (ent.isDirectory()) {
      collectFilesRecursive(root, rel, out);
    } else if (ent.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

export function computeBuildInputSourceDigest(root) {
  const files = [];
  for (const single of ['server.ts', 'index.html', 'package.json', 'bun.lock', 'tsconfig.json', 'vite.config.ts']) {
    if (fs.existsSync(path.join(root, single))) files.push(single);
  }
  for (const dir of ['src', 'server']) {
    collectFilesRecursive(root, dir, files);
  }
  const uniqueSorted = [...new Set(files)].sort();
  const lines = uniqueSorted.map((rel) => `${rel}:${sha256File(path.join(root, rel))}`);
  return {
    fileCount: uniqueSorted.length,
    digestSha256: sha256Buffer(Buffer.from(lines.join('\n') + '\n', 'utf8')),
    scope: ['src/', 'server/', 'server.ts', 'index.html', 'package.json', 'bun.lock', 'tsconfig.json', 'vite.config.ts'],
  };
}

function detectStaticImports(root, relDirs, singleFiles, directPkgNames) {
  const found = new Set();
  const files = [...singleFiles.filter((f) => fs.existsSync(path.join(root, f)))];
  for (const d of relDirs) {
    collectFilesRecursive(root, d, files);
  }
  const importRe = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  for (const rel of files) {
    if (!/\.(?:ts|tsx|js|mjs)$/.test(rel)) continue;
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    // Strip comments to prevent false positives
    const clean = content
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
    for (const m of clean.matchAll(importRe)) {
      const spec = m[1];
      if (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('node:')) continue;
      const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (directPkgNames.has(pkgName)) found.add(pkgName);
    }
    const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (const m of clean.matchAll(dynRe)) {
      const spec = m[1];
      if (spec.startsWith('.') || spec.startsWith('@/') || spec.startsWith('node:')) continue;
      const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (directPkgNames.has(pkgName)) found.add(pkgName);
    }
  }
  return found;
}

function inspectServerBundleRefs(root, directPkgNames) {
  const srvPath = path.join(root, 'dist/server.js');
  const staticExternals = new Set();
  const dynamicExternals = new Set();
  if (!fs.existsSync(srvPath)) return { staticExternals, dynamicExternals };
  const text = fs.readFileSync(srvPath, 'utf8');
  for (const m of text.matchAll(/(?:^|[\s;])import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const spec = m[1];
    if (spec.startsWith('.') || spec.startsWith('node:')) continue;
    const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (directPkgNames.has(pkgName)) staticExternals.add(pkgName);
  }
  for (const m of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1];
    if (spec.startsWith('.') || spec.startsWith('node:')) continue;
    const pkgName = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (directPkgNames.has(pkgName)) dynamicExternals.add(pkgName);
  }
  // Check dotenv/config side-effect or string reference
  if (directPkgNames.has('dotenv') && /"dotenv(?:\/config)?"|'dotenv(?:\/config)?'/.test(text)) {
    staticExternals.add('dotenv');
  }
  return { staticExternals, dynamicExternals };
}

function inferMediaTypeAndRole(relPath) {
  if (relPath.endsWith('.js') && relPath.startsWith('dist/assets/')) {
    return { mediaType: 'application/javascript', bundleRole: 'client_js_bundle' };
  }
  if (relPath.endsWith('.css') && relPath.startsWith('dist/assets/')) {
    return { mediaType: 'text/css', bundleRole: 'client_css_bundle' };
  }
  if (relPath === 'dist/index.html') {
    return { mediaType: 'text/html', bundleRole: 'client_html_entry' };
  }
  if (relPath === 'dist/server.js') {
    return { mediaType: 'application/javascript', bundleRole: 'server_esm_bundle' };
  }
  return { mediaType: 'application/octet-stream', bundleRole: 'other_build_output' };
}

export function collectDistArtifacts(root) {
  const distDir = path.join(root, 'dist');
  if (!fs.existsSync(distDir)) return [];
  const relFiles = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) relFiles.push(path.relative(root, full).replace(/\\/g, '/'));
    }
  }
  walk(distDir);
  return relFiles.sort().map((relPath) => {
    const full = path.join(root, relPath);
    const buf = fs.readFileSync(full);
    const { mediaType, bundleRole } = inferMediaTypeAndRole(relPath);
    return {
      path: relPath,
      bytes: buf.length,
      sha256: sha256Buffer(buf),
      mediaType,
      bundleRole,
    };
  });
}

export function computeArtifactManifestRoot(artifacts) {
  const lines = [...artifacts]
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((a) => `${a.path}:${a.bytes}:${a.sha256}`);
  return sha256Buffer(Buffer.from(lines.join('\n') + '\n', 'utf8'));
}

function tryReadToolVersion(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n')[0];
  } catch {
    return null;
  }
}

export function generateSupplyChainArtifacts({ root = process.cwd(), write = true } = {}) {
  const pkgPath = path.join(root, 'package.json');
  const lockPath = path.join(root, 'bun.lock');
  const tsconfigPath = path.join(root, 'tsconfig.json');
  const viteConfigPath = path.join(root, 'vite.config.ts');

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const lockBuf = fs.readFileSync(lockPath);
  const lockSha256 = sha256Buffer(lockBuf);
  const lock = parseBunLock(lockBuf.toString('utf8'));
  const lockPackages = lock.packages || {};

  const directProd = pkg.dependencies || {};
  const directDev = pkg.devDependencies || {};
  const directPkgNames = new Set([...Object.keys(directProd), ...Object.keys(directDev)]);

  const installedInstances = scanInstalledPackages(root);
  const installedByNameVersion = new Map();
  const installedByName = new Map();
  for (const inst of installedInstances) {
    installedByNameVersion.set(`${inst.name}@${inst.version}`, inst);
    if (!installedByName.has(inst.name)) installedByName.set(inst.name, []);
    installedByName.get(inst.name).push(inst);
  }

  const clientDirectImports = detectStaticImports(root, ['src'], [], directPkgNames);
  const serverDirectImports = detectStaticImports(root, ['server'], ['server.ts'], directPkgNames);
  const serverBundleRefs = inspectServerBundleRefs(root, directPkgNames);

  // Build CycloneDX 1.5 component inventory from bun.lock + installed node_modules + declared package.json
  const componentMap = new Map();
  const lockKeyToRef = new Map();
  const unresolvedDependencyEdges = [];
  let lockfileWithSha512 = 0;
  let installedMatchedToLock = 0;
  let uninstalledLockfileEntries = 0;
  let missingLicenseCount = 0;

  const rootRef = `pkg:npm/${encodeURIComponent(pkg.name || 'distrova')}@${pkg.version || '0.0.0'}`;

  const sortedLockKeys = Object.keys(lockPackages).sort();
  for (const lockKey of sortedLockKeys) {
    const entry = lockPackages[lockKey];
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    const { name, version } = splitNameVersion(entry[0]);
    const meta = entry[2] && typeof entry[2] === 'object' ? entry[2] : {};
    const integrity = entry.find((item) => typeof item === 'string' && item.startsWith('sha512-')) || null;
    const sha512Hex = sha512Base64ToHex(integrity);
    if (sha512Hex) lockfileWithSha512 += 1;

    const purl = toPurl(name, version);
    const bomRef = purl;
    lockKeyToRef.set(lockKey, bomRef);

    const inst = installedByNameVersion.get(`${name}@${version}`) || null;
    const isInstalled = Boolean(inst);
    if (isInstalled) installedMatchedToLock += 1;
    else uninstalledLockfileEntries += 1;

    const isTopLevelKey = lockKey === name;
    const isDirectProd = isTopLevelKey && Object.prototype.hasOwnProperty.call(directProd, name);
    const isDirectDev = isTopLevelKey && Object.prototype.hasOwnProperty.call(directDev, name);
    const isDirect = isDirectProd || isDirectDev;
    const isClientBundled = isDirect && clientDirectImports.has(name);
    const isServerStaticExternal = isDirect && serverBundleRefs.staticExternals.has(name);
    const isServerDynamicExternal = isDirect && serverBundleRefs.dynamicExternals.has(name);

    const hasLicense = Boolean(inst && inst.license);
    if (!hasLicense) missingLicenseCount += 1;

    const evidenceClasses = ['LOCKED'];
    if (isDirect) evidenceClasses.push('DECLARED');
    if (isInstalled) evidenceClasses.push('INSTALLED');
    if (isClientBundled || isServerStaticExternal || isServerDynamicExternal) {
      evidenceClasses.push('BUNDLED_OR_RUNTIME_REFERENCED');
    }

    let bundleRole = 'none_or_transitive_untraced';
    if (isClientBundled) bundleRole = 'client_bundled';
    else if (isServerStaticExternal) bundleRole = 'server_external_runtime';
    else if (isServerDynamicExternal) bundleRole = 'server_dynamic_dev_only';
    else if (isDirectProd) bundleRole = 'declared_prod_unused_in_dist';
    else if (isDirectDev) bundleRole = 'dev_build_or_test_tooling';

    const component = {
      type: 'library',
      'bom-ref': bomRef,
      name,
      version,
      purl,
      scope: isInstalled ? 'required' : 'optional',
      licenses: hasLicense
        ? [{ license: { id: inst.license } }]
        : [{ license: { name: isInstalled ? 'UNKNOWN_MISSING_IN_PACKAGE_JSON' : 'UNKNOWN_UNINSTALLED' } }],
      hashes: sha512Hex ? [{ alg: 'SHA-512', content: sha512Hex }] : [],
      properties: [
        { name: 'distrova:ecosystem', value: 'npm' },
        { name: 'distrova:lockKey', value: lockKey },
        { name: 'distrova:relationship', value: isDirectProd ? 'direct_prod' : isDirectDev ? 'direct_dev' : 'transitive' },
        { name: 'distrova:evidenceClasses', value: evidenceClasses.join(',') },
        { name: 'distrova:installed', value: String(isInstalled) },
        { name: 'distrova:licenseStatus', value: hasLicense ? 'VERIFIED_FROM_PACKAGE_JSON' : isInstalled ? 'MISSING_LOCAL_METADATA' : 'UNKNOWN_UNINSTALLED' },
        { name: 'distrova:bundleRole', value: bundleRole },
      ],
    };
    if (meta.os) component.properties.push({ name: 'distrova:targetOs', value: Array.isArray(meta.os) ? meta.os.join(',') : String(meta.os) });
    if (meta.cpu) component.properties.push({ name: 'distrova:targetCpu', value: Array.isArray(meta.cpu) ? meta.cpu.join(',') : String(meta.cpu) });

    if (!componentMap.has(bomRef)) {
      componentMap.set(bomRef, component);
    }
  }

  // Record any nested installed packages not represented as a matching name@version in bun.lock (e.g., esbuild@0.28.2 under vite)
  const extraInstalledComponents = [];
  for (const inst of installedInstances) {
    const purl = toPurl(inst.name, inst.version);
    if (!componentMap.has(purl)) {
      extraInstalledComponents.push(inst);
      const hasLicense = Boolean(inst.license);
      if (!hasLicense) missingLicenseCount += 1;
      componentMap.set(purl, {
        type: 'library',
        'bom-ref': purl,
        name: inst.name,
        version: inst.version,
        purl,
        scope: 'required',
        licenses: hasLicense
          ? [{ license: { id: inst.license } }]
          : [{ license: { name: 'UNKNOWN_MISSING_IN_PACKAGE_JSON' } }],
        hashes: [],
        properties: [
          { name: 'distrova:ecosystem', value: 'npm' },
          { name: 'distrova:relationship', value: 'transitive_nested_override' },
          { name: 'distrova:evidenceClasses', value: 'INSTALLED' },
          { name: 'distrova:installed', value: 'true' },
          { name: 'distrova:installedLocation', value: inst.location },
          { name: 'distrova:licenseStatus', value: hasLicense ? 'VERIFIED_FROM_PACKAGE_JSON' : 'MISSING_LOCAL_METADATA' },
          { name: 'distrova:hashStatus', value: 'NO_DIRECT_LOCKFILE_HASH_FOR_NESTED_VERSION' },
          { name: 'distrova:bundleRole', value: 'dev_build_or_test_tooling' },
        ],
      });
    }
  }

  // Build dependency graph from package.json and bun.lock metadata
  const dependenciesGraph = [];
  const rootDependsOn = [];
  for (const depName of [...Object.keys(directProd), ...Object.keys(directDev)].sort()) {
    const ref = lockKeyToRef.get(depName);
    if (ref) rootDependsOn.push(ref);
    else unresolvedDependencyEdges.push({ from: rootRef, to: depName, reason: 'missing_in_bun_lock' });
  }
  dependenciesGraph.push({ ref: rootRef, dependsOn: rootDependsOn });

  for (const lockKey of sortedLockKeys) {
    const entry = lockPackages[lockKey];
    const fromRef = lockKeyToRef.get(lockKey);
    if (!fromRef || !Array.isArray(entry)) continue;
    const meta = entry[2] && typeof entry[2] === 'object' ? entry[2] : {};
    const depNames = [
      ...Object.keys(meta.dependencies || {}),
      ...Object.keys(meta.optionalDependencies || {}),
    ].sort();
    const resolveScopedRef = (ownerKey, depName) => {
      // Walk up parent package scopes (e.g., "@scope/parent/@sub/pkg" -> "@scope/parent/dep" -> "dep")
      const segments = ownerKey.split('/');
      const tokenBoundaries = [];
      for (let i = 0; i < segments.length; i += 1) {
        if (segments[i].startsWith('@') && i + 1 < segments.length) {
          tokenBoundaries.push(segments.slice(0, i + 2).join('/'));
          i += 1;
        } else {
          tokenBoundaries.push(segments.slice(0, i + 1).join('/'));
        }
      }
      for (let b = tokenBoundaries.length - 1; b >= 0; b -= 1) {
        const candidate = `${tokenBoundaries[b]}/${depName}`;
        if (lockKeyToRef.has(candidate)) return lockKeyToRef.get(candidate);
      }
      return lockKeyToRef.get(depName) || null;
    };
    const dependsOn = [];
    for (const d of depNames) {
      const targetRef = resolveScopedRef(lockKey, d);
      if (targetRef) {
        if (!dependsOn.includes(targetRef)) dependsOn.push(targetRef);
      } else {
        unresolvedDependencyEdges.push({ from: fromRef, to: d, reason: 'unresolved_in_bun_lock_packages' });
      }
    }
    dependenciesGraph.push({ ref: fromRef, dependsOn });
  }

  const components = [...componentMap.values()].sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));
  const nowIso = new Date().toISOString();
  const sourceDigest = computeBuildInputSourceDigest(root);
  const artifacts = collectDistArtifacts(root);
  const manifestRootSha256 = computeArtifactManifestRoot(artifacts);

  const directProdCount = Object.keys(directProd).length;
  const directDevCount = Object.keys(directDev).length;
  const installedCount = installedInstances.length;
  const lockedCount = sortedLockKeys.length;
  const bundledOrReferencedNames = [
    ...new Set([...clientDirectImports, ...serverBundleRefs.staticExternals, ...serverBundleRefs.dynamicExternals]),
  ].sort();

  const sbom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: deterministicUuidFromHex(sha256Buffer(Buffer.from(`${lockSha256}:${sourceDigest.digestSha256}`, 'utf8'))),
    version: 1,
    metadata: {
      timestamp: nowIso,
      tools: [
        {
          vendor: 'DISTROVA',
          name: 'scripts/generate-supply-chain.mjs',
          version: 'f1.26.v1',
        },
      ],
      component: {
        type: 'application',
        'bom-ref': rootRef,
        name: pkg.name || 'distrova',
        version: pkg.version || '0.0.0',
        purl: rootRef,
        properties: [
          { name: 'distrova:sourceIdentityMode', value: 'LOCAL_SOURCE_TREE_DIGEST_NO_GIT' },
          { name: 'distrova:sourceTreeDigestSha256', value: sourceDigest.digestSha256 },
          { name: 'distrova:bunLockSha256', value: lockSha256 },
        ],
      },
      properties: [
        { name: 'distrova:declaredDirectProdCount', value: String(directProdCount) },
        { name: 'distrova:declaredDirectDevCount', value: String(directDevCount) },
        { name: 'distrova:declaredDirectTotalCount', value: String(directProdCount + directDevCount) },
        { name: 'distrova:lockedEntryCount', value: String(lockedCount) },
        { name: 'distrova:lockedSha512Count', value: String(lockfileWithSha512) },
        { name: 'distrova:installedInstanceCount', value: String(installedCount) },
        { name: 'distrova:installedMatchedToLockCount', value: String(installedMatchedToLock) },
        { name: 'distrova:extraInstalledNestedCount', value: String(extraInstalledComponents.length) },
        { name: 'distrova:uninstalledLockfileEntryCount', value: String(uninstalledLockfileEntries) },
        { name: 'distrova:totalComponentsCount', value: String(components.length) },
        { name: 'distrova:missingLicenseCount', value: String(missingLicenseCount) },
        { name: 'distrova:unresolvedDependencyEdgeCount', value: String(unresolvedDependencyEdges.length) },
        { name: 'distrova:bundledOrRuntimeReferencedDirect', value: bundledOrReferencedNames.join(',') },
        { name: 'distrova:serverDirectImports', value: [...serverDirectImports].sort().join(',') },
        { name: 'distrova:clientDirectImports', value: [...clientDirectImports].sort().join(',') },
        { name: 'distrova:cryptographicallySigned', value: 'false' },
        { name: 'distrova:secretValuesIncluded', value: 'false' },
      ],
    },
    components,
    dependencies: dependenciesGraph,
  };

  let tsconfigCompilerOptions = {};
  if (fs.existsSync(tsconfigPath)) {
    const tc = JSON.parse(stripJsoncTrailingCommas(fs.readFileSync(tsconfigPath, 'utf8')));
    tsconfigCompilerOptions = tc.compilerOptions || {};
  }

  const getInstalledVersion = (pkgName) => {
    const list = installedByName.get(pkgName);
    return list && list.length > 0 ? list[0].version : null;
  };

  const provenance = {
    schemaVersion: 'f1.26.provenance.v1',
    policyVersion: 'f1.26.v1',
    sourceIdentity: {
      hasGitRepository: fs.existsSync(path.join(root, '.git')),
      mode: fs.existsSync(path.join(root, '.git')) ? 'GIT_COMMIT' : 'LOCAL_SOURCE_TREE_DIGEST_NO_GIT',
      commitSha: null,
      sourceTreeFileCount: sourceDigest.fileCount,
      sourceTreeDigestSha256: sourceDigest.digestSha256,
      sourceTreeScope: sourceDigest.scope,
      note: 'No .git repository present (NO_GIT_REPO / OD-IR-10). Commit SHA is intentionally null and never fabricated.',
    },
    buildCommand: pkg.scripts?.build || null,
    buildConfiguration: {
      packageType: pkg.type || null,
      tsconfigPath: 'tsconfig.json',
      tsconfigTarget: tsconfigCompilerOptions.target || null,
      tsconfigModule: tsconfigCompilerOptions.module || null,
      tsconfigStrict: tsconfigCompilerOptions.strict ?? null,
      viteConfigPath: 'vite.config.ts',
      viteConfigSha256: fs.existsSync(viteConfigPath) ? sha256File(viteConfigPath) : null,
      serverBundleMode: 'esbuild_esm_packages_external',
    },
    toolchainVersions: {
      node: process.version,
      npm: tryReadToolVersion('npm', ['--version']),
      bun: tryReadToolVersion('bun', ['--version']),
      typescript: getInstalledVersion('typescript'),
      vite: getInstalledVersion('vite'),
      esbuild: getInstalledVersion('esbuild'),
      tsx: getInstalledVersion('tsx'),
      platform: os.platform(),
      arch: os.arch(),
    },
    dependencyLockfile: {
      path: 'bun.lock',
      lockfileVersion: lock.lockfileVersion ?? null,
      bytes: lockBuf.length,
      sha256: lockSha256,
      entryCount: lockedCount,
      sha512IntegrityCount: lockfileWithSha512,
    },
    buildTimestamp: nowIso,
    buildResult: artifacts.length > 0 ? 'SUCCESS' : 'MISSING_DIST_OUTPUTS',
    artifactSummary: {
      manifestPath: 'docs/artifact-manifest.json',
      artifactCount: artifacts.length,
      manifestRootSha256,
    },
    sbomSummary: {
      path: 'docs/sbom.cdx.json',
      format: 'CycloneDX',
      specVersion: '1.5',
      totalComponentsCount: components.length,
      unresolvedDependencyEdgeCount: unresolvedDependencyEdges.length,
      missingLicenseCount,
    },
    capabilities: {
      cryptographicallySigned: false,
      attestationGenerated: false,
      ciProvenanceActive: false,
      remoteTransparencyLogActive: false,
      reproducibilityVerified: false,
    },
    secretValuesIncluded: false,
  };

  const artifactManifest = {
    schemaVersion: 'f1.26.artifact-manifest.v1',
    policyVersion: 'f1.26.v1',
    algorithm: 'SHA-256',
    buildCommand: pkg.scripts?.build || null,
    buildInputSourceTreeDigestSha256: sourceDigest.digestSha256,
    dependencyLockfileSha256: lockSha256,
    generatedAt: nowIso,
    cryptographicallySigned: false,
    artifactCount: artifacts.length,
    manifestRootSha256,
    artifacts,
  };

  if (write) {
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/sbom.cdx.json'), JSON.stringify(sbom, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(root, 'docs/build-provenance.json'), JSON.stringify(provenance, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(root, 'docs/artifact-manifest.json'), JSON.stringify(artifactManifest, null, 2) + '\n', 'utf8');
  }

  return {
    sbom,
    provenance,
    artifactManifest,
    summary: {
      declaredDirectProdCount: directProdCount,
      declaredDirectDevCount: directDevCount,
      lockedCount,
      lockfileWithSha512,
      installedInstanceCount: installedCount,
      extraInstalledNestedCount: extraInstalledComponents.length,
      uninstalledLockfileEntries,
      totalComponentsCount: components.length,
      missingLicenseCount,
      unresolvedDependencyEdgeCount: unresolvedDependencyEdges.length,
      artifactCount: artifacts.length,
      manifestRootSha256,
      sourceTreeDigestSha256: sourceDigest.digestSha256,
      bunLockSha256: lockSha256,
    },
  };
}

function parseArgs(argv) {
  let root = process.cwd();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing directory argument after --root');
      root = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const { root } = parseArgs(process.argv.slice(2));
  const { summary } = generateSupplyChainArtifacts({ root, write: true });
  console.log(
    `[generate-supply-chain] ok=true format=CycloneDX-1.5 direct=${summary.declaredDirectProdCount + summary.declaredDirectDevCount} locked=${summary.lockedCount} sha512=${summary.lockfileWithSha512} installed=${summary.installedInstanceCount} extraNested=${summary.extraInstalledNestedCount} uninstalled=${summary.uninstalledLockfileEntries} components=${summary.totalComponentsCount} missingLic=${summary.missingLicenseCount} unresolvedEdges=${summary.unresolvedDependencyEdgeCount} artifacts=${summary.artifactCount} rootSha256=${summary.manifestRootSha256.slice(0, 16)}...`,
  );
}
