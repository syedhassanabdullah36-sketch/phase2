import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateBootstrap } from '../scripts/verify-bootstrap.mjs';
import {
  bootstrapApiProcess,
  bootstrapProcess,
  buildProcessRegistry,
  CANONICAL_BOOTSTRAP_PHASES,
  createBootstrapCoordinator,
  createComponentRegistry,
  RuntimeBootstrapError,
  type BootstrapLogEvent,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.02 runtime bootstrap & composition root', () => {
  it('passes the live bootstrap validator and preserves F2.01 + RT-EX-01', () => {
    const result = validateBootstrap({ root: ROOT });
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.equal(result.stats.runtimeFilesChecked, 4);
    assert.equal(result.stats.entryWired, true);
    assert.equal(result.stats.rolesCovered, 4);
    assert.equal(result.stats.f201Ok, true);
    assert.equal(result.stats.rtEx01Preserved, true);
    assert.equal(result.errors.length, 0);
  });

  it('executes bootstrap phases deterministically and resolves dependencies before consumers', async () => {
    const trace: string[] = [];
    const events: BootstrapLogEvent[] = [];
    const registry = createComponentRegistry();

    // Intentionally register consumer BEFORE its dependencies
    registry.register({
      id: 'app.service',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: ['db.port', 'cfg.core'],
      init: (ctx) => {
        assert.equal(ctx.getInstance<string>('cfg.core'), 'cfg-value');
        assert.equal(ctx.getInstance<string>('db.port'), 'db-handle');
        trace.push('init:app.service');
        return 'service-ready';
      },
      start: () => {
        trace.push('start:app.service');
      },
      dispose: () => {
        trace.push('dispose:app.service');
      },
    });
    registry.register({
      id: 'db.port',
      ownerId: 'mod.server.db',
      allowedRoles: ['api'],
      dependencies: ['cfg.core'],
      init: () => {
        trace.push('init:db.port');
        return 'db-handle';
      },
      start: () => {
        trace.push('start:db.port');
      },
      dispose: () => {
        trace.push('dispose:db.port');
      },
    });
    registry.register({
      id: 'cfg.core',
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => {
        trace.push('init:cfg.core');
        return 'cfg-value';
      },
      dispose: () => {
        trace.push('dispose:cfg.core');
      },
    });

    const coordinator = createBootstrapCoordinator({
      role: 'api',
      registry,
      correlationId: 'corr-f202-test-001',
      environment: 'test',
      logger: (evt) => events.push(evt),
    });
    assert.equal(coordinator.getPhase(), 'CREATED');

    const result = await coordinator.bootstrap();
    assert.equal(result.phase, 'READY');
    assert.equal(coordinator.getPhase(), 'READY');
    assert.deepEqual(result.completedPhases, CANONICAL_BOOTSTRAP_PHASES);
    assert.deepEqual(result.initOrder, ['cfg.core', 'db.port', 'app.service']);
    assert.deepEqual(result.startOrder, ['db.port', 'app.service']);
    assert.equal(events.every((e) => e.correlationId === 'corr-f202-test-001'), true);
    assert.equal(events.some((e) => e.eventName === 'bootstrap.phase.ready'), true);

    const report = await result.shutdown();
    assert.deepEqual(report.attemptedOrder, ['app.service', 'db.port', 'cfg.core']);
    assert.equal(report.failures.length, 0);
    assert.equal(coordinator.getPhase(), 'STOPPED');
  });

  it('rejects duplicate, missing, self-referencing, circular, and invalid registrations', () => {
    const rDup = createComponentRegistry();
    rDup.register({
      id: 'dup.a',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => 1,
    });
    assert.throws(
      () =>
        rDup.register({
          id: 'dup.a',
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          dependencies: [],
          init: () => 2,
        }),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_DUPLICATE_COMPONENT',
    );

    const rSelf = createComponentRegistry();
    assert.throws(
      () =>
        rSelf.register({
          id: 'self.a',
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          dependencies: ['self.a'],
          init: () => 1,
        }),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_CIRCULAR_DEPENDENCY',
    );

    const rMissing = createComponentRegistry();
    rMissing.register({
      id: 'consumer.a',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: ['missing.dep'],
      init: () => 1,
    });
    assert.throws(
      () => rMissing.resolveOrderForRole('api'),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_MISSING_DEPENDENCY',
    );

    const rCycle = createComponentRegistry();
    rCycle
      .register({
        id: 'cyc.a',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        dependencies: ['cyc.b'],
        init: () => 1,
      })
      .register({
        id: 'cyc.b',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        dependencies: ['cyc.a'],
        init: () => 2,
      });
    assert.throws(
      () => rCycle.resolveOrderForRole('api'),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_CIRCULAR_DEPENDENCY',
    );

    const rInvalid = createComponentRegistry();
    assert.throws(
      () =>
        rInvalid.register({
          id: 'bad.role',
          ownerId: 'mod.server.entry',
          allowedRoles: ['unknown' as 'api'],
          dependencies: [],
          init: () => 1,
        }),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_INVALID_ROLE',
    );
  });

  it('triggers reverse-order LIFO cleanup on partial init failure and never marks READY', async () => {
    const events: BootstrapLogEvent[] = [];
    const disposed: string[] = [];
    const registry = createComponentRegistry();
    const fakeSecretToken = ['tok', 'f202', 'synthetic', 'value'].join('_');

    registry
      .register({
        id: 'comp.first',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        dependencies: [],
        init: () => 'one',
        dispose: () => {
          disposed.push('comp.first');
        },
      })
      .register({
        id: 'comp.second',
        ownerId: 'mod.server.db',
        allowedRoles: ['api'],
        dependencies: ['comp.first'],
        init: () => 'two',
        dispose: () => {
          disposed.push('comp.second');
          throw new Error(`cleanup failure password=${fakeSecretToken}`);
        },
      })
      .register({
        id: 'comp.third',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        dependencies: ['comp.second'],
        init: () => {
          throw new Error(`boom Bearer ${fakeSecretToken}`);
        },
      });

    const coordinator = createBootstrapCoordinator({
      role: 'api',
      registry,
      logger: (evt) => events.push(evt),
    });

    await assert.rejects(
      () => coordinator.bootstrap(),
      (err: unknown) => {
        assert.ok(err instanceof RuntimeBootstrapError);
        assert.equal(err.code, 'BOOTSTRAP_INIT_FAILED');
        assert.equal(err.message.includes(fakeSecretToken), false);
        assert.deepEqual(err.cleanup?.attemptedOrder, ['comp.second', 'comp.first']);
        assert.equal(err.cleanup?.failures.length, 1);
        assert.equal(err.cleanup?.failures[0].message.includes(fakeSecretToken), false);
        return true;
      },
    );
    assert.equal(coordinator.getPhase(), 'FAILED');
    assert.deepEqual(disposed, ['comp.second', 'comp.first']);
    assert.equal(events.some((e) => e.eventName === 'bootstrap.phase.ready'), false);
  });

  it('prevents concurrent and duplicate bootstrap calls on the same instance', async () => {
    const registry = createComponentRegistry();
    registry.register({
      id: 'slow.comp',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => new Promise((resolve) => setTimeout(() => resolve('ok'), 30)),
    });

    const coordinator = createBootstrapCoordinator({
      role: 'api',
      registry,
      logger: () => undefined,
    });

    const first = coordinator.bootstrap();
    await assert.rejects(
      () => coordinator.bootstrap(),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_ALREADY_RUNNING',
    );
    await first;

    await assert.rejects(
      () => coordinator.bootstrap(),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_ALREADY_COMPLETED',
    );
  });

  it('enforces bounded timeout and AbortSignal cancellation with cleanup', async () => {
    const disposed: string[] = [];
    const registry = createComponentRegistry();
    registry
      .register({
        id: 'fast.comp',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        dependencies: [],
        init: () => 'fast',
        dispose: () => {
          disposed.push('fast.comp');
        },
      })
      .register({
        id: 'hang.comp',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        dependencies: ['fast.comp'],
        init: () => new Promise(() => undefined),
      });

    const timeoutCoordinator = createBootstrapCoordinator({
      role: 'api',
      registry,
      timeoutMs: 30,
      logger: () => undefined,
    });
    await assert.rejects(
      () => timeoutCoordinator.bootstrap(),
      (err: unknown) => err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_TIMEOUT',
    );
    assert.deepEqual(disposed, ['fast.comp']);

    const abortController = new AbortController();
    abortController.abort();
    const cancelCoordinator = createBootstrapCoordinator({
      role: 'api',
      registry,
      signal: abortController.signal,
      logger: () => undefined,
    });
    await assert.rejects(
      () => cancelCoordinator.bootstrap(),
      (err: unknown) => err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_CANCELLED',
    );
  });

  it('enforces strict process-role isolation across api, worker, scheduler, and cli', async () => {
    const apiIds = buildProcessRegistry({ role: 'api' })
      .list()
      .map((c) => c.id);
    assert.equal(apiIds.includes('rt.host.composition-root'), true);
    assert.equal(apiIds.includes('rt.exec.worker'), false);
    assert.equal(apiIds.includes('rt.exec.scheduler'), false);
    assert.equal(apiIds.includes('rt.exec.cli'), false);

    for (const role of ['worker', 'scheduler', 'cli'] as const) {
      const ids = buildProcessRegistry({ role })
        .list()
        .map((c) => c.id);
      assert.equal(ids.includes('rt.host.composition-root'), false);
      await assert.rejects(
        () => bootstrapProcess({ role, logger: () => undefined }),
        (err: unknown) =>
          err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_ROLE_NOT_IMPLEMENTED',
      );
    }
  });

  it('bootstraps the live API process without binding a fixed port', async () => {
    const events: BootstrapLogEvent[] = [];
    const { env, app, result } = await bootstrapApiProcess({
      rawEnv: { NODE_ENV: 'test', ALLOWED_ORIGINS: 'http://localhost:3000' },
      correlationId: 'corr-api-bootstrap-001',
      logger: (evt) => events.push(evt),
    });

    assert.equal(env.nodeEnv, 'test');
    assert.equal(typeof app.use, 'function');
    assert.equal(result.phase, 'READY');
    assert.deepEqual(result.initOrder, [
      'rt.svc.config',
      'rt.svc.failure-taxonomy',
      'rt.svc.health',
      'rt.svc.observability',
      'rt.host.composition-root',
    ]);
    assert.equal(events.some((e) => e.phase === 'READY'), true);
  });
});
