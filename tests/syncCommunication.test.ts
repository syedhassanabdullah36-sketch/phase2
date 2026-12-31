import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const VERIFY_SYNC = path.join(ROOT, 'scripts/verify-sync-communication.mjs');
const VERIFY_ARCHITECTURE = path.join(ROOT, 'scripts/verify-architecture.mjs');

function runScript(scriptPath: string, args: string[]) {
  try {
    const stdout = execFileSync(process.execPath, [scriptPath, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return { status: 0, stdout };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

function withTempFixture(
  setup: (dir: string) => void,
  fn: (dir: string) => void,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f110-'));
  try {
    setup(dir);
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function writeText(filePath: string, text: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, 'utf8');
}

function createCleanFixture(dir: string) {
  writeText(
    path.join(dir, 'server/middleware/requestContext.ts'),
    'export const attachRequestContext = () => undefined;\nexport const requireTenantContext = () => undefined;\nexport const requireIdempotencyKey = () => undefined;\n',
  );
  writeText(
    path.join(dir, 'server/middleware/errorHandler.ts'),
    'export const globalErrorHandler = () => undefined;\n',
  );
  writeText(
    path.join(dir, 'src/services/taxonomyClient.ts'),
    'export const c = new AbortController();\n',
  );
  writeText(
    path.join(dir, 'server/app.ts'),
    "export const ok = true;\n",
  );

  writeJson(path.join(dir, 'docs/architecture-boundary-policy.json'), {
    policyVersion: 'test.v1',
    expectedSharedBarrelExports: [],
    approvedExceptions: [],
    baselineViolations: [],
  });

  writeJson(path.join(dir, 'docs/module-ownership-registry.json'), {
    registryVersion: 'test.v1',
    canonicalDomainIds: ['core-distribution'],
    modules: [
      { id: 'mod.entry', name: 'Entry', paths: ['server/app.ts'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: ['mod.middleware'], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.middleware', name: 'Middleware', paths: ['server/middleware'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
      { id: 'mod.services', name: 'Services', paths: ['src/services'], implementationStatus: 'PURE', ownerRole: 'Test', ownerHandle: 'PENDING_OWNER_ASSIGNMENT', responsibility: 'Test', authoritativeData: [], publicInterfaces: [], permittedDependencies: [], sharedContractOwnership: [], exclusions: [] },
    ],
  });

  writeJson(path.join(dir, 'docs/module-interaction-contracts.json'), {
    contractVersion: 'test.f1.06.v1',
    interactionRules: {
      providerResponsibility: 'Expose typed interfaces.',
      consumerResponsibility: 'Handle errors.',
      crossModuleDataAccess: 'None.',
      dependencyDirection: 'Entry -> Middleware.',
      failureAndTimeoutBoundaries: 'Fail closed.',
      circularDependencyPrevention: 'Zero cycles.',
    },
    interactions: [
      {
        id: 'IX-T1',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.entry',
        providerModuleId: 'mod.middleware',
        interfaceOrChannel: 'middleware',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'Sanitized error.',
        timeoutBoundary: 'Host default.',
        evidenceFile: 'server/middleware/errorHandler.ts',
        evidenceNote: 'Entry uses middleware.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
      {
        id: 'IX-EV',
        classification: 'EVENT_BASED_INTERACTION',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.entry',
        providerModuleId: 'mod.middleware',
        interfaceOrChannel: 'event bus',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'In-memory.',
        timeoutBoundary: 'Sequential.',
        evidenceFile: 'server/app.ts',
        evidenceNote: 'Async event.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
  });

  writeJson(path.join(dir, 'docs/sync-communication-standards.json'), {
    standardsVersion: 'test.f1.10.v1',
    patterns: [
      { id: 'INTERNAL_MODULE_CALL' },
      { id: 'APPLICATION_SERVICE_INTERFACE' },
      { id: 'EXTERNAL_REST_REQUEST_RESPONSE' },
    ],
    lifecycleRules: {
      requestAndTenantContext: 'Propagate.',
      authAndAuthorization: 'Fail closed.',
      inputValidation: 'Validate at boundary.',
      responseContracts: 'ApiResponse.',
      errorClassificationAndPropagation: 'ApiErrorCode.',
      timeoutAndCancellation: 'AbortController.',
    },
    reliabilityControls: {
      retryPolicy: {
        implementationStatus: 'POLICY_ONLY_NOT_IMPLEMENTED',
        eligibleCases: ['Transient GET failure.'],
        prohibitedCases: ['HTTP 400/401/403/404.'],
      },
      idempotency: {
        implementationStatus: 'IMPLEMENTED_IN_MEMORY',
        evidenceFile: 'server/middleware/requestContext.ts',
        evidenceToken: 'requireIdempotencyKey',
      },
      duplicateRequestProtection: {
        implementationStatus: 'POLICY_ONLY_NOT_IMPLEMENTED',
      },
      circuitBreaker: {
        implementationStatus: 'NOT_IMPLEMENTED',
      },
      timeoutAndCancellation: {
        implementationStatus: 'IMPLEMENTED_PARTIAL',
        evidenceFile: 'src/services/taxonomyClient.ts',
        evidenceToken: 'AbortController',
      },
    },
    couplingAndChainRules: {
      prohibitCircularSyncChains: true,
    },
    transactionOwnershipRules: {
      distributedAtomicityAllowed: false,
      singleModuleWriteAuthority: true,
    },
    verifiedSyncInteractions: [
      {
        interactionId: 'IX-T1',
        pattern: 'INTERNAL_MODULE_CALL',
        timeoutStatus: 'HOST_DEFAULT',
        retryStatus: 'NOT_APPLICABLE_IN_PROCESS',
        idempotencyStatus: 'IMPLEMENTED_HEADER_GUARD',
        circuitBreakerStatus: 'NOT_IMPLEMENTED',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      },
    ],
    unresolvedGaps: [],
  });
}

function mutateSync(dir: string, mutator: (doc: Record<string, unknown>) => void) {
  const filePath = path.join(dir, 'docs/sync-communication-standards.json');
  const doc = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
  mutator(doc);
  writeJson(filePath, doc);
}

describe('F1.10 Synchronous Communication Standards', () => {
  it('validates the real DISTROVA repository sync standards across 3 patterns and all 26 synchronous F1.06 interactions', () => {
    const res = runScript(VERIFY_SYNC, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.standardsVersion, 'f1.10.v1');
    assert.equal(json.stats.patternCount, 3);
    assert.equal(json.stats.syncInteractionCount, 26);
    assert.equal(json.stats.gapCount, 6);
    assert.deepEqual(json.errors, []);
  });

  it('runs integrated inside verify-architecture.mjs without altering F1.03 warnings', () => {
    const res = runScript(VERIFY_ARCHITECTURE, ['--json']);
    assert.equal(res.status, 0, res.stdout + (res.stderr ?? ''));
    const json = JSON.parse(res.stdout);
    assert.equal(json.ok, true);
    assert.equal(json.stats.syncValidated, true);
    assert.equal(json.stats.syncInteractionCount, 26);
    assert.deepEqual(json.warnings, []);
    assert.ok(Array.isArray(json.syncWarnings) && json.syncWarnings.length >= 1);
  });

  it('preserves all 10 verify:* scripts and OBS-P3713-02 (23 files in scripts.test)', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts['verify:workspace'], 'node scripts/verify-workspace.mjs');
    assert.equal(pkg.scripts['verify:governance'], 'node scripts/verify-governance.mjs');
    assert.equal(pkg.scripts['verify:architecture'], 'node scripts/verify-architecture.mjs');
    assert.equal(pkg.scripts['verify:ownership'], 'node scripts/verify-ownership.mjs');
    assert.equal(pkg.scripts['verify:standards'], 'node scripts/verify-standards.mjs');
    assert.equal(pkg.scripts['verify:interactions'], 'node scripts/verify-interactions.mjs');
    assert.equal(pkg.scripts['verify:internal-apis'], 'node scripts/verify-internal-apis.mjs');
    assert.equal(pkg.scripts['verify:contracts'], 'node scripts/verify-api-contracts.mjs');
    assert.equal(pkg.scripts['verify:versioning'], 'node scripts/verify-api-versioning.mjs');
    assert.equal(pkg.scripts['verify:sync'], 'node scripts/verify-sync-communication.mjs');

    const testFiles = pkg.scripts.test.match(/tests\/[\w.-]+\.test\.ts/g) ?? [];
    assert.equal(testFiles.length, 23);
  });

  it('passes a clean synthetic fixture and fails through integrated verify-architecture.mjs on injected error', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const clean = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(clean.status, 0, clean.stdout);
      const cleanJson = JSON.parse(clean.stdout);
      assert.equal(cleanJson.stats.syncValidated, true);
      assert.equal(cleanJson.stats.syncInteractionCount, 1);

      mutateSync(dir, (doc) => {
        (doc.reliabilityControls as Record<string, Record<string, unknown>>).circuitBreaker = {
          implementationStatus: 'IMPLEMENTED',
        };
      });
      const broken = runScript(VERIFY_ARCHITECTURE, ['--root', dir, '--json', '--skip-barrel']);
      assert.equal(broken.status, 1);
      const brokenJson = JSON.parse(broken.stdout);
      assert.ok(brokenJson.newViolations.some((v: { ruleId: string }) => v.ruleId === 'SYNC_COMM'));
    });
  });

  it('rejects fabricated retry/circuit-breaker claims without evidenceFile', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateSync(dir, (doc) => {
        const rel = doc.reliabilityControls as Record<string, Record<string, unknown>>;
        rel.retryPolicy.implementationStatus = 'IMPLEMENTED';
        rel.circuitBreaker.implementationStatus = 'IMPLEMENTED_IN_MEMORY';
        rel.circuitBreaker.evidenceFile = 'server/nonexistent.ts';
      });
      const res = runScript(VERIFY_SYNC, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('retryPolicy') && e.includes('without evidenceFile')));
      assert.ok(json.errors.some((e: string) => e.includes('circuitBreaker') && e.includes('evidenceFile missing on disk')));
    });
  });

  it('rejects distributed atomicity, missing sync pattern, and non-synchronous event interaction misclassified as sync', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateSync(dir, (doc) => {
        (doc.patterns as Array<Record<string, unknown>>).pop();
        (doc.transactionOwnershipRules as Record<string, unknown>).distributedAtomicityAllowed = true;
        (doc.couplingAndChainRules as Record<string, unknown>).prohibitCircularSyncChains = false;
        (doc.verifiedSyncInteractions as Array<Record<string, unknown>>).push({
          interactionId: 'IX-EV',
          pattern: 'INTERNAL_MODULE_CALL',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        });
      });
      const res = runScript(VERIFY_SYNC, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('missing synchronous pattern')));
      assert.ok(json.errors.some((e: string) => e.includes('distributedAtomicityAllowed=false')));
      assert.ok(json.errors.some((e: string) => e.includes('prohibitCircularSyncChains must be true')));
      assert.ok(json.errors.some((e: string) => e.includes('non-synchronous F1.06 classification')));
    });
  });

  it('rejects missing synchronous F1.06 interaction coverage and fabricated AI owner handle', () => {
    withTempFixture(createCleanFixture, (dir) => {
      mutateSync(dir, (doc) => {
        doc.verifiedSyncInteractions = [];
      });
      const res1 = runScript(VERIFY_SYNC, ['--root', dir, '--json']);
      assert.equal(res1.status, 1);
      const json1 = JSON.parse(res1.stdout);
      assert.ok(json1.errors.some((e: string) => e.includes('IX-T1') && e.includes('missing from verifiedSyncInteractions')));

      mutateSync(dir, (doc) => {
        doc.verifiedSyncInteractions = [
          { interactionId: 'IX-T1', pattern: 'INTERNAL_MODULE_CALL', ownerHandle: '@gemini' },
        ];
      });
      const res2 = runScript(VERIFY_SYNC, ['--root', dir, '--json']);
      assert.equal(res2.status, 1);
      const json2 = JSON.parse(res2.stdout);
      assert.ok(json2.errors.some((e: string) => e.includes('forbidden placeholder/AI ownerHandle')));
    });
  });

  it('detects synchronous circular dependency chains and weakened middleware evidence', () => {
    withTempFixture(createCleanFixture, (dir) => {
      const cPath = path.join(dir, 'docs/module-interaction-contracts.json');
      const cdoc = JSON.parse(fs.readFileSync(cPath, 'utf8'));
      cdoc.interactions.push({
        id: 'IX-BACK',
        classification: 'ALLOWED_DIRECT_DEPENDENCY',
        implementationStatus: 'IMPLEMENTED',
        consumerModuleId: 'mod.middleware',
        providerModuleId: 'mod.entry',
        interfaceOrChannel: 'cycle',
        crossModuleDataAccess: 'NONE',
        failureBoundary: 'None',
        timeoutBoundary: 'None',
        evidenceFile: 'server/app.ts',
        evidenceNote: 'Cycle test.',
        ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
      });
      writeJson(cPath, cdoc);
      mutateSync(dir, (doc) => {
        (doc.verifiedSyncInteractions as Array<Record<string, unknown>>).push({
          interactionId: 'IX-BACK',
          pattern: 'INTERNAL_MODULE_CALL',
          ownerHandle: 'PENDING_OWNER_ASSIGNMENT',
        });
      });
      writeText(path.join(dir, 'server/middleware/errorHandler.ts'), 'export const other = 1;\n');

      const res = runScript(VERIFY_SYNC, ['--root', dir, '--json']);
      assert.equal(res.status, 1);
      const json = JSON.parse(res.stdout);
      assert.ok(json.errors.some((e: string) => e.includes('synchronous cycle')));
      assert.ok(json.errors.some((e: string) => e.includes('globalErrorHandler')));
    });
  });
});
