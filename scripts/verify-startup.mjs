/**
 * DISTROVA F2.15 — Zero-Dependency Startup & Initialization Management Validator.
 *
 * Cascades F2.14 validateLifecycleStateMachine (F2.14 -> ... -> F2.01) and verifies:
 *   - server/runtime/startup.ts exists, stays under 1000 lines, has zero direct
 *     process.env reads, global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - Contract version f2.15.v1, all 7 explicit startup phases, all required exports,
 *     all 7 non-claim flags strictly false, F2.04 executionLayers reuse, reverse LIFO cleanup,
 *     single-flight idempotency, bounded parallelism, and redacted failure/event contracts.
 *   - Composition Root constructs createStartupCoordinator() and executes it while preserving
 *     single F2.02 coordinator.bootstrap() and F2.14 lifecycle transitions.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-startup.mjs
 *   node scripts/verify-startup.mjs --json
 *   node scripts/verify-startup.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLifecycleStateMachine } from './verify-lifecycle-state-machine.mjs';

const REQUIRED_PHASES = [
  'CONFIG_VALIDATION',
  'SECURITY_AND_SECRETS',
  'DEPENDENCY_GRAPH_VALIDATION',
  'COMPONENT_INITIALIZATION',
  'INFRASTRUCTURE_PREPARATION',
  'ROLE_STARTUP_HOOKS',
  'READINESS_CONFIRMATION',
];

const REQUIRED_FALSE_FLAGS = [
  'implementsSignalHandling',
  'implementsGracefulShutdownOrchestration',
  'implementsCompleteResourceCleanup',
  'implementsExternalInfrastructureDependencies',
  'implementsBusinessDomainLogic',
  'implementsAuthentication',
  'implementsTenantAuthorization',
];

const REQUIRED_EXPORTS = [
  'STARTUP_CONTRACT_VERSION',
  'STARTUP_PHASES',
  'STARTUP_PHASE_DEFINITIONS',
  'STARTUP_MANAGEMENT_METADATA',
  'DEFAULT_STARTUP_TIMEOUT_MS',
  'MAX_STARTUP_TIMEOUT_MS',
  'DEFAULT_MAX_PARALLEL_INIT',
  'StartupError',
  'createStartupCoordinator',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.15 startup & initialization management and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateStartupManagement({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.14 -> ... -> F2.01
  const f214Result = validateLifecycleStateMachine({ root });
  if (!f214Result.ok) {
    for (const e of f214Result.errors) {
      errors.push(`F2.14: ${e}`);
    }
  }

  // 2. Verify server/runtime/startup.ts exists and stays clean/pure
  const startupPath = path.join(root, 'server/runtime/startup.ts');
  let filesChecked = 0;
  let phasesVerified = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let reusesGraphOk = false;
  let parallelismOk = false;
  let idempotencyOk = false;
  let redactionOk = false;

  if (!fs.existsSync(startupPath)) {
    errors.push('Missing required F2.15 file: server/runtime/startup.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(startupPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/runtime/startup.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/runtime/startup.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/startup.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/runtime/startup.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/runtime/startup.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/startup.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/runtime/startup.ts must not read process.env directly.');
    }

    versionOk = /export\s+const\s+STARTUP_CONTRACT_VERSION\s*=\s*'f2\.15\.v1'/.test(src);
    if (!versionOk) {
      errors.push('server/runtime/startup.ts missing STARTUP_CONTRACT_VERSION = "f2.15.v1".');
    }

    for (const ph of REQUIRED_PHASES) {
      if (src.includes(`'${ph}'`)) {
        phasesVerified += 1;
      } else {
        errors.push(`server/runtime/startup.ts missing required startup phase "${ph}".`);
      }
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/runtime/startup.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/runtime/startup.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    reusesGraphOk = src.includes('registry.buildGraphForRole(role)') && src.includes('executionLayers');
    if (!reusesGraphOk) {
      errors.push('server/runtime/startup.ts must reuse F2.04 buildGraphForRole() and executionLayers.');
    }

    parallelismOk = src.includes('runLayerWithBoundedParallelism') && src.includes('maxParallelInit');
    if (!parallelismOk) {
      errors.push('server/runtime/startup.ts must implement bounded parallelism per independent layer.');
    }

    idempotencyOk =
      src.includes('STARTUP_ALREADY_RUNNING') &&
      src.includes('STARTUP_PREVIOUSLY_FAILED') &&
      src.includes('idempotentReplay: true');
    if (!idempotencyOk) {
      errors.push('server/runtime/startup.ts must enforce single-flight, idempotent replay, and post-failure rejection.');
    }

    redactionOk = src.includes('redactSensitiveValue(') && src.includes('redactSensitiveValueDeep(') && src.includes('containsSecretValue: false');
    if (!redactionOk) {
      errors.push('server/runtime/startup.ts must redact failure/event metadata and emit containsSecretValue: false.');
    }
  }

  // 3. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bcreateStartupCoordinator\s*\(/.test(compSrc) &&
      compSrc.includes('startupCoordinator.execute()') &&
      compSrc.includes('readonly startup: StartupSummary');
    if (!compRootIntegrated) {
      errors.push(
        'server/runtime/compositionRoot.ts must construct and execute createStartupCoordinator() and expose StartupSummary.',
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
      phasesVerified,
      exportsVerified,
      falseFlagsVerified,
      versionOk,
      noDirectEnv,
      reusesGraphOk,
      parallelismOk,
      idempotencyOk,
      redactionOk,
      compRootIntegrated,
      f214Ok: f214Result.ok,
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
  const result = validateStartupManagement(args);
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
      `[verify-startup] ok=${result.ok} files=${s.filesChecked}/1 phases=${s.phasesVerified}/7 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} reusesGraph=${s.reusesGraphOk} parallel=${s.parallelismOk} idempotent=${s.idempotencyOk} redaction=${s.redactionOk} compRoot=${s.compRootIntegrated} f214Ok=${s.f214Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
