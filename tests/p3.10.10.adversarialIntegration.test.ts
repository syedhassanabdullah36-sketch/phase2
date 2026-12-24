/**
 * DISTROVA — P3.10.10 Adversarial Integration Verification Suite
 *
 * Verification-only end-to-end adversarial matrix exercising the real
 * P3.10.2–P3.10.9 contracts together without modifying any upstream module
 * or creating a duplicate integration engine.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DIAGNOSTICS_CONTRACT_VERSION,
  ExceptionCategory,
  adaptP3102Findings,
  adaptP3103Findings,
  adaptP3104Findings,
  adaptP3105Findings,
  adaptP3106Findings,
  adaptP3107Findings,
  classifyAndCorrelateExceptions,
  serializeDiagnosticsDeterministically,
} from '../src/shared/crossDomainExceptionDiagnostics.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  IntegrationSourceDomain,
  validateCrossDomainIntegrationEnvelope,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import {
  buildCanonicalDistrovaDependencyGraph,
  validateAndAnalyzeDependencyGraph,
} from '../src/shared/domainDependencyGraph.ts';
import { INVENTORY_PERMISSIONS } from '../src/shared/inventory.ts';
import {
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  SUPPORTED_RECONCILIATION_SOURCE_VERSIONS,
  evaluateInventoryReconciliationEnvelope,
} from '../src/shared/inventoryReconciliationEnvelope.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
} from '../src/shared/security.ts';
import type { WarehouseAccessGrant } from '../src/shared/securityTenantIsolationContracts.ts';
import {
  TABA_CONTRACT_VERSION,
  assessTenantAuthorizationBoundaries,
} from '../src/shared/tenantAuthorizationBoundaryAssessment.ts';
import {
  VISIBILITY_CONTRACT_VERSION,
  buildUnifiedDistributorVisibility,
  serializeVisibilityDeterministically,
} from '../src/shared/unifiedDistributorVisibility.ts';
import {
  SUPPORTED_VCEC_SOURCE_VERSIONS,
  VCEC_CONTRACT_VERSION,
  assessValuationCostEvidenceConsistency,
} from '../src/shared/valuationCostEvidenceConsistency.ts';
import { WAREHOUSE_PERMISSIONS, type WarehouseId } from '../src/shared/warehouse.ts';
import {
  SUPPORTED_WRCC_SOURCE_VERSIONS,
  WRCC_CONTRACT_VERSION,
  assessWarehouseReservationCustodyConsistency,
} from '../src/shared/warehouseReservationCustodyConsistency.ts';

const TENANT_A = 'tenant-alpha-01';
const TENANT_B = 'tenant-bravo-99';
const WH_A1 = 'WH-A1' as WarehouseId;
const WH_A2 = 'WH-A2' as WarehouseId;
const WH_UNAUTH = 'WH-Z9' as WarehouseId;
const REF_TIME = '2026-12-20T12:00:00.000Z';
const FRESH_TIME = '2026-12-20T11:55:00.000Z';
const STALE_TIME = '2026-12-18T00:00:00.000Z';
const FUTURE_TIME = '2026-12-22T00:00:00.000Z';
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456';

function authContext(tenantId = TENANT_A, source: 'auth_token' | 'header_unverified' = 'auth_token'): TenantContext {
  return { tenantId, isolationMode: 'strict_row_scoped', source };
}

function explicitGrant(tenantId = TENANT_A, allowed: readonly WarehouseId[] = [WH_A1]): WarehouseAccessGrant {
  return {
    status: 'explicit_allowlist',
    tenantId,
    source: 'server_verified_allowlist',
    allowedWarehouseIds: allowed,
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function unavailableGrant(tenantId = TENANT_A): WarehouseAccessGrant {
  return {
    status: 'unavailable',
    tenantId,
    source: 'unconfigured',
    allowedWarehouseIds: [],
    isPersisted: false,
    grantsWarehouseAccessByDefault: false,
  };
}

function humanPrincipal(tenantId = TENANT_A, actorKind: ActorKind = ActorKind.HumanUser): AuthPrincipal {
  return {
    actorId: 'actor-owner-01',
    actorKind,
    tenantId,
    roleIds: ['owner'],
    permissions: [INVENTORY_PERMISSIONS.READ, WAREHOUSE_PERMISSIONS.READ],
  };
}

test('SC-01 & SC-02: cross-tenant injection and MW-GAP-10 unauthorized warehouse access fail closed end-to-end', () => {
  const ire = evaluateInventoryReconciliationEnvelope(
    {
      envelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
      envelopeId: 'ire-sc01',
      tenantId: TENANT_A,
      warehouseId: WH_UNAUTH,
      productId: 'PROD-1',
      distributionEvidence: {
        provenance: {
          sourceRefId: 'dist-1',
          schemaVersion: SUPPORTED_RECONCILIATION_SOURCE_VERSIONS.distribution[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        tenantId: TENANT_B,
        warehouseId: WH_UNAUTH,
        reportStatus: 'reconciled_advisory',
        conservationVerified: true,
        unresolvedDiscrepancyCount: 0,
      },
    },
    {
      tenantContext: authContext(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(ire.classification, 'INCONSISTENT');

  const taba = assessTenantAuthorizationBoundaries(
    {
      contractVersion: TABA_CONTRACT_VERSION,
      assessmentId: 'taba-sc01',
      claimedHeaderTenantId: TENANT_B,
      requestedWarehouseIds: [WH_UNAUTH],
      domainEvidence: [
        {
          sourceRefId: 'ev-cross',
          domain: IntegrationSourceDomain.P39CostIntelligence,
          tenantId: TENANT_B,
          warehouseId: WH_UNAUTH,
          trustClaim: 'header_unverified',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(taba.status, 'FAIL');

  const unavailWrcc = assessWarehouseReservationCustodyConsistency(
    {
      contractVersion: WRCC_CONTRACT_VERSION,
      assessmentId: 'wrcc-sc02',
      tenantId: TENANT_A,
      declaredWarehouseId: WH_A1,
    },
    {
      tenantContext: authContext(TENANT_A),
      warehouseAccessGrant: unavailableGrant(TENANT_A),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.notEqual(unavailWrcc.classification, 'CONSISTENT');

  const diag = classifyAndCorrelateExceptions(
    {
      contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
      diagnosticsRunId: 'diag-sc01-02',
      findings: [
        ...adaptP3104Findings(ire.findings),
        ...adaptP3105Findings(unavailWrcc.findings),
        ...adaptP3107Findings(taba.findings),
      ],
    },
    { trustedTenantId: TENANT_A, sensitiveValues: [TENANT_B] },
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.TenantBoundary),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.AuthorizationBoundary),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.WarehouseScope),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.reason.includes(TENANT_B)),
    false,
  );
  assert.equal(diag.nonClaims.mwGap10Resolved, false);
});

test('SC-03, SC-04 & SC-05: missing P3.5 warehouseId, conflicting custody, and vehicle-as-custodian survive integration', () => {
  const wrcc = assessWarehouseReservationCustodyConsistency(
    {
      contractVersion: WRCC_CONTRACT_VERSION,
      assessmentId: 'wrcc-sc03-05',
      tenantId: TENANT_A,
      declaredWarehouseId: WH_A1,
      declaredProductId: 'PROD-1',
      warehouseEvidence: {
        provenance: {
          sourceRefId: 'wh-1',
          schemaVersion: SUPPORTED_WRCC_SOURCE_VERSIONS.warehouse[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        tenantId: TENANT_A,
        warehouseId: WH_A1,
      },
      reservationEvidence: {
        provenance: {
          sourceRefId: 'res-1',
          schemaVersion: SUPPORTED_WRCC_SOURCE_VERSIONS.reservation[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        reservationId: 'RES-1',
        tenantId: TENANT_A,
        productId: 'PROD-1',
        warehouseId: null,
      },
      custodyEvidence: {
        provenance: {
          sourceRefId: 'cust-1',
          schemaVersion: SUPPORTED_WRCC_SOURCE_VERSIONS.custody[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        custodyRecordId: 'CUST-1',
        tenantId: TENANT_A,
        locationKind: 'vehicle',
        warehouseId: WH_A2,
        productId: 'PROD-2',
        custodianKind: 'vehicle',
        vehicleRefId: 'VAN-01',
      },
    },
    {
      tenantContext: authContext(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1, WH_A2]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(wrcc.classification, 'INCONSISTENT');

  const taba = assessTenantAuthorizationBoundaries(
    {
      contractVersion: TABA_CONTRACT_VERSION,
      assessmentId: 'taba-sc03-05',
      domainEvidence: [
        {
          sourceRefId: 'res-1',
          domain: IntegrationSourceDomain.P35Reservation,
          tenantId: TENANT_A,
          warehouseId: null,
          trustClaim: 'auth_token',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
        {
          sourceRefId: 'cust-1',
          domain: IntegrationSourceDomain.P37Distribution,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          custodianKind: 'vehicle',
          trustClaim: 'auth_token',
          observedAt: FRESH_TIME,
          isComplete: true,
        },
      ],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(taba.status, 'FAIL');

  const diag = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-sc03-05',
    findings: [
      ...adaptP3105Findings(wrcc.findings),
      ...adaptP3107Findings(taba.findings),
    ],
  });
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.ReservationConsistency),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.CustodyConsistency),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.UnsupportedComparison),
    true,
  );
  assert.equal(
    diag.derivedSummaries.correlationGroups.every((g) => g.causalityProven === false),
    true,
  );
});

test('SC-06, SC-07 & SC-08: FIFO/FEFO conflation, zero-vs-unvalued, and partial valuation stay explicit', () => {
  const vcec = assessValuationCostEvidenceConsistency(
    {
      contractVersion: VCEC_CONTRACT_VERSION,
      assessmentId: 'vcec-sc06-08',
      tenantId: TENANT_A,
      warehouseId: WH_A1,
      productId: 'PROD-1',
      inventoryEvidence: {
        provenance: {
          sourceRefId: 'inv-1',
          schemaVersion: SUPPORTED_VCEC_SOURCE_VERSIONS.inventory[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        productId: 'PROD-1',
        physicalQtyScaled: '10000',
        usesPhysicalFefo: true,
      },
      valuationEvidence: {
        provenance: {
          sourceRefId: 'val-1',
          schemaVersion: SUPPORTED_VCEC_SOURCE_VERSIONS.valuation[0],
          observedAt: FRESH_TIME,
          isComplete: true,
          verified: true,
        },
        tenantId: TENANT_A,
        warehouseId: WH_A1,
        productId: 'PROD-1',
        currency: 'PKR',
        costingMethod: 'FIFO_FINANCIAL',
        treatedAsPhysicalFefo: true,
        coverageStatus: 'PARTIAL',
        costEvidenceState: 'UNVALUED',
        valuedQtyScaled: '6000',
        unvaluedQtyScaled: '4000',
        physicalQtyScaled: '10000',
        totalValuedPaisa: '500000',
        zeroCostAssignedToUnvaluedStock: true,
      },
    },
    {
      tenantContext: authContext(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(vcec.classification, 'INCONSISTENT');

  const diag = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-sc06-08',
    findings: adaptP3106Findings(vcec.findings),
  });
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.CostProvenance),
    true,
  );
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.ValuationCoverage),
    true,
  );

  // Unified visibility distinguishes explicit zero from unavailable
  const vis = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-sc07',
      requestedRole: 'owner',
      items: [
        {
          itemRefId: 'cost-zero',
          sectionId: 'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
          sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
          authoritativeModule: 'inventoryValuationEngine',
          epistemicKind: 'VERIFIED_OPERATIONAL_FACT',
          labelEn: 'Explicit Zero',
          labelUr: 'واضح صفر',
          descriptionEn: 'Explicit zero balance.',
          descriptionUr: 'واضح صفر بیلنس۔',
          rawValue: '0.00',
          valueStatus: 'EXPLICIT',
          freshness: 'FRESH',
          completeness: 'COMPLETE',
          tenantId: TENANT_A,
          warehouseId: WH_A1,
        },
        {
          itemRefId: 'cost-missing',
          sectionId: 'VALUATION_COVERAGE_AND_UNVALUED_STOCK',
          sourceDomain: IntegrationSourceDomain.P39CostIntelligence,
          authoritativeModule: 'inventoryValuationEngine',
          epistemicKind: 'UNSUPPORTED_OR_UNVERIFIED',
          labelEn: 'Unvalued Stock',
          labelUr: 'غیر قیمت شدہ اسٹاک',
          descriptionEn: 'Missing cost evidence.',
          descriptionUr: 'غائب لاگت شواہد۔',
          rawValue: null,
          valueStatus: 'UNAVAILABLE',
          freshness: 'UNKNOWN',
          completeness: 'UNAVAILABLE',
          tenantId: TENANT_A,
          warehouseId: WH_A1,
        },
      ],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
    },
  );
  const valSec = vis.sections.find((s) => s.sectionId === 'VALUATION_COVERAGE_AND_UNVALUED_STOCK');
  assert.equal(valSec?.renderState, 'INCOMPLETE');
  assert.equal(valSec?.items.find((i) => i.itemRefId === 'cost-zero')?.value.kind, 'EXPLICIT_ZERO');
  assert.equal(valSec?.items.find((i) => i.itemRefId === 'cost-missing')?.value.kind, 'UNAVAILABLE');
});

test('SC-09, SC-10 & SC-11: authority replacement, stale/future evidence, and unknown severity preserve honesty', () => {
  const graph = buildCanonicalDistrovaDependencyGraph();
  const graphAnalysis = validateAndAnalyzeDependencyGraph({
    ...graph,
    authorityAssignments: [
      ...graph.authorityAssignments,
      {
        authorityKey: 'inventory.posting',
        ownerDomain: 'P3_10_INTEGRATION_LAYER',
        authoritativeModule: 'fakeReplacement',
        status: 'AUTHORITATIVE',
      },
    ],
  });
  assert.equal(graphAnalysis.ok, false);

  const taba = assessTenantAuthorizationBoundaries(
    {
      contractVersion: TABA_CONTRACT_VERSION,
      assessmentId: 'taba-sc09-10',
      domainEvidence: [
        {
          sourceRefId: 'rep-1',
          domain: IntegrationSourceDomain.P36Warehouse,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          replacesAuthority: true,
          trustClaim: 'auth_token',
          observedAt: STALE_TIME,
          isComplete: false,
        },
        {
          sourceRefId: 'fut-1',
          domain: IntegrationSourceDomain.P36Warehouse,
          tenantId: TENANT_A,
          warehouseId: WH_A1,
          trustClaim: 'auth_token',
          observedAt: FUTURE_TIME,
          isComplete: true,
        },
      ],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
      referenceTime: REF_TIME,
      maxAgeMs: 3_600_000,
    },
  );
  assert.equal(taba.status, 'FAIL');

  const diag = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-sc09-11',
    findings: [
      ...adaptP3103Findings(graphAnalysis.findings),
      ...adaptP3107Findings(taba.findings),
      {
        sourceModule: 'P3_10_6_VCEC',
        sourceContractVersion: VCEC_CONTRACT_VERSION,
        originalCode: 'UNRECOGNIZED_FUTURE_CODE',
        sourceSeverity: null,
        sourceStatus: 'UNVERIFIED',
        reason: 'Unknown future finding.',
      },
    ],
  });
  const unknown = diag.rootDiagnostics.find((d) => d.originalCode === 'UNRECOGNIZED_FUTURE_CODE');
  assert.equal(unknown?.category, ExceptionCategory.UnknownUnsupported);
  assert.equal(unknown?.severity, 'UNASSIGNED');
  assert.equal(unknown?.isConfirmedFailure, false);
  assert.equal(
    diag.rootDiagnostics.some((d) => d.category === ExceptionCategory.EvidenceStale),
    true,
  );
});

test('SC-12, SC-13, SC-14 & SC-15: redaction, unverified role matrix, non-mutation, and determinism hold across stack', () => {
  const diagA = classifyAndCorrelateExceptions(
    {
      contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
      diagnosticsRunId: 'diag-sc12-15',
      findings: [
        {
          sourceModule: 'P3_10_7_TABA',
          sourceContractVersion: TABA_CONTRACT_VERSION,
          originalCode: 'TABA_TENANT_ID_SPOOFING_DETECTED',
          sourceSeverity: 'critical',
          sourceStatus: 'FAIL',
          scope: { tenantId: TENANT_B, scopeVerified: true, warehouseId: WH_A1 },
          reason: `Leak ${TENANT_B} jwt=${FAKE_JWT} Bearer secretToken123 password=pass123`,
        },
        {
          sourceModule: 'P3_10_2_CROSS_DOMAIN_CONTRACT',
          sourceContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
          originalCode: 'CDINT_MISSING_WAREHOUSE_SCOPE',
          sourceSeverity: 'warning',
          reason: 'Missing scope.',
        },
      ],
    },
    { trustedTenantId: TENANT_A, sensitiveValues: [TENANT_B] },
  );
  const diagB = classifyAndCorrelateExceptions(
    {
      contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
      diagnosticsRunId: 'diag-sc12-15',
      findings: [
        {
          sourceModule: 'P3_10_2_CROSS_DOMAIN_CONTRACT',
          sourceContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
          originalCode: 'CDINT_MISSING_WAREHOUSE_SCOPE',
          sourceSeverity: 'warning',
          reason: 'Missing scope.',
        },
        {
          sourceModule: 'P3_10_7_TABA',
          sourceContractVersion: TABA_CONTRACT_VERSION,
          originalCode: 'TABA_TENANT_ID_SPOOFING_DETECTED',
          sourceSeverity: 'critical',
          sourceStatus: 'FAIL',
          scope: { tenantId: TENANT_B, scopeVerified: true, warehouseId: WH_A1 },
          reason: `Leak ${TENANT_B} jwt=${FAKE_JWT} Bearer secretToken123 password=pass123`,
        },
      ],
    },
    { trustedTenantId: TENANT_A, sensitiveValues: [TENANT_B] },
  );
  assert.equal(serializeDiagnosticsDeterministically(diagA), serializeDiagnosticsDeterministically(diagB));
  assert.equal(diagA.rootDiagnostics.some((d) => d.reason.includes(FAKE_JWT)), false);
  assert.equal(diagA.rootDiagnostics.some((d) => d.reason.includes('secretToken123')), false);
  assert.equal(diagA.rootDiagnostics.some((d) => d.reason.includes('pass123')), false);
  assert.equal(diagA.nonClaims.isPersisted, false);
  assert.equal(diagA.nonClaims.warehousePostingEnabled, false);
  assert.equal(diagA.nonClaims.performsAutoRepairOrRetry, false);

  const visSales = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-sc13',
      requestedRole: 'salesman',
      locale: 'ur',
      items: [],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
    },
  );
  assert.equal(visSales.roleAssessment.rolePermissionMatrixVerified, false);
  assert.equal(visSales.status, 'UNSUPPORTED');
  assert.equal(visSales.dir, 'rtl');
  assert.equal(visSales.nonClaims.allowsExecutableActions, false);
  assert.equal(visSales.nonClaims.implementsDashboardUi, false);
  assert.equal(visSales.nonClaims.p35High01Resolved, false);

  const visAi = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-sc13-ai',
      requestedRole: 'owner',
      items: [],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A, ActorKind.AiAgent),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
    },
  );
  assert.equal(visAi.status, 'RESTRICTED');
  assert.equal(visAi.roleAssessment.overallStatus, 'DENIED');

  // Verify repeated serialization stability on visibility model
  const visSalesRepeat = buildUnifiedDistributorVisibility(
    {
      contractVersion: VISIBILITY_CONTRACT_VERSION,
      viewSnapshotId: 'vis-sc13',
      requestedRole: 'salesman',
      locale: 'ur',
      items: [],
    },
    {
      tenantContext: authContext(TENANT_A),
      principal: humanPrincipal(TENANT_A),
      warehouseAccessGrant: explicitGrant(TENANT_A, [WH_A1]),
    },
  );
  assert.equal(
    serializeVisibilityDeterministically(visSales),
    serializeVisibilityDeterministically(visSalesRepeat),
  );
});

test('SC-16: all P3.10.2–P3.10.9 contracts fail closed on malformed, cyclic, polluted, and accessor-trapped inputs', () => {
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;

  let accessorTriggered = false;
  const trapped: Record<string, unknown> = {};
  Object.defineProperty(trapped, 'boom', {
    enumerable: true,
    get() {
      accessorTriggered = true;
      return 'nope';
    },
  });

  const hostileInputs: readonly unknown[] = [null, undefined, 'str', 42, polluted, cyclic, trapped];
  for (const h of hostileInputs) {
    assert.equal(validateCrossDomainIntegrationEnvelope(h).ok, false);
    assert.equal(validateAndAnalyzeDependencyGraph(h).ok, false);
    assert.equal(evaluateInventoryReconciliationEnvelope(h).classification, 'INCONSISTENT');
    assert.equal(assessWarehouseReservationCustodyConsistency(h).classification, 'INCONSISTENT');
    assert.equal(assessValuationCostEvidenceConsistency(h).classification, 'INCONSISTENT');
    assert.equal(assessTenantAuthorizationBoundaries(h).status, 'FAIL');
    assert.equal(classifyAndCorrelateExceptions(h).status, 'FAIL_CLOSED');
    assert.equal(buildUnifiedDistributorVisibility(h).status, 'FAIL_CLOSED');
  }
  assert.equal(accessorTriggered, false);

  // Confirm adaptP3102Findings handles live rejected envelope findings cleanly
  const p3102Bad = validateCrossDomainIntegrationEnvelope(polluted);
  const adapted = adaptP3102Findings(p3102Bad.findings);
  assert.ok(adapted.length > 0);
  const diag = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-sc16',
    findings: adapted,
  });
  assert.equal(diag.ok, true);
  assert.equal(diag.rootDiagnostics.every((d) => d.category === ExceptionCategory.ContractIncompatible), true);
});
