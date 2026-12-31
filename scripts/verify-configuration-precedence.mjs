/**
 * DISTROVA F2.08 — Zero-Dependency Configuration Precedence & Resolution Validator.
 *
 * Cascades F2.07 validateEnvironmentProfiles (F2.07 -> F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01)
 * and verifies:
 *   - server/config/precedence.ts exists, stays under 1000 lines, has zero direct process.env reads,
 *     global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - All required F2.08 exports, policy version f2.08.v1, and non-claims are present.
 *   - No-fallback flags (allowSilentFallbackOnMalformed, allowSilentFallbackOnProhibited,
 *     allowSameTierConflict) stay strictly false.
 *   - Prototype-pollution key guard and sensitive-value redaction are enforced.
 *   - No circular imports back into architecture.ts, schema.ts, or profiles.ts.
 *   - Composition Root integrates resolveRuntimeConfigurationWithPrecedence().
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-configuration-precedence.mjs
 *   node scripts/verify-configuration-precedence.mjs --json
 *   node scripts/verify-configuration-precedence.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEnvironmentProfiles } from './verify-environment-profiles.mjs';

const REQUIRED_EXPORTS = [
  'CONFIGURATION_PRECEDENCE_POLICY_VERSION',
  'CONFIGURATION_PRECEDENCE_POLICY',
  'ConfigurationPrecedenceError',
  'createProvidedConfigSource',
  'resolveConfigKeyNamespace',
  'resolveRuntimeConfigurationWithPrecedence',
];

const REQUIRED_FALSE_FLAGS = [
  'allowSilentFallbackOnMalformed',
  'allowSilentFallbackOnProhibited',
  'allowSameTierConflict',
  'supportsMigrations',
  'supportsHotReload',
  'supportsSecretsManager',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.08 configuration precedence governance and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateConfigurationPrecedence({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.07 -> F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01
  const profileResult = validateEnvironmentProfiles({ root });
  if (!profileResult.ok) {
    for (const e of profileResult.errors) {
      errors.push(`F2.07: ${e}`);
    }
  }

  // 2. Verify server/config/precedence.ts exists and stays clean/pure
  const precPath = path.join(root, 'server/config/precedence.ts');
  let filesChecked = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let protoGuardOk = false;
  let redactionOk = false;

  if (!fs.existsSync(precPath)) {
    errors.push('Missing required F2.08 file: server/config/precedence.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(precPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/config/precedence.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/config/precedence.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/config/precedence.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/config/precedence.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/config/precedence.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/config/precedence.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/config/precedence.ts must not read process.env directly.');
    }

    versionOk =
      /export\s+const\s+CONFIGURATION_PRECEDENCE_POLICY_VERSION\s*=\s*'f2\.08\.v1'/.test(src) &&
      /\bbaseSchemaVersion\s*:\s*CONFIGURATION_SCHEMA_VERSION\b/.test(src) &&
      /\bprofileContractVersion\s*:\s*ENVIRONMENT_PROFILE_CONTRACT_VERSION\b/.test(src);
    if (!versionOk) {
      errors.push('server/config/precedence.ts must declare CONFIGURATION_PRECEDENCE_POLICY_VERSION = "f2.08.v1" compatible with f2.05.v1 and f2.07.v1.');
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/config/precedence.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/config/precedence.ts must keep policy flag "${flag}" strictly false.`);
      }
    }

    protoGuardOk =
      src.includes("'__proto__'") &&
      src.includes("'constructor'") &&
      src.includes("'prototype'") &&
      /\bObject\.getOwnPropertyNames\s*\(/.test(src);
    if (!protoGuardOk) {
      errors.push('server/config/precedence.ts missing prototype-pollution key guard.');
    }

    redactionOk =
      src.includes('redactSensitiveValue(') &&
      src.includes("'[REDACTED]'");
    if (!redactionOk) {
      errors.push('server/config/precedence.ts must redact sensitive values in provenance and errors.');
    }

    for (const upstream of [
      'server/config/architecture.ts',
      'server/config/schema.ts',
      'server/config/profiles.ts',
    ]) {
      const full = path.join(root, upstream);
      if (fs.existsSync(full) && /from\s+['"]\.\/precedence\.ts['"]/.test(fs.readFileSync(full, 'utf8'))) {
        errors.push(`Circular dependency detected: ${upstream} must not import ./precedence.ts.`);
      }
    }
  }

  // 3. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated = /\bresolveRuntimeConfigurationWithPrecedence\s*\(/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('server/runtime/compositionRoot.ts must integrate resolveRuntimeConfigurationWithPrecedence().');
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
      protoGuardOk,
      redactionOk,
      compRootIntegrated,
      f207Ok: profileResult.ok,
      f206Ok: profileResult.stats.f206Ok,
      f205Ok: profileResult.stats.f205Ok,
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
  const result = validateConfigurationPrecedence(args);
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
      `[verify-configuration-precedence] ok=${result.ok} files=${s.filesChecked}/1 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} protoGuard=${s.protoGuardOk} redaction=${s.redactionOk} compRoot=${s.compRootIntegrated} f207Ok=${s.f207Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
