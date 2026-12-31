/**
 * DISTROVA F2.06 — Zero-Dependency Configuration Schema & Validation Gate.
 *
 * Cascades F2.05 validateConfigurationArchitecture (F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01)
 * and verifies:
 *   - server/config/schema.ts and server/config/architecture.ts exist, stay under 1000 lines,
 *     and avoid global mutable state, Math.random(), any, as unknown as, and console.* calls.
 *   - All required F2.06 schema exports are present in server/config/schema.ts.
 *   - Explicit future extension non-claims stay strictly false (no premature F2.07–F2.09 claims).
 *   - Prototype-pollution key guard (__proto__, constructor, prototype) and unknown-field
 *     rejection (validateExactKeys) are enforced.
 *   - Sensitive-value redaction (redactSensitiveValue) is present and wired into issue reporting.
 *   - Composition Root invokes assertValidRuntimeConfiguration() at the initialization boundary.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-configuration-schema.mjs
 *   node scripts/verify-configuration-schema.mjs --json
 *   node scripts/verify-configuration-schema.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfigurationArchitecture } from './verify-configuration-architecture.mjs';

const REQUIRED_FILES = [
  'server/config/schema.ts',
  'server/config/architecture.ts',
];

const REQUIRED_EXPORTS = [
  'ConfigurationSchemaError',
  'redactSensitiveValue',
  'validateApplicationConfig',
  'validateRuntimeConfig',
  'validateInfrastructureConfig',
  'validateFeatureConfig',
  'validateEnvironmentConfig',
  'validateRuntimeConfigurationSnapshot',
  'assertValidRuntimeConfiguration',
  'createValidatedRuntimeConfiguration',
  'CONFIGURATION_SCHEMA_EXTENSION',
];

const REQUIRED_NON_CLAIMS = [
  'supportsProfiles',
  'supportsPrecedenceLayers',
  'supportsMigrations',
];

/**
 * Validates F2.06 configuration schema governance and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateConfigurationSchema({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.05 -> F2.04 -> F2.03 -> F2.02 -> F2.01
  const archResult = validateConfigurationArchitecture({ root });
  if (!archResult.ok) {
    for (const e of archResult.errors) {
      errors.push(`F2.05: ${e}`);
    }
  }

  // 2. Verify required files exist and stay clean/pure
  let filesChecked = 0;
  for (const rel of REQUIRED_FILES) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      errors.push(`Missing required F2.06 file: ${rel}`);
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

  // 3. Verify schema exports, extension non-claims, prototype-pollution guard, and unknown-field guard
  const schemaPath = path.join(root, 'server/config/schema.ts');
  let exportsVerified = 0;
  let nonClaimsVerified = 0;
  let protoGuardOk = false;
  let exactKeysOk = false;
  let redactionOk = false;

  if (fs.existsSync(schemaPath)) {
    const schemaSrc = fs.readFileSync(schemaPath, 'utf8');
    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(schemaSrc)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/config/schema.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_NON_CLAIMS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(schemaSrc);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(schemaSrc);
      if (isFalse && !isTrue) {
        nonClaimsVerified += 1;
      } else {
        errors.push(`server/config/schema.ts must keep extension flag "${flag}" strictly false.`);
      }
    }

    protoGuardOk =
      schemaSrc.includes("'__proto__'") &&
      schemaSrc.includes("'constructor'") &&
      schemaSrc.includes("'prototype'") &&
      /\bObject\.getOwnPropertyNames\s*\(/.test(schemaSrc);
    if (!protoGuardOk) {
      errors.push('server/config/schema.ts missing prototype-pollution guard (__proto__, constructor, prototype via Object.getOwnPropertyNames).');
    }

    exactKeysOk = /\bfunction\s+validateExactKeys\s*\(/.test(schemaSrc);
    if (!exactKeysOk) {
      errors.push('server/config/schema.ts missing validateExactKeys() unknown-field rejection guard.');
    }

    redactionOk =
      /\bexport\s+function\s+redactSensitiveValue\s*\(/.test(schemaSrc) &&
      schemaSrc.includes('redactSensitiveValue(i.message)') &&
      schemaSrc.includes('redactSensitiveValue(i.remediation)');
    if (!redactionOk) {
      errors.push('server/config/schema.ts must redact issue message and remediation via redactSensitiveValue().');
    }

    if (/from\s+['"]\.\/schema\.ts['"]/.test(fs.readFileSync(path.join(root, 'server/config/architecture.ts'), 'utf8'))) {
      errors.push('Circular dependency detected: server/config/architecture.ts must not import ./schema.ts.');
    }
  }

  // 4. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated = /\bassertValidRuntimeConfiguration\s*\(/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('server/runtime/compositionRoot.ts must call assertValidRuntimeConfiguration().');
    }
  } else {
    errors.push('Missing server/runtime/compositionRoot.ts.');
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
      filesChecked,
      exportsVerified,
      nonClaimsVerified,
      protoGuardOk,
      exactKeysOk,
      redactionOk,
      compRootIntegrated,
      f205Ok: archResult.ok,
      f204Ok: archResult.stats.f204Ok,
      f203Ok: archResult.stats.f203Ok,
      f202Ok: archResult.stats.f202Ok,
      f201Ok: archResult.stats.f201Ok,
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
  const result = validateConfigurationSchema(args);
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
      `[verify-configuration-schema] ok=${result.ok} files=${s.filesChecked}/2 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} nonClaims=${s.nonClaimsVerified}/3 protoGuard=${s.protoGuardOk} exactKeys=${s.exactKeysOk} redaction=${s.redactionOk} compRoot=${s.compRootIntegrated} f205Ok=${s.f205Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
