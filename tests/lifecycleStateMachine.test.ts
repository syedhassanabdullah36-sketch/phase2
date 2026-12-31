import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APPLICATION_LIFECYCLE_CONTRACT_VERSION,
  APPLICATION_LIFECYCLE_METADATA,
  APPLICATION_LIFECYCLE_STATES,
  APPLICATION_LIFECYCLE_TRANSITIONS,
  ApplicationLifecycleError,
  assertNoSecretLeak,
  assertValidApplicationTransition,
  bootstrapApiProcess,
  createApplicationLifecycleStateMachine,
  createControlledClock,
  createInMemorySecretsProvider,
  createMemoryConfigSource,
  F201_LIFECYCLE_STATE_ALIGNMENT,
  TERMINAL_APPLICATION_LIFECYCLE_STATES,
  type ApplicationLifecycleEvent,
  type ApplicationLifecycleState,
  type LifecycleOwnershipToken,
  type LifecycleReadinessGate,
  type SecretReference,
} from '../server/runtime/index.ts';
import { validateLifecycleStateMachine } from '../scripts/verify-lifecycle-state-machine.mjs';

const TEST_ROOT = process.cwd();

const ALL_GATES: readonly LifecycleReadinessGate[] = [
  'configValidated',
  'dependencyGraphValidated',
  'diContainerLocked',
  'securityVerified',
  'secretsReady',
  'dependenciesInitialized',
  'startupCompleted',
];

function createMachine(opts: {
  runtimeId?: string;
  role?: 'api' | 'worker' | 'scheduler' | 'cli';
  ownerId?: string;
  environment?: string;
  onEvent?: (event: ApplicationLifecycleEvent) => void;
  nowMs?: () => number;
} = {}) {
  const clock = opts.nowMs ? undefined : createControlledClock(1_700_000_000_000);
  const bundle = createApplicationLifecycleStateMachine({
    role: opts.role ?? 'api',
    runtimeId: opts.runtimeId ?? 'rt-test-1',
    ownerId: opts.ownerId ?? 'rt.host.composition-root',
    environment: opts.environment ?? 'test',
    correlationId: `corr-${opts.runtimeId ?? 'rt-test-1'}`,
    nowMs: opts.nowMs ?? (() => clock!.advanceMs(10)),
    onEvent: opts.onEvent,
  });
  return { ...bundle, clock };
}

function satisfyAllGates(
  controller: ReturnType<typeof createMachine>['controller'],
  ownerToken: LifecycleOwnershipToken,
): void {
  for (const gate of ALL_GATES) {
    controller.setReadinessGate(gate, true, ownerToken);
  }
}

