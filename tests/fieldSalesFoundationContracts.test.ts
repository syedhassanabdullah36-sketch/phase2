/**
 * P10.01 — Domain Foundation, Identifiers & Shared Invariants Adversarial Tests.
 *
 * Covers:
 * - Distinct branded identifier enforcement & prefix validation.
 * - Missing/unverified tenant context & cross-tenant rejection.
 * - Temporal & bi-temporal validity, edge cases (open-ended, leap day),
 *   and historical immutability append guards.
 * - Concurrency/version token format, monotonicity & non-AI actor guards.
 * - Correlation, causation & idempotency identifier validation.
 * - External source-domain reference preservation (P5/P6/P8/P9/P11).
 * - Closed-set lifecycle transitions & terminal locks.
 * - Pagination & allow-listed filter validation.
 * - Hostile inputs, non-claims, static purity, and barrel isolation.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  P10_ENTITY_ID_PREFIXES,
  P10_FOUNDATION_CONTRACT_VERSION,
  P10_FOUNDATION_NON_CLAIMS,
  P10_MAX_PAGE_LIMIT,
  P10ErrorCode,
  P10SourceDomain,
  asP10BeatId,
  asP10CausationId,
  asP10CorrelationId,
  asP10IdempotencyKey,
  asP10IsoUtcTimestamp,
  asP10RecordId,
  asP10TerritoryId,
  asP10VersionToken,
  type P10BeatId,
  type P10BiTemporalMetadata,
  type P10ConcurrencyMetadata,
  type P10TerritoryId,
} from '../src/shared/fieldSalesFoundationContracts.ts';
import {
  validateP10BiTemporalMetadata,
  validateP10ConcurrencyMetadata,
  validateP10ExternalEntityRef,
  validateP10FilterCriteria,
  validateP10FoundationNonClaims,
  validateP10HistoricalRevisionAppend,
  validateP10Identifier,
  validateP10LifecycleTransition,
  validateP10PaginationRequest,
  validateP10TenantContext,
  validateP10TenantScopedRef,
  validateP10TraceContext,
  validateP10ValidTimeRange,
} from '../src/shared/fieldSalesFoundationValidators.ts';
import { ActorKind, type ActorId, type TenantId } from '../src/shared/security.ts';

const TENANT_A: TenantId = 'tenant-alpha-01';
const TENANT_B: TenantId = 'tenant-beta-02';
const ACTOR_HUMAN: ActorId = 'actor-field-mgr-01';

function makeBiTemporal(overrides: Partial<P10BiTemporalMetadata> = {}): P10BiTemporalMetadata {
  return {
    recordId: asP10RecordId('prec_0001'),
    tenantId: TENANT_A,
    validTime: {
      validFromUtc: asP10IsoUtcTimestamp('2026-12-01T00:00:00Z'),
      validToUtc: null,
    },
    transactionTime: {
      recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T00:05:00Z'),
      supersededAtUtc: null,
      isCurrentRevision: true,
    },
    revisionNumber: 1,
    supersedesRecordId: null,
    ...overrides,
  };
}

function makeConcurrency(overrides: Partial<P10ConcurrencyMetadata> = {}): P10ConcurrencyMetadata {
  return {
    schemaVersion: P10_FOUNDATION_CONTRACT_VERSION,
    aggregateVersion: 1,
    versionToken: asP10VersionToken('v1:abcdef01'),
    updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T00:05:00Z'),
    updatedByActorId: ACTOR_HUMAN,
    actorKind: ActorKind.HumanUser,
    ...overrides,
  };
}

// Compile-time check: distinct branded IDs must NOT be assignable to each other
type IsAssignable<From, To> = From extends To ? true : false;
const _territoryToBeat: IsAssignable<P10TerritoryId, P10BeatId> = false;
const _beatToTerritory: IsAssignable<P10BeatId, P10TerritoryId> = false;
void _territoryToBeat;
void _beatToTerritory;

describe('P10.01 — Domain Foundation, Identifiers & Shared Invariants', () => {
  it('enforces entity-kind prefixes, safe format, and rejects type confusion on identifiers', () => {
    const validTer = asP10TerritoryId(`${P10_ENTITY_ID_PREFIXES.p10_territory}north-01`);
    const validBeat = asP10BeatId(`${P10_ENTITY_ID_PREFIXES.p10_beat}mon-01`);
    assert.equal(validateP10Identifier(validTer, 'p10_territory').ok, true);
    assert.equal(validateP10Identifier(validBeat, 'p10_beat').ok, true);

    const invalidCases: Array<[unknown, unknown, P10ErrorCode]> = [
      ['', 'p10_territory', P10ErrorCode.InvalidIdentifier],
      ['  ter_north-01  ', 'p10_territory', P10ErrorCode.InvalidIdentifier],
      ['ter_ab', 'p10_territory', P10ErrorCode.InvalidIdentifier],
      ['ter_bad\n01', 'p10_territory', P10ErrorCode.InvalidIdentifier],
      ['beat_mon-01', 'p10_territory', P10ErrorCode.EntityKindPrefixMismatch],
      [12345, 'p10_territory', P10ErrorCode.InvalidIdentifier],
      [null, 'p10_territory', P10ErrorCode.InvalidIdentifier],
      ['ter_north-01', 'p9_territory', P10ErrorCode.InvalidEntityKind],
    ];
    for (const [id, kind, code] of invalidCases) {
      const res = validateP10Identifier(id, kind);
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.ok(res.errors.some((e) => e.code === code), `Expected ${code}, got ${res.errors.map((e) => e.code).join(',')}`);
      }
    }
  });

  it('requires explicit verified tenant context and rejects cross-tenant scoped references', () => {
    assert.equal(
      validateP10TenantContext({
        tenantId: TENANT_A,
        isolationMode: 'strict_row_scoped',
        source: 'auth_token',
      }).ok,
      true,
    );

    const missingCtx = validateP10TenantContext({
      tenantId: '',
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    });
    assert.equal(missingCtx.ok, false);
    if (!missingCtx.ok) {
      assert.ok(missingCtx.errors.some((e) => e.code === P10ErrorCode.MissingTenantContext));
    }

    const unverifiedCtx = validateP10TenantContext({
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'header_unverified',
    });
    assert.equal(unverifiedCtx.ok, false);
    if (!unverifiedCtx.ok) {
      assert.ok(unverifiedCtx.errors.some((e) => e.code === P10ErrorCode.UnverifiedTenantSource));
    }

    const validRef = validateP10TenantScopedRef(
      {
        tenantId: TENANT_A,
        tenantSource: 'auth_token',
        entityKind: 'p10_territory',
        id: 'ter_central-01',
      },
      TENANT_A,
      'p10_territory',
    );
    assert.equal(validRef.ok, true);

    const crossTenant = validateP10TenantScopedRef(
      {
        tenantId: TENANT_B,
        tenantSource: 'auth_token',
        entityKind: 'p10_territory',
        id: 'ter_central-01',
      },
      TENANT_A,
      'p10_territory',
    );
    assert.equal(crossTenant.ok, false);
    if (!crossTenant.ok) {
      assert.ok(crossTenant.errors.some((e) => e.code === P10ErrorCode.CrossTenantReference));
    }

    const wrongKind = validateP10TenantScopedRef(
      {
        tenantId: TENANT_A,
        tenantSource: 'auth_token',
        entityKind: 'p10_beat',
        id: 'beat_001',
      },
      TENANT_A,
      'p10_territory',
    );
    assert.equal(wrongKind.ok, false);
    if (!wrongKind.ok) {
      assert.ok(wrongKind.errors.some((e) => e.code === P10ErrorCode.InvalidEntityKind));
      assert.ok(wrongKind.errors.some((e) => e.code === P10ErrorCode.EntityKindPrefixMismatch));
    }
  });

  it('validates UTC timestamps, half-open valid-time ranges, leap-day edge case, and bi-temporal immutability', () => {
    // Valid edge cases: open-ended and leap day
    assert.equal(
      validateP10ValidTimeRange({
        validFromUtc: '2028-02-29T00:00:00.000Z',
        validToUtc: null,
      }).ok,
      true,
    );
    assert.equal(
      validateP10ValidTimeRange({
        validFromUtc: '2026-12-01T00:00:00Z',
        validToUtc: '2026-12-01T00:00:01Z',
      }).ok,
      true,
    );

    // Invalid temporal ranges & timestamps
    const badEqual = validateP10ValidTimeRange({
      validFromUtc: '2026-12-01T00:00:00Z',
      validToUtc: '2026-12-01T00:00:00Z',
    });
    assert.equal(badEqual.ok, false);
    if (!badEqual.ok) assert.ok(badEqual.errors.some((e) => e.code === P10ErrorCode.InvalidTemporalRange));

    const badOffset = validateP10ValidTimeRange({
      validFromUtc: '2026-12-01T00:00:00+05:00',
      validToUtc: null,
    });
    assert.equal(badOffset.ok, false);
    if (!badOffset.ok) assert.ok(badOffset.errors.some((e) => e.code === P10ErrorCode.InvalidTimestamp));

    const badLeap = validateP10ValidTimeRange({
      validFromUtc: '2026-02-29T00:00:00Z',
      validToUtc: null,
    });
    assert.equal(badLeap.ok, false);
    if (!badLeap.ok) assert.ok(badLeap.errors.some((e) => e.code === P10ErrorCode.InvalidTimestamp));

    const rev1 = makeBiTemporal();
    assert.equal(validateP10BiTemporalMetadata(rev1, TENANT_A).ok, true);

    // Cross-tenant & invalid revision chains
    const badTenant = validateP10BiTemporalMetadata(makeBiTemporal({ tenantId: TENANT_B }), TENANT_A);
    assert.equal(badTenant.ok, false);
    if (!badTenant.ok) assert.ok(badTenant.errors.some((e) => e.code === P10ErrorCode.CrossTenantReference));

    const badInitialSup = validateP10BiTemporalMetadata(
      makeBiTemporal({ revisionNumber: 1, supersedesRecordId: asP10RecordId('prec_0000') }),
      TENANT_A,
    );
    assert.equal(badInitialSup.ok, false);
    if (!badInitialSup.ok) assert.ok(badInitialSup.errors.some((e) => e.code === P10ErrorCode.HistoricalRewriteForbidden));

    const badCurrentFlag = validateP10BiTemporalMetadata(
      makeBiTemporal({
        transactionTime: {
          recordedAtUtc: asP10IsoUtcTimestamp('2026-12-01T00:05:00Z'),
          supersededAtUtc: asP10IsoUtcTimestamp('2026-12-02T00:05:00Z'),
          isCurrentRevision: true,
        },
      }),
      TENANT_A,
    );
    assert.equal(badCurrentFlag.ok, false);
    if (!badCurrentFlag.ok) assert.ok(badCurrentFlag.errors.some((e) => e.code === P10ErrorCode.HistoricalRewriteForbidden));

    // Historical append: valid vs silent overwrite & regression
    const rev2Valid = makeBiTemporal({
      recordId: asP10RecordId('prec_0002'),
      revisionNumber: 2,
      supersedesRecordId: rev1.recordId,
      transactionTime: {
        recordedAtUtc: asP10IsoUtcTimestamp('2026-12-02T00:05:00Z'),
        supersededAtUtc: null,
        isCurrentRevision: true,
      },
    });
    assert.equal(validateP10HistoricalRevisionAppend(rev1, rev2Valid).ok, true);

    const overwrite = validateP10HistoricalRevisionAppend(rev1, { ...rev2Valid, recordId: rev1.recordId });
    assert.equal(overwrite.ok, false);
    if (!overwrite.ok) assert.ok(overwrite.errors.some((e) => e.code === P10ErrorCode.HistoricalRewriteForbidden));

    const skippedRev = validateP10HistoricalRevisionAppend(rev1, { ...rev2Valid, revisionNumber: 3 });
    assert.equal(skippedRev.ok, false);
    if (!skippedRev.ok) assert.ok(skippedRev.errors.some((e) => e.code === P10ErrorCode.VersionRegression));
  });

  it('validates version tokens, monotonic concurrency metadata, and rejects AI mutation stamps', () => {
    const c1 = makeConcurrency();
    assert.equal(validateP10ConcurrencyMetadata(c1).ok, true);

    const c2 = makeConcurrency({
      aggregateVersion: 2,
      versionToken: asP10VersionToken('v2:0123456789abcdef'),
      updatedAtUtc: asP10IsoUtcTimestamp('2026-12-01T01:00:00Z'),
    });
    assert.equal(validateP10ConcurrencyMetadata(c2, c1).ok, true);

    const badToken = validateP10ConcurrencyMetadata(
      makeConcurrency({ versionToken: asP10VersionToken('bad-token') }),
    );
    assert.equal(badToken.ok, false);
    if (!badToken.ok) assert.ok(badToken.errors.some((e) => e.code === P10ErrorCode.InvalidVersionToken));

    const tokenMismatch = validateP10ConcurrencyMetadata(
      makeConcurrency({ aggregateVersion: 2, versionToken: asP10VersionToken('v1') }),
    );
    assert.equal(tokenMismatch.ok, false);
    if (!tokenMismatch.ok) assert.ok(tokenMismatch.errors.some((e) => e.code === P10ErrorCode.InvalidVersionToken));

    const regression = validateP10ConcurrencyMetadata(
      makeConcurrency({ aggregateVersion: 1, versionToken: asP10VersionToken('v1') }),
      c2,
    );
    assert.equal(regression.ok, false);
    if (!regression.ok) assert.ok(regression.errors.some((e) => e.code === P10ErrorCode.VersionRegression));

    const aiStamp = validateP10ConcurrencyMetadata(
      makeConcurrency({ actorKind: ActorKind.AiAgent }),
    );
    assert.equal(aiStamp.ok, false);
    if (!aiStamp.ok) assert.ok(aiStamp.errors.some((e) => e.code === P10ErrorCode.AiActorForbidden));
  });

  it('validates trace identifiers and external source-domain references', () => {
    const validTrace = validateP10TraceContext(
      {
        correlationId: asP10CorrelationId('corr-p10-0001'),
        causationId: asP10CausationId('caus-p10-0001'),
        idempotencyKey: asP10IdempotencyKey('idem-p10-0001'),
      },
      { requireIdempotencyKey: true },
    );
    assert.equal(validTrace.ok, true);

    const selfLoop = validateP10TraceContext({
      correlationId: 'corr-p10-0001',
      causationId: 'corr-p10-0001',
      idempotencyKey: null,
    });
    assert.equal(selfLoop.ok, false);
    if (!selfLoop.ok) assert.ok(selfLoop.errors.some((e) => e.code === P10ErrorCode.InvalidCausationId));

    const missingIdem = validateP10TraceContext(
      {
        correlationId: 'corr-p10-0001',
        causationId: null,
        idempotencyKey: null,
      },
      { requireIdempotencyKey: true },
    );
    assert.equal(missingIdem.ok, false);
    if (!missingIdem.ok) assert.ok(missingIdem.errors.some((e) => e.code === P10ErrorCode.InvalidIdempotencyKey));

    const shortCorr = validateP10TraceContext({
      correlationId: 'abc',
      causationId: null,
      idempotencyKey: 'bad key with spaces',
    });
    assert.equal(shortCorr.ok, false);
    if (!shortCorr.ok) {
      assert.ok(shortCorr.errors.some((e) => e.code === P10ErrorCode.InvalidCorrelationId));
      assert.ok(shortCorr.errors.some((e) => e.code === P10ErrorCode.InvalidIdempotencyKey));
    }

    const validExt = validateP10ExternalEntityRef(
      {
        sourceDomain: P10SourceDomain.P5_PartyIdentity,
        sourceEntityType: 'Customer',
        sourceEntityId: 'cust-001',
        tenantId: TENANT_A,
        sourceContractVersion: 'p5.6.v1',
        referenceMode: 'read_only_reference',
      },
      TENANT_A,
    );
    assert.equal(validExt.ok, true);

    const badExt = validateP10ExternalEntityRef(
      {
        sourceDomain: 'P10_SelfOwned',
        sourceEntityType: '',
        sourceEntityId: 'x',
        tenantId: TENANT_B,
        sourceContractVersion: 'INVALID VER',
        referenceMode: 'override_owner',
      },
      TENANT_A,
    );
    assert.equal(badExt.ok, false);
    if (!badExt.ok) {
      const codes = new Set(badExt.errors.map((e) => e.code));
      assert.ok(codes.has(P10ErrorCode.InvalidSourceDomain));
      assert.ok(codes.has(P10ErrorCode.MissingSourceReference));
      assert.ok(codes.has(P10ErrorCode.CrossTenantReference));
      assert.ok(codes.has(P10ErrorCode.MalformedInput));
      assert.ok(codes.has(P10ErrorCode.UnsupportedValue));
    }
  });

  it('enforces closed-set lifecycle transitions, pagination, filters, non-claims, hostile inputs, purity, and barrel isolation', () => {
    assert.equal(validateP10LifecycleTransition('draft', 'active').ok, true);
    assert.equal(validateP10LifecycleTransition('active', 'superseded').ok, true);
    assert.equal(validateP10LifecycleTransition('superseded', 'active').ok, false);
    assert.equal(validateP10LifecycleTransition('archived', 'draft').ok, false);
    assert.equal(validateP10LifecycleTransition('unknown_state', 'active').ok, false);

    assert.equal(
      validateP10PaginationRequest({ limit: P10_MAX_PAGE_LIMIT, cursor: null, sortDirection: 'asc' }).ok,
      true,
    );
    assert.equal(
      validateP10PaginationRequest({ limit: P10_MAX_PAGE_LIMIT + 1, cursor: 'ab', sortDirection: 'sideways' }).ok,
      false,
    );

    const allowedFields = new Set(['status', 'territoryId']);
    assert.equal(
      validateP10FilterCriteria(
        [{ field: 'status', operator: 'in', values: ['draft', 'active'] }],
        allowedFields,
      ).ok,
      true,
    );
    const badFilter = validateP10FilterCriteria(
      [
        { field: 'secretField', operator: 'like', values: [] },
        { field: 'status', operator: 'eq', values: ['a', 'b'] },
      ],
      allowedFields,
    );
    assert.equal(badFilter.ok, false);

    // Non-claims guard
    assert.equal(validateP10FoundationNonClaims(P10_FOUNDATION_NON_CLAIMS).ok, true);
    assert.equal(
      validateP10FoundationNonClaims({ ...P10_FOUNDATION_NON_CLAIMS, isPersisted: true }).ok,
      false,
    );

    // Hostile inputs: own __proto__, getter trap (must NOT execute), symbol key, circular ref
    const protoObj: Record<string, unknown> = {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    };
    Object.defineProperty(protoObj, '__proto__', { value: { polluted: true }, enumerable: true });
    assert.equal(validateP10TenantContext(protoObj).ok, false);

    let trapFired = false;
    const getterObj = {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    };
    Object.defineProperty(getterObj, 'source', {
      enumerable: true,
      get() {
        trapFired = true;
        return 'auth_token';
      },
    });
    assert.equal(validateP10TenantContext(getterObj).ok, false);
    assert.equal(trapFired, false);

    const symObj: Record<PropertyKey, unknown> = {
      tenantId: TENANT_A,
      isolationMode: 'strict_row_scoped',
      source: 'auth_token',
    };
    symObj[Symbol('evil')] = 1;
    assert.equal(validateP10TenantContext(symObj).ok, false);

    const circ: Record<string, unknown> = {
      correlationId: 'corr-p10-0001',
      causationId: null,
      idempotencyKey: null,
    };
    circ.self = circ;
    assert.equal(validateP10TraceContext(circ).ok, false);

    // Static purity & barrel isolation
    const root = process.cwd();
    const contractsSrc = readFileSync(path.join(root, 'src/shared/fieldSalesFoundationContracts.ts'), 'utf8');
    const validatorsSrc = readFileSync(path.join(root, 'src/shared/fieldSalesFoundationValidators.ts'), 'utf8');
    const barrelSrc = readFileSync(path.join(root, 'src/shared/index.ts'), 'utf8');

    const forbidden: ReadonlyArray<{ label: string; regex: RegExp }> = [
      { label: 'Date.now', regex: /\bDate\.now\s*\(/ },
      { label: 'new Date', regex: /\bnew\s+Date\s*\(/ },
      { label: 'Math.random', regex: /\bMath\.random\s*\(/ },
      { label: 'parseFloat', regex: /\bparseFloat\s*\(/ },
      { label: 'window access', regex: /\b(globalThis\.)?window\s*(\.[A-Za-z_]|\[)/ },
      { label: 'document access', regex: /\b(globalThis\.)?document\s*(\.[A-Za-z_]|\[)/ },
      { label: 'process.env', regex: /\bprocess\.env\b/ },
      { label: 'fetch(', regex: /\bfetch\s*\(/ },
      { label: 'node:fs', regex: /node:fs/ },
    ];

    for (const [label, src] of [
      ['contracts', contractsSrc],
      ['validators', validatorsSrc],
    ] as const) {
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      for (const pat of forbidden) {
        assert.equal(pat.regex.test(codeOnly), false, `${label} must not contain ${pat.label}`);
      }
    }

    assert.equal(barrelSrc.includes('fieldSalesFoundation'), false);
  });
});
