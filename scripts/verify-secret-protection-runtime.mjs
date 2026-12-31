/**
 * DISTROVA F2.12 — Zero-Dependency Secret Protection, Access & Redaction Validator.
 *
 * Distinct from F1.23 scripts/verify-secret-protection.mjs (verify:secrets).
 * Cascades F2.11 validateSecretsProvider (F2.11 -> ... -> F2.01) and verifies:
 *   - server/runtime/secretProtection.ts exists, stays under 1000 lines, has zero direct
 *     process.env reads, global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - Contract version f2.12.v1, all required exports, explicit non-claim flags strictly false
 *     (including guaranteesMemoryZeroization: false), memory-limitation docs, fail-safe redaction,
 *     and non-enumerable symbol branding.
 *   - Composition Root guards config with assertNotSecretBearingObject(), creates
 *     createProtectedSecretSession(), and disposes it automatically on shutdown.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-secret-protection-runtime.mjs
 *   node scripts/verify-secret-protection-runtime.mjs --json
 *   node scripts/verify-secret-protection-runtime.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSecretsProvider } from './verify-secrets-provider.mjs';

const REQUIRED_FALSE_FLAGS = [
  'implementsSecretRotation',
  'implementsExpiryManagement',
  'implementsAutomatedRefresh',
  'implementsAuthentication',
  'implementsTenantAuthorization',
  'implementsCustomCryptography',
  'guaranteesMemoryZeroization',
];

const REQUIRED_EXPORTS = [
  'SECRET_PROTECTION_CONTRACT_VERSION',
  'SECRET_PROTECTION_METADATA',
  'SECRET_RUNTIME_MEMORY_LIMITATIONS',
  'SECRET_SENSITIVITY_POLICIES',
  'SECRET_HANDLING_POLICY',
  'SecretProtectionError',
  'redactSensitiveValueDeep',
  'redactErrorForOutput',
  'redactForLog',
  'redactForHttpResponse',
  'redactProvenance',
  'redactForMetricsOrTrace',
  'scanForSyntheticSecretLeak',
  'assertNoSecretLeak',
  'assertNotSecretBearingObject',
  'createProtectedSecretSession',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.12 secret protection, access & redaction and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateSecretProtectionRuntime({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.11 -> ... -> F2.01
  const f211Result = validateSecretsProvider({ root });
  if (!f211Result.ok) {
    for (const e of f211Result.errors) {
      errors.push(`F2.11: ${e}`);
    }
  }

  // 2. Verify server/runtime/secretProtection.ts exists and stays clean/pure
  const protPath = path.join(root, 'server/runtime/secretProtection.ts');
  let filesChecked = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let failSafeRedactionOk = false;
  let memoryLimitationsOk = false;
  let disposalAndBrandOk = false;

  if (!fs.existsSync(protPath)) {
    errors.push('Missing required F2.12 file: server/runtime/secretProtection.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(protPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/runtime/secretProtection.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/runtime/secretProtection.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/secretProtection.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/runtime/secretProtection.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/runtime/secretProtection.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/secretProtection.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/runtime/secretProtection.ts must not read process.env directly.');
    }

    versionOk = /export\s+const\s+SECRET_PROTECTION_CONTRACT_VERSION\s*=\s*'f2\.12\.v1'/.test(src);
    if (!versionOk) {
      errors.push('server/runtime/secretProtection.ts missing SECRET_PROTECTION_CONTRACT_VERSION = "f2.12.v1".');
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/runtime/secretProtection.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/runtime/secretProtection.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    failSafeRedactionOk =
      src.includes('[REDACTION_FAILED_SAFE]') &&
      src.includes('encodeURIComponent(') &&
      src.includes(".toString('base64')") &&
      src.includes('containsSensitiveData: false');
    if (!failSafeRedactionOk) {
      errors.push('server/runtime/secretProtection.ts must implement fail-safe deep redaction with raw/URL/base64 scrubbing.');
    }

    memoryLimitationsOk =
      src.includes('immutable') &&
      src.includes('garbage collection') &&
      src.includes('cannot be guaranteed');
    if (!memoryLimitationsOk) {
      errors.push('server/runtime/secretProtection.ts must honestly document V8/Node.js memory-security limitations.');
    }

    disposalAndBrandOk =
      src.includes('byteStore.fill(0)') &&
      src.includes('slice.fill(0)') &&
      src.includes('Object.defineProperty(') &&
      src.includes('enumerable: false');
    if (!disposalAndBrandOk) {
      errors.push('server/runtime/secretProtection.ts must enforce best-effort buffer wipe on disposal and non-enumerable symbol branding.');
    }
  }

  // 3. Verify Composition Root integration and shutdown disposal
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bassertNotSecretBearingObject\s*\(/.test(compSrc) &&
      /\bcreateProtectedSecretSession\s*\(/.test(compSrc) &&
      /\bsecretProtection\.dispose\s*\(\)/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push(
        'server/runtime/compositionRoot.ts must call assertNotSecretBearingObject(), createProtectedSecretSession(), and dispose secretProtection on shutdown.',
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
      failSafeRedactionOk,
      memoryLimitationsOk,
      disposalAndBrandOk,
      compRootIntegrated,
      f211Ok: f211Result.ok,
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
  const result = validateSecretProtectionRuntime(args);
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
      `[verify-secret-protection-runtime] ok=${result.ok} files=${s.filesChecked}/1 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} redaction=${s.failSafeRedactionOk} memLimits=${s.memoryLimitationsOk} disposal=${s.disposalAndBrandOk} compRoot=${s.compRootIntegrated} f211Ok=${s.f211Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
