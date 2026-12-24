/**
 * DISTROVA — P3.10.11 Focused Reliability & Gap-Fill Regression Suite
 *
 * Covers verified reliability test gaps across P3.10.2–P3.10.10 without
 * modifying any upstream contract or creating duplicate engines:
 * - Boundary-sized valid collections (exact MAX_DIAGNOSTICS_ITEMS & MAX_TABA_COLLECTION_SIZE)
 * - Finding truncation honesty (truncatedFindingCount > 0 when > MAX_TABA_FINDINGS)
 * - 10x repeated determinism & deep-frozen input immutability
 * - Unsupported locale fallback ('fr' -> 'en' LTR)
 * - Per-item failure isolation on missing bilingual labels while preserving siblings
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DIAGNOSTICS_CONTRACT_VERSION,
  MAX_DIAGNOSTICS_ITEMS,
  classifyAndCorrelateExceptions,
  serializeDiagnosticsDeterministically,
} from '../src/shared/crossDomainExceptionDiagnostics.ts';
import { IntegrationSourceDomain } from '../src/shared/crossDomainIntegrationContracts.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  MAX_TABA_COLLECTION_SIZE,
  MAX_TABA_FINDINGS,
  TABA_CONTRACT_VERSION,
  assessTenantAuthorizationBoundaries,
  serializeTabaResultDeterministically,
} from '../src/shared/tenantAuthorizationBoundaryAssessment.ts';
import {
  VISIBILITY_CONTRACT_VERSION,
  buildUnifiedDistributorVisibility,
  serializeVisibilityDeterministically,
  type RawVisibilityItemInput,
} from '../src/shared/unifiedDistributorVisibility.ts';
import { VCEC_CONTRACT_VERSION } from '../src/shared/valuationCostEvidenceConsistency.ts';
import { WAREHOUSE_PERMISSIONS, type WarehouseId } from '../src/shared/warehouse.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = 'WH-A1' as WarehouseId;
const REF_TIME = '2026-12-20T12:00:00.000Z';
const FRESH_TIME = '2026-12-20T11:55:00.000Z';

function makeAuth() {
  const tenantContext: TenantContext = {
    tenantId: TENANT_A,
    isolationMode: 'strict_row_scoped',
    source: 'auth_token',
  };
  const principal: AuthPrincipal = {
    actorId: 'actor-rel-01',
    actorKind: ActorKind.HumanUser,
    tenantId: TENANT_A,
    roleIds: ['owner'],
    permissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
  };
  const warehouseAccessGrant: WarehouseAccessGrant = {
    status: 'explicit_allowlist',
    tenantId: TENANT_A,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: [WH_A1],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
  return { tenantContext, principal, warehouseAccessGrant };
}

test('P3.10.11-1: exact boundary-sized valid diagnostic collection (500 items) succeeds deterministically', () => {
  const findings = Array.from({ length: MAX_DIAGNOSTICS_ITEMS }, (_, idx) => ({
    sourceModule: 'P3_10_6_VCEC',
    sourceContractVersion: VCEC_CONTRACT_VERSION,
    originalFindingId: `vcec-b-${String(idx).padStart(4, '0')}`,
    originalCode: 'VCEC_MISSING_COST_EVIDENCE',
    sourceSeverity: 'warning',
    domain: IntegrationSourceDomain.P39CostIntelligence,
    reason: `Missing cost evidence record #${idx}.`,
  }));

  const first = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-boundary-500',
    findings,
  });
  const second = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-boundary-500',
    findings: [...findings].reverse(),
  });

  assert.equal(first.ok, true);
  assert.equal(first.status, 'DIAGNOSED');
  assert.equal(first.derivedSummaries.totalNormalizedDiagnostics, MAX_DIAGNOSTICS_ITEMS);
  assert.equal(
    serializeDiagnosticsDeterministically(first),
    serializeDiagnosticsDeterministically(second),
  );
});

test('P3.10.11-2: exact MAX_TABA_COLLECTION_SIZE (200 items) passes when clean and reports truncation honestly when > MAX_TABA_FINDINGS', () => {
  const auth = makeAuth();
  const cleanEvidence = Array.from({ length: MAX_TABA_COLLECTION_SIZE }, (_, idx) => ({
    sourceRefId: `wh-${idx}`,
    domain: IntegrationSourceDomain.P36Warehouse,
    tenantId: TENANT_A,
    warehouseId: WH_A1,
    trustClaim: 'auth_token' as const,
    observedAt: FRESH_TIME,
    isComplete: true,
  }));

  const clean = assessTenantAuthorizationBoundaries(
    {
      contractVersion: TABA_CONTRACT_VERSION,
      assessmentId: 'taba-boundary-clean',
      requestedWarehouseIds: [WH_A1],
      domainEvidence: cleanEvidence,
    },
    {
      ...auth,
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(clean.ok, true);
  assert.equal(clean.status, 'PASS');
  assert.equal(clean.truncatedFindingCount, 0);

  // Hostile 200 items each triggering multiple findings exceeds MAX_TABA_FINDINGS (200)
  const hostileEvidence = Array.from({ length: MAX_TABA_COLLECTION_SIZE }, (_, idx) => ({
    sourceRefId: `evil-${idx}`,
    domain: IntegrationSourceDomain.P37Distribution,
    tenantId: TENANT_B,
    warehouseId: WH_A1,
    custodianKind: 'vehicle' as const,
    replacesAuthority: true,
    trustClaim: 'header_unverified' as const,
    observedAt: FRESH_TIME,
    isComplete: false,
  }));
  const truncated = assessTenantAuthorizationBoundaries(
    {
      contractVersion: TABA_CONTRACT_VERSION,
      assessmentId: 'taba-boundary-trunc',
      domainEvidence: hostileEvidence,
    },
    {
      ...auth,
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(truncated.status, 'FAIL');
  assert.equal(truncated.findings.length, MAX_TABA_FINDINGS);
  assert.ok(truncated.truncatedFindingCount > 0);
});

test('P3.10.11-3: 10x repeated evaluations remain byte-for-byte deterministic with frozen inputs untouched', () => {
  const auth = makeAuth();
  const frozenTabaInput = Object.freeze({
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: 'taba-repeat-10',
    requestedWarehouseIds: Object.freeze([WH_A1]),
    domainEvidence: Object.freeze([
      Object.freeze({
        sourceRefId: 'wh-det-1',
        domain: IntegrationSourceDomain.P36Warehouse,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        trustClaim: 'auth_token' as const,
        observedAt: FRESH_TIME,
        isComplete: true,
      }),
    ]),
  });
  const frozenDiagInput = Object.freeze({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-repeat-10',
    findings: Object.freeze([
      Object.freeze({
        sourceModule: 'P3_10_6_VCEC',
        sourceContractVersion: VCEC_CONTRACT_VERSION,
        originalFindingId: 'vcec-rep-1',
        originalCode: 'VCEC_PARTIAL_VALUATION_COVERAGE',
        sourceSeverity: 'warning',
        reason: 'Partial coverage.',
      }),
    ]),
  });
  const frozenVisInput = Object.freeze({
    contractVersion: VISIBILITY_CONTRACT_VERSION,
    viewSnapshotId: 'vis-repeat-10',
    requestedRole: 'owner',
    locale: 'ur' as const,
    items: Object.freeze([
      Object.freeze({
        itemRefId: 'vis-rep-1',
        sectionId: 'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
        sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
        authoritativeModule: 'inventoryValuationEngine',
        epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
        labelEn: 'Valued',
        labelUr: 'قیمت شدہ',
        descriptionEn: 'Explicit zero.',
        descriptionUr: 'واضح صفر۔',
        rawValue: '0.00',
        valueStatus: 'EXPLICIT' as const,
        freshness: 'FRESH' as const,
        completeness: 'COMPLETE' as const,
        tenantId: TENANT_A,
        warehouseId: WH_A1,
      }),
    ]),
  });

  const baselineTaba = serializeTabaResultDeterministically(
    assessTenantAuthorizationBoundaries(frozenTabaInput, {
      ...auth,
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    }),
  );
  const baselineDiag = serializeDiagnosticsDeterministically(
    classifyAndCorrelateExceptions(frozenDiagInput),
  );
  const baselineVis = serializeVisibilityDeterministically(
    buildUnifiedDistributorVisibility(frozenVisInput, auth),
  );

  for (let i = 0; i < 10; i += 1) {
    assert.equal(
      serializeTabaResultDeterministically(
        assessTenantAuthorizationBoundaries(frozenTabaInput, {
          ...auth,
          referenceTime: REF_TIME,
          maxAgeMs: 3_600_000,
        }),
      ),
      baselineTaba,
    );
    assert.equal(
      serializeDiagnosticsDeterministically(classifyAndCorrelateExceptions(frozenDiagInput)),
      baselineDiag,
    );
    assert.equal(
      serializeVisibilityDeterministically(buildUnifiedDistributorVisibility(frozenVisInput, auth)),
      baselineVis,
    );
  }
});

test('P3.10.11-4: unsupported locale falls back to en/ltr and missing bilingual labels isolate failure per item', () => {
  const auth = makeAuth();
  const validItem: RawVisibilityItemInput = {
    itemRefId: 'ok-item-1',
    sectionId: 'INVENTORY_POSITION_AND_RECONCILIATION',
    sourceDomain: IntegrationSourceDomain.P37Distribution,
    authoritativeModule: 'inventoryReconciliationEnvelope',
    epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
    labelEn: 'On-hand',
    labelUr: 'موجودہ',
    descriptionEn: 'Verified quantity.',
    descriptionUr: 'تصدیق شدہ مقدار۔',
    rawValue: '10.000',
    valueStatus: 'EXPLICIT',
    freshness: 'FRESH',
    completeness: 'COMPLETE',
    tenantId: TENANT_A,
    warehouseId: WH_A1,
  };
  const missingUrLabelItem = {
    ...validItem,
    itemRefId: 'bad-item-missing-ur',
    labelUr: undefined,
  } as unknown as RawVisibilityItemInput;

  const res = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-locale-fallback',
      requestedRole: 'manager',
      locale: 'fr' as unknown as 'en',
      items: [missingUrLabelItem, validItem],
    },
    auth,
  );

  assert.equal(res.locale, 'en');
  assert.equal(res.dir, 'ltr');
  assert.equal(res.status, 'PARTIAL');
  assert.equal(res.rejectedItems.length, 1);

  const invSec = res.sections.find((s) => s.sectionId === 'INVENTORY_POSITION_AND_RECONCILIATION');
  assert.equal(invSec?.itemCount, 1);
  assert.equal(invSec?.items[0]?.itemRefId, 'ok-item-1');
  assert.equal(invSec?.items[0]?.executableActionAllowed, false);
});