describe('F2.14 — Application Lifecycle State Machine', () => {
  it('1. passes live validator, enforces honest non-claims, F2.01 alignment, and rejects negative fixture', () => {
    const live = validateLifecycleStateMachine({ root: TEST_ROOT });
    assert.equal(live.ok, true, live.errors.join('; '));
    assert.equal(live.stats.statesVerified, 9);
    assert.equal(live.stats.terminalsOk, true);
    assert.equal(live.stats.ownershipOk, true);
    assert.equal(live.stats.concurrencyOk, true);
    assert.equal(live.stats.redactionOk, true);
    assert.equal(live.stats.compRootIntegrated, true);
    assert.equal(live.stats.f213Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    assert.equal(APPLICATION_LIFECYCLE_CONTRACT_VERSION, 'f2.14.v1');
    assert.equal(APPLICATION_LIFECYCLE_STATES.length, 9);
    assert.deepEqual([...TERMINAL_APPLICATION_LIFECYCLE_STATES], ['STOPPED', 'FAILED']);
    assert.equal(F201_LIFECYCLE_STATE_ALIGNMENT.RUNNING, 'READY');
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsDetailedStartupOrchestration, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsSignalHandling, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsGracefulShutdownOrchestration, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsCompleteResourceCleanup, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsAutomaticRecoveryLoop, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsAuthentication, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.implementsTenantAuthorization, false);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.reusesF201ToF213, true);
    assert.equal(APPLICATION_LIFECYCLE_METADATA.oneStateMachinePerRuntimeInstance, true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f214-neg-'));
    try {
      const bad = validateLifecycleStateMachine({ root: tmp });
      assert.equal(bad.ok, false);
      assert.ok(bad.errors.some((e) => e.includes('server/runtime/lifecycle.ts')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('2. validates every lifecycle state, every permitted transition, and rejects every invalid transition', () => {
    for (const from of APPLICATION_LIFECYCLE_STATES) {
      const allowed = new Set<ApplicationLifecycleState>(APPLICATION_LIFECYCLE_TRANSITIONS[from]);
      for (const to of APPLICATION_LIFECYCLE_STATES) {
        if (allowed.has(to)) {
          assert.doesNotThrow(
            () => assertValidApplicationTransition(from, to),
            `Expected ${from} -> ${to} to be allowed`,
          );
        } else {
          assert.throws(
            () => assertValidApplicationTransition(from, to),
            (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_INVALID_TRANSITION',
            `Expected ${from} -> ${to} to be rejected`,
          );
        }
      }
    }
    assert.equal(APPLICATION_LIFECYCLE_TRANSITIONS.STOPPED.length, 0);
    assert.equal(APPLICATION_LIFECYCLE_TRANSITIONS.FAILED.length, 0);
  });

  it('3. enforces ownership token isolation, read-only view, readiness gates, DEGRADED recovery, and repeated start/stop', async () => {
    const events: ApplicationLifecycleEvent[] = [];
    const { controller, view, ownerToken } = createMachine({ onEvent: (e) => events.push(e) });

    // Read-only view exposes zero mutating methods.
    assert.equal('transition' in view, false);
    assert.equal('fail' in view, false);
    assert.equal('setReadinessGate' in view, false);
    assert.equal(view.getState(), 'CREATED');

    // Forged owner token with identical fields is strictly rejected.
    const forgedToken: LifecycleOwnershipToken = {
      ownerId: ownerToken.ownerId,
      runtimeId: ownerToken.runtimeId,
      issuedBy: ownerToken.issuedBy,
    };
    assert.throws(
      () => controller.setReadinessGate('configValidated', true, forgedToken),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_UNAUTHORIZED_MUTATION',
    );
    await assert.rejects(
      () => controller.transition('INITIALIZING', { ownerToken: forgedToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_UNAUTHORIZED_MUTATION',
    );

    // Cannot start directly from CREATED.
    await assert.rejects(
      () => controller.start(undefined, { ownerToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_PRECONDITION_FAILED',
    );

    // Initialize CREATED -> INITIALIZING -> INITIALIZED.
    const afterInit = await controller.initialize(undefined, { ownerToken });
    assert.equal(afterInit.state, 'INITIALIZED');

    // Cannot transition to RUNNING while mandatory readiness gates are unsatisfied.
    await assert.rejects(
      () => controller.start(undefined, { ownerToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_PRECONDITION_FAILED',
    );
    assert.equal(view.getState(), 'STARTING');

    // Satisfy all mandatory gates and finish STARTING -> RUNNING.
    satisfyAllGates(controller, ownerToken);
    await controller.transition('RUNNING', { ownerToken, reasonCode: 'gates_satisfied' });
    assert.equal(view.isRunning(), true);

    // Repeated start() while RUNNING is deterministic and idempotent.
    let startSideEffect = 0;
    const repeatedStart = await controller.start(
      () => {
        startSideEffect += 1;
      },
      { ownerToken },
    );
    assert.equal(repeatedStart.outcome, 'already_running');
    assert.equal(startSideEffect, 0);

    // Guard rejection leaves state unchanged.
    await assert.rejects(
      () => controller.transition('DEGRADED', { ownerToken, guard: () => false }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_GUARD_REJECTED',
    );
    assert.equal(view.getState(), 'RUNNING');

    // RUNNING -> DEGRADED -> RUNNING recovery.
    await controller.markDegraded('dependency_slow', ownerToken, 'rt.svc.health');
    assert.equal(view.getState(), 'DEGRADED');
    await controller.recoverRunning('dependency_recovered', ownerToken, 'rt.svc.health');
    assert.equal(view.getState(), 'RUNNING');

    // Observer errors never corrupt lifecycle state.
    const unsub = view.subscribe(() => {
      throw new Error('broken observer');
    });
    const stop1 = await controller.stop(undefined, { ownerToken });
    unsub();
    assert.equal(stop1.outcome, 'transitioned');
    assert.equal(view.getState(), 'STOPPED');
    assert.equal(view.isTerminal(), true);

    // Repeated stop() while STOPPED is idempotent and side-effect free.
    let stopSideEffect = 0;
    const stop2 = await controller.stop(
      () => {
        stopSideEffect += 1;
      },
      { ownerToken },
    );
    assert.equal(stop2.outcome, 'already_stopped');
    assert.equal(stopSideEffect, 0);

    // Event sequence integrity.
    assert.deepEqual(
      events.map((e) => e.sequence),
      events.map((_, idx) => idx + 1),
    );
    assert.ok(events.every((e) => e.containsSecretValue === false));
    assert.ok(events.every((e) => e.correlationId === 'corr-rt-test-1'));
  });

  it('4. blocks concurrent transitions and enforces timeout and cancellation semantics', async () => {
    const { controller, view, ownerToken } = createMachine({ runtimeId: 'rt-conc' });
    let releaseInit!: () => void;
    const initPromise = controller.initialize(
      () =>
        new Promise<void>((resolve) => {
          releaseInit = resolve;
        }),
      { ownerToken, timeoutMs: 2_000 },
    );

    // Wait a microtask so inFlight is active.
    await Promise.resolve();
    assert.equal(view.isTransitionInFlight(), true);
    await assert.rejects(
      () => controller.transition('STOPPING', { ownerToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_CONCURRENT_TRANSITION',
    );
    await assert.rejects(
      () => controller.start(undefined, { ownerToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_CONCURRENT_TRANSITION',
    );
    await assert.rejects(
      () => controller.stop(undefined, { ownerToken }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_CONCURRENT_TRANSITION',
    );

    releaseInit();
    await initPromise;
    assert.equal(view.getState(), 'INITIALIZED');
    assert.equal(view.isTransitionInFlight(), false);

    // Timeout transitions runtime cleanly to FAILED.
    const timed = createMachine({ runtimeId: 'rt-timeout' });
    await assert.rejects(
      () =>
        timed.controller.initialize(
          () => new Promise<void>((resolve) => setTimeout(resolve, 120)),
          { ownerToken: timed.ownerToken, timeoutMs: 20 },
        ),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_TIMEOUT',
    );
    assert.equal(timed.view.getState(), 'FAILED');
    assert.equal(timed.view.getFailure()?.code, 'LIFECYCLE_TIMEOUT');

    // Cancellation transitions runtime cleanly to FAILED.
    const cancelled = createMachine({ runtimeId: 'rt-cancel' });
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => cancelled.controller.initialize(undefined, { ownerToken: cancelled.ownerToken, signal: ac.signal }),
      (err: unknown) => err instanceof ApplicationLifecycleError && err.code === 'LIFECYCLE_CANCELLED',
    );
    assert.equal(cancelled.view.getState(), 'FAILED');
    assert.equal(cancelled.view.getFailure()?.code, 'LIFECYCLE_CANCELLED');
  });

  it('5. preserves redacted structured failure metadata across init, start, and runtime failures and keeps FAILED terminal', async () => {
    const secret = 'super_secret_token_998877';

    // Initialization failure with embedded secret-like value.
    const initFail = createMachine({ runtimeId: 'rt-init-fail' });
    await assert.rejects(() =>
      initFail.controller.initialize(
        () => {
          throw new Error(`db connect failed password=${secret} token=${secret}`);
        },
        { ownerToken: initFail.ownerToken, componentId: 'rt.svc.config' },
      ),
    );
    assert.equal(initFail.view.getState(), 'FAILED');
    assert.equal(initFail.view.getFailure()?.phase, 'initialization');
    assert.equal(initFail.view.getFailure()?.code, 'LIFECYCLE_INIT_FAILED');
    assertNoSecretLeak(initFail.view.getFailure(), [secret], 'init-failure');
    assertNoSecretLeak(initFail.view.getEvents(), [secret], 'init-failure-events');
    assertNoSecretLeak(initFail.view.getHistory(), [secret], 'init-failure-history');

    // stop() on FAILED preserves terminal FAILED state and failure details.
    const stopAfterFail = await initFail.controller.stop(undefined, { ownerToken: initFail.ownerToken });
    assert.equal(stopAfterFail.outcome, 'already_failed');
    assert.equal(initFail.view.getState(), 'FAILED');

    // Startup failure.
    const startFail = createMachine({ runtimeId: 'rt-start-fail' });
    satisfyAllGates(startFail.controller, startFail.ownerToken);
    await startFail.controller.initialize(undefined, { ownerToken: startFail.ownerToken });
    await assert.rejects(() =>
      startFail.controller.start(
        () => {
          throw new Error(`bind failed api_key=${secret}`);
        },
        { ownerToken: startFail.ownerToken },
      ),
    );
    assert.equal(startFail.view.getState(), 'FAILED');
    assert.equal(startFail.view.getFailure()?.phase, 'startup');
    assert.equal(startFail.view.getFailure()?.code, 'LIFECYCLE_START_FAILED');
    assertNoSecretLeak(startFail.view.getFailure(), [secret], 'start-failure');

    // Runtime failure from RUNNING.
    const rtFail = createMachine({ runtimeId: 'rt-runtime-fail' });
    satisfyAllGates(rtFail.controller, rtFail.ownerToken);
    await rtFail.controller.initialize(undefined, { ownerToken: rtFail.ownerToken });
    await rtFail.controller.start(undefined, { ownerToken: rtFail.ownerToken });
    const rec = rtFail.controller.fail(
      {
        code: 'RUNTIME_FATAL',
        classification: 'INTERNAL',
        phase: 'runtime',
        componentId: 'rt.host.composition-root',
        message: `crash Bearer ${secret}`,
      },
      rtFail.ownerToken,
    );
    assert.equal(rtFail.view.getState(), 'FAILED');
    assert.equal(rec.failedFromState, 'RUNNING');
    assert.equal(rec.phase, 'runtime');
    assertNoSecretLeak(rec, [secret], 'runtime-failure');
  });

  it('6. isolates state across parallel runtimes/roles and integrates with Composition Root', async () => {
    // Role and instance isolation.
    const apiMachine = createMachine({ runtimeId: 'iso-api', role: 'api' });
    const workerMachine = createMachine({ runtimeId: 'iso-worker', role: 'worker' });
    await apiMachine.controller.initialize(undefined, { ownerToken: apiMachine.ownerToken });
    assert.equal(apiMachine.view.getState(), 'INITIALIZED');
    assert.equal(workerMachine.view.getState(), 'CREATED');

    // Composition Root end-to-end integration with lifecycle events and clean shutdown.
    const observedA: ApplicationLifecycleEvent[] = [];
    const observedB: ApplicationLifecycleEvent[] = [];
    const [bootA, bootB] = await Promise.all([
      bootstrapApiProcess({
        correlationId: 'f214-boot-a',
        configSource: createMemoryConfigSource('f214-a', { NODE_ENV: 'test', PORT: '3401' }),
        lifecycleObserver: (e) => observedA.push(e),
        logger: () => undefined,
      }),
      bootstrapApiProcess({
        correlationId: 'f214-boot-b',
        configSource: createMemoryConfigSource('f214-b', { NODE_ENV: 'test', PORT: '3402' }),
        lifecycleObserver: (e) => observedB.push(e),
        logger: () => undefined,
      }),
    ]);

    assert.equal(bootA.lifecycle.getState(), 'RUNNING');
    assert.equal(bootB.lifecycle.getState(), 'RUNNING');
    assert.equal('transition' in bootA.lifecycle, false);
    assert.deepEqual(
      observedA.map((e) => e.toState),
      ['CREATED', 'INITIALIZING', 'INITIALIZED', 'STARTING', 'RUNNING'],
    );
    assert.equal(bootA.lifecycle.getReadiness().configValidated, true);
    assert.equal(bootA.lifecycle.getReadiness().secretsReady, true);
    assert.equal(bootA.lifecycle.getReadiness().startupCompleted, true);

    // Stopping A leaves B RUNNING (complete isolation).
    await bootA.result.shutdown();
    assert.equal(bootA.lifecycle.getState(), 'STOPPED');
    assert.equal(bootB.lifecycle.getState(), 'RUNNING');
    // Repeated shutdown on A is safe and idempotent.
    await bootA.result.shutdown();
    assert.equal(bootA.lifecycle.getState(), 'STOPPED');

    await bootB.result.shutdown();
    assert.equal(bootB.lifecycle.getState(), 'STOPPED');

    // Secret failure records redacted FAILED lifecycle transition via Composition Root.
    const failedEvents: ApplicationLifecycleEvent[] = [];
    const expVal = ['f214', 'exp', 'secret'].join('-');
    const expProv = createInMemorySecretsProvider({
      providerId: 'f214.exp.prov',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      supportedVersions: ['v1'],
      entries: { KEY: { v1: expVal } },
    });
    const expRef: SecretReference = {
      referenceId: 'sec.db.f214_exp',
      providerId: 'f214.exp.prov',
      secretKey: 'MISSING_KEY',
      version: 'v1',
      ownerId: 'mod.server.db',
      allowedRoles: ['api'],
      allowedComponents: ['rt.host.composition-root'],
      required: true,
    };
    await assert.rejects(() =>
      bootstrapApiProcess({
        correlationId: 'f214-fail-boot',
        configSource: createMemoryConfigSource('f214-fail', { NODE_ENV: 'test', PORT: '3403' }),
        secretsProviders: [expProv],
        secretReferences: [expRef],
        lifecycleObserver: (e) => failedEvents.push(e),
        logger: () => undefined,
      }),
    );
    assert.equal(failedEvents[failedEvents.length - 1]?.toState, 'FAILED');
    assertNoSecretLeak(failedEvents, [expVal], 'comp-root-failed-events');
  });
});
