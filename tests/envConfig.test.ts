import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const ENV_VALIDATOR = path.join(ROOT, 'scripts/verify-env-config.mjs');
const ARCH_VALIDATOR = path.join(ROOT, 'scripts/verify-architecture.mjs');

interface ValidatorJson {
  ok: boolean;
  policyVersion: string;
  stats: Record<string, number | boolean>;
  errors: string[];
  warnings: string[];
  envConfigWarnings?: string[];
  newViolations?: Array<{ ruleId: string; message: string }>;
}

function runJson(scriptPath: string, args: string[] = []): {
  status: number | null;
  stdout: string;
  stderr: string;
  json: ValidatorJson;
} {
  const proc = spawnSync(process.execPath, [scriptPath, ...args, '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return {
    status: proc.status,
    stdout: proc.stdout,
    stderr: proc.stderr,
    json: JSON.parse(proc.stdout) as ValidatorJson,
  };
}

function makeCleanEnvFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f116-'));
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/shared'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'server/config'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'docs/architecture-boundary-policy.json'),
    JSON.stringify({
      policyVersion: 'fixture.v1',
      expectedSharedBarrelExports: [],
      approvedExceptions: [],
      baselineViolations: [],
    }),
  );
  fs.writeFileSync(path.join(dir, 'src/shared/index.ts'), 'export const OK = true;\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n.env*\n!.env.example\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'GEMINI_API_KEY=\nPOSTGRES_PASSWORD=\n');
  fs.writeFileSync(
    path.join(dir, 'vite.config.ts'),
    'export default { server: { hmr: process.env.DISABLE_HMR !== "true" } };\n',
  );
  fs.writeFileSync(
    path.join(dir, 'server/config/env.ts'),
    [
      'export function loadServerEnv() {',
      '  const mode = process.env.AI_AUTHORITY_MODE ?? "advisory_only";',
      '  if (mode !== "advisory_only") throw new Error("bad mode");',
      '  const pw = process.env.POSTGRES_PASSWORD ?? "";',
      '  return { passwordConfigured: pw.length > 0 };',
      '}',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'server.ts'),
    'import { loadServerEnv } from "./server/config/env.ts";\nloadServerEnv();\n',
  );
  fs.writeFileSync(
    path.join(dir, 'docs/environment-config-policy.json'),
    JSON.stringify(
      {
        policyVersion: 'f1.16.fixture',
        environments: [
          { id: 'DEVELOPMENT' },
          { id: 'TEST' },
          { id: 'STAGING' },
          { id: 'PRODUCTION' },
        ],
        loadingOrderAndPrecedence: {
          sourcesHighestToLowest: [
            { priority: 1, source: 'process.env' },
            { priority: 2, source: '.env' },
          ],
        },
        secretHandlingRules: {
          frontendSecretExposureAllowed: false,
          allowPopulatedEnvExampleValues: false,
          prohibitedViteDefineKeys: ['GEMINI_API_KEY', 'SESSION_SIGNING_SECRET', 'POSTGRES_PASSWORD'],
        },
        unknownAndDeprecatedPolicy: {
          deprecatedVariables: [],
        },
        variableRegistry: [
          {
            name: 'GEMINI_API_KEY',
            classification: 'SECRET',
            inEnvExample: true,
            loadedByServerEnv: false,
            frontendAllowed: false,
            deprecated: false,
          },
          {
            name: 'POSTGRES_PASSWORD',
            classification: 'SECRET',
            inEnvExample: true,
            loadedByServerEnv: true,
            frontendAllowed: false,
            deprecated: false,
          },
        ],
        unresolvedGaps: [],
      },
      null,
      2,
    ),
  );
  return dir;
}

test('F1.16: real repository passes verify-env-config.mjs with exact expected stats', () => {
  const res = runJson(ENV_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.policyVersion, 'f1.16.v1');
  assert.equal(res.json.stats.environmentCount, 4);
  assert.equal(res.json.stats.variableCount, 14);
  assert.equal(res.json.stats.envExampleKeyCount, 11);
  assert.equal(res.json.stats.secretVariableCount, 3);
  assert.equal(res.json.stats.loadedByServerEnvCount, 11);
  assert.equal(res.json.stats.deprecatedVariableCount, 0);
  assert.equal(res.json.stats.gapCount, 6);
  assert.equal(res.json.stats.errorCount, 0);
  assert.deepEqual(res.json.errors, []);
});

test('F1.16: verify-architecture.mjs integrates ENV_CONFIG without altering F1.03 warnings', () => {
  const res = runJson(ARCH_VALIDATOR);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.stats.envConfigValidated, true);
  assert.equal(res.json.stats.envVariableCount, 14);
  assert.deepEqual(res.json.warnings, []);
  assert.equal(Array.isArray(res.json.envConfigWarnings), true);
  assert.equal(res.json.envConfigWarnings?.length, 2);
});

