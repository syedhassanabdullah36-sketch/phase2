import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecretLeak,
  assertValidLifecycleTransition,
  bootstrapApiProcess,
  createControlledClock,
  createInMemorySecretsProvider,
  createMemoryConfigSource,
  createProtectedSecretSession,
  createSecretLifecycleCoordinator,
  createSecretsRegistry,
  createSecretsResolver,
  DEFAULT_STALE_VALUE_POLICY,
  evaluateSecretExpiry,
  getProviderLifecycleCapabilities,
  SECRET_LIFECYCLE_CONTRACT_VERSION,
  SECRET_LIFECYCLE_METADATA,
  SecretLifecycleError,
  type LifecycleAwareSecretsProvider,
  type SecretReference,
  type SecretVersionLifecycleMetadata,
} from '../server/runtime/index.ts';
import { validateSecretLifecycle } from '../scripts/verify-secret-lifecycle.mjs';

const TEST_ROOT = process.cwd();

function makeCapableProvider(opts: {
  providerId: string;
  entries: Record<string, Record<string, string>>;
  meta?: Record<string, SecretVersionLifecycleMetadata>;
  candidates?: readonly string[];
  delayMs?: number;
  failMeta?: boolean;
}): LifecycleAwareSecretsProvider {
  const base = createInMemorySecretsProvider({
    providerId: opts.providerId,
    ownerId: 'mod.server.config',
    allowedRoles: ['api', 'worker'],
    supportedVersions: ['v1', 'v2', 'v3'],
    entries: opts.entries,
    delayMs: opts.delayMs,
  });
  return Object.freeze({
    ...base,
    capabilities: Object.freeze({
      supportsVersionDiscovery: true,
      supportsRotation: true,
      supportsExpiryMetadata: true,
      supportsRevocationMetadata: true,
    }),
    getLifecycleMetadata: async (req: { readonly referenceId: string; readonly secretKey: string; readonly version: string; readonly signal: AbortSignal }) => {
      if (opts.failMeta) throw new Error('provider outage');
      return opts.meta?.[`${req.secretKey}:${req.version}`] ?? {
        providerId: opts.providerId,
        secretKey: req.secretKey,
        version: req.version,
        state: 'active' as const,
      };
    },
    discoverCandidateVersions: async () => opts.candidates ?? ['v1', 'v2'],
  });
}

function makeRef(providerId: string, refId = 'sec.db.rot_key'): SecretReference {
  return {
    referenceId: refId,
    providerId,
    secretKey: 'ROT_KEY',
    version: 'v1',
    ownerId: 'mod.server.db',
    allowedRoles: ['api', 'worker'],
    allowedComponents: ['rt.host.composition-root'],
    required: true,
  };
}

