/**
 * DISTROVA F2.14 — Zero-Dependency Application Lifecycle State Machine Validator.
 *
 * Cascades F2.13 validateSecretLifecycle (F2.13 -> ... -> F2.01) and verifies:
 *   - server/runtime/lifecycle.ts exists, stays under 1000 lines, has zero direct
 *     process.env reads, global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - Contract version f2.14.v1, all 9 lifecycle states, all required exports, all 7
 *     explicit non-claim flags strictly false, terminal STOPPED/FAILED states,
 *     opaque owner token enforcement, concurrency lock, readiness gates, and redaction.
 *   - Composition Root instantiates createApplicationLifecycleStateMachine(), drives
 *     INITIALIZING/INITIALIZED/STARTING/RUNNING, and exposes only read-only lifecycle view.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-lifecycle-state-machine.mjs
 *   node scripts/verify-lifecycle-state-machine.mjs --json
 *   node scripts/verify-lifecycle-state-machine.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSecretLifecycle } from './verify-secret-lifecycle.mjs';

const REQUIRED_STATES = [
  'CREATED',
  'INITIALIZING',
  'INITIALIZED',
  'STARTING',
  'RUNNING',
  'DEGRADED',
  'STOPPING',
  'STOPPED',
  'FAILED',
];

const REQUIRED_FALSE_FLAGS = [
  'implementsDetailedStartupOrchestration',
  'implementsSignalHandling',
  'implementsGracefulShutdownOrchestration',
  'implementsCompleteResourceCleanup',
  'implementsAutomaticRecoveryLoop',
  'implementsAuthentication',
  'implementsTenantAuthorization',
];

const REQUIRED_EXPORTS = [
  'APPLICATION_LIFECYCLE_CONTRACT_VERSION',
  'APPLICATION_LIFECYCLE_METADATA',
  'APPLICATION_LIFECYCLE_STATES',
  'TERMINAL_APPLICATION_LIFECYCLE_STATES',
  'APPLICATION_LIFECYCLE_TRANSITIONS',
  'F201_LIFECYCLE_STATE_ALIGNMENT',
  'DEFAULT_LIFECYCLE_TRANSITION_TIMEOUT_MS',
  'MAX_LIFECYCLE_TRANSITION_TIMEOUT_MS',
  'ApplicationLifecycleError',
  'assertValidApplicationTransition',
  'createApplicationLifecycleStateMachine',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.14 application lifecycle state machine and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateLifecycleStateMachine({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.13 -> ... -> F2.01
  const f213Result = validateSecretLifecycle({ root });
  if (!f213Result.ok) {
    for (const e of f213Result.errors) {
      errors.push(`F2.13: ${e}`);
    }
  }

  // 2. Verify server/runtime/lifecycle.ts exists and stays clean/pure
  const lcPath = path.join(root, 'server/runtime/lifecycle.ts');
  let filesChecked = 0;
  let statesVerified = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let terminalsOk = false;
  let ownershipOk = false;
  let concurrencyOk = false;
  let redactionOk = false;

  if (!fs.existsSync(lcPath)) {
    errors.push('Missing required F2.14 file: server/runtime/lifecycle.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(lcPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/runtime/lifecycle.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/runtime/lifecycle.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/lifecycle.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/runtime/lifecycle.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/runtime/lifecycle.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/lifecycle.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/runtime/lifecycle.ts must not read process.env directly.');
    }

    versionOk = /export\s+const\s+APPLICATION_LIFECYCLE_CONTRACT_VERSION\s*=\s*'f2\.14\.v1'/.test(src);
    if (!versionOk) {
      errors.push('server/runtime/lifecycle.ts missing APPLICATION_LIFECYCLE_CONTRACT_VERSION = "f2.14.v1".');
    }

    for (const st of REQUIRED_STATES) {
      if (new RegExp(`\\b${st}\\s*:`).test(src)) {
        statesVerified += 1;
      } else {
        errors.push(`server/runtime/lifecycle.ts missing lifecycle state "${st}" in transition map.`);
      }
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/runtime/lifecycle.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/runtime/lifecycle.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    terminalsOk = /\bSTOPPED\s*:\s*\[\s*\]/.test(src) && /\bFAILED\s*:\s*\[\s*\]/.test(src);
    if (!terminalsOk) {
      errors.push('server/runtime/lifecycle.ts must keep STOPPED and FAILED strictly terminal.');
    }

    ownershipOk = src.includes('LIFECYCLE_UNAUTHORIZED_MUTATION') && src.includes('candidate !== ownerToken');
    if (!ownershipOk) {
      errors.push('server/runtime/lifecycle.ts must enforce strict reference-identity ownerToken checks.');
    }

    concurrencyOk = src.includes('LIFECYCLE_CONCURRENT_TRANSITION') && src.includes('if (inFlight)');
    if (!concurrencyOk) {
      errors.push('server/runtime/lifecycle.ts must enforce single-flight concurrency protection.');
    }

    redactionOk = src.includes('redactSensitiveValue(') && src.includes('redactSensitiveValueDeep(') && src.includes('containsSecretValue: false');
    if (!redactionOk) {
      errors.push('server/runtime/lifecycle.ts must redact failure/event metadata and emit containsSecretValue: false.');
    }
  }

  // 3. Verify Composition Root integration and read-only view exposure
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bcreateApplicationLifecycleStateMachine\s*\(/.test(compSrc) &&
      compSrc.includes("transition('INITIALIZING'") &&
      compSrc.includes("transition('INITIALIZED'") &&
      compSrc.includes("transition('STARTING'") &&
      compSrc.includes("transition('RUNNING'") &&
      compSrc.includes('lifecycle: lifecycleView');
    if (!compRootIntegrated) {
      errors.push(
        'server/runtime/compositionRoot.ts must drive createApplicationLifecycleStateMachine() and expose read-only lifecycle view.',
      );
    }
  } else {
    errors.push('Missing server/runtime/compositionRoot.ts.');
  }

  // 4. Verify RT-EX-01 remains preserved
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
      statesVerified,
      exportsVerified,
      falseFlagsVerified,
      versionOk,
      noDirectEnv,
      terminalsOk,
      ownershipOk,
      concurrencyOk,
      redactionOk,
      compRootIntegrated,
      f213Ok: f213Result.ok,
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
  const result = validateLifecycleStateMachine(args);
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
      `[verify-lifecycle-state-machine] ok=${result.ok} files=${s.filesChecked}/1 states=${s.statesVerified}/9 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} terminals=${s.terminalsOk} ownership=${s.ownershipOk} concurrency=${s.concurrencyOk} redaction=${s.redactionOk} compRoot=${s.compRootIntegrated} f213Ok=${s.f213Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
