/**
 * F1.01 — Automated checks proving DISTROVA repository & workspace foundation
 * configuration is coherent, conflict-free, and preserves existing boundaries.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const VERIFY_SCRIPT = path.resolve('scripts/verify-workspace.mjs');

function runVerifier(args: string[]): { status: number | null; json: Record<string, unknown> } {
  const res = spawnSync(process.execPath, [VERIFY_SCRIPT, ...args, '--json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
  return { status: res.status, json: parsed };
}

function createValidFixture(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f101-'));
  for (const dir of [
    'src/shared',
    'src/components',
    'src/services',
    'server/db',
    'server/modules',
    'tests',
    'scripts',
    'docs',
  ]) {
    fs.mkdirSync(path.join(tmp, dir), { recursive: true });
  }
  fs.writeFileSync(
    path.join(tmp, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      private: true,
      type: 'module',
      scripts: {
        dev: 'tsx server.ts',
        build: 'vite build',
        start: 'node dist/server.js',
        lint: 'tsc --noEmit',
        test: 'tsx --test tests/sample.test.ts',
        'test:all': 'node scripts/run-all-tests.mjs',
        'verify:workspace': 'node scripts/verify-workspace.mjs',
      },
    }),
  );
  fs.writeFileSync(
    path.join(tmp, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        allowImportingTsExtensions: true,
        paths: { '@/*': ['./*'] },
      },
      include: ['src', 'server', 'server.ts', 'tests', 'vite.config.ts'],
    }),
  );
  fs.writeFileSync(
    path.join(tmp, 'vite.config.ts'),
    "export default { resolve: { alias: { '@': path.resolve(__dirname, '.') } } };\n",
  );
  fs.writeFileSync(path.join(tmp, 'metadata.json'), '{}');
  fs.writeFileSync(path.join(tmp, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(tmp, '.env.example'), 'FOO=\nBAR=\n');
  fs.writeFileSync(path.join(tmp, '.editorconfig'), 'root = true\n');
  fs.writeFileSync(path.join(tmp, 'server.ts'), 'export {};\n');
  fs.writeFileSync(path.join(tmp, 'scripts/run-all-tests.mjs'), '');
  fs.writeFileSync(path.join(tmp, 'scripts/verify-workspace.mjs'), '');
  fs.writeFileSync(path.join(tmp, 'tests/sample.test.ts'), '');
  return tmp;
}

describe('F1.01 — Repository & Workspace Foundation', () => {
  it('passes full verification on the actual DISTROVA repository', () => {
    const { status, json } = runVerifier([]);
    assert.equal(status, 0);
    assert.equal(json.ok, true);
    assert.deepEqual(json.errors, []);
    const info = json.info as { discoveredTestCount: number; nestedPackageCount: number };
    assert.ok(info.discoveredTestCount > 0);
    assert.equal(info.nestedPackageCount, 0);
  });

  it('documents repository conventions and preserves package.json scripts.test (OBS-P3713-02)', () => {
    assert.equal(fs.existsSync('docs/REPOSITORY-CONVENTIONS.md'), true);
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    const allTests = fs.readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
    const coveredByLegacyScript = allTests.filter((f) => pkg.scripts.test.includes(f));
    assert.equal(coveredByLegacyScript.length, 23);
  });

  it('detects nested package.json, conflicting workspace manifests, and extra tsconfig', () => {
    const tmp = createValidFixture();
    try {
      assert.equal(runVerifier(['--root', tmp, '--skip-boundaries']).status, 0);

      fs.writeFileSync(path.join(tmp, 'src/package.json'), '{}');
      fs.writeFileSync(path.join(tmp, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
      fs.writeFileSync(path.join(tmp, 'tsconfig.extra.json'), '{}');

      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('nested package.json: src/package.json')));
      assert.ok(errors.some((e) => e.includes('pnpm-workspace.yaml')));
      assert.ok(errors.some((e) => e.includes('tsconfig.extra.json')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detects missing directories, misaligned alias, populated .env.example secret, and stray tests', () => {
    const tmp = createValidFixture();
    try {
      fs.rmSync(path.join(tmp, 'docs'), { recursive: true, force: true });
      fs.writeFileSync(
        path.join(tmp, 'vite.config.ts'),
        "export default { resolve: { alias: { '@': path.resolve(__dirname, 'src') } } };\n",
      );
      fs.writeFileSync(path.join(tmp, '.env.example'), 'API_KEY=real_secret_value\n');
      fs.writeFileSync(path.join(tmp, 'src/stray.test.ts'), '');

      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('docs')));
      assert.ok(errors.some((e) => e.includes('vite.config.ts resolve.alias')));
      assert.ok(errors.some((e) => e.includes('API_KEY has non-empty value')));
      assert.ok(errors.some((e) => e.includes('src/stray.test.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