describe('F2.13 — Secret Rotation, Expiry & Failure Governance', () => {
  it('1. passes live validator, enforces honest non-claims, and rejects negative fixture', () => {
    const live = validateSecretLifecycle({ root: TEST_ROOT });
    assert.equal(live.ok, true, live.errors.join('; '));
    assert.equal(live.stats.statesVerified, 7);
    assert.equal(live.stats.stalePolicySafe, true);
    assert.equal(live.stats.terminalRevokedOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f212Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    assert.equal(SECRET_LIFECYCLE_CONTRACT_VERSION, 'f2.13.v1');
    assert.equal(SECRET_LIFECYCLE_METADATA.implementsAutomaticBackgroundRotation, false);
    assert.equal(SECRET_LIFECYCLE_METADATA.implementsSecretPersistence, false);
    assert.equal(SECRET_LIFECYCLE_METADATA.implementsCustomCryptography, false);
    assert.equal(SECRET_LIFECYCLE_METADATA.implementsAuthentication, false);
    assert.equal(SECRET_LIFECYCLE_METADATA.implementsTenantAuthorization, false);
    assert.equal(SECRET_LIFECYCLE_METADATA.claimsUniversalProviderRotation, false);
    assert.equal(DEFAULT_STALE_VALUE_POLICY.allowExistingConsumerDuringOutage, false);
    assert.equal(DEFAULT_STALE_VALUE_POLICY.allowNewUseDuringOutage, false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f213-neg-'));
    try {
      const bad = validateSecretLifecycle({ root: tmp });
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('server/runtime/secretLifecycle.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. validates state machine transitions and deterministic expiry/revocation evaluation', () => {
    assert.doesNotThrow(() => assertValidLifecycleTransition('active', 'pending_rotation'));
    assert.doesNotThrow(() => assertValidLifecycleTransition('pending_rotation', 'rotated'));
    assert.doesNotThrow(() => assertValidLifecycleTransition('active', 'revoked'));
    assert.throws(
      () => assertValidLifecycleTransition('revoked', 'active'),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_INVALID_TRANSITION',
    );
    assert.throws(
      () => assertValidLifecycleTransition('expired', 'active'),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_INVALID_TRANSITION',
    );
    assert.throws(
      () => assertValidLifecycleTransition('rotated', 'active'),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_INVALID_TRANSITION',
    );

    const clock = createControlledClock(1_000_000);
    const meta: SecretVersionLifecycleMetadata = {
      providerId: 'p1',
      secretKey: 'K1',
      version: 'v1',
      state: 'active',
      notBeforeMs: 900_000,
      expiresAtMs: 1_010_000,
    };
    assert.equal(evaluateSecretExpiry(meta, clock, { warningWindowMs: 5_000 }).status, 'valid');
    clock.advanceMs(6_000);
    assert.equal(evaluateSecretExpiry(meta, clock, { warningWindowMs: 5_000 }).status, 'expiring_soon');
    clock.advanceMs(4_000);
    const expired = evaluateSecretExpiry(meta, clock);
    assert.equal(expired.status, 'expired');
    assert.equal(expired.allowsNewUse, false);

    assert.equal(
      evaluateSecretExpiry({ ...meta, notBeforeMs: 2_000_000, expiresAtMs: 3_000_000 }, clock).status,
      'not_yet_valid',
    );
    assert.equal(
      evaluateSecretExpiry({ ...meta, state: 'revoked' }, clock).status,
      'revoked',
    );
    assert.equal(evaluateSecretExpiry(null, clock).status, 'metadata_unavailable');
  });

  it('3. enforces provider capabilities, idempotent rotation, concurrency lock, version conflicts, and redaction', async () => {
    const v1 = ['lc', 'val', 'v1'].join('-');
    const v2 = ['lc', 'val', 'v2'].join('-');
    const plainProvider = createInMemorySecretsProvider({
      providerId: 'plain.prov',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: { ROT_KEY: { v1 } },
    });
    assert.equal(getProviderLifecycleCapabilities(plainProvider).supportsRotation, false);

    const plainReg = createSecretsRegistry().registerProvider(plainProvider).registerReference(makeRef('plain.prov')).lock();
    const plainCoord = createSecretLifecycleCoordinator({
      role: 'api',
      runtimeId: 'rt-plain',
      registry: plainReg,
      resolver: createSecretsResolver(plainReg),
    });
    plainCoord.registerInitialVersion({
      referenceId: 'sec.db.rot_key',
      providerId: 'plain.prov',
      version: 'v1',
      ownerId: 'mod.server.db',
      sensitivityClass: 'restricted_credential',
    });
    await assert.rejects(
      () =>
        plainCoord.rotateSecret({
          referenceId: 'sec.db.rot_key',
          targetVersion: 'v2',
          idempotencyKey: 'idem-unsupported',
          consumerComponentId: 'rt.host.composition-root',
          declaredReferenceIds: ['sec.db.rot_key'],
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_ROTATION_UNSUPPORTED',
    );

    const capProvider = makeCapableProvider({
      providerId: 'cap.prov',
      entries: { ROT_KEY: { v1, v2 } },
      candidates: ['v1', 'v2'],
    });
    const reg = createSecretsRegistry().registerProvider(capProvider).registerReference(makeRef('cap.prov')).lock();
    const resolver = createSecretsResolver(reg);
    const bundle = await resolver.resolveRequiredForRole({ role: 'api', componentId: 'rt.host.composition-root' });
    const session = createProtectedSecretSession({ role: 'api', runtimeInstanceId: 'rt-cap', bundle });
    const clock = createControlledClock(100_000);
    const coord = createSecretLifecycleCoordinator({
      role: 'api',
      runtimeId: 'rt-cap',
      registry: reg,
      resolver,
      providers: [capProvider],
      protectionSession: session,
      clock,
    });
    coord.registerInitialVersion({
      referenceId: 'sec.db.rot_key',
      providerId: 'cap.prov',
      version: 'v1',
      ownerId: 'mod.server.db',
      sensitivityClass: 'restricted_credential',
    });

    let adoptCount = 0;
    let wipedSlice: Uint8Array | undefined;
    const first = await coord.rotateSecret({
      referenceId: 'sec.db.rot_key',
      idempotencyKey: 'idem-1',
      consumerComponentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.rot_key'],
      onConsumerAdopt: (ctx) => {
        adoptCount += 1;
        ctx.withSecretBytes((bytes) => {
          wipedSlice = bytes;
          assert.equal(Buffer.from(bytes).toString('utf8'), v2);
        });
      },
    });
    assert.equal(first.previousVersion, 'v1');
    assert.equal(first.activeVersion, 'v2');
    assert.equal(first.retiredVersion, 'v1');
    assert.equal(first.idempotentReplay, false);
    assert.equal(adoptCount, 1);
    assert.ok(wipedSlice && wipedSlice.every((b) => b === 0));

    // Idempotent replay does not re-invoke consumer adopt callback.
    const replay = await coord.rotateSecret({
      referenceId: 'sec.db.rot_key',
      idempotencyKey: 'idem-1',
      consumerComponentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.rot_key'],
      onConsumerAdopt: () => {
        adoptCount += 1;
      },
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(adoptCount, 1);

    // Version conflict check.
    await assert.rejects(
      () =>
        coord.rotateSecret({
          referenceId: 'sec.db.rot_key',
          expectedCurrentVersion: 'v1',
          targetVersion: 'v3',
          idempotencyKey: 'idem-conflict',
          consumerComponentId: 'rt.host.composition-root',
          declaredReferenceIds: ['sec.db.rot_key'],
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_VERSION_CONFLICT',
    );

    // Redaction check across history and snapshot.
    assertNoSecretLeak(coord.getTransitionHistory(), [v1, v2], 'transition-history');
    assertNoSecretLeak(coord.getSnapshot(), [v1, v2], 'lifecycle-snapshot');
    assertNoSecretLeak(JSON.stringify(coord), [v1, v2], 'lifecycle-json');
    session.dispose();
  });

  it('4. blocks concurrent rotations, enforces rollback safety, cancellation, and timeout', async () => {
    const v1 = ['conc', 'val', 'v1'].join('-');
    const v2 = ['conc', 'val', 'v2'].join('-');
    const slowProv = makeCapableProvider({
      providerId: 'slow.prov',
      entries: { ROT_KEY: { v1, v2 } },
      delayMs: 80,
    });
    const reg = createSecretsRegistry().registerProvider(slowProv).registerReference(makeRef('slow.prov')).lock();
    const coord = createSecretLifecycleCoordinator({
      role: 'api',
      runtimeId: 'rt-conc',
      registry: reg,
      resolver: createSecretsResolver(reg),
      providers: [slowProv],
    });
    coord.registerInitialVersion({
      referenceId: 'sec.db.rot_key',
      providerId: 'slow.prov',
      version: 'v1',
      ownerId: 'mod.server.db',
      sensitivityClass: 'restricted_credential',
    });

    const p1 = coord.rotateSecret({
      referenceId: 'sec.db.rot_key',
      targetVersion: 'v2',
      idempotencyKey: 'idem-c1',
      consumerComponentId: 'rt.host.composition-root',
      declaredReferenceIds: ['sec.db.rot_key'],
      onConsumerAdopt: () => {
        throw new Error('adopt failed');
      },
    });
    await assert.rejects(
      () =>
        coord.rotateSecret({
          referenceId: 'sec.db.rot_key',
          targetVersion: 'v2',
          idempotencyKey: 'idem-c2',
          consumerComponentId: 'rt.host.composition-root',
          declaredReferenceIds: ['sec.db.rot_key'],
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_ROTATION_IN_PROGRESS',
    );
    await assert.rejects(
      () => p1,
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_CONSUMER_ADOPTION_FAILED',
    );
    // Active v1 was rolled back cleanly because it was not revoked.
    assert.equal(coord.getSnapshot()[0].activeVersion, 'v1');
    assert.equal(coord.getSnapshot()[0].state, 'active');

    // Timeout and cancellation.
    await assert.rejects(
      () =>
        coord.rotateSecret({
          referenceId: 'sec.db.rot_key',
          targetVersion: 'v2',
          idempotencyKey: 'idem-timeout',
          consumerComponentId: 'rt.host.composition-root',
          declaredReferenceIds: ['sec.db.rot_key'],
          timeoutMs: 15,
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_ROTATION_TIMEOUT',
    );
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        coord.rotateSecret({
          referenceId: 'sec.db.rot_key',
          targetVersion: 'v2',
          idempotencyKey: 'idem-cancel',
          consumerComponentId: 'rt.host.composition-root',
          declaredReferenceIds: ['sec.db.rot_key'],
          signal: ac.signal,
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_ROTATION_CANCELLED',
    );

    // Revoking v1 prevents future use AND prevents rollback/reuse.
    coord.revokeVersion('sec.db.rot_key', 'v1', 'compromised');
    assert.throws(
      () => coord.assertUsableForNewAccess('sec.db.rot_key', 'rt.host.composition-root', ['sec.db.rot_key']),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_REVOKED',
    );
    assert.equal(coord.evaluateOutagePolicy('sec.db.rot_key', { isExistingConsumer: true }).allowed, false);
  });

  it('5. enforces explicit outage stale-value policy and integrates with Composition Root isolation', async () => {
    const v1 = ['outage', 'val', 'v1'].join('-');
    const clock = createControlledClock(1_000_000);
    const outageProv = makeCapableProvider({
      providerId: 'outage.prov',
      entries: { ROT_KEY: { v1 } },
      failMeta: true,
    });
    const reg = createSecretsRegistry().registerProvider(outageProv).registerReference(makeRef('outage.prov')).lock();
    const coord = createSecretLifecycleCoordinator({
      role: 'api',
      runtimeId: 'rt-outage',
      registry: reg,
      resolver: createSecretsResolver(reg),
      providers: [outageProv],
      clock,
      staleValuePolicy: {
        allowExistingConsumerDuringOutage: true,
        allowNewUseDuringOutage: false,
        maxStaleWindowMs: 30_000,
        allowStaleIfExpired: false,
        allowStaleIfRevoked: false,
        allowStaleIfInvalid: false,
      },
    });
    coord.registerInitialVersion({
      referenceId: 'sec.db.rot_key',
      providerId: 'outage.prov',
      version: 'v1',
      ownerId: 'mod.server.db',
      sensitivityClass: 'restricted_credential',
    });

    const evalRes = await coord.evaluateReference('sec.db.rot_key');
    assert.equal(evalRes.state, 'unavailable');
    assert.equal(evalRes.allowsNewUse, false);
    assert.equal(coord.evaluateOutagePolicy('sec.db.rot_key', { isExistingConsumer: false }).allowed, false);
    assert.equal(coord.evaluateOutagePolicy('sec.db.rot_key', { isExistingConsumer: true }).allowed, true);
    clock.advanceMs(35_000);
    assert.equal(coord.evaluateOutagePolicy('sec.db.rot_key', { isExistingConsumer: true }).allowed, false);

    // Composition Root rejects expired required secret before booting API runtime.
    const expiredClock = createControlledClock(500_000);
    const expProv = makeCapableProvider({
      providerId: 'exp.prov',
      entries: { ROT_KEY: { v1 } },
      meta: {
        'ROT_KEY:v1': { providerId: 'exp.prov', secretKey: 'ROT_KEY', version: 'v1', state: 'active', expiresAtMs: 400_000 },
      },
    });
    await assert.rejects(
      () =>
        bootstrapApiProcess({
          correlationId: 'f213-expired-boot',
          configSource: createMemoryConfigSource('f213-exp', { NODE_ENV: 'test', PORT: '3301' }),
          secretsProviders: [expProv],
          secretReferences: [makeRef('exp.prov')],
          secretClock: expiredClock,
          logger: () => undefined,
        }),
      (err: unknown) => err instanceof SecretLifecycleError && err.code === 'SECRET_EXPIRED',
    );

    // Parallel runtime instances maintain completely isolated lifecycle coordinators.
    const okProvA = makeCapableProvider({ providerId: 'iso.prov.a', entries: { ROT_KEY: { v1 } } });
    const okProvB = makeCapableProvider({ providerId: 'iso.prov.b', entries: { ROT_KEY: { v1 } } });
    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        correlationId: 'f213-iso-a',
        configSource: createMemoryConfigSource('f213-a', { NODE_ENV: 'test', PORT: '3302' }),
        secretsProviders: [okProvA],
        secretReferences: [makeRef('iso.prov.a')],
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        correlationId: 'f213-iso-b',
        configSource: createMemoryConfigSource('f213-b', { NODE_ENV: 'test', PORT: '3303' }),
        secretsProviders: [okProvB],
        secretReferences: [makeRef('iso.prov.b')],
        logger: () => undefined,
      }),
    ]);

    bootA.secretLifecycle.revokeVersion('sec.db.rot_key', 'v1', 'isolated_revoke');
    assert.equal(bootA.secretLifecycle.getSnapshot()[0].state, 'revoked');
    assert.equal(bootB.secretLifecycle.getSnapshot()[0].state, 'active');

    await bootA.result.shutdown();
    await bootB.result.shutdown();
  });
});
