import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateDependencyGraph } from '../scripts/verify-dependency-graph.mjs';
import {
  areComponentsIndependent,
  bootstrapApiProcess,
  buildProcessDependencyGraph,
  buildRuntimeDependencyGraph,
  createBootstrapCoordinator,
  createComponentRegistry,
  createDiContainer,
  createToken,
  DependencyGraphError,
  getDependencyPath,
  getTransitiveDependents,
  RuntimeBootstrapError,
  type BootstrapLogEvent,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

describe('F2.04 runtime dependency graph & initialization orchestration', () => {
  it('passes the live dependency graph validator and detects duplicate sorting / missing wiring', () => {
    const live = validateDependencyGraph({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.filesChecked, 5);
    assert.equal(live.stats.graphExportsVerified, true);
    assert.equal(live.stats.bootstrapDelegated, true);
    assert.equal(live.stats.compRootGraphWired, true);
    assert.equal(live.stats.f203Ok, true);
    assert.equal(live.stats.f202Ok, true);
    assert.equal(live.stats.f201Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f204-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/runtime/types.ts',
        'server/runtime/bootstrap.ts',
        'server/runtime/container.ts',
        'server/runtime/dependencyGraph.ts',
        'server/runtime/compositionRoot.ts',
        'server/runtime/index.ts',
      ];
      for (const rel of filesToCopy) {
        const dest = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), dest);
      }

      // Inject a duplicate inDegree sort inside bootstrap.ts
      const bootPath = path.join(tmpRoot, 'server/runtime/bootstrap.ts');
      fs.writeFileSync(
        bootPath,
        `${fs.readFileSync(bootPath, 'utf8')}\n// const inDegree = new Map();\n`,
        'utf8',
      );

      const failed = validateDependencyGraph({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(
        failed.errors.some((e: string) => e.includes('must delegate graph sorting')),
        true,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('constructs a deterministic graph and independent execution layers regardless of input order', () => {
    const nodesA = [
      { id: 'app.host', ownerId: 'mod.server.entry', allowedRoles: ['api' as const], dependencies: ['svc.auth', 'svc.metrics'] },
      { id: 'svc.metrics', ownerId: 'mod.server.middleware', allowedRoles: ['api' as const], dependencies: [] },
      { id: 'svc.auth', ownerId: 'mod.server.middleware', allowedRoles: ['api' as const], dependencies: ['cfg.core'] },
      { id: 'cfg.core', ownerId: 'mod.server.config', allowedRoles: ['api' as const], dependencies: [] },
    ];
    const nodesB = [...nodesA].reverse();

    const g1 = buildRuntimeDependencyGraph({ role: 'api', components: nodesA });
    const g2 = buildRuntimeDependencyGraph({ role: 'api', components: nodesB });

    assert.deepEqual(g1.executionOrder, g2.executionOrder);
    assert.deepEqual(g1.executionOrder, ['cfg.core', 'svc.auth', 'svc.metrics', 'app.host']);
    assert.deepEqual(g1.executionLayers, [
      ['cfg.core', 'svc.metrics'],
      ['svc.auth'],
      ['app.host'],
    ]);
    assert.deepEqual(g1.roots, ['cfg.core', 'svc.metrics']);
    assert.deepEqual(g1.leaves, ['app.host']);
    assert.equal(areComponentsIndependent(g1, 'cfg.core', 'svc.metrics'), true);
    assert.equal(areComponentsIndependent(g1, 'svc.auth', 'svc.metrics'), true);
    assert.equal(areComponentsIndependent(g1, 'cfg.core', 'app.host'), false);
    assert.deepEqual(getDependencyPath(g1, 'app.host'), ['cfg.core', 'svc.auth', 'app.host']);
    assert.deepEqual(getTransitiveDependents(g1, 'cfg.core'), ['app.host', 'svc.auth']);
  });

  it('rejects missing, circular, self-ref, duplicate, ownership-conflict, invalid-role, and lifetime-mismatch graphs', () => {
    // Missing dependency
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'a', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['missing'] },
          ],
        }),
      (err: unknown) =>
        err instanceof DependencyGraphError &&
        err.code === 'GRAPH_MISSING_DEPENDENCY' &&
        err.dependencyPath?.join('->') === 'a->missing',
    );

    // Self-dependency
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'a', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['a'] },
          ],
        }),
      (err: unknown) =>
        err instanceof DependencyGraphError &&
        err.code === 'GRAPH_CIRCULAR_DEPENDENCY' &&
        err.dependencyPath?.join('->') === 'a->a',
    );

    // 3-node cycle with deterministic path
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'c', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['a'] },
            { id: 'b', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['c'] },
            { id: 'a', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['b'] },
          ],
        }),
      (err: unknown) =>
        err instanceof DependencyGraphError &&
        err.code === 'GRAPH_CIRCULAR_DEPENDENCY' &&
        err.dependencyPath?.join('->') === 'a->b->c->a',
    );

    // Duplicate & ownership conflict
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'dup', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [] },
            { id: 'dup', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [] },
          ],
        }),
      (err: unknown) => err instanceof DependencyGraphError && err.code === 'GRAPH_DUPLICATE_COMPONENT',
    );
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'own', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [] },
            { id: 'own', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: [] },
          ],
        }),
      (err: unknown) => err instanceof DependencyGraphError && err.code === 'GRAPH_OWNERSHIP_CONFLICT',
    );

    // Cross-role edge
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'worker.only', ownerId: 'mod.server.entry', allowedRoles: ['worker'], dependencies: [] },
            { id: 'api.node', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['worker.only'] },
          ],
        }),
      (err: unknown) => err instanceof DependencyGraphError && err.code === 'GRAPH_INVALID_EDGE',
    );

    // Cross-check with DI summaries: ownership conflict + lifetime mismatch
    const diSummaries = [
      {
        id: 'cfg',
        contract: 'Cfg',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api' as const],
        lifetime: 'scoped' as const,
        dependencies: [],
        disposalOwnership: 'external' as const,
        isOverride: false,
      },
      {
        id: 'host',
        contract: 'Host',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api' as const],
        lifetime: 'singleton' as const,
        dependencies: ['cfg'],
        disposalOwnership: 'external' as const,
        isOverride: false,
      },
    ];
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'cfg', ownerId: 'mod.server.config', allowedRoles: ['api'], dependencies: [] },
          ],
          diSummaries,
        }),
      (err: unknown) => err instanceof DependencyGraphError && err.code === 'GRAPH_OWNERSHIP_CONFLICT',
    );
    assert.throws(
      () =>
        buildRuntimeDependencyGraph({
          role: 'api',
          components: [
            { id: 'cfg', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: [] },
            { id: 'host', ownerId: 'mod.server.entry', allowedRoles: ['api'], dependencies: ['cfg'] },
          ],
          diSummaries,
        }),
      (err: unknown) => err instanceof DependencyGraphError && err.code === 'GRAPH_LIFETIME_MISMATCH',
    );
  });

  it('prevents dependents from initializing, emits structured diagnostics, and cleans up in reverse dependency order honoring DI disposal ownership', async () => {
    const events: BootstrapLogEvent[] = [];
    const lifecycle: string[] = [];

    const tokRoot = createToken<string>('res.root', 'string');
    const tokExternal = createToken<string>('res.external', 'string');
    const container = createDiContainer({ role: 'api' });
    container
      .registerFactory({
        token: tokRoot,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        disposalOwnership: 'container',
        dependencies: [],
        useFactory: () => 'owned-root',
        dispose: () => {
          lifecycle.push('dispose:res.root(container)');
        },
      })
      .registerValue({
        token: tokExternal,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        disposalOwnership: 'external',
        useValue: 'caller-owned',
      });

    const registry = createComponentRegistry();
    registry
      .register({
        id: 'cfg.root',
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        dependencies: [],
        init: () => {
          lifecycle.push('init:cfg.root');
          return container.resolve(tokRoot);
        },
        dispose: async () => {
          await container.dispose();
        },
      })
      .register({
        id: 'svc.mid',
        ownerId: 'mod.server.middleware',
        allowedRoles: ['api'],
        dependencies: ['cfg.root'],
        init: () => {
          lifecycle.push('init:svc.mid');
          throw new Error('mid init boom');
        },
      })
      .register({
        id: 'app.leaf',
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        dependencies: ['svc.mid'],
        init: () => {
          lifecycle.push('init:app.leaf');
          return 'leaf';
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
        assert.equal(err.componentId, 'svc.mid');
        assert.deepEqual(err.diagnostics?.failedComponentId, 'svc.mid');
        assert.deepEqual(err.diagnostics?.failedPhase, 'INITIALIZING');
        assert.deepEqual(err.diagnostics?.dependencyPath, ['cfg.root', 'svc.mid']);
        assert.deepEqual(err.diagnostics?.blockedDependents, ['app.leaf']);
        assert.deepEqual(err.diagnostics?.cleanupAttemptedOrder, ['cfg.root']);
        assert.equal(err.diagnostics?.cleanupFailureCount, 0);
        return true;
      },
    );

    assert.equal(coordinator.getPhase(), 'FAILED');
    assert.deepEqual(lifecycle, ['init:cfg.root', 'init:svc.mid', 'dispose:res.root(container)']);
    assert.equal(lifecycle.includes('init:app.leaf'), false);

    const failEvt = events.find((e) => e.eventName === 'bootstrap.failed');
    assert.ok(failEvt);
    assert.equal(failEvt.componentId, 'svc.mid');
    assert.deepEqual(failEvt.dependencyPath, ['cfg.root', 'svc.mid']);
    assert.deepEqual(failEvt.blockedDependents, ['app.leaf']);

    // Duplicate execution rejected after FAILED
    await assert.rejects(
      () => coordinator.bootstrap(),
      (err: unknown) =>
        err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_ALREADY_COMPLETED',
    );
  });

  it('prevents concurrent execution of the same runtime graph instance', async () => {
    const registry = createComponentRegistry();
    registry.register({
      id: 'slow.node',
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      dependencies: [],
      init: () => new Promise((resolve) => setTimeout(() => resolve('done'), 25)),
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
    const res = await first;
    assert.equal(res.phase, 'READY');
  });

  it('cross-validates all 4 process roles and matches live API execution layers', async () => {
    const apiGraph = buildProcessDependencyGraph({
      role: 'api',
      rawEnv: { NODE_ENV: 'test', ALLOWED_ORIGINS: 'http://localhost:3000' },
    });
    assert.deepEqual(apiGraph.executionLayers, [
      ['rt.svc.config', 'rt.svc.failure-taxonomy', 'rt.svc.observability'],
      ['rt.svc.health'],
      ['rt.host.composition-root'],
    ]);
    assert.equal(
      apiGraph.nodes.every((n) => n.lifetime === 'singleton' && n.disposalOwnership === 'external'),
      true,
    );

    for (const role of ['worker', 'scheduler', 'cli'] as const) {
      const g = buildProcessDependencyGraph({ role });
      assert.equal(
        g.nodes.some((n) => n.id === 'rt.host.composition-root'),
        false,
      );
      assert.equal(
        g.nodes.some((n) => n.id === `rt.exec.${role}`),
        true,
      );
    }

    const { result } = await bootstrapApiProcess({
      rawEnv: { NODE_ENV: 'test', ALLOWED_ORIGINS: 'http://localhost:3000' },
      logger: () => undefined,
    });
    assert.deepEqual(result.executionLayers, apiGraph.executionLayers);
    assert.deepEqual(result.initOrder, apiGraph.executionOrder);
    await result.shutdown();
  });
});
