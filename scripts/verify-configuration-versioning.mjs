/**
 * DISTROVA F2.09 — Zero-Dependency Configuration Versioning & Compatibility Validator.
 *
 * Cascades F2.08 validateConfigurationPrecedence (F2.08 -> F2.07 -> F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01)
 * and verifies:
 *   - server/config/versioning.ts exists, stays under 1000 lines, has zero direct process.env reads,
 *     global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - All required F2.09 exports and registry version f2.09.v1 are present and integrate
 *     CONFIGURATION_SCHEMA_VERSION, ENVIRONMENT_PROFILE_CONTRACT_VERSION, and
 *     CONFIGURATION_PRECEDENCE_POLICY_VERSION directly by reference.
 *   - All 5 namespaces are registered in CONFIGURATION_VERSION_REGISTRY.
 *   - Explicit non-claims remain strictly false (automatic migrations, silent removal,
 *     implicit upgrade, hot reload, secrets manager).
 *   - No circular imports back into architecture.ts, schema.ts, profiles.ts, or precedence.ts.
 *   - Composition Root registers RUNTIME_TOKENS.configurationVersion and calls
 *     assessVersionedRuntimeConfiguration() before bootstrap proceeds.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-configuration-versioning.mjs
 *   node scripts/verify-configuration-versioning.mjs --json
 *   node scripts/verify-configuration-versioning.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfigurationPrecedence } from './verify-configuration-precedence.mjs';

const REQUIRED_NAMESPACES = ['application', 'runtime', 'infrastructure', 'features', 'environment'];
const REQUIRED_EXPORTS = [
  'CONFIGURATION_VERSION_REGISTRY_VERSION',
  'REGISTERED_CONFIGURATION_MIGRATIONS',
  'CONFIGURATION_DEPRECATION_POLICY',
  'CONFIGURATION_VERSION_REGISTRY',
  'ConfigurationVersionError',
  'parseConfigurationVersion',
  'compareConfigurationVersions',
  'evaluateFieldDeprecations',
  'checkVersionCompatibility',
  'executeExplicitConfigurationMigration',
  'assessVersionedRuntimeConfiguration',
];
const REQUIRED_FALSE_FLAGS = [
  'allowSilentRemoval',
  'allowImplicitUpgrade',
  'supportsAutomaticMigrations',
  'supportsHotReload',
  'supportsSecretsManager',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.09 configuration versioning governance and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateConfigurationVersioning({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.08 -> F2.07 -> F2.06 -> F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01
  const precResult = validateConfigurationPrecedence({ root });
  if (!precResult.ok) {
    for (const e of precResult.errors) {
      errors.push(`F2.08: ${e}`);
    }
  }

  // 2. Verify server/config/versioning.ts exists and stays clean/pure
  const verPath = path.join(root, 'server/config/versioning.ts');
  let filesChecked = 0;
  let namespacesVerified = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let markersIntegrated = false;
  let noDirectEnv = false;
  let redactionOk = false;

  if (!fs.existsSync(verPath)) {
    errors.push('Missing required F2.09 file: server/config/versioning.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(verPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/config/versioning.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/config/versioning.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/config/versioning.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/config/versioning.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/config/versioning.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/config/versioning.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/config/versioning.ts must not read process.env directly.');
    }

    markersIntegrated =
      /export\s+const\s+CONFIGURATION_VERSION_REGISTRY_VERSION\s*=\s*'f2\.09\.v1'/.test(src) &&
      /\bcurrentSchemaVersion\s*:\s*CONFIGURATION_SCHEMA_VERSION\b/.test(src) &&
      /\bprofileContractVersion\s*:\s*ENVIRONMENT_PROFILE_CONTRACT_VERSION\b/.test(src) &&
      /\bprecedencePolicyVersion\s*:\s*CONFIGURATION_PRECEDENCE_POLICY_VERSION\b/.test(src);
    if (!markersIntegrated) {
      errors.push('server/config/versioning.ts must declare f2.09.v1 and integrate F2.05, F2.07, and F2.08 markers directly.');
    }

    for (const ns of REQUIRED_NAMESPACES) {
      if (new RegExp(`\\bnamespace\\s*:\\s*'${ns}'`).test(src)) {
        namespacesVerified += 1;
      } else {
        errors.push(`server/config/versioning.ts missing namespace version entry "${ns}".`);
      }
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/config/versioning.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/config/versioning.ts must keep policy flag "${flag}" strictly false.`);
      }
    }

    redactionOk = src.includes('redactSensitiveValue(');
    if (!redactionOk) {
      errors.push('server/config/versioning.ts must redact sensitive values via redactSensitiveValue().');
    }

    for (const upstream of [
      'server/config/architecture.ts',
      'server/config/schema.ts',
      'server/config/profiles.ts',
      'server/config/precedence.ts',
    ]) {
      const full = path.join(root, upstream);
      if (fs.existsSync(full) && /from\s+['"]\.\/versioning\.ts['"]/.test(fs.readFileSync(full, 'utf8'))) {
        errors.push(`Circular dependency detected: ${upstream} must not import ./versioning.ts.`);
      }
    }
  }

  // 3. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bconfigurationVersion\s*:\s*createToken\b/.test(compSrc) &&
      /\bassessVersionedRuntimeConfiguration\s*\(/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('server/runtime/compositionRoot.ts must register RUNTIME_TOKENS.configurationVersion and call assessVersionedRuntimeConfiguration().');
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
      namespacesVerified,
      exportsVerified,
      falseFlagsVerified,
      markersIntegrated,
      noDirectEnv,
      redactionOk,
      compRootIntegrated,
      f208Ok: precResult.ok,
      f207Ok: precResult.stats.f207Ok,
      f206Ok: precResult.stats.f206Ok,
      f205Ok: precResult.stats.f205Ok,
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
  const result = validateConfigurationVersioning(args);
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
      `[verify-configuration-versioning] ok=${result.ok} files=${s.filesChecked}/1 ns=${s.namespacesVerified}/5 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} markers=${s.markersIntegrated} noDirectEnv=${s.noDirectEnv} redaction=${s.redactionOk} compRoot=${s.compRootIntegrated} f208Ok=${s.f208Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
