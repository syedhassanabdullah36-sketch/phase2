import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { validateDi } from '../scripts/verify-di.mjs';
import {
  bootstrapApiProcess,
  bootstrapProcess,
  buildProcessContainer,
  createDiContainer,
  createTestDiContainer,
  createToken,
  DiError,
  RUNTIME_TOKENS,
  RuntimeBootstrapError,
} from '../server/runtime/index.ts';

const ROOT = process.cwd();

class ClockAdapter {
  readonly label: string;
  constructor(prefix: string, separator: string) {
    this.label = `${prefix}${separator}clock`;
  }
}

describe('F2.03 dependency injection & component registration', () => {
  it('passes the live DI validator and catches forbidden overrides, unknown owners, and extra roots', () => {
    const live = validateDi({ root: ROOT });
    assert.equal(live.ok, true, live.errors.join('\n'));
    assert.equal(live.stats.diFilesChecked, 3);
    assert.equal(live.stats.compositionRootWired, true);
    assert.equal(live.stats.rolesCovered, 4);
    assert.ok(live.stats.ownersVerified >= 4);
    assert.equal(live.stats.outsideContainerCalls, 0);
    assert.equal(live.stats.f202Ok, true);
    assert.equal(live.stats.f201Ok, true);
    assert.equal(live.stats.rtEx01Preserved, true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distrova-f203-'));
    try {
      const filesToCopy = [
        'docs/runtime-architecture-registry.json',
        'docs/module-ownership-registry.json',
        'server.ts',
        'server/events/eventBus.ts',
        'server/runtime/types.ts',
        'server/runtime/bootstrap.ts',
        'server/runtime/container.ts',
        'server/runtime/compositionRoot.ts',
        'server/runtime/index.ts',
      ];
      for (const rel of filesToCopy) {
        const dest = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(ROOT, rel), dest);
      }

      // Inject forbidden test override, unknown ownerId, and a second root outside server/runtime/
      const compPath = path.join(tmpRoot, 'server/runtime/compositionRoot.ts');
      const mutatedComp = fs
        .readFileSync(compPath, 'utf8')
        .replace("ownerId: 'mod.server.health'", "ownerId: 'mod.server.ghost'")
        .concat('\n// probe: createTestDiContainer({ role: "api" });\n');
      fs.writeFileSync(compPath, mutatedComp, 'utf8');

      const roguePath = path.join(tmpRoot, 'server/rogueContainer.ts');
      fs.writeFileSync(roguePath, "export const x = () => createDiContainer({ role: 'api' });\n", 'utf8');

      const failed = validateDi({ root: tmpRoot });
      assert.equal(failed.ok, false);
      assert.equal(
        failed.errors.some((e: string) => e.includes('must never use createTestDiContainer')),
        true,
      );
      assert.equal(
        failed.errors.some((e: string) => e.includes('unknown F1.04 ownerId "mod.server.ghost"')),
        true,
      );
      assert.equal(
        failed.errors.some((e: string) => e.includes('server/rogueContainer.ts')),
        true,
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('validates typed tokens and enforces explicit constructor/factory injection without service locator access', () => {
    assert.throws(
      () => createToken<string>('Bad Token!', 'Invalid'),
      (err: unknown) => err instanceof DiError && err.code === 'DI_INVALID_TOKEN',
    );
    assert.throws(
      () => createToken<string>('svc.empty', '   '),
      (err: unknown) => err instanceof DiError && err.code === 'DI_INVALID_TOKEN',
    );

    const prefixToken = createToken<string>('cfg.prefix', 'string');
    const sepToken = createToken<string>('cfg.sep', 'string');
    const secretUndeclared = createToken<string>('cfg.undeclared', 'string');
    const clockToken = createToken<ClockAdapter>('svc.clock', 'ClockAdapter');

    const container = createDiContainer({ role: 'api' });
    container
      .registerValue({
        token: prefixToken,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        useValue: 'distrova',
      })
      .registerValue({
        token: sepToken,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        useValue: ':',
      })
      .registerValue({
        token: secretUndeclared,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        useValue: 'hidden',
      })
      .registerClass({
        token: clockToken,
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [prefixToken, sepToken],
        useClass: ClockAdapter,
        createArgs: (deps): [string, string] => [deps.get(prefixToken), deps.get(sepToken)],
      });

    const clock = container.resolve(clockToken);
    assert.equal(clock.label, 'distrova:clock');

    // Attempt to read an undeclared dependency inside a factory (blocks service-locator misuse)
    const sneakToken = createToken<string>('svc.sneak', 'string');
    const sneakContainer = createDiContainer({ role: 'api' });
    sneakContainer
      .registerValue({
        token: secretUndeclared,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        useValue: 'hidden',
      })
      .registerFactory({
        token: sneakToken,
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [],
        useFactory: (deps) => deps.get(secretUndeclared),
      });

    assert.throws(
      () => sneakContainer.resolve(sneakToken),
      (err: unknown) => err instanceof DiError && err.code === 'DI_UNDECLARED_DEPENDENCY',
    );
  });

  it('rejects missing, duplicate, ownership-conflict, unknown-owner, self-ref, and circular registrations', () => {
    const tokA = createToken<number>('node.a', 'number');
    const tokB = createToken<number>('node.b', 'number');
    const tokMissing = createToken<number>('node.missing', 'number');

    const cDup = createDiContainer({ role: 'api' });
    cDup.registerValue({
      token: tokA,
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      useValue: 1,
    });
    assert.throws(
      () =>
        cDup.registerValue({
          token: tokA,
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 2,
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_DUPLICATE_TOKEN',
    );
    assert.throws(
      () =>
        cDup.registerValue({
          token: tokA,
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 3,
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_OWNERSHIP_CONFLICT',
    );

    const cOwner = createDiContainer({
      role: 'api',
      allowedOwners: new Set(['mod.server.config']),
    });
    assert.throws(
      () =>
        cOwner.registerValue({
          token: tokA,
          ownerId: 'mod.server.unregistered',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 1,
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_INVALID_OWNER',
    );

    const cMissing = createDiContainer({ role: 'api' });
    cMissing.registerFactory({
      token: tokA,
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      dependencies: [tokMissing],
      useFactory: (deps) => deps.get(tokMissing),
    });
    assert.throws(
      () => cMissing.validate(),
      (err: unknown) => err instanceof DiError && err.code === 'DI_MISSING_REGISTRATION',
    );

    const cSelf = createDiContainer({ role: 'api' });
    assert.throws(
      () =>
        cSelf.registerFactory({
          token: tokA,
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          dependencies: [tokA],
          useFactory: () => 1,
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_CIRCULAR_DEPENDENCY',
    );

    const cCycle = createDiContainer({ role: 'api' });
    cCycle
      .registerFactory({
        token: tokA,
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [tokB],
        useFactory: () => 1,
      })
      .registerFactory({
        token: tokB,
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [tokA],
        useFactory: () => 2,
      });
    assert.throws(
      () => cCycle.validate(),
      (err: unknown) =>
        err instanceof DiError &&
        err.code === 'DI_CIRCULAR_DEPENDENCY' &&
        err.message.includes('node.a -> node.b -> node.a'),
    );
  });

  it('guarantees singleton, scoped, and transient instance identity across containers and scopes', () => {
    const singletonTok = createToken<{ readonly id: number }>('life.singleton', 'Obj');
    const scopedTok = createToken<{ readonly id: number; readonly singletonId: number }>(
      'life.scoped',
      'Obj',
    );
    const transientTok = createToken<{ readonly id: number; readonly scopedId: number }>(
      'life.transient',
      'Obj',
    );

    const makeContainer = () => {
      let seq = 0;
      const nextId = () => {
        seq += 1;
        return seq;
      };
      const c = createDiContainer({ role: 'api' });
      c.registerFactory({
        token: singletonTok,
        ownerId: 'mod.server.config',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [],
        useFactory: () => ({ id: nextId() }),
      })
        .registerFactory({
          token: scopedTok,
          ownerId: 'mod.server.middleware',
          allowedRoles: ['api'],
          lifetime: 'scoped',
          dependencies: [singletonTok],
          useFactory: (deps) => ({ id: nextId(), singletonId: deps.get(singletonTok).id }),
        })
        .registerFactory({
          token: transientTok,
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          lifetime: 'transient',
          dependencies: [scopedTok],
          useFactory: (deps) => ({ id: nextId(), scopedId: deps.get(scopedTok).id }),
        });
      return c;
    };

    const c1 = makeContainer();
    const c2 = makeContainer();
    const s1 = c1.resolve(singletonTok);
    const s1Again = c1.resolve(singletonTok);
    const s2 = c2.resolve(singletonTok);

    assert.equal(Object.is(s1, s1Again), true);
    assert.equal(Object.is(s1, s2), false);

    assert.throws(
      () => c1.resolve(scopedTok),
      (err: unknown) => err instanceof DiError && err.code === 'DI_SCOPE_REQUIRED',
    );
    assert.throws(
      () => c1.resolve(transientTok),
      (err: unknown) => err instanceof DiError && err.code === 'DI_SCOPE_REQUIRED',
    );

    const scopeA = c1.createScope('req-1');
    const scopeB = c1.createScope('req-2');
    const scA1 = scopeA.resolve(scopedTok);
    const scA2 = scopeA.resolve(scopedTok);
    const scB1 = scopeB.resolve(scopedTok);

    assert.equal(Object.is(scA1, scA2), true);
    assert.equal(Object.is(scA1, scB1), false);
    assert.equal(scA1.singletonId, s1.id);
    assert.equal(scB1.singletonId, s1.id);

    const trA1 = scopeA.resolve(transientTok);
    const trA2 = scopeA.resolve(transientTok);
    assert.equal(Object.is(trA1, trA2), false);
    assert.equal(trA1.scopedId, scA1.id);
    assert.equal(trA2.scopedId, scA1.id);
  });

  it('rejects captive dependencies (shorter-lived captured by longer-lived)', () => {
    const singletonTok = createToken<string>('cap.singleton', 'string');
    const scopedTok = createToken<string>('cap.scoped', 'string');
    const transientTok = createToken<string>('cap.transient', 'string');

    // singleton -> scoped
    const c1 = createDiContainer({ role: 'api' });
    c1.registerValue({
      token: scopedTok,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'scoped',
      useValue: 'scoped',
    }).registerFactory({
      token: singletonTok,
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      dependencies: [scopedTok],
      useFactory: (deps) => deps.get(scopedTok),
    });
    assert.throws(
      () => c1.validate(),
      (err: unknown) => err instanceof DiError && err.code === 'DI_LIFETIME_MISMATCH',
    );

    // singleton -> transient
    const c2 = createDiContainer({ role: 'api' });
    c2.registerFactory({
      token: transientTok,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'transient',
      dependencies: [],
      useFactory: () => 't',
    }).registerFactory({
      token: singletonTok,
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      dependencies: [transientTok],
      useFactory: (deps) => deps.get(transientTok),
    });
    assert.throws(
      () => c2.validate(),
      (err: unknown) => err instanceof DiError && err.code === 'DI_LIFETIME_MISMATCH',
    );

    // scoped -> transient
    const c3 = createDiContainer({ role: 'api' });
    c3.registerFactory({
      token: transientTok,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'transient',
      dependencies: [],
      useFactory: () => 't',
    }).registerFactory({
      token: scopedTok,
      ownerId: 'mod.server.entry',
      allowedRoles: ['api'],
      lifetime: 'scoped',
      dependencies: [transientTok],
      useFactory: (deps) => deps.get(transientTok),
    });
    assert.throws(
      () => c3.validate(),
      (err: unknown) => err instanceof DiError && err.code === 'DI_LIFETIME_MISMATCH',
    );
  });

  it('enforces strict process-role isolation across api, worker, scheduler, and cli', async () => {
    const apiContainer = buildProcessContainer({
      role: 'api',
      rawEnv: { NODE_ENV: 'test', ALLOWED_ORIGINS: 'http://localhost:3000' },
    });
    assert.equal(apiContainer.has(RUNTIME_TOKENS.apiApp), true);
    assert.equal(apiContainer.has(RUNTIME_TOKENS.workerExec), false);
    assert.equal(apiContainer.has(RUNTIME_TOKENS.schedulerExec), false);
    assert.equal(apiContainer.has(RUNTIME_TOKENS.cliExec), false);

    // Cross-role dependency rejected during validation
    const crossRole = createDiContainer({ role: 'api' });
    const workerOnly = createToken<string>('role.worker-only', 'string');
    const apiConsumer = createToken<string>('role.api-consumer', 'string');
    crossRole
      .registerValue({
        token: workerOnly,
        ownerId: 'mod.server.entry',
        allowedRoles: ['worker'],
        lifetime: 'singleton',
        useValue: 'w',
      })
      .registerFactory({
        token: apiConsumer,
        ownerId: 'mod.server.entry',
        allowedRoles: ['api'],
        lifetime: 'singleton',
        dependencies: [workerOnly],
        useFactory: (deps) => deps.get(workerOnly),
      });
    assert.throws(
      () => crossRole.validate(),
      (err: unknown) => err instanceof DiError && err.code === 'DI_ROLE_MISMATCH',
    );

    for (const role of ['worker', 'scheduler', 'cli'] as const) {
      const roleContainer = buildProcessContainer({ role });
      assert.equal(roleContainer.has(RUNTIME_TOKENS.apiApp), false);
      await assert.rejects(
        () => bootstrapProcess({ role, logger: () => undefined }),
        (err: unknown) =>
          err instanceof RuntimeBootstrapError && err.code === 'BOOTSTRAP_ROLE_NOT_IMPLEMENTED',
      );
    }
  });

  it('enforces disposal ownership, LIFO order, redacted error isolation, and zero double disposal', async () => {
    const events: string[] = [];
    const fakeSecret = ['f203', 'tok', 'synthetic'].join('_');
    const rootTok = createToken<string>('disp.root', 'string');
    const scopedTok = createToken<string>('disp.scoped', 'string');
    const externalTok = createToken<string>('disp.external', 'string');

    const c = createDiContainer({ role: 'api' });
    assert.throws(
      () =>
        c.registerValue({
          token: externalTok,
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          disposalOwnership: 'external',
          useValue: 'ext',
          dispose: () => undefined,
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_INVALID_REGISTRATION',
    );

    c.registerFactory({
      token: rootTok,
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      disposalOwnership: 'container',
      dependencies: [],
      useFactory: () => 'root-res',
      dispose: () => {
        events.push('dispose:root');
      },
    }).registerFactory({
      token: scopedTok,
      ownerId: 'mod.server.middleware',
      allowedRoles: ['api'],
      lifetime: 'scoped',
      disposalOwnership: 'container',
      dependencies: [rootTok],
      useFactory: () => 'scoped-res',
      dispose: () => {
        events.push('dispose:scoped');
        throw new Error(`dispose failed password=${fakeSecret}`);
      },
    });

    c.resolve(rootTok);
    const scope1 = c.createScope('s1');
    scope1.resolve(scopedTok);
    const scope2 = c.createScope('s2');
    scope2.resolve(scopedTok);

    // Pre-dispose scope2 directly; container.dispose() must NOT dispose it a second time
    const s2Report = await scope2.dispose();
    assert.deepEqual(s2Report.attemptedOrder, ['disp.scoped']);
    assert.equal(s2Report.failures.length, 1);
    assert.equal(s2Report.failures[0].message.includes(fakeSecret), false);

    assert.throws(
      () => scope2.resolve(scopedTok),
      (err: unknown) => err instanceof DiError && err.code === 'DI_DISPOSED',
    );

    const [repA, repB] = await Promise.all([c.dispose(), c.dispose()]);
    assert.deepEqual(repA, repB);
    assert.deepEqual(repA.attemptedOrder, ['disp.scoped', 'disp.root']);
    assert.deepEqual(events, ['dispose:scoped', 'dispose:scoped', 'dispose:root']);

    const repAgain = await c.dispose();
    assert.deepEqual(repAgain, repA);
    assert.deepEqual(events, ['dispose:scoped', 'dispose:scoped', 'dispose:root']);

    assert.throws(
      () => c.resolve(rootTok),
      (err: unknown) => err instanceof DiError && err.code === 'DI_DISPOSED',
    );
  });

  it('forbids overrides in production containers while supporting isolated test overrides and container locking', () => {
    const tok = createToken<string>('ovr.service', 'string');

    const prod = createDiContainer({ role: 'api' });
    prod.registerValue({
      token: tok,
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      useValue: 'real',
    });
    assert.throws(
      () =>
        prod.overrideValue({
          token: tok,
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 'fake',
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_INVALID_OVERRIDE',
    );
    assert.equal(prod.resolve(tok), 'real');
    assert.equal(prod.isLocked(), true);
    assert.throws(
      () =>
        prod.registerValue({
          token: createToken<string>('ovr.late', 'string'),
          ownerId: 'mod.server.config',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 'late',
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_CONTAINER_LOCKED',
    );

    const testContainer = createTestDiContainer({ role: 'api' });
    testContainer.registerValue({
      token: tok,
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      useValue: 'real',
    });
    assert.throws(
      () =>
        testContainer.overrideValue({
          token: tok,
          ownerId: 'mod.server.entry',
          allowedRoles: ['api'],
          lifetime: 'singleton',
          useValue: 'bad-owner',
        }),
      (err: unknown) => err instanceof DiError && err.code === 'DI_OWNERSHIP_CONFLICT',
    );
    testContainer.overrideValue({
      token: tok,
      ownerId: 'mod.server.config',
      allowedRoles: ['api'],
      lifetime: 'singleton',
      useValue: 'stubbed',
    });
    assert.equal(testContainer.resolve(tok), 'stubbed');
    assert.equal(prod.resolve(tok), 'real');
  });

  it('integrates with F2.02 bootstrapApiProcess preserving deterministic initOrder and clean shutdown', async () => {
    const { env, app, result } = await bootstrapApiProcess({
      rawEnv: { NODE_ENV: 'test', ALLOWED_ORIGINS: 'http://localhost:3000' },
      correlationId: 'corr-f203-api-001',
      logger: () => undefined,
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
    const report = await result.shutdown();
    assert.equal(report.failures.length, 0);
  });
});
