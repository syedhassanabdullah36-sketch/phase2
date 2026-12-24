/**
 * P3.10.2 — Focused & Adversarial Tests for Cross-Domain Integration Contracts.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  CrossDomainIntegrationFindingCode,
  DomainPayloadRefKind,
  INTEGRATED_DOMAIN_AUTHORITIES,
  IntegrationSourceDomain,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  serializeCrossDomainIntegrationForJson,
  validateCrossDomainIntegrationEnvelope,
  validateCrossDomainIntegrationEnvelopes,
  type RawCrossDomainIntegrationEnvelope,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from '../src/shared/costEvidenceContracts.ts';
import { EvidenceCondition } from '../src/shared/planningContracts.ts';
import type { TenantContext, TenantId } from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import type { WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-p3102-alpha' as TenantId;
const TENANT_B = 'tenant-p3102-beta' as TenantId;
const WH_1 = 'wh-p3102-01' as WarehouseId;
const WH_2 = 'wh-p3102-02' as WarehouseId;

const REF_TIME = '2026-12-23T12:00:00.000Z';
const T_EFF = '2026-12-23T10:00:00.000Z';
const T_OBS = '2026-12-23T11:00:00.000Z';
const T_REC = '2026-12-23T11:30:00.000Z';
const MAX_AGE_MS = 7_200_000; // 2 hours

const TRUSTED_A: TenantContext = Object.freeze({
  tenantId: TENANT_A,
  isolationMode: 'strict_row_scoped',
  source: 'auth_token',
});

const GRANT_WH1: WarehouseAccessGrant = Object.freeze({
  status: 'explicit_allowlist',
  tenantId: TENANT_A,
  source: 'server_verified_allowlist',
  allowedWarehouseIds: Object.freeze([WH_1]),
  isPersisted: false,
  grantsWarehouseAccessByDefault: false,
});

function makeValidEnvelope(
  overrides: Partial<RawCrossDomainIntegrationEnvelope> = {},
): RawCrossDomainIntegrationEnvelope {
  return {
    contractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    envelopeId: 'env-p3102-001',
    tenantId: TENANT_A,
    warehouseScope: { status: 'EXPLICIT_SCOPED', warehouseIds: [WH_1] },
    sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
    sourceAuthority: INTEGRATED_DOMAIN_AUTHORITIES[IntegrationSourceDomain.P39CostIntelligence],
    sourceReference: {
      sourceRefId: 'src-val-001',
      sourceSchemaVersion: 'p3.9.8.v1',
      snapshotId: 'snap-001',
      ledgerSequence: '42',
      condition: EvidenceCondition.Verified,
    },
    identity: {
      productId: 'sku-tea-01',
      baseUnitId: 'unit-case',
      batchId: 'BATCH-2026-01',
    },
    temporal: {
      effectiveAt: T_EFF,
      observedAt: T_OBS,
      recordedAt: T_REC,
    },
    evidenceDimensions: {
      presence: 'PRESENT',
      verification: 'VERIFIED',
      completeness: 'COMPLETE',
      consistency: 'CONSISTENT',
      valuation: 'VALUED',
    },
    quantities: [
      {
        label: 'ending_valued_qty',
        state: 'PRESENT',
        scaledInteger: '10500',
        unitId: 'unit-case',
      },
      {
        label: 'reserved_qty',
        state: 'EXPLICIT_ZERO',
        scaledInteger: '0',
        unitId: 'unit-case',
      },
      {
        label: 'unvalued_qty',
        state: 'MISSING',
        scaledInteger: null,
        unitId: 'unit-case',
      },
    ],
    monetaryAmounts: [
      {
        label: 'ending_valued_amount',
        state: 'PRESENT',
        paisaInteger: '9007199254740993125', // > Number.MAX_SAFE_INTEGER
        currency: SUPPORTED_COST_CURRENCY,
      },
      {
        label: 'freight_component',
        state: 'EXPLICIT_ZERO',
        paisaInteger: '0',
        currency: SUPPORTED_COST_CURRENCY,
      },
      {
        label: 'unvalued_exposure',
        state: 'UNVALUED',
        paisaInteger: null,
        currency: SUPPORTED_COST_CURRENCY,
      },
    ],
    reconciliationRefs: [
      {
        domain: IntegrationSourceDomain.P37Distribution,
        refId: 'recon-p3712-01',
        status: 'CONSISTENT',
        expectedQtyScaled: '10500',
        observedQtyScaled: '10500',
        deltaQtyScaled: '0',
      },
    ],
    domainPayloadRef: {
      refKind: DomainPayloadRefKind.P39InventoryValuation,
      schemaVersion: 'p3.9.8.v1',
      payloadRefId: 'val-payload-001',
      digestSha256Hex: 'a'.repeat(64),
      isPersisted: false,
    },
    limitations: ['CALLER_SUPPLIED_ONLY', 'NO_LIVE_DATABASE_BACKING'],
    ...overrides,
  };
}

function hasCode(
  findings: readonly { code: CrossDomainIntegrationFindingCode }[],
  code: CrossDomainIntegrationFindingCode,
): boolean {
  return findings.some((f) => f.code === code);
}

test('P3.10.2-1: Accepts valid envelope, preserves BigInt & missing-vs-zero semantics, deep-freezes, and guarantees non-claims', () => {
  const input = makeValidEnvelope();
  const res = validateCrossDomainIntegrationEnvelope(input, {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });

  assert.equal(res.ok, true, JSON.stringify(res.findings));
  assert.ok(res.envelope);
  assert.equal(res.envelope.contractVersion, 'p3.10.2.v1');
  assert.equal(res.envelope.evidenceDimensions.authorization, 'AUTHORIZED');
  assert.equal(res.envelope.evidenceDimensions.freshness, 'FRESH');
  assert.equal(res.envelope.evidenceDimensions.valuation, 'VALUED');

  // Exact BigInt string preservation (> Number.MAX_SAFE_INTEGER)
  const moneyPresent = res.envelope.monetaryAmounts.find((m) => m.label === 'ending_valued_amount');
  assert.equal(moneyPresent?.paisaInteger, '9007199254740993125');
  const moneyZero = res.envelope.monetaryAmounts.find((m) => m.label === 'freight_component');
  assert.equal(moneyZero?.isExplicitZero, true);
  assert.equal(moneyZero?.paisaInteger, '0');
  const moneyUnvalued = res.envelope.monetaryAmounts.find((m) => m.label === 'unvalued_exposure');
  assert.equal(moneyUnvalued?.state, 'UNVALUED');
  assert.equal(moneyUnvalued?.paisaInteger, null);
  assert.equal(moneyUnvalued?.isExplicitZero, false);

  const qtyMissing = res.envelope.quantities.find((q) => q.label === 'unvalued_qty');
  assert.equal(qtyMissing?.state, 'MISSING');
  assert.equal(qtyMissing?.scaledInteger, null);
  assert.equal(qtyMissing?.isExplicitZero, false);

  // Explicit non-claims & preserved open blockers/gaps
  assert.deepEqual(res.nonClaims, CROSS_DOMAIN_INTEGRATION_NON_CLAIMS);
  assert.equal(res.nonClaims.isPersisted, false);
  assert.equal(res.nonClaims.isFinancialPosting, false);
  assert.equal(res.nonClaims.replacesUpstreamAuthority, false);
  assert.ok(res.openBlockers.includes('WAREHOUSE_POSTING_DISABLED'));
  assert.ok(res.openBlockers.includes('P3_5_HIGH_01_UNRESOLVED'));
  assert.ok(
    res.envelope.unsupportedSourceGaps.includes(
      'P3_5_RESERVATION_IDENTITY_LACKS_FIRST_CLASS_WAREHOUSE_ID',
    ),
  );
  assert.equal(PRESERVED_OPEN_BLOCKERS.length >= 10, true);
  assert.equal(UNSUPPORTED_SOURCE_FIELDS_AND_GAPS.length >= 5, true);

  // Deep-frozen output rejects mutation attempts
  assert.equal(Object.isFrozen(res), true);
  assert.equal(Object.isFrozen(res.envelope), true);
  assert.throws(() => {
    (res.envelope as unknown as { contractVersion: string }).contractVersion = 'tampered';
  }, TypeError);

  // Strict determinism across repeated evaluations
  const res2 = validateCrossDomainIntegrationEnvelope(input, {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.deepEqual(
    serializeCrossDomainIntegrationForJson(res),
    serializeCrossDomainIntegrationForJson(res2),
  );
});

test('P3.10.2-2: Rejects missing, untrusted, and cross-tenant contexts', () => {
  const missing = validateCrossDomainIntegrationEnvelope(makeValidEnvelope(), {
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(missing.ok, false);
  assert.ok(hasCode(missing.findings, CrossDomainIntegrationFindingCode.MissingTenantContext));

  const untrusted = validateCrossDomainIntegrationEnvelope(makeValidEnvelope(), {
    tenantContext: { tenantId: TENANT_A, isolationMode: 'strict_row_scoped', source: 'header_unverified' },
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(untrusted.ok, false);
  assert.ok(hasCode(untrusted.findings, CrossDomainIntegrationFindingCode.UntrustedTenantContext));

  const crossTenant = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({ tenantId: TENANT_B }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(crossTenant.ok, false);
  assert.ok(hasCode(crossTenant.findings, CrossDomainIntegrationFindingCode.CrossTenantReference));
});

test('P3.10.2-3: Fails closed on absent, unavailable, or unauthorized warehouse scope (MW-GAP-10)', () => {
  const notProvided = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({ warehouseScope: { status: 'NOT_PROVIDED' } }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(notProvided.ok, false);
  assert.ok(hasCode(notProvided.findings, CrossDomainIntegrationFindingCode.MissingWarehouseScope));

  const unavailableGrant = validateCrossDomainIntegrationEnvelope(makeValidEnvelope(), {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: {
      status: 'unavailable',
      tenantId: TENANT_A,
      source: 'unconfigured',
      allowedWarehouseIds: [],
      isPersisted: false,
      grantsWarehouseAccessByDefault: false,
    },
  });
  assert.equal(unavailableGrant.ok, false);
  assert.ok(
    hasCode(unavailableGrant.findings, CrossDomainIntegrationFindingCode.WarehouseAccessUnavailable),
  );

  const deniedWh = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({ warehouseScope: { status: 'EXPLICIT_SCOPED', warehouseIds: [WH_2] } }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(deniedWh.ok, false);
  assert.ok(hasCode(deniedWh.findings, CrossDomainIntegrationFindingCode.WarehouseAccessDenied));
});

test('P3.10.2-4: Rejects unsupported contract versions, domain/payload mismatches, missing source refs, and persisted claims', () => {
  const badVer = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({ contractVersion: 'p3.10.99.v1' }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badVer.ok, false);
  assert.ok(hasCode(badVer.findings, CrossDomainIntegrationFindingCode.UnsupportedContractVersion));

  const mismatch = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      sourceDomain: IntegrationSourceDomain.P38Intelligence,
      domainPayloadRef: {
        refKind: DomainPayloadRefKind.P39InventoryValuation,
        schemaVersion: 'p3.9.8.v1',
        payloadRefId: 'p-1',
        isPersisted: false,
      },
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(mismatch.ok, false);
  assert.ok(hasCode(mismatch.findings, CrossDomainIntegrationFindingCode.DomainPayloadMismatch));

  const persistedClaim = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      domainPayloadRef: {
        refKind: DomainPayloadRefKind.P39InventoryValuation,
        schemaVersion: 'p3.9.8.v1',
        payloadRefId: 'p-1',
        isPersisted: true as unknown as false,
      },
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(persistedClaim.ok, false);
  assert.ok(hasCode(persistedClaim.findings, CrossDomainIntegrationFindingCode.MalformedInput));

  const badRef = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      sourceReference: {
        sourceRefId: '',
        sourceSchemaVersion: 'p3.9.8.v1',
        condition: EvidenceCondition.Verified,
      },
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badRef.ok, false);
  assert.ok(hasCode(badRef.findings, CrossDomainIntegrationFindingCode.MissingSourceReference));
});

test('P3.10.2-5: Enforces stale/future/inconsistent temporal checks, overflow, and missing-vs-zero guards', () => {
  const stale = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      temporal: {
        effectiveAt: '2026-12-20T00:00:00.000Z',
        observedAt: '2026-12-20T01:00:00.000Z',
      },
    }),
    {
      tenantContext: TRUSTED_A,
      warehouseAccessGrant: GRANT_WH1,
      referenceTime: REF_TIME,
      maxAgeMs: MAX_AGE_MS,
    },
  );
  assert.equal(stale.ok, true);
  assert.equal(stale.envelope?.evidenceDimensions.freshness, 'STALE');
  assert.ok(hasCode(stale.findings, CrossDomainIntegrationFindingCode.StaleEvidence));

  const badOrder = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      temporal: {
        effectiveAt: '2026-12-23T12:00:00.000Z',
        observedAt: '2026-12-23T10:00:00.000Z',
      },
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(badOrder.ok, false);
  assert.ok(
    hasCode(badOrder.findings, CrossDomainIntegrationFindingCode.InconsistentTemporalOrder),
  );

  const missingCoerced = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      monetaryAmounts: [
        { label: 'unvalued_item', state: 'UNVALUED', paisaInteger: '0', currency: 'PKR' },
      ],
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(missingCoerced.ok, false);
  assert.ok(hasCode(missingCoerced.findings, CrossDomainIntegrationFindingCode.MissingVsZeroViolation));

  const overflow = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      monetaryAmounts: [
        {
          label: 'huge',
          state: 'PRESENT',
          paisaInteger: (MAX_COST_PAISA + 1n).toString(),
          currency: 'PKR',
        },
      ],
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(overflow.ok, false);
  assert.ok(hasCode(overflow.findings, CrossDomainIntegrationFindingCode.MonetaryOverflow));

  const contradiction = validateCrossDomainIntegrationEnvelope(
    makeValidEnvelope({
      evidenceDimensions: {
        presence: 'MISSING',
        verification: 'VERIFIED',
        completeness: 'COMPLETE',
        consistency: 'CONFLICTING',
        valuation: 'UNVALUED',
      },
    }),
    { tenantContext: TRUSTED_A, warehouseAccessGrant: GRANT_WH1 },
  );
  assert.equal(contradiction.ok, false);
  assert.ok(hasCode(contradiction.findings, CrossDomainIntegrationFindingCode.DimensionContradiction));
});

test('P3.10.2-6: Detects duplicate IDs, conflicting duplicate evidence, prototype pollution, and circular refs', () => {
  const e1 = makeValidEnvelope({ envelopeId: 'env-dup-1' });
  const e2 = makeValidEnvelope({
    envelopeId: 'env-dup-2',
    monetaryAmounts: [
      { label: 'ending_valued_amount', state: 'PRESENT', paisaInteger: '1', currency: 'PKR' },
    ],
  });
  const batch = validateCrossDomainIntegrationEnvelopes([e2, e1, e1], {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
    referenceTime: REF_TIME,
    maxAgeMs: MAX_AGE_MS,
  });
  assert.equal(batch.ok, false);
  assert.equal(batch.duplicateEnvelopeCount, 1);
  assert.equal(batch.conflictCount, 1);
  assert.ok(hasCode(batch.findings, CrossDomainIntegrationFindingCode.DuplicateEnvelopeId));
  assert.ok(hasCode(batch.findings, CrossDomainIntegrationFindingCode.ConflictingDuplicateEvidence));

  // Prototype pollution rejected fail-closed
  const polluted = JSON.parse(
    JSON.stringify(makeValidEnvelope()).replace('{', '{"__proto__":{"pwned":true},'),
  );
  const protoRes = validateCrossDomainIntegrationEnvelope(polluted, {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(protoRes.ok, false);
  assert.ok(hasCode(protoRes.findings, CrossDomainIntegrationFindingCode.PrototypePollutionKey));

  // Circular reference rejected fail-closed
  const cyclic = makeValidEnvelope() as unknown as Record<string, unknown>;
  cyclic.self = cyclic;
  const cyclicRes = validateCrossDomainIntegrationEnvelope(cyclic, {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(cyclicRes.ok, false);
  assert.ok(hasCode(cyclicRes.findings, CrossDomainIntegrationFindingCode.UnsafeObjectStructure));

  // Raw BigInt rejected (must use exact decimal string)
  const rawBig = makeValidEnvelope({
    monetaryAmounts: [
      {
        label: 'raw',
        state: 'PRESENT',
        paisaInteger: 100n as unknown as string,
        currency: 'PKR',
      },
    ],
  });
  const rawBigRes = validateCrossDomainIntegrationEnvelope(rawBig, {
    tenantContext: TRUSTED_A,
    warehouseAccessGrant: GRANT_WH1,
  });
  assert.equal(rawBigRes.ok, false);
  assert.ok(hasCode(rawBigRes.findings, CrossDomainIntegrationFindingCode.UnsafeObjectStructure));
});