test('F1.16: package.json preserves all 16 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const verifyKeys = Object.keys(pkg.scripts).filter((k) => k.startsWith('verify:'));
  assert.ok(verifyKeys.length >= 16, `Expected at least 16 verify:* scripts, found ${verifyKeys.length}`);
  assert.equal(pkg.scripts['verify:env'], 'node scripts/verify-env-config.mjs');
  const testFiles = (pkg.scripts.test as string).split(/\s+/).filter((t: string) => t.endsWith('.test.ts'));
  assert.equal(testFiles.length, 23);
});

test('F1.16: synthetic clean fixture passes integrated validator and fails on populated .env.example or stray .env.production', () => {
  const dir = makeCleanEnvFixture();
  try {
    const clean = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(clean.status, 0, clean.stdout);
    assert.equal(clean.json.ok, true);
    assert.equal(clean.json.stats.envConfigValidated, true);

    const syntheticValue = ['SYNTHETIC', 'VALUE', '999999'].join('_');
    fs.writeFileSync(path.join(dir, '.env.example'), `GEMINI_API_KEY=${syntheticValue}\nPOSTGRES_PASSWORD=\n`);
    fs.writeFileSync(path.join(dir, '.env.production'), 'PORT=8080\n');

    const bad = runJson(ARCH_VALIDATOR, ['--root', dir]);
    assert.equal(bad.status, 1);
    assert.equal(bad.json.ok, false);
    const envViolations = (bad.json.newViolations ?? []).filter((v) => v.ruleId === 'ENV_CONFIG');
    assert.ok(envViolations.some((v: { message: string }) => v.message.includes('Populated value prohibited')));
    assert.ok(envViolations.some((v: { message: string }) => v.message.includes('.env.production')));
    assert.equal(bad.stdout.includes(syntheticValue), false, 'Validator must never echo populated env values');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.16: rejects unregistered key, duplicate key in .env.example, and missing .env* rule in .gitignore', () => {
  const dir = makeCleanEnvFixture();
  try {
    fs.writeFileSync(
      path.join(dir, '.env.example'),
      'GEMINI_API_KEY=\nGEMINI_API_KEY=\nPOSTGRES_PASSWORD=\nMYSTERY_VAR=\n',
    );
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');

    const res = runJson(ENV_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e: string) => e.includes('Duplicate key in .env.example')));
    assert.ok(res.json.errors.some((e: string) => e.includes('Unregistered key in .env.example')));
    assert.ok(res.json.errors.some((e: string) => e.includes('ignore .env*')));
    assert.ok(res.json.errors.some((e: string) => e.includes('!.env.example')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.16: rejects frontend process.env, secret import.meta.env, and vite.config.ts define leakage', () => {
  const dir = makeCleanEnvFixture();
  try {
    fs.writeFileSync(
      path.join(dir, 'src/shared/leak.ts'),
      'export const a = process.env.GEMINI_API_KEY;\nexport const b = import.meta.env.VITE_POSTGRES_PASSWORD;\n',
    );
    fs.writeFileSync(
      path.join(dir, 'vite.config.ts'),
      'export default { define: { "process.env.GEMINI_API_KEY": JSON.stringify("x") } };\n',
    );

    const res = runJson(ENV_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e: string) => e.includes('via process.env in client code')));
    assert.ok(res.json.errors.some((e: string) => e.includes('VITE_POSTGRES_PASSWORD')));
    assert.ok(res.json.errors.some((e: string) => e.includes('vite.config.ts')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1.16: rejects synthetic secret literals without echoing them and rejects weakened policy schema', () => {
  const dir = makeCleanEnvFixture();
  try {
    const fakeHeader = ['-----BEGIN ', 'RSA PRIVATE ', 'KEY-----'].join('');
    const fakeApiKey = ['AI', 'za', '0'.repeat(35)].join('');
    fs.writeFileSync(
      path.join(dir, 'server/config/bad.ts'),
      `export const k = "${fakeHeader}";\nexport const g = "${fakeApiKey}";\n`,
    );
    const policyPath = path.join(dir, 'docs/environment-config-policy.json');
    const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    policy.environments = policy.environments.filter((e: { id: string }) => e.id !== 'STAGING');
    policy.secretHandlingRules.frontendSecretExposureAllowed = true;
    fs.writeFileSync(policyPath, JSON.stringify(policy));

    const res = runJson(ENV_VALIDATOR, ['--root', dir]);
    assert.equal(res.status, 1);
    assert.ok(res.json.errors.some((e: string) => e.includes('PRIVATE_KEY_HEADER')));
    assert.ok(res.json.errors.some((e: string) => e.includes('GOOGLE_API_KEY_LITERAL')));
    assert.ok(res.json.errors.some((e: string) => e.includes('STAGING')));
    assert.ok(res.json.errors.some((e: string) => e.includes('frontendSecretExposureAllowed')));
    assert.equal(res.stdout.includes(fakeApiKey), false, 'Validator must never echo synthetic API key');
    assert.equal(res.stdout.includes(fakeHeader), false, 'Validator must never echo synthetic key header');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
