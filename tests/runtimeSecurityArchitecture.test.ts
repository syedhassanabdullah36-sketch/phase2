import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateRuntimeSecurityArchitecture } from '../scripts/verify-runtime-security-architecture.mjs';
import {
  assertBoundaryInteraction,
  assertExceptionGoverned,
  assertRoleCapability,
  bootstrapApiProcess,
  BOUNDARY_INTERACTION_RULES,
  buildProcessContainer,
  createProcessEnvSource,
  createRuntimeConfiguration,
  ROLE_SECURITY_POLICIES,
  RUNTIME_SECURITY_CONTRACT_VERSION,
  RUNTIME_SECURITY_EXCEPTIONS,
  RUNTIME_SECURITY_METADATA,
  RUNTIME_THREAT_MODEL,
  RUNTIME_TOKENS,
  RuntimeSecurityError,
  toSafeSecurityDiagnostic,
  TRUST_BOUNDARIES,
  validateUntrustedRuntimeInput,
  verifyRuntimeSecurityPosture,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.10 runtime security architecture & trust boundaries', () => {
  it('passes live validator and catches non-claim tampering or missing threat-model entries', () => {
    const live = validateRuntimeSecurityArchitecture({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 1);
    assert.equal(live.stats.boundariesVerified, 6);
    assert.equal(live.stats.rolesVerified, 4);
    assert.equal(live.stats.threatsVerified, 8);
    assert.equal(live.stats.exportsVerified, 15);
    assert.equal(live.stats.falseFlagsVerified, 5);
    assert.equal(live.stats.versionOk, true);
    assert.equal(live.stats.noDirectEnv, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.exceptionRecordOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f209Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f210-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/config/env.ts',
        'server/config/architecture.ts',
        'server/config/schema.ts',
        'server/config/profiles.ts',
        'server/config/precedence.ts',
        'server/config/versioning.ts',
        'server/runtime/types.ts',
        'server/runtime/bootstrap.ts',
        'server/runtime/container.ts',
        'server/runtime/dependencyGraph.ts',
        'server/runtime/security.ts',
        'server/runtime/compositionRoot.ts',
        'server/runtime/index.ts',
      ];
      for (const rel of filesToCopy) {
        const dest = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), dest);
      }

      const secPath = path.join(tmpRoot, 'server/runtime/security.ts');
      const mutated = fs
        .readFileSync(secPath, 'utf8')
        .replace('claimsRegulatoryCompliance: false', 'claimsRegulatoryCompliance: true')
        .replace("'TM-RT-08'", "'TM-REMOVED'");
      fs.writeFileSync(secPath, mutated, 'utf8');

      const failed = validateRuntimeSecurityArchitecture({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(failed.errors.some((e: string) => e.includes('claimsRegulatoryCompliance')), true);
      assert.equal(failed.errors.some((e: string) => e.includes('TM-RT-08')), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('defines immutable trust boundaries, interaction rules, threat model, exception governance, and honest non-claims', () => {
    assert.equal(RUNTIME_SECURITY_CONTRACT_VERSION, 'f2.10.v1');
    assert.equal(RUNTIME_SECURITY_METADATA.implementsAuthentication, false);
    assert.equal(RUNTIME_SECURITY_METADATA.implementsAuthorization, false);
    assert.equal(RUNTIME_SECURITY_METADATA.implementsTenantIsolation, false);
    assert.equal(RUNTIME_SECURITY_METADATA.implementsSecretsProvider, false);
    assert.equal(RUNTIME_SECURITY_METADATA.claimsRegulatoryCompliance, false);
    assert.equal(Object.keys(TRUST_BOUNDARIES).length, 6);
    assert.equal(RUNTIME_THREAT_MODEL.length, 8);
    assert.equal(BOUNDARY_INTERACTION_RULES.length, 9);
    assert.equal(Object.isFrozen(TRUST_BOUNDARIES), true);
    assert.equal(Object.isFrozen(RUNTIME_THREAT_MODEL), true);
    assert.equal(Object.isFrozen(RUNTIME_SECURITY_EXCEPTIONS), true);

    // Permitted interaction succeeds only when required controls are supplied
    const rule = assertBoundaryInteraction('tb.external-entrypoint', 'tb.internal-components', [
      'input_normalization',
      'prototype_pollution_guard',
      'schema_validation',
    ]);
    assert.equal(rule.permitted, true);

    assert.throws(
      () => assertBoundaryInteraction('tb.external-entrypoint', 'tb.internal-components', ['input_normalization']),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_BOUNDARY_VIOLATION',
    );

    // Prohibited boundary crossings fail closed
    assert.throws(
      () => assertBoundaryInteraction('tb.external-entrypoint', 'tb.infrastructure-deps'),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_BOUNDARY_VIOLATION',
    );
    assert.throws(
      () => assertBoundaryInteraction('tb.external-entrypoint', 'tb.configuration-sources'),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_BOUNDARY_VIOLATION',
    );
    assert.throws(
      () => assertBoundaryInteraction('tb.diagnostics-observability', 'tb.internal-components'),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_BOUNDARY_VIOLATION',
    );

    // Exception governance
    const ex = assertExceptionGoverned('RT-EX-01');
    assert.equal(ex.status, 'approved_baseline');
    assert.throws(
      () => assertExceptionGoverned('RT-EX-UNAPPROVED'),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_EXCEPTION_UNGOVERNED',
    );
  });

  it('enforces least-privilege role capabilities and rejects privilege escalation', () => {
    assert.doesNotThrow(() => assertRoleCapability('api', 'http_serving'));
    assert.doesNotThrow(() => assertRoleCapability('worker', 'config_read'));
    assert.equal(ROLE_SECURITY_POLICIES.api.maxNetworkListeners, 1);
    assert.equal(ROLE_SECURITY_POLICIES.worker.maxNetworkListeners, 0);
    assert.equal(ROLE_SECURITY_POLICIES.scheduler.maxNetworkListeners, 0);
    assert.equal(ROLE_SECURITY_POLICIES.cli.maxNetworkListeners, 0);

    for (const role of ['worker', 'scheduler', 'cli'] as const) {
      assert.throws(
        () => assertRoleCapability(role, 'http_serving'),
        (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_PRIVILEGE_ESCALATION',
      );
      assert.throws(
        () => assertRoleCapability(role, 'raw_secret_access_in_business'),
        (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_PRIVILEGE_ESCALATION',
      );
    }
    assert.throws(
      () => assertRoleCapability('api', 'profile_switch'),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_PRIVILEGE_ESCALATION',
    );
  });

  it('normalizes valid untrusted inputs and rejects prototype pollution, unknown keys, control chars, and bad types', () => {
    const clean = validateUntrustedRuntimeInput(
      { name: '  Distrova  ', count: 5, active: true, note: null },
      { allowedKeys: ['name', 'count', 'active', 'note'] },
    );
    assert.deepEqual(clean, { name: 'Distrova', count: 5, active: true, note: null });
    assert.equal(Object.isFrozen(clean), true);

    const polluted: Record<string, unknown> = { ok: true };
    Object.defineProperty(polluted, '__proto__', { value: { admin: true }, enumerable: true });
    assert.throws(
      () => validateUntrustedRuntimeInput(polluted),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_UNTRUSTED_INPUT_REJECTED',
    );
    assert.throws(
      () => validateUntrustedRuntimeInput({ extra: 'x' }, { allowedKeys: ['name'] }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_UNTRUSTED_INPUT_REJECTED',
    );
    assert.throws(
      () => validateUntrustedRuntimeInput({ bad: 'abc\u0000def' }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_UNTRUSTED_INPUT_REJECTED',
    );
    assert.throws(
      () => validateUntrustedRuntimeInput({ fn: () => 1 }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_UNTRUSTED_INPUT_REJECTED',
    );
    assert.throws(
      () => validateUntrustedRuntimeInput({ long: 'x'.repeat(20) }, { maxStringLength: 10 }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_UNTRUSTED_INPUT_REJECTED',
    );
  });

  it('redacts sensitive data in security diagnostics and rejects mutable/cross-role runtime posture', async () => {
    const fakePw = ['password', 'sec-f210-secret'].join('=');
    const diag = toSafeSecurityDiagnostic(
      new RuntimeSecurityError('SEC_BOUNDARY_VIOLATION', 'AUTHORIZATION', `Denied ${fakePw}`, {
        boundary: 'tb.infrastructure-deps',
        role: 'worker',
      }),
    );
    assert.equal(diag.containsSensitiveData, false);
    assert.equal(diag.errorClassification, 'AUTHORIZATION');
    assert.equal(diag.errorCode, 'SEC_BOUNDARY_VIOLATION');
    assert.equal(JSON.stringify(diag).includes('sec-f210-secret'), false);

    // Unknown errors fail safely without exposing raw error messages
    const fallbackDiag = toSafeSecurityDiagnostic(new Error(`leak ${fakePw}`));
    assert.equal(fallbackDiag.errorClassification, 'INTERNAL');
    assert.equal(JSON.stringify(fallbackDiag).includes('sec-f210-secret'), false);

    // Mutable snapshot clone rejected by anti-mutation guard
    const src = createProcessEnvSource({ NODE_ENV: 'test', PORT: '4801' }, 'sec-api');
    const cfg = createRuntimeConfiguration({ role: 'api', source: src });
    const mutableClone = JSON.parse(JSON.stringify(cfg.getSnapshot()));
    assert.throws(
      () => verifyRuntimeSecurityPosture({ snapshot: mutableClone, expectedRole: 'api', rawEnv: src.read() }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_STATE_MUTATION_BLOCKED',
    );

    // Role mismatch rejected
    assert.throws(
      () => verifyRuntimeSecurityPosture({ snapshot: cfg.getSnapshot(), expectedRole: 'worker', rawEnv: src.read() }),
      (err: unknown) => err instanceof RuntimeSecurityError && err.code === 'SEC_ROLE_ISOLATION_VIOLATION',
    );

    // Per-instance Composition Root & parallel isolation
    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        configSource: createProcessEnvSource({ NODE_ENV: 'test', PORT: '4802' }, 'sec-a'),
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        configSource: createProcessEnvSource({ NODE_ENV: 'development', PORT: '4803' }, 'sec-b'),
        logger: () => undefined,
      }),
    ]);

    try {
      const container = buildProcessContainer({ role: 'worker', configSource: src });
      const workerPosture = container.resolve(RUNTIME_TOKENS.securityPosture);
      assert.equal(workerPosture.role, 'worker');
      assert.equal(workerPosture.allowedCapabilities.includes('http_serving'), false);
      assert.equal(bootA.securityPosture.environmentProfileId, 'test');
      assert.equal(bootB.securityPosture.environmentProfileId, 'development');
      assert.notEqual(bootA.securityPosture.postureId, bootB.securityPosture.postureId);
      assert.equal(Object.isFrozen(bootA.securityPosture), true);
      assert.deepEqual(bootA.result.initOrder, [
        'rt.svc.config',
        'rt.svc.failure-taxonomy',
        'rt.svc.health',
        'rt.svc.observability',
        'rt.host.composition-root',
      ]);
    } finally {
      await Promise.all([bootA.result.shutdown(), bootB.result.shutdown()]);
    }
  });
});
