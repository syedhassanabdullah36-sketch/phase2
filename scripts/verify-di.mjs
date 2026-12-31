/**
 * DISTROVA F2.03 — Zero-Dependency DI & Component Registration Validator.
 *
 * Reuses F2.02 validateBootstrap (which cascades F2.01 validateRuntimeArchitecture) and verifies:
 *   - server/runtime/container.ts, compositionRoot.ts, and index.ts exist and stay clean:
 *       no global mutable registries, no top-level init side effects, no Math.random(),
 *       no explicit any / as any / double assertions, no console.* calls.
 *   - Production Composition Root (compositionRoot.ts) and server.ts never use test containers
 *     or override APIs (createTestDiContainer, overrideValue, overrideFactory).
 *   - compositionRoot.ts uses createDiContainer() and covers all 4 process roles.
 *   - Every ownerId declared in compositionRoot.ts exists in docs/module-ownership-registry.json.
 *   - No second Composition Root creates DI containers outside server/runtime/.
 *   - RT-EX-01 (server/events/eventBus.ts) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-di.mjs
 *   node scripts/verify-di.mjs --json
 *   node scripts/verify-di.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBootstrap } from './verify-bootstrap.mjs';

const REQUIRED_DI_FILES = [
  'server/runtime/container.ts',
  'server/runtime/compositionRoot.ts',
  'server/runtime/index.ts',
];
const REQUIRED_ROLES = ['api', 'worker', 'scheduler', 'cli'];
const FORBIDDEN_PROD_OVERRIDE_RE = /\b(?:createTestDiContainer|overrideValue|overrideFactory)\s*\(/;

function walkTsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.isFile() && /\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Validates the F2.03 DI container, Composition Root wiring, F1.04 ownership,
 * and F2.02/F2.01 runtime baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateDi({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Reuse F2.02 bootstrap validator (which cascades F2.01 runtime architecture)
  const bootResult = validateBootstrap({ root });
  if (!bootResult.ok) {
    for (const e of bootResult.errors) {
      errors.push(`F2.02: ${e}`);
    }
  }

  // 2. Check required F2.03 runtime files for purity, hygiene, and no unsafe escapes
  let filesChecked = 0;
  for (const rel of REQUIRED_DI_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required F2.03 runtime file: ${rel}`);
      continue;
    }
    filesChecked += 1;
    const src = fs.readFileSync(full, 'utf8');
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`${rel} exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(src)) {
      errors.push(`${rel} introduces forbidden global mutable DI state.`);
    }
    if (/^(?:void\s+)?(?:bootstrapProcess|bootstrapApiProcess|createDiContainer|createTestDiContainer)\s*\(/m.test(src)) {
      errors.push(`${rel} contains top-level DI/runtime initialization side effect.`);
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

  // 3. Enforce single production Composition Root & forbid test overrides in prod entrypoints
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  const serverPath = path.join(root, 'server.ts');
  let compositionRootWired = false;
  let ownersVerified = 0;
  let rolesCovered = 0;

  // Load authoritative F1.04 ownership module IDs
  const ownershipRegistryPath = path.join(root, 'docs/module-ownership-registry.json');
  const knownOwners = new Set();
  if (!fs.existsSync(ownershipRegistryPath)) {
    errors.push('Missing docs/module-ownership-registry.json.');
  } else {
    try {
      const reg = JSON.parse(fs.readFileSync(ownershipRegistryPath, 'utf8'));
      for (const m of reg.modules ?? []) {
        if (typeof m?.id === 'string') knownOwners.add(m.id);
      }
    } catch (err) {
      errors.push(`Failed to parse docs/module-ownership-registry.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compositionRootWired = /\bcreateDiContainer\s*\(/.test(compSrc) && /\bbuildProcessContainer\s*\(/.test(compSrc);
    if (!compositionRootWired) {
      errors.push('compositionRoot.ts must wire the runtime via createDiContainer() inside buildProcessContainer().');
    }
    if (FORBIDDEN_PROD_OVERRIDE_RE.test(compSrc)) {
      errors.push('compositionRoot.ts must never use createTestDiContainer() or override APIs.');
    }
    for (const role of REQUIRED_ROLES) {
      if (new RegExp(`role\\s*===\\s*'${role}'`).test(compSrc)) {
        rolesCovered += 1;
      } else {
        errors.push(`compositionRoot.ts missing explicit handler for role "${role}".`);
      }
    }
    const ownerMatches = [...compSrc.matchAll(/ownerId:\s*'([^']+)'/g)].map((m) => m[1]);
    const uniqueOwners = [...new Set(ownerMatches)].sort();
    for (const ownerId of uniqueOwners) {
      if (knownOwners.has(ownerId)) {
        ownersVerified += 1;
      } else {
        errors.push(`compositionRoot.ts declares unknown F1.04 ownerId "${ownerId}".`);
      }
    }
  }

  if (fs.existsSync(serverPath)) {
    const serverSrc = fs.readFileSync(serverPath, 'utf8');
    if (FORBIDDEN_PROD_OVERRIDE_RE.test(serverSrc)) {
      errors.push('server.ts must never use createTestDiContainer() or override APIs.');
    }
  }

  // 4. Prevent creating a second DI Composition Root outside server/runtime/
  const serverDir = path.join(root, 'server');
  const runtimeDir = path.join(root, 'server/runtime');
  let outsideContainerCalls = 0;
  for (const full of walkTsFiles(serverDir)) {
    if (full.startsWith(runtimeDir + path.sep) || full === runtimeDir) continue;
    const src = fs.readFileSync(full, 'utf8');
    if (/\b(?:createDiContainer|createTestDiContainer)\s*\(/.test(src)) {
      outsideContainerCalls += 1;
      const rel = path.relative(root, full).split(path.sep).join('/');
      errors.push(`Forbidden DI container instantiation outside server/runtime/: ${rel}`);
    }
  }

  // 5. Verify RT-EX-01 remains preserved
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
      diFilesChecked: filesChecked,
      compositionRootWired,
      rolesCovered,
      ownersVerified,
      outsideContainerCalls,
      f202Ok: bootResult.ok,
      f201Ok: bootResult.stats.f201Ok,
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
  const result = validateDi(args);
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
      `[verify-di] ok=${result.ok} files=${s.diFilesChecked}/3 compRootWired=${s.compositionRootWired} roles=${s.rolesCovered}/4 owners=${s.ownersVerified} outsideCalls=${s.outsideContainerCalls} f202Ok=${s.f202Ok} f201Ok=${s.f201Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
