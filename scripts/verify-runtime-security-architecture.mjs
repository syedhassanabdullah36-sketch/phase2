/**
 * DISTROVA F2.10 — Zero-Dependency Runtime Security Architecture & Trust Boundaries Validator.
 *
 * Cascades F2.09 validateConfigurationVersioning (F2.09 -> ... -> F2.01) and verifies:
 *   - server/runtime/security.ts exists, stays under 1000 lines, has zero direct process.env reads,
 *     global mutable state, Math.random(), any, as unknown as, or console.* calls.
 *   - All 6 trust boundaries, 4 role security policies, 8 threat-model entries, and RT-EX-01
 *     exception governance record are present.
 *   - Honest non-claims stay strictly false (authN, authZ, tenant isolation, secrets provider,
 *     regulatory compliance).
 *   - Composition Root registers RUNTIME_TOKENS.securityPosture and calls
 *     verifyRuntimeSecurityPosture() before bootstrap proceeds.
 *   - RT-EX-01 (server/events/eventBus.ts domainEventBus) remains preserved intact.
 *
 * Usage:
 *   node scripts/verify-runtime-security-architecture.mjs
 *   node scripts/verify-runtime-security-architecture.mjs --json
 *   node scripts/verify-runtime-security-architecture.mjs --root <path> [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfigurationVersioning } from './verify-configuration-versioning.mjs';

const REQUIRED_BOUNDARIES = [
  'tb.external-entrypoint',
  'tb.internal-components',
  'tb.configuration-sources',
  'tb.infrastructure-deps',
  'tb.background-ipc',
  'tb.diagnostics-observability',
];
const REQUIRED_ROLES = ['api', 'worker', 'scheduler', 'cli'];
const REQUIRED_THREATS = [
  'TM-RT-01',
  'TM-RT-02',
  'TM-RT-03',
  'TM-RT-04',
  'TM-RT-05',
  'TM-RT-06',
  'TM-RT-07',
  'TM-RT-08',
];
const REQUIRED_FALSE_FLAGS = [
  'implementsAuthentication',
  'implementsAuthorization',
  'implementsTenantIsolation',
  'implementsSecretsProvider',
  'claimsRegulatoryCompliance',
];
const REQUIRED_EXPORTS = [
  'RUNTIME_SECURITY_CONTRACT_VERSION',
  'TRUST_LEVEL_RANKS',
  'TRUST_BOUNDARIES',
  'BOUNDARY_INTERACTION_RULES',
  'ROLE_SECURITY_POLICIES',
  'RUNTIME_THREAT_MODEL',
  'RUNTIME_SECURITY_EXCEPTIONS',
  'RUNTIME_SECURITY_METADATA',
  'RuntimeSecurityError',
  'assertBoundaryInteraction',
  'assertRoleCapability',
  'validateUntrustedRuntimeInput',
  'assertExceptionGoverned',
  'toSafeSecurityDiagnostic',
  'verifyRuntimeSecurityPosture',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\r\n]*/g, '');
}

/**
 * Validates F2.10 runtime security architecture governance and predecessor baselines.
 *
 * @param {{ root?: string }} [options]
 */
