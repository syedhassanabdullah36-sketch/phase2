/**
 * F1.02 — Automated positive and negative tests proving DISTROVA repository
 * governance, CODEOWNERS integrity, template controls, CI safety, secret
 * hygiene, honest NO_GIT_REPO status, and F1.01 boundary preservation.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const VERIFY_SCRIPT = path.resolve('scripts/verify-governance.mjs');

function runVerifier(args: string[]): { status: number | null; json: Record<string, unknown> } {
  const res = spawnSync(process.execPath, [VERIFY_SCRIPT, ...args, '--json'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  const parsed = JSON.parse(res.stdout) as Record<string, unknown>;
  return { status: res.status, json: parsed };
}

function createValidFixture(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f102-'));
  const files: Record<string, string> = {
    'docs/REPOSITORY-GOVERNANCE.md': [
      '# Governance',
      'NO_GIT_REPO status — branch protection is NOT active until connected.',
      '## Authorized Changes',
      '## Protected Branches',
      '## Pull Request Review',
      '## Change Traceability',
      '## Sensitive and Security-Critical Paths',
      '## Locally Enforceable vs Hosting-Dependent Controls',
      'EGRS and PEQ preserved.',
    ].join('\n'),
    'docs/REPOSITORY-CONVENTIONS.md': '# Conventions\n',
    'CONTRIBUTING.md': '# Contributing\nBranch protection is not active.\n',
    'SECURITY.md': '# Security\nBranch protection is not active.\n',
    '.github/CODEOWNERS': '# Comment-only template — zero active owners.\n',
    '.github/PULL_REQUEST_TEMPLATE.md': [
      '- Task / Work Package ID:',
      '- Protected Paths Check',
      '- npm run verify:workspace',
      '- npm run verify:governance',
      '- Independent human review requested (author will NOT self-approve)',
      '- EGRS/PEQ respected',
    ].join('\n'),
    '.github/ISSUE_TEMPLATE/governance_change.md': [
      '---',
      'name: Gov Change',
      'about: Request a governance change.',
      'title: "[GOV] "',
      '---',
      'Details',
    ].join('\n'),
    '.github/ISSUE_TEMPLATE/security_report.md': [
      '---',
      'name: Security Issue',
      'about: Sanitized security report.',
      'title: "[SECURITY] "',
      '---',
      'Details',
    ].join('\n'),
    '.github/ISSUE_TEMPLATE/config.yml': 'blank_issues_enabled: true\n',
    '.github/workflows/governance-check.yml': [
      'name: Check',
      'on: pull_request',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: node scripts/verify-workspace.mjs',
      '      - run: node scripts/verify-governance.mjs',
      '      - run: npm run lint',
    ].join('\n'),
    '.gitignore': 'node_modules/\n.env*\n!.env.example\n',
    '.env.example': 'API_KEY=\nSESSION_SIGNING_SECRET=\n',
  };

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return tmp;
}

describe('F1.02 — Repository Governance & Access Control', () => {
  it('passes full governance verification on the actual DISTROVA repository', () => {
    const { status, json } = runVerifier([]);
    assert.equal(status, 0);
    assert.equal(json.ok, true);
    assert.deepEqual(json.errors, []);
    const info = json.info as {
      hasGit: boolean;
      activeCodeownerCount: number;
      hostingEnforcementActive: boolean;
    };
    assert.equal(info.hasGit, false);
    assert.equal(info.activeCodeownerCount, 0);
    assert.equal(info.hostingEnforcementActive, false);
    const warnings = json.warnings as string[];
    assert.ok(warnings.some((w) => w.includes('NO_GIT_REPO')));
    assert.ok(warnings.some((w) => w.includes('CODEOWNERS_NO_ACTIVE_OWNERS')));
  });

  it('registers verify:governance while preserving verify:workspace and scripts.test (OBS-P3713-02)', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    const allTests = fs.readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
    const coveredByLegacyScript = allTests.filter((f) => pkg.scripts.test.includes(f));
    assert.equal(coveredByLegacyScript.length, 23);
  });

  it('accepts a valid temp fixture with both comment-only and syntactically valid CODEOWNERS rules', () => {
    const tmp = createValidFixture();
    try {
      const base = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(base.status, 0);
      assert.equal(base.json.ok, true);

      fs.writeFileSync(
        path.join(tmp, '.github/CODEOWNERS'),
        '/docs/ @real-maintainer\n/scripts/ @distrova/maintainers\n',
      );
      const withOwners = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(withOwners.status, 0);
      assert.equal((withOwners.json.info as { activeCodeownerCount: number }).activeCodeownerCount, 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects placeholder, malformed, duplicate, and AI/bot CODEOWNERS entries', () => {
    const tmp = createValidFixture();
    try {
      fs.writeFileSync(
        path.join(tmp, '.github/CODEOWNERS'),
        [
          '/docs/ @todo',
          '/docs/ @copilot',
          '/scripts/',
          '/src/ not_an_owner',
          '/server/ @your-org/team',
        ].join('\n'),
      );
      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('@todo')));
      assert.ok(errors.some((e) => e.includes('duplicate CODEOWNERS pattern "/docs/"')));
      assert.ok(errors.some((e) => e.includes('@copilot')));
      assert.ok(errors.some((e) => e.includes('must specify a path pattern and at least one owner')));
      assert.ok(errors.some((e) => e.includes('invalid owner syntax "not_an_owner"')));
      assert.ok(errors.some((e) => e.includes('@your-org/team')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects overbroad CI permissions, pull_request_target, hardcoded tokens, and missing checks', () => {
    const tmp = createValidFixture();
    try {
      fs.writeFileSync(
        path.join(tmp, '.github/workflows/governance-check.yml'),
        [
          'name: Bad',
          'on: pull_request_target',
          'permissions:',
          '  contents: write',
          'jobs:',
          '  check:',
          '    runs-on: ubuntu-latest',
          '    env:',
          '      TOKEN: ghp_1234567890abcdefghijklmnop',
          '    steps:',
          '      - run: curl https://example.invalid/install.sh | sh',
        ].join('\n'),
      );
      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('pull_request_target')));
      assert.ok(errors.some((e) => e.includes('contents: read')));
      assert.ok(errors.some((e) => e.includes('write permissions')));
      assert.ok(errors.some((e) => e.includes('verify-workspace.mjs')));
      assert.ok(errors.some((e) => e.includes('verify-governance.mjs')));
      assert.ok(errors.some((e) => e.includes('npm run lint')));
      assert.ok(errors.some((e) => e.includes('curl | sh')));
      assert.ok(errors.some((e) => e.includes('GitHub PAT')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects secret hygiene violations, false branch-protection claims, and weakened templates', () => {
    const tmp = createValidFixture();
    try {
      fs.writeFileSync(path.join(tmp, '.gitignore'), 'node_modules/\n');
      fs.writeFileSync(path.join(tmp, '.env.example'), 'SECRET_KEY=leaked\n');
      fs.writeFileSync(path.join(tmp, '.env.local'), 'LIVE=1\n');
      fs.writeFileSync(path.join(tmp, 'private.key'), 'not-a-real-key\n');
      fs.writeFileSync(
        path.join(tmp, 'SECURITY.md'),
        '# Security\nBranch protection is active on main.\n',
      );
      fs.writeFileSync(path.join(tmp, '.github/PULL_REQUEST_TEMPLATE.md'), '# Empty PR template\n');
      fs.writeFileSync(
        path.join(tmp, '.github/ISSUE_TEMPLATE/config.yml'),
        'contact_links:\n  - url: https://example.com\n',
      );

      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('.gitignore does not ignore .env')));
      assert.ok(errors.some((e) => e.includes('SECRET_KEY')));
      assert.ok(errors.some((e) => e.includes('.env.local')));
      assert.ok(errors.some((e) => e.includes('private.key')));
      assert.ok(errors.some((e) => e.includes('False active branch-protection claim')));
      assert.ok(errors.some((e) => e.includes('PR template missing')));
      assert.ok(errors.some((e) => e.includes('config.yml contains placeholder URL')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects missing governance docs and missing .github templates', () => {
    const tmp = createValidFixture();
    try {
      fs.rmSync(path.join(tmp, 'CONTRIBUTING.md'));
      fs.rmSync(path.join(tmp, '.github/ISSUE_TEMPLATE/security_report.md'));
      const res = runVerifier(['--root', tmp, '--skip-boundaries']);
      assert.equal(res.status, 1);
      const errors = res.json.errors as string[];
      assert.ok(errors.some((e) => e.includes('CONTRIBUTING.md')));
      assert.ok(errors.some((e) => e.includes('security_report.md')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
