/**
 * DISTROVA F2.07 — Zero-Dependency Environment Isolation & Configuration Profiles Validator.
 *
 * Cascades F2.06 validateConfigurationSchema (F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01)
 * and verifies:
 *   - server/config/profiles.ts exists, stays under 1000 lines, has zero process.env reads,
 *     global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - All 4 canonical environment profiles (development, test, staging, production) exist
 *     and required F2.07 exports are present.
 *   - Explicit non-claims remain strictly false (F2.08 precedence, F2.09 migrations,
 *     hot reload, secrets manager).
 *   - No circular imports back into architecture.ts or schema.ts.
 *   - Composition Root registers RUNTIME_TOKENS.environmentProfile and validates via
 *     resolveAndValidateEnvironmentProfile() before coordinator.bootstrap().
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-environment-profiles.mjs
 *   node scripts/verify-environment-profiles.mjs --json
 *   node scripts/verify-environment-profiles.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfigurationSchema } from './verify-configuration-schema.mjs';

const REQUIRED_PROFILES = ['development', 'test', 'staging', 'production'];
const REQUIRED_EXPORTS = [
  'ENVIRONMENT_PROFILE_CONTRACT_VERSION',
  'SUPPORTED_ENVIRONMENT_PROFILES',
  'ENVIRONMENT_PROFILES',
  'ENVIRONMENT_PROFILE_EXTENSION',
  'EnvironmentProfileError',
  'isSupportedEnvironmentProfile',
  'getEnvironmentProfile',
  'resolveEnvironmentIdentity',
  'resolveAndValidateEnvironmentProfile',
  'createEnvironmentProfileGuard',
];
const REQUIRED_NON_CLAIMS = [
  'supportsPrecedenceLayers',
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
 * Validates F2.07 environment profile governance and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateEnvironmentProfiles({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01
  const schemaResult = validateConfigurationSchema({ root });
  if (!schemaResult.ok) {
    for (const e of schemaResult.errors) {
      errors.push(`F2.06: ${e}`);
    }
  }

  // 2. Verify server/config/profiles.ts exists and stays clean/pure
  const profilesPath = path.join(root, 'server/config/profiles.ts');
  let filesChecked = 0;
  let profilesVerified = 0;
  let exportsVerified = 0;
  let nonClaimsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let guardPresent = false;

  if (!fs.existsSync(profilesPath)) {
    errors.push('Missing required F2.07 file: server/config/profiles.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(profilesPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/config/profiles.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/config/profiles.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/config/profiles.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/config/profiles.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/config/profiles.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/config/profiles.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/config/profiles.ts must not read process.env directly.');
    }

    versionOk =
      /export\s+const\s+ENVIRONMENT_PROFILE_CONTRACT_VERSION\s*=\s*'f2\.07\.v1'/.test(src) &&
      /\bbaseSchemaVersion\s*:\s*CONFIGURATION_SCHEMA_VERSION\b/.test(src);
    if (!versionOk) {
      errors.push('server/config/profiles.ts must declare ENVIRONMENT_PROFILE_CONTRACT_VERSION = "f2.07.v1" compatible with CONFIGURATION_SCHEMA_VERSION.');
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/config/profiles.ts missing required export "${sym}".`);
      }
    }

    for (const id of REQUIRED_PROFILES) {
      const re = new RegExp(`\\bid\\s*:\\s*'${id}'`);
      if (re.test(src)) {
        profilesVerified += 1;
      } else {
        errors.push(`server/config/profiles.ts missing profile definition "${id}".`);
      }
    }

    for (const flag of REQUIRED_NON_CLAIMS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        nonClaimsVerified += 1;
      } else {
        errors.push(`server/config/profiles.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    guardPresent =
      /\bENV_PROFILE_SWITCH_BLOCKED\b/.test(src) &&
      /\bassertUnchanged\b/.test(src);
    if (!guardPresent) {
      errors.push('server/config/profiles.ts missing runtime profile-switch guard.');
    }

    for (const upstream of ['server/config/architecture.ts', 'server/config/schema.ts']) {
      const full = path.join(root, upstream);
      if (fs.existsSync(full) && /from\s+['"]\.\/profiles\.ts['"]/.test(fs.readFileSync(full, 'utf8'))) {
        errors.push(`Circular dependency detected: ${upstream} must not import ./profiles.ts.`);
      }
    }
  }

  // 3. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\benvironmentProfile\s*:\s*createToken\b/.test(compSrc) &&
      /\bresolveAndValidateEnvironmentProfile\s*\(/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('server/runtime/compositionRoot.ts must register RUNTIME_TOKENS.environmentProfile and call resolveAndValidateEnvironmentProfile().');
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
      profilesVerified,
      exportsVerified,
      nonClaimsVerified,
      versionOk,
      noDirectEnv,
      guardPresent,
      compRootIntegrated,
      f206Ok: schemaResult.ok,
      f205Ok: schemaResult.stats.f205Ok,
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
  const result = validateEnvironmentProfiles(args);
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
      `[verify-environment-profiles] ok=${result.ok} files=${s.filesChecked}/1 profiles=${s.profilesVerified}/4 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} nonClaims=${s.nonClaimsVerified}/4 ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} guard=${s.guardPresent} compRoot=${s.compRootIntegrated} f206Ok=${s.f206Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
