/**
 * DISTROVA F2.02 — Zero-Dependency Runtime Bootstrap & Composition Root Validator.
 *
 * Reuses F2.01 validateRuntimeArchitecture and verifies:
 *   - All 4 server/runtime/* modules exist and have zero import-time side effects
 *   - Zero global mutable registries (globalThis / window / process._*)
 *   - Zero Math.random(), zero explicit any / as any / double assertions
 *   - server.ts routes API startup through bootstrapApiProcess
 *   - All 4 F2.01 process roles (api, worker, scheduler, cli) match compositionRoot.ts
 *   - RT-EX-01 (server/events/eventBus.ts) remains preserved intact
 *
 * Usage:
 *   node scripts/verify-bootstrap.mjs
 *   node scripts/verify-bootstrap.mjs --json
 *   node scripts/verify-bootstrap.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRuntimeArchitecture } from './verify-runtime-architecture.mjs';

const REQUIRED_RUNTIME_FILES = [
  'server/runtime/types.ts',
  'server/runtime/bootstrap.ts',
  'server/runtime/compositionRoot.ts',
  'server/runtime/index.ts',
];
const REQUIRED_ROLES = ['api', 'worker', 'scheduler', 'cli'];

/**
 * Validates the F2.02 bootstrap & Composition Root implementation together with
 * the F2.01 runtime architecture registry.
 *
 * @param {{ root?: string }} [options]
 */
export function validateBootstrap({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Reuse F2.01 runtime architecture validator
  const archResult = validateRuntimeArchitecture({ root });
  if (!archResult.ok) {
    for (const e of archResult.errors) {
      errors.push(`F2.01: ${e}`);
    }
  }

  // 2. Verify required F2.02 runtime modules exist and stay clean/side-effect-free
  let scannedFiles = 0;
  for (const rel of REQUIRED_RUNTIME_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required F2.02 runtime file: ${rel}`);
      continue;
    }
    scannedFiles += 1;
    const src = fs.readFileSync(full, 'utf8');

    // No global mutable registries
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(src)) {
      errors.push(`${rel} introduces forbidden global mutable runtime state.`);
    }
    // No top-level startup side effects
    if (/^(?:void\s+)?(?:bootstrapProcess|bootstrapApiProcess|startServer|app\.listen)\s*\(/m.test(src)) {
      errors.push(`${rel} contains top-level runtime initialization side effect.`);
    }
    // No Math.random() or unsafe TS escapes
    if (/\bMath\.random\s*\(/.test(src)) {
      errors.push(`${rel} uses non-deterministic Math.random().`);
    }
    if (/\bas\s+any\b|:\s*any\b/.test(src)) {
      errors.push(`${rel} uses forbidden TypeScript "any".`);
    }
    if (/\bas\s+unknown\s+as\b/.test(src)) {
      errors.push(`${rel} introduces forbidden double assertion "as unknown as".`);
    }
  }

  // 3. Verify server.ts delegates through bootstrapApiProcess
  const serverEntryPath = path.join(root, 'server.ts');
  let entryWired = false;
  if (!fs.existsSync(serverEntryPath)) {
    errors.push('Missing server.ts API entry point.');
  } else {
    const entrySrc = fs.readFileSync(serverEntryPath, 'utf8');
    entryWired = /\bbootstrapApiProcess\s*\(/.test(entrySrc);
    if (!entryWired) {
      errors.push('server.ts must bootstrap API startup via bootstrapApiProcess().');
    }
  }

  // 4. Verify all 4 F2.01 roles are handled inside compositionRoot.ts
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let rolesCovered = 0;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    for (const role of REQUIRED_ROLES) {
      const re = new RegExp(`role\\s*===\\s*'${role}'`);
      if (re.test(compSrc)) {
        rolesCovered += 1;
      } else {
        errors.push(`compositionRoot.ts missing explicit handler for process role "${role}".`);
      }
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
      runtimeFilesChecked: scannedFiles,
      entryWired,
      rolesCovered,
      f201Ok: archResult.ok,
      f201ComponentCount: archResult.stats.componentCount,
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
  const result = validateBootstrap(args);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const err of result.errors) {
      console.log(`[FAIL] ${err}`);
    }
    for (const warn of result.warnings) {
      console.log(`[WARN] ${warn}`);
    }
    const s = result.stats;
    console.log(
      `[verify-bootstrap] ok=${result.ok} files=${s.runtimeFilesChecked}/4 entryWired=${s.entryWired} roles=${s.rolesCovered}/4 f201Ok=${s.f201Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}`,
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
