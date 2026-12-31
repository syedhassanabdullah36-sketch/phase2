/**
 * DISTROVA F1.03 — Zero-Dependency Architecture Boundary & Dependency Validator.
 *
 * Scans src/, server/, and server.ts against docs/architecture-boundary-policy.json.
 * Distinguishes NEW violations (exit 1) from explicitly registered pre-existing
 * baseline debt (BE-*) and approved type-only integration exceptions (AE-*),
 * never suppressing existing violations silently.
 *
 * Usage:
 *   node scripts/verify-architecture.mjs
 *   node scripts/verify-architecture.mjs --json
 *   node scripts/verify-architecture.mjs --root <path> [--policy <path>] [--json] [--skip-barrel]
 */

import fs from 'node:fs';
import path from 'node:path';
import { validateOwnership } from './verify-ownership.mjs';
import { validateInteractions } from './verify-interactions.mjs';
import { validateInternalApis } from './verify-internal-apis.mjs';
import { validateApiContracts } from './verify-api-contracts.mjs';
import { validateApiVersioning } from './verify-api-versioning.mjs';
import { validateSyncCommunication } from './verify-sync-communication.mjs';
import { validateAsyncEvents } from './verify-async-events.mjs';
import { validateTransactions } from './verify-transactions.mjs';
import { validateDependencies } from './verify-dependencies.mjs';
import { validateTypeSafety } from './verify-type-safety.mjs';
import { validateCodeStandards } from './verify-code-standards.mjs';
import { validateEnvConfig } from './verify-env-config.mjs';
import { validateToolchain } from './verify-toolchain.mjs';
import { validateUnitTesting } from './verify-unit-testing.mjs';
import { validateIntegrationTesting } from './verify-integration-testing.mjs';
import { validateApiContractTesting } from './verify-api-contract-testing.mjs';
import { validateE2eTesting } from './verify-e2e-testing.mjs';
import { validateRegressionTesting } from './verify-regression-testing.mjs';
import { validateTestDataIsolation } from './verify-test-data-isolation.mjs';
import { validateSecretProtection } from './verify-secret-protection.mjs';
import { validateDependencySecurity } from './verify-dependency-security.mjs';
import { validateSupplyChain } from './verify-supply-chain.mjs';
import { validateErrorHandling } from './verify-error-handling.mjs';
import { validateObservability } from './verify-observability.mjs';
import { validateCiGates } from './verify-ci-gates.mjs';

const NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'crypto',
  'dgram',
  'dns',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'readline',
  'stream',
  'string_decoder',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
]);

const CODE_EXT_RE = /\.(?:ts|tsx|mjs|js)$/;
const CSS_EXT_RE = /\.(?:css|scss|sass|less)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'coverage']);

function parseArgs(argv) {
  let root = process.cwd();
  let policyPath = null;
  let json = false;
  let skipBarrel = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--skip-barrel') {
      skipBarrel = true;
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
  return { root, policyPath: policyPath ?? path.join(root, 'docs/architecture-boundary-policy.json'), json, skipBarrel };
}

function walkCodeFiles(dir, rootDir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkCodeFiles(path.join(dir, entry.name), rootDir, out);
    } else if (entry.isFile() && CODE_EXT_RE.test(entry.name)) {
      out.push(path.relative(rootDir, path.join(dir, entry.name)).replace(/\\/g, '/'));
    }
  }
  return out;
}

function stripCommentsPreserveLines(src) {
  // Replace block comments with equivalent newlines/spaces so line numbers stay accurate.
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function isTypeOnlyClause(keyword, clause) {
  const trimmed = clause.trim();
  if (/^\{[\s\S]*\}$/.test(trimmed)) {
    const inner = trimmed
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (inner.length > 0 && inner.every((s) => /^type\s+/.test(s))) {
      return keyword === 'import' || keyword === 'export';
    }
  }
  return false;
}

function extractModuleReferences(src) {
  const clean = stripCommentsPreserveLines(src);
  const refs = [];

  // Static import / export ... from '...'
  const fromRe = /\b(import|export)\s+(type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let m;
  while ((m = fromRe.exec(clean)) !== null) {
    const keyword = m[1];
    const hasTypeKeyword = Boolean(m[2]);
    const clause = m[3];
    const isType = hasTypeKeyword || isTypeOnlyClause(keyword, clause);
    refs.push({
      spec: m[4],
      isType,
      kind: isType ? 'type' : 'runtime',
      syntax: keyword,
      line: lineNumberAt(clean, m.index),
    });
  }

  // Side-effect import '...'
  const sideEffectRe = /\bimport\s+['"]([^'"]+)['"]/g;
  while ((m = sideEffectRe.exec(clean)) !== null) {
    refs.push({
      spec: m[1],
      isType: false,
      kind: 'runtime',
      syntax: 'side-effect',
      line: lineNumberAt(clean, m.index),
    });
  }

  // Dynamic import('...') — distinguish TS type-position `import('./x').Type`
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = dynRe.exec(clean)) !== null) {
    const after = clean.slice(m.index + m[0].length, m.index + m[0].length + 2);
    const isTypePos = after.startsWith('.');
    refs.push({
      spec: m[1],
      isType: isTypePos,
      kind: isTypePos ? 'type' : 'dynamic',
      syntax: isTypePos ? 'type-import-expr' : 'dynamic-import',
      line: lineNumberAt(clean, m.index),
    });
  }

  // CommonJS require('...')
  const reqRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reqRe.exec(clean)) !== null) {
    refs.push({
      spec: m[1],
      isType: false,
      kind: 'require',
      syntax: 'require',
      line: lineNumberAt(clean, m.index),
    });
  }

  return refs;
}

function layerOf(relPath) {
  if (relPath.startsWith('src/shared/')) return 'src/shared';
  if (relPath.startsWith('src/components/')) return 'src/components';
  if (relPath.startsWith('src/services/')) return 'src/services';
  if (relPath.startsWith('src/')) return 'src/app';
  if (relPath.startsWith('server/modules/')) {
    const rest = relPath.slice('server/modules/'.length);
    const slash = rest.indexOf('/');
    return slash === -1 ? 'server/modules/_root' : `server/modules/${rest.slice(0, slash)}`;
  }
  if (relPath.startsWith('server/db/')) return 'server/db';
  if (relPath.startsWith('server/config/')) return 'server/config';
  if (relPath.startsWith('server/middleware/')) return 'server/middleware';
  if (relPath.startsWith('server/events/')) return 'server/events';
  if (relPath.startsWith('server/routes/')) return 'server/routes';
  if (relPath.startsWith('server/sales/')) return 'server/sales';
  if (relPath.startsWith('server/warehouse/')) return 'server/warehouse';
  if (relPath === 'server/app.ts' || relPath === 'server.ts') return 'server/entry';
  if (relPath.startsWith('server/')) return 'server/other';
  return 'other';
}

