/**
 * DISTROVA F2.11 — Zero-Dependency Secrets Provider Abstraction & Resolution Validator.
 *
 * Cascades F2.10 validateRuntimeSecurityArchitecture (F2.10 -> ... -> F2.01) and verifies:
 *   - server/runtime/secrets.ts exists, stays under 1000 lines, has zero direct process.env reads,
 *     global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - Contract version f2.11.v1, all required exports, explicit non-claim flags strictly false,
 *     redaction/scrubbing, cancellation/timeout controls, and closure-based value encapsulation.
 *   - Composition Root registers RUNTIME_TOKENS.secretsResolver, calls
 *     assertNoSecretValuesInConfig(), and resolves required secrets strictly before
 *     coordinator.bootstrap().
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-secrets-provider.mjs
 *   node scripts/verify-secrets-provider.mjs --json
 *   node scripts/verify-secrets-provider.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRuntimeSecurityArchitecture } from './verify-runtime-security-architecture.mjs';

const REQUIRED_FALSE_FLAGS = [
  'implementsSecretRotation',
  'implementsExpiryManagement',
  'implementsAutomatedRefresh',
  'implementsFullAccessAudit',
  'implementsAuthentication',
  'implementsTenantAuthorization',
  'embedsSecretsInConfig',
  'usesVendorSdk',
];

const REQUIRED_EXPORTS = [
  'SECRETS_PROVIDER_CONTRACT_VERSION',
  'DEFAULT_SECRET_TIMEOUT_MS',
  'MAX_SECRET_TIMEOUT_MS',
  'SECRETS_PROVIDER_METADATA',
  'SecretsProviderError',
  'redactReferenceId',
  'assertNoSecretValuesInConfig',
  'validateSecretReference',
  'toSafeSecretDiagnostic',
  'createSecretsRegistry',
  'createSecretsResolver',
  'createInMemorySecretsProvider',
  'createEnvSnapshotSecretsProvider',
  'createTestSecretFixtures',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.11 secrets provider abstraction and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateSecretsProvider({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.10 -> ... -> F2.01
  const secResult = validateRuntimeSecurityArchitecture({ root });
  if (!secResult.ok) {
    for (const e of secResult.errors) {
      errors.push(`F2.10: ${e}`);
    }
  }

  // 2. Verify server/runtime/secrets.ts exists and stays clean/pure
  const secretsPath = path.join(root, 'server/runtime/secrets.ts');
  let filesChecked = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let redactionOk = false;
  let boundedCancelOk = false;
  let closureEncapsulationOk = false;

  if (!fs.existsSync(secretsPath)) {
    errors.push('Missing required F2.11 file: server/runtime/secrets.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(secretsPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/runtime/secrets.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/runtime/secrets.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/secrets.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/runtime/secrets.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/runtime/secrets.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/secrets.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/runtime/secrets.ts must not read process.env directly.');
    }

    versionOk = /export\s+const\s+SECRETS_PROVIDER_CONTRACT_VERSION\s*=\s*'f2\.11\.v1'/.test(src);
    if (!versionOk) {
      errors.push('server/runtime/secrets.ts missing SECRETS_PROVIDER_CONTRACT_VERSION = "f2.11.v1".');
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/runtime/secrets.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/runtime/secrets.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    redactionOk =
      src.includes('redactSensitiveValue(') &&
      src.includes('containsSecretValue: false') &&
      src.includes('containsSensitiveData: false');
    if (!redactionOk) {
      errors.push('server/runtime/secrets.ts must enforce redaction and containsSecretValue/containsSensitiveData false flags.');
    }

    boundedCancelOk =
      src.includes('AbortController') &&
      src.includes('clearTimeout(') &&
      src.includes('SECRET_RESOLUTION_TIMEOUT') &&
      src.includes('SECRET_RESOLUTION_CANCELLED');
    if (!boundedCancelOk) {
      errors.push('server/runtime/secrets.ts must enforce bounded timeout and AbortSignal cancellation with timer cleanup.');
    }

    closureEncapsulationOk =
      src.includes('const encapsulatedValue = validated.value;') &&
      src.includes('revealValue');
    if (!closureEncapsulationOk) {
      errors.push('server/runtime/secrets.ts must encapsulate secret values inside revealValue closure.');
    }
  }

  // 3. Verify Composition Root integration and pre-init ordering
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    const resolveIdx = compSrc.indexOf('resolveRequiredForRole(');
    const bootstrapIdx = compSrc.indexOf('coordinator.bootstrap()');
    compRootIntegrated =
      /\bsecretsResolver\s*:\s*createToken\b/.test(compSrc) &&
      /\bassertNoSecretValuesInConfig\s*\(/.test(compSrc) &&
      resolveIdx !== -1 &&
      bootstrapIdx !== -1 &&
      resolveIdx < bootstrapIdx;
    if (!compRootIntegrated) {
      errors.push(
        'server/runtime/compositionRoot.ts must register RUNTIME_TOKENS.secretsResolver, call assertNoSecretValuesInConfig(), and resolve required secrets before coordinator.bootstrap().',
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
      exportsVerified,
      falseFlagsVerified,
      versionOk,
      noDirectEnv,
      redactionOk,
      boundedCancelOk,
      closureEncapsulationOk,
      compRootIntegrated,
      f210Ok: secResult.ok,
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
  const result = validateSecretsProvider(args);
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
      `[verify-secrets-provider] ok=${result.ok} files=${s.filesChecked}/1 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} redaction=${s.redactionOk} bounded=${s.boundedCancelOk} closure=${s.closureEncapsulationOk} compRoot=${s.compRootIntegrated} f210Ok=${s.f210Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
