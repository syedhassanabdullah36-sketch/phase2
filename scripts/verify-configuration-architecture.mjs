/**
 * DISTROVA F2.05 — Zero-Dependency Centralized Configuration Architecture Validator.
 *
 * Cascades F2.04 validateDependencyGraph (which cascades F2.03 -> F2.02 -> F2.01) and verifies:
 *   - server/config/architecture.ts, server/config/env.ts, and server/runtime/compositionRoot.ts
 *     exist, stay under 1000 lines, and avoid global mutable state, Math.random(), any,
 *     as unknown as, and console.* calls.
 *   - All 5 canonical namespaces are defined and owned by valid F1.04 IDs in
 *     docs/module-ownership-registry.json.
 *   - compositionRoot.ts integrates createRuntimeConfiguration(), createProcessEnvSource(),
 *     and RUNTIME_TOKENS.runtimeConfiguration.
 *   - Zero unauthorized process.env accesses exist in runtime application modules
 *     (comments stripped before scanning; explicit allowlist for entry/config/drizzle CLI).
 *   - secretsManagerEnabled stays strictly false (no premature F2.11–F2.13 claims).
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-configuration-architecture.mjs
 *   node scripts/verify-configuration-architecture.mjs --json
 *   node scripts/verify-configuration-architecture.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDependencyGraph } from './verify-dependency-graph.mjs';

const REQUIRED_FILES = [
  'server/config/architecture.ts',
  'server/config/env.ts',
  'server/runtime/compositionRoot.ts',
];
const REQUIRED_NAMESPACES = [
  'application',
  'runtime',
  'infrastructure',
  'features',
  'environment',
];
const ENV_ACCESS_ALLOWLIST = new Set([
  'server.ts',
  'server/config/env.ts',
  'server/config/architecture.ts',
  'server/runtime/compositionRoot.ts',
  'server/db/drizzle.sqlite.config.ts',
  'server/db/drizzle.postgres.config.ts',
]);

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

function walkCodeFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkCodeFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Validates F2.05 centralized configuration architecture and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateConfigurationArchitecture({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.04 -> F2.03 -> F2.02 -> F2.01
  const graphResult = validateDependencyGraph({ root });
  if (!graphResult.ok) {
    for (const e of graphResult.errors) {
      errors.push(`F2.04: ${e}`);
    }
  }

  // 2. Verify required files exist and stay clean/pure
  let filesChecked = 0;
  for (const rel of REQUIRED_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required F2.05 file: ${rel}`);
      continue;
    }
    filesChecked += 1;
    const src = fs.readFileSync(full, 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`${rel} exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(src)) {
      errors.push(`${rel} introduces forbidden global mutable config state.`);
    }
    if (/\bMath\.random\s*\(/.test(src)) {
      errors.push(`${rel} uses non-deterministic Math.random().`);
    }
    if (/\bas\s+any\b|:\s*any\b/.test(src)) {
      errors.push(`${rel} uses forbidden TypeScript "any".`);
    }
    if (/\bas\s+unknown\s+as\b/.test(src)) {
      errors.push(`${rel} introduces forbidden double assertion "as unknown as".`);
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(src)) {
      errors.push(`${rel} uses direct console.* call (preserves F1.28 console baseline).`);
    }
  }

  // 3. Load authoritative F1.04 module ownership IDs
  const ownershipPath = path.join(root, 'docs/module-ownership-registry.json');
  const knownOwners = new Set();
  if (!fs.existsSync(ownershipPath)) {
    errors.push('Missing docs/module-ownership-registry.json.');
  } else {
    try {
      const reg = JSON.parse(fs.readFileSync(ownershipPath, 'utf8'));
      for (const m of reg.modules ?? []) {
        if (typeof m?.id === 'string') knownOwners.add(m.id);
      }
    } catch (err) {
      errors.push(`Failed to parse docs/module-ownership-registry.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Verify namespaces, F1.04 owners, schemaVersion, and honest non-claims in architecture.ts
  const archPath = path.join(root, 'server/config/architecture.ts');
  let namespacesVerified = 0;
  let ownersVerified = 0;
  let versionBoundaryPresent = false;
  let secretsNonClaimOk = false;
  if (fs.existsSync(archPath)) {
    const archSrc = fs.readFileSync(archPath, 'utf8');
    versionBoundaryPresent = /export\s+const\s+CONFIGURATION_SCHEMA_VERSION\s*=\s*'f2\.05\.v1'/.test(archSrc);
    if (!versionBoundaryPresent) {
      errors.push('server/config/architecture.ts missing CONFIGURATION_SCHEMA_VERSION = "f2.05.v1".');
    }
    secretsNonClaimOk = /secretsManagerEnabled:\s*false/.test(archSrc) && !/secretsManagerEnabled:\s*true/.test(archSrc);
    if (!secretsNonClaimOk) {
      errors.push('server/config/architecture.ts must keep secretsManagerEnabled strictly false (F2.11–F2.13 boundary).');
    }
    const ownersBlock = archSrc.match(/CONFIGURATION_NAMESPACE_OWNERS[^=]*=\s*Object\.freeze\(\{([\s\S]*?)\}\)/);
    if (!ownersBlock) {
      errors.push('server/config/architecture.ts missing frozen CONFIGURATION_NAMESPACE_OWNERS mapping.');
    } else {
      const body = ownersBlock[1];
      for (const ns of REQUIRED_NAMESPACES) {
        const re = new RegExp(`\\b${ns}\\s*:\\s*'([^']+)'`);
        const match = body.match(re);
        if (!match) {
          errors.push(`CONFIGURATION_NAMESPACE_OWNERS missing namespace "${ns}".`);
          continue;
        }
        namespacesVerified += 1;
        if (knownOwners.has(match[1])) {
          ownersVerified += 1;
        } else {
          errors.push(`Namespace "${ns}" declares unknown F1.04 ownerId "${match[1]}".`);
        }
      }
    }
  }

  // 5. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bcreateRuntimeConfiguration\s*\(/.test(compSrc) &&
      /\bcreateProcessEnvSource\s*\(/.test(compSrc) &&
      /\bruntimeConfiguration:\s*createToken\b/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('compositionRoot.ts must integrate createRuntimeConfiguration(), createProcessEnvSource(), and RUNTIME_TOKENS.runtimeConfiguration.');
    }
  }

  // 6. Enforce zero unauthorized direct process.env access across server/ (comments stripped)
  const unauthorizedEnvFiles = [];
  for (const full of walkCodeFiles(path.join(root, 'server'))) {
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (ENV_ACCESS_ALLOWLIST.has(rel)) continue;
    const codeOnly = stripComments(fs.readFileSync(full, 'utf8'));
    if (/\bprocess\.env\b/.test(codeOnly)) {
      unauthorizedEnvFiles.push(rel);
      errors.push(`Unauthorized direct process.env access outside controlled config boundary: ${rel}`);
    }
  }

  // 7. Verify RT-EX-01 remains preserved
  const eventBusPath = path.join(root, 'server/events/eventBus.ts');
  let rtEx01Preserved = false;
  if (fs.existsSync(eventBusPath)) {
    rtEx01Preserved = /export\s+const\s+domainEventBus\b/.test(fs.readFileSync(eventBusPath, 'utf8'));
    if (!rtEx01Preserved) {
      errors.push('RT-EX-01 violation: expected domainEventBus in server/events/eventBus.ts.');
    }
  } else {
    errors.push('RT-EX-01 violation: server/events/eventBus.ts not found.');
  }

  return {
    ok: errors.length === 0,
    root,
    stats: {
      filesChecked,
      namespacesVerified,
      ownersVerified,
      versionBoundaryPresent,
      secretsNonClaimOk,
      compRootIntegrated,
      unauthorizedEnvCount: unauthorizedEnvFiles.length,
      f204Ok: graphResult.ok,
      f203Ok: graphResult.stats.f203Ok,
      f202Ok: graphResult.stats.f202Ok,
      f201Ok: graphResult.stats.f201Ok,
      rtEx01Preserved,
    },
    errors,
    warnings,
  };
}

function parseArgs(argv) {
  let root = process.cwd();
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
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root, json };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const result = validateConfigurationArchitecture(args);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    for (const err of result.errors) {
      process.stdout.write(`[FAIL] ${err}\n`);
    }
    for (const warn of result.warnings) {
      process.stdout.write(`[WARN] ${warn}\n`);
    }
    const s = result.stats;
    process.stdout.write(
      `[verify-configuration-architecture] ok=${result.ok} files=${s.filesChecked}/3 ns=${s.namespacesVerified}/5 owners=${s.ownersVerified}/5 ver=${s.versionBoundaryPresent} secretsOff=${s.secretsNonClaimOk} compRoot=${s.compRootIntegrated} unauthEnv=${s.unauthorizedEnvCount} f204Ok=${s.f204Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
    );
  }
  if (!result.ok) {
    process.exit(1);
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}