function isNodeBuiltin(spec) {
  if (spec.startsWith('node:')) return true;
  const bare = spec.split('/')[0];
  return NODE_BUILTINS.has(bare);
}

function isInternalSpecifier(spec) {
  return spec.startsWith('.') || spec.startsWith('@/');
}

function resolveInternal(fromFile, spec, fileSet) {
  const base = spec.startsWith('@/')
    ? spec.slice(2)
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ];
  for (const c of candidates) {
    if (fileSet.has(c)) return c;
  }
  return null;
}

function findStronglyConnectedCycles(adj) {
  const nodes = [...adj.keys()].sort();
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const neighbors = [...(adj.get(v) || [])].sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) {
        cycles.push(scc.sort());
      } else if (adj.get(v) && adj.get(v).has(v)) {
        cycles.push([v]);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) strongConnect(node);
  }
  cycles.sort((a, b) => a.join('->').localeCompare(b.join('->')));
  return cycles;
}

function edgeKey(ruleId, from, to, edgeKind) {
  return `${ruleId}|${from}|${to}|${edgeKind}`;
}

function cycleKey(nodes) {
  return [...nodes].sort().join('->');
}

function validateArchitecture({ root, policyPath, skipBarrel }) {
  if (!fs.existsSync(policyPath)) {
    return {
      ok: false,
      root,
      policyVersion: null,
      stats: { scannedFiles: 0, resolvedEdges: 0 },
      newViolations: [
        {
          ruleId: 'POLICY',
          severity: 'error',
          source: path.relative(root, policyPath).replace(/\\/g, '/'),
          target: policyPath,
          edgeKind: 'config',
          line: 0,
          message: `Architecture policy file not found: ${policyPath}`,
        },
      ],
      knownBaselineViolations: [],
      approvedExceptionsMatched: [],
      warnings: [],
    };
  }

  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  const files = [
    ...walkCodeFiles(path.join(root, 'src'), root),
    ...walkCodeFiles(path.join(root, 'server'), root),
    ...(fs.existsSync(path.join(root, 'server.ts')) ? ['server.ts'] : []),
  ].sort();
  const fileSet = new Set(files);

  const approvedByKey = new Map();
  const baselineEdgeByKey = new Map();
  const baselineCycleByKey = new Map();

  for (const ex of policy.approvedExceptions || []) {
    approvedByKey.set(edgeKey(ex.ruleId, ex.from, ex.to, ex.edgeKind), ex);
  }
  for (const bv of policy.baselineViolations || []) {
    if (Array.isArray(bv.cycle)) {
      baselineCycleByKey.set(`${bv.ruleId}|${cycleKey(bv.cycle)}`, bv);
    } else {
      baselineEdgeByKey.set(edgeKey(bv.ruleId, bv.from, bv.to, bv.edgeKind), bv);
    }
  }

  const matchedApprovedIds = new Set();
  const matchedBaselineIds = new Set();
  const newViolations = [];
  const knownBaselineViolations = [];
  const approvedExceptionsMatched = [];
  const warnings = [];

  const runtimeAdj = new Map();
  const allAdj = new Map();
  let resolvedEdges = 0;

  const recordEdgeFinding = (ruleId, from, to, edgeKind, line, message) => {
    const key = edgeKey(ruleId, from, to, edgeKind);
    const approved = approvedByKey.get(key);
    if (approved) {
      matchedApprovedIds.add(approved.id);
      approvedExceptionsMatched.push({ id: approved.id, ruleId, source: from, target: to, edgeKind, line });
      return;
    }
    const baseline = baselineEdgeByKey.get(key);
    if (baseline) {
      matchedBaselineIds.add(baseline.id);
      knownBaselineViolations.push({
        id: baseline.id,
        ruleId,
        severity: 'baseline',
        source: from,
        target: to,
        edgeKind,
        line,
        status: baseline.status,
        message,
      });
      return;
    }
    newViolations.push({ ruleId, severity: 'error', source: from, target: to, edgeKind, line, message });
  };

  for (const fromFile of files) {
    const fromLayer = layerOf(fromFile);
    const content = fs.readFileSync(path.join(root, fromFile), 'utf8');
    const refs = extractModuleReferences(content);

    for (const ref of refs) {
      // AB-11: forbid require(...) on any module inside src/ or server/
      if (ref.kind === 'require') {
        newViolations.push({
          ruleId: 'AB-11',
          severity: 'error',
          source: fromFile,
          target: ref.spec,
          edgeKind: 'require',
          line: ref.line,
          message: `${fromFile}:${ref.line} uses CommonJS require("${ref.spec}") which bypasses ESM dependency controls (rule AB-11).`,
        });
        continue;
      }

      // AB-04: forbid Node.js built-ins inside src/
      if (!isInternalSpecifier(ref.spec)) {
        if (fromLayer.startsWith('src/') && isNodeBuiltin(ref.spec)) {
          newViolations.push({
            ruleId: 'AB-04',
            severity: 'error',
            source: fromFile,
            target: ref.spec,
            edgeKind: ref.kind,
            line: ref.line,
            message: `${fromFile}:${ref.line} (${fromLayer}) imports Node.js built-in "${ref.spec}" in browser/isomorphic code (rule AB-04).`,
          });
        }
        continue;
      }

      // Ignore CSS side-effect imports from TS/TSX
      if (CSS_EXT_RE.test(ref.spec)) continue;

      // AB-11: forbid dynamic import() of internal modules
      if (ref.kind === 'dynamic') {
        newViolations.push({
          ruleId: 'AB-11',
          severity: 'error',
          source: fromFile,
          target: ref.spec,
          edgeKind: 'dynamic',
          line: ref.line,
          message: `${fromFile}:${ref.line} uses runtime dynamic import("${ref.spec}") which can bypass static boundary enforcement (rule AB-11).`,
        });
      }

      // AB-12: internal import must resolve
      const targetFile = resolveInternal(fromFile, ref.spec, fileSet);
      if (!targetFile) {
        newViolations.push({
          ruleId: 'AB-12',
          severity: 'error',
          source: fromFile,
          target: ref.spec,
          edgeKind: ref.kind,
          line: ref.line,
          message: `${fromFile}:${ref.line} has unresolved internal import "${ref.spec}" (rule AB-12).`,
        });
        continue;
      }

      resolvedEdges += 1;
      if (!allAdj.has(fromFile)) allAdj.set(fromFile, new Set());
      allAdj.get(fromFile).add(targetFile);
      if (!ref.isType) {
        if (!runtimeAdj.has(fromFile)) runtimeAdj.set(fromFile, new Set());
        runtimeAdj.get(fromFile).add(targetFile);
      }

      const toLayer = layerOf(targetFile);
      const edgeKind = ref.isType ? 'type' : 'runtime';

      // AB-01: src/shared must not import anything outside src/shared
      if (fromLayer === 'src/shared' && toLayer !== 'src/shared') {
        recordEdgeFinding(
          'AB-01',
          fromFile,
          targetFile,
          edgeKind,
          ref.line,
          `${fromFile}:${ref.line} (src/shared) must not import ${targetFile} (${toLayer}) via ${edgeKind} import (rule AB-01).`,
        );
      }

      // AB-02: client layers must not import server/*
      if (
        (fromLayer === 'src/components' || fromLayer === 'src/services' || fromLayer === 'src/app') &&
        toLayer.startsWith('server/')
      ) {
        recordEdgeFinding(
          'AB-02',
          fromFile,
          targetFile,
          edgeKind,
          ref.line,
          `${fromFile}:${ref.line} (${fromLayer}) must not import server module ${targetFile} via ${edgeKind} import (rule AB-02).`,
        );
      }

      // AB-03: server/* must not import client layers
      if (
        fromLayer.startsWith('server/') &&
        (toLayer === 'src/components' || toLayer === 'src/services' || toLayer === 'src/app')
      ) {
        recordEdgeFinding(
          'AB-03',
          fromFile,
          targetFile,
          edgeKind,
          ref.line,
          `${fromFile}:${ref.line} (${fromLayer}) must not reverse-import client module ${targetFile} (${toLayer}) (rule AB-03).`,
        );
      }

      // AB-05: src/services must not reverse-import src/components or src/app
      if (fromLayer === 'src/services' && (toLayer === 'src/components' || toLayer === 'src/app')) {
        recordEdgeFinding(
          'AB-05',
          fromFile,
          targetFile,
          edgeKind,
          ref.line,
          `${fromFile}:${ref.line} (src/services) must not reverse-import ${targetFile} (${toLayer}) (rule AB-05).`,
        );
      }

      // AB-06 / AB-07: cross-domain imports between server/modules/<domainA> and <domainB>
      const isFromDomain = fromLayer.startsWith('server/modules/') && fromLayer !== 'server/modules/_root';
      const isToDomain = toLayer.startsWith('server/modules/') && toLayer !== 'server/modules/_root';
      if (isFromDomain && isToDomain && fromLayer !== toLayer) {
        if (!ref.isType) {
          recordEdgeFinding(
            'AB-06',
            fromFile,
            targetFile,
            'runtime',
            ref.line,
            `${fromFile}:${ref.line} (${fromLayer}) runtime-imports across domain boundary into ${targetFile} (${toLayer}) (rule AB-06).`,
          );
        } else {
          recordEdgeFinding(
            'AB-07',
            fromFile,
            targetFile,
            'type',
            ref.line,
            `${fromFile}:${ref.line} (${fromLayer}) has unregistered cross-domain type-only deep import into ${targetFile} (${toLayer}) (rule AB-07).`,
          );
        }
      }

      // AB-13: server/db, server/sales, server/warehouse -> server/modules/*
      if (
        (fromLayer === 'server/db' || fromLayer === 'server/sales' || fromLayer === 'server/warehouse') &&
        toLayer.startsWith('server/modules/')
      ) {
        recordEdgeFinding(
          'AB-13',
          fromFile,
          targetFile,
          edgeKind,
          ref.line,
          `${fromFile}:${ref.line} (${fromLayer}) imports ${targetFile} (${toLayer}) via ${edgeKind} import without approved exception (rule AB-13).`,
        );
      }
    }
  }

  // AB-08: src/shared/index.ts legacy barrel isolation
  if (!skipBarrel) {
    const barrelRel = 'src/shared/index.ts';
    const barrelFull = path.join(root, barrelRel);
    if (!fs.existsSync(barrelFull)) {
      newViolations.push({
        ruleId: 'AB-08',
        severity: 'error',
        source: barrelRel,
        target: barrelRel,
        edgeKind: 'barrel',
        line: 0,
        message: 'Missing legacy barrel src/shared/index.ts (rule AB-08).',
      });
    } else {
      const expected = new Set(policy.expectedSharedBarrelExports || []);
      const barrelSrc = stripCommentsPreserveLines(fs.readFileSync(barrelFull, 'utf8'));
      const actual = [];
      const re = /\bexport\s+(?:\*|(?:\{[\s\S]*?\}))\s+from\s+['"]([^'"]+)['"]/g;
      let m;
      while ((m = re.exec(barrelSrc)) !== null) {
        actual.push({ spec: m[1], line: lineNumberAt(barrelSrc, m.index) });
      }
      for (const item of actual) {
        if (!expected.has(item.spec)) {
          newViolations.push({
            ruleId: 'AB-08',
            severity: 'error',
            source: barrelRel,
            target: item.spec,
            edgeKind: 'barrel',
            line: item.line,
            message: `${barrelRel}:${item.line} adds unauthorized export "${item.spec}" to frozen legacy barrel; P5-P11 must stay deep-import only (rule AB-08).`,
          });
        }
      }
      const actualSet = new Set(actual.map((a) => a.spec));
      for (const exp of expected) {
        if (!actualSet.has(exp)) {
          newViolations.push({
            ruleId: 'AB-08',
            severity: 'error',
            source: barrelRel,
            target: exp,
            edgeKind: 'barrel',
            line: 0,
            message: `${barrelRel} removed expected legacy export "${exp}" (rule AB-08).`,
          });
        }
      }
    }
  }

  // AB-09: zero runtime circular dependencies
  const runtimeCycles = findStronglyConnectedCycles(runtimeAdj);
  for (const cycle of runtimeCycles) {
    newViolations.push({
      ruleId: 'AB-09',
      severity: 'error',
      source: cycle[0],
      target: cycle.join(' -> '),
      edgeKind: 'runtime',
      line: 0,
      message: `Runtime circular dependency detected: ${cycle.join(' -> ')} -> ${cycle[0]} (rule AB-09).`,
    });
  }

  // AB-10: zero NEW type-only circular dependencies (exclude exact runtime SCCs)
  const runtimeCycleKeys = new Set(runtimeCycles.map((c) => cycleKey(c)));
  const allCycles = findStronglyConnectedCycles(allAdj);
  const typeOnlyCycles = allCycles.filter((c) => !runtimeCycleKeys.has(cycleKey(c)));
  for (const cycle of typeOnlyCycles) {
    const key = `AB-10|${cycleKey(cycle)}`;
    const baseline = baselineCycleByKey.get(key);
    if (baseline) {
      matchedBaselineIds.add(baseline.id);
      knownBaselineViolations.push({
        id: baseline.id,
        ruleId: 'AB-10',
        severity: 'baseline',
        source: cycle[0],
        target: cycle.join(' -> '),
        edgeKind: 'type',
        line: 0,
        status: baseline.status,
        message: `Pre-existing type-only cycle (${baseline.reference || baseline.id}): ${cycle.join(' -> ')} -> ${cycle[0]}.`,
      });
    } else {
      newViolations.push({
        ruleId: 'AB-10',
        severity: 'error',
        source: cycle[0],
        target: cycle.join(' -> '),
        edgeKind: 'type',
        line: 0,
        message: `New type-only circular dependency detected: ${cycle.join(' -> ')} -> ${cycle[0]} (rule AB-10).`,
      });
    }
  }

  // Warn about stale exceptions/baseline entries so resolved debt is cleaned up explicitly.
  for (const ex of policy.approvedExceptions || []) {
    if (!matchedApprovedIds.has(ex.id)) {
      warnings.push(`STALE_APPROVED_EXCEPTION: ${ex.id} (${ex.from} -> ${ex.to}) no longer matches an edge.`);
    }
  }
  for (const bv of policy.baselineViolations || []) {
    if (!matchedBaselineIds.has(bv.id)) {
      warnings.push(`STALE_BASELINE_VIOLATION: ${bv.id} no longer matches an active violation.`);
    }
  }

  // F1.04 integration: validate module ownership registry whenever present in root (non-weakening).
  const registryPath = path.join(root, 'docs/module-ownership-registry.json');
  let ownershipSummary = null;
  let ownershipWarnings = [];
  if (fs.existsSync(registryPath)) {
    const ownership = validateOwnership({ root, registryPath, policyPath });
    ownershipSummary = ownership.stats;
    ownershipWarnings = ownership.warnings;
    for (const err of ownership.errors) {
      newViolations.push({
        ruleId: 'OWNERSHIP',
        severity: 'error',
        source: 'docs/module-ownership-registry.json',
        target: err,
        edgeKind: 'ownership',
        line: 0,
        message: err,
      });
    }
  }

  // F1.06 integration: validate module interaction contracts whenever present in root (non-weakening).
  const contractsPath = path.join(root, 'docs/module-interaction-contracts.json');
  let interactionSummary = null;
  let interactionWarnings = [];
  if (fs.existsSync(contractsPath)) {
    const interactions = validateInteractions({ root, contractsPath, registryPath, policyPath });
    interactionSummary = interactions.stats;
    interactionWarnings = interactions.warnings;
    for (const err of interactions.errors) {
      newViolations.push({
        ruleId: 'INTERACTION',
        severity: 'error',
        source: 'docs/module-interaction-contracts.json',
        target: err,
        edgeKind: 'interaction',
        line: 0,
        message: err,
      });
    }
  }

  // F1.07 integration: validate internal API standards whenever present in root (non-weakening).
  const internalApiPath = path.join(root, 'docs/internal-api-standards.json');
  let internalApiSummary = null;
  let internalApiWarnings = [];
  if (fs.existsSync(internalApiPath)) {
    const internalApis = validateInternalApis({
      root,
      standardsPath: internalApiPath,
      registryPath,
      contractsPath,
      policyPath,
    });
    internalApiSummary = internalApis.stats;
    internalApiWarnings = internalApis.warnings;
    for (const err of internalApis.errors) {
      newViolations.push({
        ruleId: 'INTERNAL_API',
        severity: 'error',
        source: 'docs/internal-api-standards.json',
        target: err,
        edgeKind: 'internal-api',
        line: 0,
        message: err,
      });
    }
  }

  // F1.08 integration: validate API contract & schema governance whenever present in root (non-weakening).
  const contractGovPath = path.join(root, 'docs/api-contract-governance.json');
  let contractSummary = null;
  let contractWarnings = [];
  if (fs.existsSync(contractGovPath)) {
    const contractResult = validateApiContracts({
      root,
      governancePath: contractGovPath,
      registryPath,
      contractsPath,
    });
    contractSummary = contractResult.stats;
    contractWarnings = contractResult.warnings;
    for (const err of contractResult.errors) {
      newViolations.push({
        ruleId: 'API_CONTRACT',
        severity: 'error',
        source: 'docs/api-contract-governance.json',
        target: err,
        edgeKind: 'api-contract',
        line: 0,
        message: err,
      });
    }
  }

  // F1.09 integration: validate API versioning & compatibility whenever present in root (non-weakening).
  const versioningPath = path.join(root, 'docs/api-versioning-compatibility.json');
  let versioningSummary = null;
  let versioningWarnings = [];
  if (fs.existsSync(versioningPath)) {
    const versionResult = validateApiVersioning({
      root,
      versioningPath,
      contractsGovPath: contractGovPath,
      registryPath,
    });
    versioningSummary = versionResult.stats;
    versioningWarnings = versionResult.warnings;
    for (const err of versionResult.errors) {
      newViolations.push({
        ruleId: 'API_VERSIONING',
        severity: 'error',
        source: 'docs/api-versioning-compatibility.json',
        target: err,
        edgeKind: 'api-versioning',
        line: 0,
        message: err,
      });
    }
  }

  // F1.10 integration: validate synchronous communication standards whenever present in root (non-weakening).
  const syncPath = path.join(root, 'docs/sync-communication-standards.json');
  let syncSummary = null;
  let syncWarnings = [];
  if (fs.existsSync(syncPath)) {
    const syncResult = validateSyncCommunication({
      root,
      syncPath,
      contractsPath,
    });
    syncSummary = syncResult.stats;
    syncWarnings = syncResult.warnings;
    for (const err of syncResult.errors) {
      newViolations.push({
        ruleId: 'SYNC_COMM',
        severity: 'error',
        source: 'docs/sync-communication-standards.json',
        target: err,
        edgeKind: 'sync-comm',
        line: 0,
        message: err,
      });
    }
  }

  // F1.11 integration: validate async events & messaging standards whenever present in root (non-weakening).
  const asyncEventsPath = path.join(root, 'docs/async-events-standards.json');
  let asyncEventsSummary = null;
  let asyncEventWarnings = [];
  if (fs.existsSync(asyncEventsPath)) {
    const asyncResult = validateAsyncEvents({
      root,
      eventsPath: asyncEventsPath,
      registryPath,
      contractsPath,
      contractsGovPath: contractGovPath,
    });
    asyncEventsSummary = asyncResult.stats;
    asyncEventWarnings = asyncResult.warnings;
    for (const err of asyncResult.errors) {
      newViolations.push({
        ruleId: 'ASYNC_EVENT',
        severity: 'error',
        source: 'docs/async-events-standards.json',
        target: err,
        edgeKind: 'async-event',
        line: 0,
        message: err,
      });
    }
  }

  // F1.12 integration: validate cross-module transaction & consistency rules whenever present in root (non-weakening).
  const txStandardsPath = path.join(root, 'docs/transaction-consistency-standards.json');
  let txSummary = null;
  let transactionWarnings = [];
  if (fs.existsSync(txStandardsPath)) {
    const txResult = validateTransactions({
      root,
      txPath: txStandardsPath,
      registryPath,
      contractsPath,
      eventsPath: asyncEventsPath,
    });
    txSummary = txResult.stats;
    transactionWarnings = txResult.warnings;
    for (const err of txResult.errors) {
      newViolations.push({
        ruleId: 'TRANSACTION',
        severity: 'error',
        source: 'docs/transaction-consistency-standards.json',
        target: err,
        edgeKind: 'transaction',
        line: 0,
        message: err,
      });
    }
  }

  // F1.13 integration: validate package & dependency governance whenever present in root (non-weakening).
  const depPolicyPath = path.join(root, 'docs/dependency-governance-policy.json');
  let depSummary = null;
  let dependencyWarnings = [];
  if (fs.existsSync(depPolicyPath)) {
    const depResult = validateDependencies({
      root,
      policyPath: depPolicyPath,
    });
    depSummary = depResult.stats;
    dependencyWarnings = depResult.warnings;
    for (const err of depResult.errors) {
      newViolations.push({
        ruleId: 'DEPENDENCY',
        severity: 'error',
        source: 'docs/dependency-governance-policy.json',
        target: err,
        edgeKind: 'dependency',
        line: 0,
        message: err,
      });
    }
  }

  // F1.14 integration: validate TypeScript & type-safety policy whenever present in root (non-weakening).
  const typeSafetyPolicyPath = path.join(root, 'docs/type-safety-policy.json');
  let tsSummary = null;
  let typeSafetyWarnings = [];
  if (fs.existsSync(typeSafetyPolicyPath)) {
    const tsResult = validateTypeSafety({
      root,
      policyPath: typeSafetyPolicyPath,
      tsconfigPath: path.join(root, 'tsconfig.json'),
    });
    tsSummary = tsResult.stats;
    typeSafetyWarnings = tsResult.warnings;
    for (const err of tsResult.errors) {
      newViolations.push({
        ruleId: 'TYPE_SAFETY',
        severity: 'error',
        source: 'docs/type-safety-policy.json',
        target: err,
        edgeKind: 'type-safety',
        line: 0,
        message: err,
      });
    }
  }

  // F1.15 integration: validate code-standards & static-analysis policy whenever present in root (non-weakening).
  const codeStandardsPath = path.join(root, 'docs/code-standards-static-analysis-policy.json');
  let csSummary = null;
  let codeStandardsWarnings = [];
  if (fs.existsSync(codeStandardsPath)) {
    const csResult = validateCodeStandards({
      root,
      policyPath: codeStandardsPath,
      typeSafetyPolicyPath,
    });
    csSummary = csResult.stats;
    codeStandardsWarnings = csResult.warnings;
    for (const err of csResult.errors) {
      newViolations.push({
        ruleId: 'CODE_STANDARDS',
        severity: 'error',
        source: 'docs/code-standards-static-analysis-policy.json',
        target: err,
        edgeKind: 'code-standards',
        line: 0,
        message: err,
      });
    }
  }

  // F1.16 integration: validate secure configuration & environment policy whenever present in root (non-weakening).
  const envPolicyPath = path.join(root, 'docs/environment-config-policy.json');
  let envSummary = null;
  let envConfigWarnings = [];
  if (fs.existsSync(envPolicyPath)) {
    const envResult = validateEnvConfig({
      root,
      policyPath: envPolicyPath,
    });
    envSummary = envResult.stats;
    envConfigWarnings = envResult.warnings;
    for (const err of envResult.errors) {
      newViolations.push({
        ruleId: 'ENV_CONFIG',
        severity: 'error',
        source: 'docs/environment-config-policy.json',
        target: err,
        edgeKind: 'env-config',
        line: 0,
        message: err,
      });
    }
  }

  // F1.17 integration: validate standard development commands & toolchain registry whenever present in root (non-weakening).
  const toolchainRegistryPath = path.join(root, 'docs/toolchain-command-registry.json');
  let toolchainSummary = null;
  let toolchainWarnings = [];
  if (fs.existsSync(toolchainRegistryPath)) {
    const tcResult = validateToolchain({
      root,
      registryPath: toolchainRegistryPath,
    });
    toolchainSummary = tcResult.stats;
    toolchainWarnings = tcResult.warnings;
    for (const err of tcResult.errors) {
      newViolations.push({
        ruleId: 'TOOLCHAIN',
        severity: 'error',
        source: 'docs/toolchain-command-registry.json',
        target: err,
        edgeKind: 'toolchain',
        line: 0,
        message: err,
      });
    }
  }

  // F1.18 integration: validate unit-testing infrastructure policy whenever present in root (non-weakening).
  const unitTestPolicyPath = path.join(root, 'docs/unit-testing-policy.json');
  let unitTestSummary = null;
  let unitTestingWarnings = [];
  if (fs.existsSync(unitTestPolicyPath)) {
    const utResult = validateUnitTesting({
      root,
      policyPath: unitTestPolicyPath,
    });
    unitTestSummary = utResult.stats;
    unitTestingWarnings = utResult.warnings;
    for (const err of utResult.errors) {
      newViolations.push({
        ruleId: 'UNIT_TESTING',
        severity: 'error',
        source: 'docs/unit-testing-policy.json',
        target: err,
        edgeKind: 'unit-testing',
        line: 0,
        message: err,
      });
    }
  }

  // F1.19 integration: validate integration-testing infrastructure policy whenever present in root (non-weakening).
  const intTestPolicyPath = path.join(root, 'docs/integration-testing-policy.json');
  let intTestSummary = null;
  let integrationTestingWarnings = [];
  if (fs.existsSync(intTestPolicyPath)) {
    const itResult = validateIntegrationTesting({
      root,
      policyPath: intTestPolicyPath,
    });
    intTestSummary = itResult.stats;
    integrationTestingWarnings = itResult.warnings;
    for (const err of itResult.errors) {
      newViolations.push({
        ruleId: 'INTEGRATION_TESTING',
        severity: 'error',
        source: 'docs/integration-testing-policy.json',
        target: err,
        edgeKind: 'integration-testing',
        line: 0,
        message: err,
      });
    }
  }

  // F1.20 integration: validate API contract-testing policy & snapshot compatibility whenever present in root (non-weakening).
  const contractTestPolicyPath = path.join(root, 'docs/api-contract-testing-policy.json');
  let contractTestSummary = null;
  let contractTestingWarnings = [];
  if (fs.existsSync(contractTestPolicyPath)) {
    const ctResult = validateApiContractTesting({
      root,
      policyPath: contractTestPolicyPath,
    });
    contractTestSummary = ctResult.stats;
    contractTestingWarnings = ctResult.warnings;
    for (const err of ctResult.errors) {
      newViolations.push({
        ruleId: 'CONTRACT_TESTING',
        severity: 'error',
        source: 'docs/api-contract-testing-policy.json',
        target: err,
        edgeKind: 'contract-testing',
        line: 0,
        message: err,
      });
    }
  }

  // F1.21 integration: validate E2E & critical workflow testing policy whenever present in root (non-weakening).
  const e2eTestPolicyPath = path.join(root, 'docs/e2e-testing-policy.json');
  let e2eTestSummary = null;
  let e2eTestingWarnings = [];
  if (fs.existsSync(e2eTestPolicyPath)) {
    const e2eResult = validateE2eTesting({
      root,
      policyPath: e2eTestPolicyPath,
    });
    e2eTestSummary = e2eResult.stats;
    e2eTestingWarnings = e2eResult.warnings;
    for (const err of e2eResult.errors) {
      newViolations.push({
        ruleId: 'E2E_TESTING',
        severity: 'error',
        source: 'docs/e2e-testing-policy.json',
        target: err,
        edgeKind: 'e2e-testing',
        line: 0,
        message: err,
      });
    }
  }

  // F1.22 integration: validate regression & negative-testing policy + SHA-256 baselines whenever present in root (non-weakening).
  const regTestPolicyPath = path.join(root, 'docs/regression-negative-testing-policy.json');
  let regTestSummary = null;
  let regressionTestingWarnings = [];
  if (fs.existsSync(regTestPolicyPath)) {
    const rnResult = validateRegressionTesting({
      root,
      policyPath: regTestPolicyPath,
    });
    regTestSummary = rnResult.stats;
    regressionTestingWarnings = rnResult.warnings;
    for (const err of rnResult.errors) {
      newViolations.push({
        ruleId: 'REGRESSION_TESTING',
        severity: 'error',
        source: 'docs/regression-negative-testing-policy.json',
        target: err,
        edgeKind: 'regression-testing',
        line: 0,
        message: err,
      });
    }
  }

  // F1.23 integration: validate test-data & test-isolation governance whenever present in root (non-weakening).
  const testDataPolicyPath = path.join(root, 'docs/test-data-isolation-policy.json');
  let testDataSummary = null;
  let testDataWarnings = [];
  if (fs.existsSync(testDataPolicyPath)) {
    const tdiResult = validateTestDataIsolation({
      root,
      policyPath: testDataPolicyPath,
    });
    testDataSummary = tdiResult.stats;
    testDataWarnings = tdiResult.warnings;
    for (const err of tdiResult.errors) {
      newViolations.push({
        ruleId: 'TEST_DATA_ISOLATION',
        severity: 'error',
        source: 'docs/test-data-isolation-policy.json',
        target: err,
        edgeKind: 'test-data-isolation',
        line: 0,
        message: err,
      });
    }
  }

  // F1.24 integration: validate secret & sensitive data protection whenever present in root (non-weakening).
  const secretPolicyPath = path.join(root, 'docs/secret-protection-policy.json');
  let secretSummary = null;
  let secretProtectionWarnings = [];
  if (fs.existsSync(secretPolicyPath)) {
    const spResult = validateSecretProtection({
      root,
      policyPath: secretPolicyPath,
    });
    secretSummary = spResult.stats;
    secretProtectionWarnings = spResult.warnings;
    for (const err of spResult.errors) {
      newViolations.push({
        ruleId: 'SECRET_PROTECTION',
        severity: 'error',
        source: 'docs/secret-protection-policy.json',
        target: err,
        edgeKind: 'secret-protection',
        line: 0,
        message: err,
      });
    }
  }

  // F1.25 integration: validate dependency vulnerability & license controls whenever present in root (non-weakening).
  const depSecPolicyPath = path.join(root, 'docs/dependency-security-license-policy.json');
  let depSecSummary = null;
  let dependencySecurityWarnings = [];
  if (fs.existsSync(depSecPolicyPath)) {
    const dsResult = validateDependencySecurity({
      root,
      policyPath: depSecPolicyPath,
    });
    depSecSummary = dsResult.stats;
    dependencySecurityWarnings = dsResult.warnings;
    for (const err of dsResult.errors) {
      newViolations.push({
        ruleId: 'DEPENDENCY_SECURITY',
        severity: 'error',
        source: 'docs/dependency-security-license-policy.json',
        target: err,
        edgeKind: 'dependency-security',
        line: 0,
        message: err,
      });
    }
  }

  // F1.26 integration: validate SBOM, build provenance & artifact integrity whenever present in root (non-weakening).
  const supplyChainPolicyPath = path.join(root, 'docs/supply-chain-integrity-policy.json');
  let supplyChainSummary = null;
  let supplyChainWarnings = [];
  if (fs.existsSync(supplyChainPolicyPath)) {
    const scResult = validateSupplyChain({
      root,
      policyPath: supplyChainPolicyPath,
    });
    supplyChainSummary = scResult.stats;
    supplyChainWarnings = scResult.warnings;
    for (const err of scResult.errors) {
      newViolations.push({
        ruleId: 'SUPPLY_CHAIN',
        severity: 'error',
        source: 'docs/supply-chain-integrity-policy.json',
        target: err,
        edgeKind: 'supply-chain',
        line: 0,
        message: err,
      });
    }
  }

  // F1.27 integration: validate error handling & failure classification whenever present in root (non-weakening).
  const errorPolicyPath = path.join(root, 'docs/error-handling-failure-policy.json');
  let errorHandlingSummary = null;
  let errorHandlingWarnings = [];
  if (fs.existsSync(errorPolicyPath)) {
    const ehResult = validateErrorHandling({
      root,
      policyPath: errorPolicyPath,
    });
    errorHandlingSummary = ehResult.stats;
    errorHandlingWarnings = ehResult.warnings;
    for (const err of ehResult.errors) {
      newViolations.push({
        ruleId: 'ERROR_HANDLING',
        severity: 'error',
        source: 'docs/error-handling-failure-policy.json',
        target: err,
        edgeKind: 'error-handling',
        line: 0,
        message: err,
      });
    }
  }

  // F1.28 integration: validate logging, metrics & tracing policy whenever present in root (non-weakening).
  const obsPolicyPath = path.join(root, 'docs/observability-telemetry-policy.json');
  let obsSummary = null;
  let observabilityWarnings = [];
  if (fs.existsSync(obsPolicyPath)) {
    const obResult = validateObservability({
      root,
      policyPath: obsPolicyPath,
    });
    obsSummary = obResult.stats;
    observabilityWarnings = obResult.warnings;
    for (const err of obResult.errors) {
      newViolations.push({
        ruleId: 'OBSERVABILITY',
        severity: 'error',
        source: 'docs/observability-telemetry-policy.json',
        target: err,
        edgeKind: 'observability',
        line: 0,
        message: err,
      });
    }
  }

  // F1.29 integration: validate CI quality gates & automated verification whenever present in root (non-weakening).
  const ciGatesPolicyPath = path.join(root, 'docs/ci-quality-gates-policy.json');
  let ciGatesSummary = null;
  let ciGatesWarnings = [];
  if (fs.existsSync(ciGatesPolicyPath)) {
    const cgResult = validateCiGates({
      root,
      policyPath: ciGatesPolicyPath,
    });
    ciGatesSummary = cgResult.stats;
    ciGatesWarnings = cgResult.warnings;
    for (const err of cgResult.errors) {
      newViolations.push({
        ruleId: 'CI_GATES',
        severity: 'error',
        source: 'docs/ci-quality-gates-policy.json',
        target: err,
        edgeKind: 'ci-gates',
        line: 0,
        message: err,
      });
    }
  }

  return {
    ok: newViolations.length === 0,
    root,
    policyVersion: policy.policyVersion,
    stats: {
      scannedFiles: files.length,
      resolvedEdges,
      runtimeCycleCount: runtimeCycles.length,
      typeOnlyCycleCount: typeOnlyCycles.length,
      newViolationCount: newViolations.length,
      knownBaselineViolationCount: knownBaselineViolations.length,
      approvedExceptionCount: approvedExceptionsMatched.length,
      ownershipValidated: ownershipSummary !== null,
      ownershipModuleCount: ownershipSummary ? ownershipSummary.moduleCount : 0,
      interactionsValidated: interactionSummary !== null,
      interactionCount: interactionSummary ? interactionSummary.interactionCount : 0,
      internalApisValidated: internalApiSummary !== null,
      internalApiInterfaceCount: internalApiSummary ? internalApiSummary.interfaceCount : 0,
      contractsValidated: contractSummary !== null,
      contractSchemaCount: contractSummary ? contractSummary.schemaCount : 0,
      versioningValidated: versioningSummary !== null,
      versionedSchemaCount: versioningSummary ? versioningSummary.versionedSchemaCount : 0,
      syncValidated: syncSummary !== null,
      syncInteractionCount: syncSummary ? syncSummary.syncInteractionCount : 0,
      asyncEventsValidated: asyncEventsSummary !== null,
      verifiedEventCount: asyncEventsSummary ? asyncEventsSummary.verifiedEventCount : 0,
      transactionsValidated: txSummary !== null,
      transactionBoundaryCount: txSummary ? txSummary.boundaryCount : 0,
      dependenciesValidated: depSummary !== null,
      approvedDirectDependencyCount: depSummary ? depSummary.approvedDirectDependencyCount : 0,
      typeSafetyValidated: tsSummary !== null,
      typeSafetyDoubleAssertions: tsSummary ? tsSummary.doubleAssertionCount : 0,
      codeStandardsValidated: csSummary !== null,
      qualityLintSuppressions: csSummary ? csSummary.lintSuppressions : 0,
      envConfigValidated: envSummary !== null,
      envVariableCount: envSummary ? envSummary.variableCount : 0,
      toolchainValidated: toolchainSummary !== null,
      toolchainCommandCount: toolchainSummary ? toolchainSummary.commandCount : 0,
      unitTestingValidated: unitTestSummary !== null,
      unitTestFileCount: unitTestSummary ? unitTestSummary.testFileCount : 0,
      integrationTestingValidated: intTestSummary !== null,
      integrationSuiteCount: intTestSummary ? intTestSummary.registeredSuiteCount : 0,
      contractTestingValidated: contractTestSummary !== null,
      contractTestCount: contractTestSummary ? contractTestSummary.tracedContractCount : 0,
      e2eTestingValidated: e2eTestSummary !== null,
      e2eWorkflowCount: e2eTestSummary ? e2eTestSummary.workflowCount : 0,
      regressionTestingValidated: regTestSummary !== null,
      regressionEntryCount: regTestSummary ? regTestSummary.entryCount : 0,
      governedBaselineCount: regTestSummary ? regTestSummary.governedBaselineCount : 0,
      testDataIsolationValidated: testDataSummary !== null,
      testDataScannedFiles: testDataSummary ? testDataSummary.scannedTestFiles : 0,
      secretProtectionValidated: secretSummary !== null,
      secretScannedFiles: secretSummary ? secretSummary.scannedFiles : 0,
      secretApprovedExceptions: secretSummary ? secretSummary.approvedExceptionMatches : 0,
      secretUnapprovedFindings: secretSummary ? secretSummary.unapprovedFindings : 0,
      dependencySecurityValidated: depSecSummary !== null,
      installedPackageCount: depSecSummary ? depSecSummary.installedPackageCount : 0,
      lockfileIntegrityCount: depSecSummary ? depSecSummary.lockfileIntegrityCount : 0,
      depLicenseExceptions: depSecSummary ? depSecSummary.approvedExceptionMatches : 0,
      supplyChainValidated: supplyChainSummary !== null,
      sbomComponentCount: supplyChainSummary ? supplyChainSummary.sbomComponentCount : 0,
      artifactVerifiedCount: supplyChainSummary ? supplyChainSummary.artifactVerifiedCount : 0,
      errorHandlingValidated: errorHandlingSummary !== null,
      errorClassificationCount: errorHandlingSummary ? errorHandlingSummary.classificationCount : 0,
      errorStackLeakCount: errorHandlingSummary ? errorHandlingSummary.stackLeakCount : 0,
      observabilityValidated: obsSummary !== null,
      observabilityConsoleCount: obsSummary ? obsSummary.consoleCallCount : 0,
      observabilityUnsafeLogCount: obsSummary ? obsSummary.unsafeLogHitCount : 0,
      ciGatesValidated: ciGatesSummary !== null,
      ciGateCount: ciGatesSummary ? ciGatesSummary.canonicalGateCount : 0,
      ciGateClassificationCount: ciGatesSummary ? ciGatesSummary.classificationCount : 0,
      ciBaselinesVerified: ciGatesSummary ? ciGatesSummary.baselineCountVerified : 0,
    },
    newViolations,
    knownBaselineViolations,
    approvedExceptionsMatched,
    warnings,
    ownershipWarnings,
    interactionWarnings,
    internalApiWarnings,
    contractWarnings,
    versioningWarnings,
    syncWarnings,
    asyncEventWarnings,
    transactionWarnings,
    dependencyWarnings,
    typeSafetyWarnings,
    codeStandardsWarnings,
    envConfigWarnings,
    toolchainWarnings,
    unitTestingWarnings,
    integrationTestingWarnings,
    contractTestingWarnings,
    e2eTestingWarnings,
    regressionTestingWarnings,
    testDataWarnings,
    secretProtectionWarnings,
    dependencySecurityWarnings,
    supplyChainWarnings,
    errorHandlingWarnings,
    observabilityWarnings,
    ciGatesWarnings,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateArchitecture(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const v of result.newViolations) {
      console.log(`[FAIL] ${v.ruleId}: ${v.message}`);
    }
    for (const b of result.knownBaselineViolations) {
      console.log(`[BASELINE] ${b.id} (${b.ruleId}, ${b.status}): ${b.source} -> ${b.target}`);
    }
    for (const a of result.approvedExceptionsMatched) {
      console.log(`[EXCEPTION] ${a.id} (${a.ruleId}, ${a.edgeKind}): ${a.source} -> ${a.target}`);
    }
    for (const w of result.warnings) {
      console.log(`[WARN] ${w}`);
    }
    for (const w of result.ownershipWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.interactionWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.internalApiWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.contractWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.versioningWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.syncWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.asyncEventWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.transactionWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.dependencyWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.typeSafetyWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.codeStandardsWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.envConfigWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.toolchainWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.unitTestingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.integrationTestingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.contractTestingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.e2eTestingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.regressionTestingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.testDataWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.secretProtectionWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.dependencySecurityWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.supplyChainWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.errorHandlingWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.observabilityWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    for (const w of result.ciGatesWarnings || []) {
      console.log(`[INFO] ${w}`);
    }
    const s = result.stats;
    console.log(
      `[verify-architecture] ok=${result.ok} files=${s.scannedFiles} edges=${s.resolvedEdges} newViolations=${s.newViolationCount} baselineViolations=${s.knownBaselineViolationCount} approvedExceptions=${s.approvedExceptionCount} runtimeCycles=${s.runtimeCycleCount} ownershipValidated=${s.ownershipValidated} ownershipModules=${s.ownershipModuleCount} interactionsValidated=${s.interactionsValidated} interactionCount=${s.interactionCount} internalApisValidated=${s.internalApisValidated} internalApiInterfaces=${s.internalApiInterfaceCount} contractsValidated=${s.contractsValidated} contractSchemas=${s.contractSchemaCount} versioningValidated=${s.versioningValidated} versionedSchemas=${s.versionedSchemaCount} syncValidated=${s.syncValidated} syncInteractions=${s.syncInteractionCount} asyncEventsValidated=${s.asyncEventsValidated} verifiedEvents=${s.verifiedEventCount} transactionsValidated=${s.transactionsValidated} transactionBoundaries=${s.transactionBoundaryCount} dependenciesValidated=${s.dependenciesValidated} approvedDeps=${s.approvedDirectDependencyCount} typeSafetyValidated=${s.typeSafetyValidated} doubleAssertions=${s.typeSafetyDoubleAssertions} codeStandardsValidated=${s.codeStandardsValidated} suppressions=${s.qualityLintSuppressions} envConfigValidated=${s.envConfigValidated} envVars=${s.envVariableCount} toolchainValidated=${s.toolchainValidated} toolchainCommands=${s.toolchainCommandCount} unitTestingValidated=${s.unitTestingValidated} unitTestFiles=${s.unitTestFileCount} integrationTestingValidated=${s.integrationTestingValidated} integrationSuites=${s.integrationSuiteCount} contractTestingValidated=${s.contractTestingValidated} contractTests=${s.contractTestCount} e2eTestingValidated=${s.e2eTestingValidated} e2eWorkflows=${s.e2eWorkflowCount} regressionTestingValidated=${s.regressionTestingValidated} regressionEntries=${s.regressionEntryCount} governedBaselines=${s.governedBaselineCount} testDataIsolationValidated=${s.testDataIsolationValidated} testDataScanned=${s.testDataScannedFiles} secretProtectionValidated=${s.secretProtectionValidated} secretScanned=${s.secretScannedFiles} secretApproved=${s.secretApprovedExceptions} secretUnapproved=${s.secretUnapprovedFindings} dependencySecurityValidated=${s.dependencySecurityValidated} installedPkgs=${s.installedPackageCount} lockIntegrity=${s.lockfileIntegrityCount} depLicExceptions=${s.depLicenseExceptions} supplyChainValidated=${s.supplyChainValidated} sbomComponents=${s.sbomComponentCount} artifactsVerified=${s.artifactVerifiedCount} errorHandlingValidated=${s.errorHandlingValidated} errorClasses=${s.errorClassificationCount} stackLeaks=${s.errorStackLeakCount} observabilityValidated=${s.observabilityValidated} obsConsoleSites=${s.observabilityConsoleCount} obsUnsafeLogs=${s.observabilityUnsafeLogCount} ciGatesValidated=${s.ciGatesValidated} ciGates=${s.ciGateCount} ciBaselines=${s.ciBaselinesVerified} warnings=${result.warnings.length}`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

main();
