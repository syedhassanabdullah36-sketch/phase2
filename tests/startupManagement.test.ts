import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecretLeak,
  bootstrapApiProcess,
  createApplicationLifecycleStateMachine,
  createComponentRegistry,
  createControlledClock,
  createMemoryConfigSource,
  createStartupCoordinator,
  STARTUP_CONTRACT_VERSION,
  STARTUP_MANAGEMENT_METADATA,
  STARTUP_PHASE_DEFINITIONS,
  STARTUP_PHASES,
  StartupError,
  type ProcessRole,
  type StartupPhaseEvent,
} from '../server/runtime/index.ts';
import { validateStartupManagement } from '../scripts/verify-startup.mjs';

const TEST_ROOT = process.cwd();

function makeLifecycle(role: ProcessRole = 'api', runtimeId = 'rt-st-1') {
  const clock = createControlledClock(1_700_000_000_000);
  return createApplicationLifecycleStateMachine({
    role,
    runtimeId,
    ownerId: 'mod.server.entry',
    environment: 'test',
    correlationId: `corr-${runtimeId}`,
    nowMs: () => clock.advanceMs(5),
  });
}

describe('F2.15 — Startup & Initialization Management', () => {
  it('1. passes live validator, enforces honest non-claims, defines 7 explicit phases, and rejects negative fixture', () => {
    const live = validateStartupManagement({ root: TEST_ROOT });
    assert.equal(live.ok, true, live.errors.join('; '));
    assert.equal(live.stats.phasesVerified, 7);
    assert.equal(live.stats.reusesGraphOk, true);
    assert.equal(live.stats.parallelismOk, true);
    assert.equal(live.stats.idempotencyOk, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f214Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    assert.equal(STARTUP_CONTRACT_VERSION, 'f2.15.v1');
    assert.equal(STARTUP_PHASES.length, 7);
    assert.equal(STARTUP_PHASE_DEFINITIONS.length, 7);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsSignalHandling, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsGracefulShutdownOrchestration, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsCompleteResourceCleanup, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsExternalInfrastructureDependencies, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsBusinessDomainLogic, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsAuthentication, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.implementsTenantAuthorization, false);
    assert.equal(STARTUP_MANAGEMENT_METADATA.reusesF201ToF214, true);
    assert.equal(STARTUP_MANAGEMENT_METADATA.reusesF204DependencyGraph, true);
    assert.equal(STARTUP_MANAGEMENT_METADATA.oneCoordinatorPerRuntimeInstance, true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f215-neg-'));
    try {
      const bad = validateStartupManagement({ root: tmp });
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('server/runtime/startup.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. enforces strict startup phase order, secret readiness before init, dependency order, and controlled wave parallelism', async () => {
    const timeline: string[] = [];
    const events: StartupPhaseEvent[] = [];
    let activeParallel = 0;
    let maxObservedParallel = 0;

    const reg = createComponentRegistry()
      .register({ id: 'cmp.a', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [], init: () => 'a' })
      .register({ id: 'cmp.b', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [], init: () => 'b' })
      .register({ id: 'cmp.c', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['cmp.a', 'cmp.b'], init: () => 'c' });

    const { controller, view, ownerToken } = makeLifecycle('api', 'rt-parallel');
    const coord = createStartupCoordinator({
      role: 'api',
      runtimeId: 'rt-parallel',
      environment: 'test',
      correlationId: 'corr-parallel',
      registry: reg,
      lifecycleController: controller,
      lifecycleOwnerToken: ownerToken,
      maxParallelInit: 2,
      onEvent: (e) => events.push(e),
      validateConfig: () => {
        timeline.push('CONFIG');
      },
      verifySecurityAndSecrets: () => {
        timeline.push('SECRETS');
      },
      componentPlans: [
        {
          id: 'cmp.a',
          criticality: 'mandatory',
          init: async () => {
            activeParallel += 1;
            maxObservedParallel = Math.max(maxObservedParallel, activeParallel);
            timeline.push('INIT:cmp.a:start');
            await new Promise((r) => setTimeout(r, 25));
            timeline.push('INIT:cmp.a:end');
            activeParallel -= 1;
            return { name: 'A' };
          },
        },
        {
          id: 'cmp.b',
          criticality: 'mandatory',
          init: async () => {
            activeParallel += 1;
            maxObservedParallel = Math.max(maxObservedParallel, activeParallel);
            timeline.push('INIT:cmp.b:start');
            await new Promise((r) => setTimeout(r, 25));
            timeline.push('INIT:cmp.b:end');
            activeParallel -= 1;
            return { name: 'B' };
          },
        },
        {
          id: 'cmp.c',
          criticality: 'mandatory',
          init: ({ getInstance }) => {
            assert.deepEqual(getInstance('cmp.a'), { name: 'A' });
            assert.deepEqual(getInstance('cmp.b'), { name: 'B' });
            timeline.push('INIT:cmp.c');
            return { name: 'C' };
          },
        },
      ],
      infrastructureHooks: [{ id: 'infra.prep', role: 'api', run: () => { timeline.push('INFRA'); } }],
      roleStartupHooks: [{ id: 'hook.api', role: 'api', run: () => { timeline.push('ROLE_HOOK'); } }],
      confirmReadiness: () => { timeline.push('READY_CONFIRM'); },
    });

    const summary = await coord.execute();
    assert.deepEqual([...summary.completedPhases], [...STARTUP_PHASES]);
    assert.deepEqual([...summary.initOrder], ['cmp.a', 'cmp.b', 'cmp.c']);
    assert.equal(summary.parallelizedLayers, 1);
    assert.equal(maxObservedParallel, 2);
    assert.equal(summary.hasOptionalDegradation, false);
    assert.equal(summary.idempotentReplay, false);
    assert.equal(view.getState(), 'RUNNING');
    assert.ok(timeline.indexOf('CONFIG') < timeline.indexOf('SECRETS'));
    assert.ok(timeline.indexOf('SECRETS') < timeline.indexOf('INIT:cmp.a:start'));
    assert.ok(timeline.indexOf('INIT:cmp.a:end') < timeline.indexOf('INIT:cmp.c'));
    assert.ok(timeline.indexOf('INIT:cmp.b:end') < timeline.indexOf('INIT:cmp.c'));
    assert.ok(timeline.indexOf('INIT:cmp.c') < timeline.indexOf('INFRA'));
    assert.ok(timeline.indexOf('INFRA') < timeline.indexOf('ROLE_HOOK'));
    assert.ok(timeline.indexOf('ROLE_HOOK') < timeline.indexOf('READY_CONFIRM'));
    assert.deepEqual(events.map((e) => e.sequence), events.map((_, i) => i + 1));
    assert.ok(events.every((e) => e.containsSecretValue === false));

    // Repeated call returns deterministic idempotent replay without re-running hooks.
    const replay = await coord.execute();
    assert.equal(replay.idempotentReplay, true);
    assert.deepEqual([...replay.initOrder], ['cmp.a', 'cmp.b', 'cmp.c']);
    assert.equal(timeline.filter((t) => t === 'READY_CONFIRM').length, 1);
  });

  it('3. handles optional failures transparently and cleans up initialized siblings LIFO on mandatory failure', async () => {
    const secret = 'startup_leak_secret_4455';
    const optEvents: StartupPhaseEvent[] = [];
    const optReg = createComponentRegistry()
      .register({ id: 'opt.core', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [], init: () => 'core' })
      .register({ id: 'opt.extra', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [], init: () => 'extra' });

    const optLc = makeLifecycle('api', 'rt-opt');
    const optCoord = createStartupCoordinator({
      role: 'api',
      runtimeId: 'rt-opt',
      environment: 'test',
      correlationId: 'corr-opt',
      registry: optReg,
      lifecycleController: optLc.controller,
      lifecycleOwnerToken: optLc.ownerToken,
      onEvent: (e) => optEvents.push(e),
      validateConfig: () => undefined,
      verifySecurityAndSecrets: () => undefined,
      componentPlans: [
        { id: 'opt.core', criticality: 'mandatory', init: () => 'ok' },
        {
          id: 'opt.extra',
          criticality: 'optional',
          init: () => {
            throw new Error(`optional boom token=${secret}`);
          },
        },
      ],
    });
    const optSummary = await optCoord.execute();
    assert.equal(optLc.view.getState(), 'RUNNING');
    assert.equal(optSummary.hasOptionalDegradation, true);
    assert.equal(optSummary.optionalFailures.length, 1);
    assert.equal(optSummary.optionalFailures[0].componentId, 'opt.extra');
    assert.ok(optEvents.some((e) => e.eventName === 'startup.component.optional_failed' && e.severity === 'WARN'));
    assertNoSecretLeak(optSummary, [secret], 'optional-summary');
    assertNoSecretLeak(optEvents, [secret], 'optional-events');

    // Mandatory failure stops dependents, cleans up LIFO, transitions lifecycle to FAILED, never RUNNING.
    const disposed: string[] = [];
    let dependentRan = false;
    const failReg = createComponentRegistry()
      .register({ id: 'm.base', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [], init: () => 'base' })
      .register({ id: 'm.bad', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: ['m.base'], init: () => 'bad' })
      .register({ id: 'm.dep', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['m.bad'], init: () => 'dep' });

    const failLc = makeLifecycle('api', 'rt-fail');
    const failCoord = createStartupCoordinator({
      role: 'api',
      runtimeId: 'rt-fail',
      environment: 'test',
      correlationId: 'corr-fail',
      registry: failReg,
      lifecycleController: failLc.controller,
      lifecycleOwnerToken: failLc.ownerToken,
      validateConfig: () => undefined,
      verifySecurityAndSecrets: () => undefined,
      componentPlans: [
        { id: 'm.base', criticality: 'mandatory', init: () => 'base', dispose: () => { disposed.push('m.base'); } },
        {
          id: 'm.bad',
          criticality: 'mandatory',
          init: () => {
            throw new Error(`mandatory boom password=${secret}`);
          },
        },
        {
          id: 'm.dep',
          criticality: 'mandatory',
          init: () => {
            dependentRan = true;
            return 'dep';
          },
        },
      ],
    });

    await assert.rejects(
      () => failCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_COMPONENT_FAILED' && err.componentId === 'm.bad',
    );
    assert.equal(dependentRan, false);
    assert.deepEqual(disposed, ['m.base']);
    assert.equal(failLc.view.getState(), 'FAILED');
    assert.deepEqual([...(failCoord.getFailure()?.blockedDependents ?? [])], ['m.dep']);
    assertNoSecretLeak(failCoord.getFailure(), [secret], 'mandatory-failure');
    assertNoSecretLeak(failLc.view.getFailure(), [secret], 'lifecycle-failure');

    // Retrying a previously failed runtime instance is rejected deterministically.
    await assert.rejects(
      () => failCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_PREVIOUSLY_FAILED',
    );
  });

  it('4. blocks concurrent startup, enforces timeout/cancellation, and isolates all 4 process roles', async () => {
    const reg = createComponentRegistry()
      .register({ id: 'c.only', ownerId: 'mod.server.config', allowedRoles: ['api', 'worker', 'scheduler', 'cli'], dependencies: [], init: () => 'ok' });

    // Concurrent execution lock.
    let release!: () => void;
    const concCoord = createStartupCoordinator({
      role: 'api',
      runtimeId: 'rt-conc',
      environment: 'test',
      correlationId: 'corr-conc',
      registry: reg,
      validateConfig: () => new Promise<void>((r) => { release = r; }),
      verifySecurityAndSecrets: () => undefined,
    });
    const firstRun = concCoord.execute();
    await Promise.resolve();
    await assert.rejects(
      () => concCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_ALREADY_RUNNING',
    );
    release();
    await firstRun;

    // Timeout enforcement.
    const timedLc = makeLifecycle('worker', 'rt-timeout');
    const timedCoord = createStartupCoordinator({
      role: 'worker',
      runtimeId: 'rt-timeout',
      environment: 'test',
      correlationId: 'corr-timeout',
      registry: reg,
      lifecycleController: timedLc.controller,
      lifecycleOwnerToken: timedLc.ownerToken,
      timeoutMs: 25,
      validateConfig: () => new Promise<void>((r) => setTimeout(r, 120)),
      verifySecurityAndSecrets: () => undefined,
    });
    await assert.rejects(
      () => timedCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_TIMEOUT',
    );
    assert.equal(timedLc.view.getState(), 'FAILED');

    // Cancellation enforcement.
    const ac = new AbortController();
    ac.abort();
    const cancelCoord = createStartupCoordinator({
      role: 'scheduler',
      runtimeId: 'rt-cancel',
      environment: 'test',
      correlationId: 'corr-cancel',
      registry: reg,
      signal: ac.signal,
      validateConfig: () => undefined,
      verifySecurityAndSecrets: () => undefined,
    });
    await assert.rejects(
      () => cancelCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_CANCELLED',
    );

    // Role isolation across all 4 roles + hook role mismatch rejection.
    for (const role of ['api', 'worker', 'scheduler', 'cli'] as const) {
      const rCoord = createStartupCoordinator({
        role,
        runtimeId: `rt-role-${role}`,
        environment: 'test',
        correlationId: `corr-${role}`,
        registry: reg,
        validateConfig: () => undefined,
        verifySecurityAndSecrets: () => undefined,
        roleStartupHooks: [{ id: `hook.${role}`, role, run: () => undefined }],
      });
      const summary = await rCoord.execute();
      assert.equal(summary.role, role);
    }

    const mismatchCoord = createStartupCoordinator({
      role: 'cli',
      runtimeId: 'rt-mismatch',
      environment: 'test',
      correlationId: 'corr-mismatch',
      registry: reg,
      validateConfig: () => undefined,
      verifySecurityAndSecrets: () => undefined,
      roleStartupHooks: [{ id: 'hook.api', role: 'api', run: () => undefined }],
    });
    await assert.rejects(
      () => mismatchCoord.execute(),
      (err: unknown) => err instanceof StartupError && err.code === 'STARTUP_ROLE_MISMATCH',
    );
  });

  it('5. integrates end-to-end with Composition Root preserving exact API initOrder and runtime isolation', async () => {
    const eventsA: StartupPhaseEvent[] = [];
    const eventsB: StartupPhaseEvent[] = [];
    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        correlationId: 'f215-api-a',
        configSource: createMemoryConfigSource('f215-a', { NODE_ENV: 'test', PORT: '3501' }),
        startupObserver: (e) => eventsA.push(e),
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        correlationId: 'f215-api-b',
        configSource: createMemoryConfigSource('f215-b', { NODE_ENV: 'test', PORT: '3502' }),
        startupObserver: (e) => eventsB.push(e),
        logger: () => undefined,
      }),
    ]);

    assert.equal(bootA.lifecycle.getState(), 'RUNNING');
    assert.equal(bootB.lifecycle.getState(), 'RUNNING');
    assert.deepEqual([...bootA.startup.completedPhases], [...STARTUP_PHASES]);
    assert.deepEqual([...bootA.startup.initOrder], [
      'rt.svc.config',
      'rt.svc.failure-taxonomy',
      'rt.svc.health',
      'rt.svc.observability',
      'rt.host.composition-root',
    ]);
    assert.ok(eventsA.every((e) => e.containsSecretValue === false));
    assert.ok(eventsB.every((e) => e.correlationId === 'f215-api-b'));

    await bootA.result.shutdown();
    assert.equal(bootA.lifecycle.getState(), 'STOPPED');
    assert.equal(bootB.lifecycle.getState(), 'RUNNING');
    await bootB.result.shutdown();
    assert.equal(bootB.lifecycle.getState(), 'STOPPED');
  });
});