export function validateRuntimeSecurityArchitecture({ root = process.cwd() } = {}) {
  const errors = [];
  const warnings = [];

  // 1. Cascade F2.09 -> ... -> F2.01
  const verResult = validateConfigurationVersioning({ root });
  if (!verResult.ok) {
    for (const e of verResult.errors) {
      errors.push(`F2.09: ${e}`);
    }
  }

  // 2. Verify server/runtime/security.ts exists and stays clean/pure
  const secPath = path.join(root, 'server/runtime/security.ts');
  let filesChecked = 0;
  let boundariesVerified = 0;
  let rolesVerified = 0;
  let threatsVerified = 0;
  let exportsVerified = 0;
  let falseFlagsVerified = 0;
  let versionOk = false;
  let noDirectEnv = false;
  let redactionOk = false;
  let exceptionRecordOk = false;

  if (!fs.existsSync(secPath)) {
    errors.push('Missing required F2.10 file: server/runtime/security.ts');
  } else {
    filesChecked = 1;
    const src = fs.readFileSync(secPath, 'utf8');
    const codeOnly = stripComments(src);
    const lineCount = src.split(/\r?\n/).length;
    if (lineCount > 1000) {
      errors.push(`server/runtime/security.ts exceeds 1000-line quality threshold (${lineCount} lines).`);
    }
    if (/\b(?:globalThis|global)\s*\[|\bglobalThis\.\w+\s*=/.test(codeOnly)) {
      errors.push('server/runtime/security.ts introduces forbidden global mutable state.');
    }
    if (/\bMath\.random\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/security.ts uses non-deterministic Math.random().');
    }
    if (/\bas\s+any\b|:\s*any\b/.test(codeOnly)) {
      errors.push('server/runtime/security.ts uses forbidden TypeScript "any".');
    }
    if (/\bas\s+unknown\s+as\b/.test(codeOnly)) {
      errors.push('server/runtime/security.ts introduces forbidden double assertion "as unknown as".');
    }
    if (/\bconsole\.(?:log|info|warn|error|debug)\s*\(/.test(codeOnly)) {
      errors.push('server/runtime/security.ts uses direct console.* call (preserves F1.28 console baseline).');
    }

    noDirectEnv = !/\bprocess\.env\b/.test(codeOnly);
    if (!noDirectEnv) {
      errors.push('server/runtime/security.ts must not read process.env directly.');
    }

    versionOk = /export\s+const\s+RUNTIME_SECURITY_CONTRACT_VERSION\s*=\s*'f2\.10\.v1'/.test(src);
    if (!versionOk) {
      errors.push('server/runtime/security.ts missing RUNTIME_SECURITY_CONTRACT_VERSION = "f2.10.v1".');
    }

    for (const id of REQUIRED_BOUNDARIES) {
      if (new RegExp(`\\bid\\s*:\\s*'${id.replace('.', '\\.')}'`).test(src)) {
        boundariesVerified += 1;
      } else {
        errors.push(`server/runtime/security.ts missing trust boundary "${id}".`);
      }
    }

    for (const role of REQUIRED_ROLES) {
      if (new RegExp(`\\brole\\s*:\\s*'${role}'`).test(src)) {
        rolesVerified += 1;
      } else {
        errors.push(`server/runtime/security.ts missing role security policy "${role}".`);
      }
    }

    for (const tm of REQUIRED_THREATS) {
      if (src.includes(`'${tm}'`)) {
        threatsVerified += 1;
      } else {
        errors.push(`server/runtime/security.ts missing threat-model entry "${tm}".`);
      }
    }

    for (const sym of REQUIRED_EXPORTS) {
      const re = new RegExp(`\\bexport\\s+(?:function|const|class)\\s+${sym}\\b`);
      if (re.test(src)) {
        exportsVerified += 1;
      } else {
        errors.push(`server/runtime/security.ts missing required export "${sym}".`);
      }
    }

    for (const flag of REQUIRED_FALSE_FLAGS) {
      const isFalse = new RegExp(`\\b${flag}\\s*:\\s*false\\b`).test(src);
      const isTrue = new RegExp(`\\b${flag}\\s*:\\s*true\\b`).test(src);
      if (isFalse && !isTrue) {
        falseFlagsVerified += 1;
      } else {
        errors.push(`server/runtime/security.ts must keep non-claim flag "${flag}" strictly false.`);
      }
    }

    redactionOk = src.includes('redactSensitiveValue(') && src.includes('containsSensitiveData: false');
    if (!redactionOk) {
      errors.push('server/runtime/security.ts must redact diagnostics via redactSensitiveValue().');
    }

    exceptionRecordOk = src.includes("'RT-EX-01'") && src.includes("'approved_baseline'");
    if (!exceptionRecordOk) {
      errors.push('server/runtime/security.ts must govern existing approved exception RT-EX-01.');
    }
  }

  // 3. Verify Composition Root integration
  const compPath = path.join(root, 'server/runtime/compositionRoot.ts');
  let compRootIntegrated = false;
  if (fs.existsSync(compPath)) {
    const compSrc = fs.readFileSync(compPath, 'utf8');
    compRootIntegrated =
      /\bsecurityPosture\s*:\s*createToken\b/.test(compSrc) &&
      /\bverifyRuntimeSecurityPosture\s*\(/.test(compSrc);
    if (!compRootIntegrated) {
      errors.push('server/runtime/compositionRoot.ts must register RUNTIME_TOKENS.securityPosture and call verifyRuntimeSecurityPosture().');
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
      boundariesVerified,
      rolesVerified,
      threatsVerified,
      exportsVerified,
      falseFlagsVerified,
      versionOk,
      noDirectEnv,
      redactionOk,
      exceptionRecordOk,
      compRootIntegrated,
      f209Ok: verResult.ok,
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
  const result = validateRuntimeSecurityArchitecture(args);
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
      `[verify-runtime-security-architecture] ok=${result.ok} files=${s.filesChecked}/1 boundaries=${s.boundariesVerified}/6 roles=${s.rolesVerified}/4 threats=${s.threatsVerified}/8 exports=${s.exportsVerified}/${REQUIRED_EXPORTS.length} flags=${s.falseFlagsVerified}/${REQUIRED_FALSE_FLAGS.length} ver=${s.versionOk} noDirectEnv=${s.noDirectEnv} redaction=${s.redactionOk} rtEx01Gov=${s.exceptionRecordOk} compRoot=${s.compRootIntegrated} f209Ok=${s.f209Ok} rtEx01Preserved=${s.rtEx01Preserved} errors=${result.errors.length}\n`,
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
