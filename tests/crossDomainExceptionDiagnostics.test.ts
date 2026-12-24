/**
 * DISTROVA — P3.10.8 Adversarial Test Suite
 * Cross-Domain Exception Classification & Diagnostics (`p3.10.8.v1`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { AiAuthorityLevel } from '../src/shared/constants.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CrossDomainIntegrationFindingCode,
  IntegrationSourceDomain,
} from '../src/shared/crossDomainIntegrationContracts.ts';
import {
  DIAGNOSTICS_CONTRACT_VERSION,
  DIAGNOSTICS_NON_CLAIMS,
  DIAGNOSTIC_SEVERITY_PRECEDENCE,
  EXCEPTION_TAXONOMY_VERSION,
  ExceptionCategory,
  MAX_DIAGNOSTICS_ITEMS,
  SUPPORTED_EXCEPTION_CATEGORIES,
  adaptP3102Findings,
  adaptP3103Findings,
  adaptP3104Findings,
  adaptP3105Findings,
  adaptP3106Findings,
  adaptP3107Findings,
  classifyAndCorrelateExceptions,
  serializeDiagnosticsDeterministically,
  type RawDiagnosticFindingInput,
} from '../src/shared/crossDomainExceptionDiagnostics.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  DependencyGraphFindingCode,
} from '../src/shared/domainDependencyGraph.ts';
import {
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  ReconciliationEnvelopeFindingCode,
} from '../src/shared/inventoryReconciliationEnvelope.ts';
import {
  TABA_CONTRACT_VERSION,
  TabaFindingCode,
  assessTenantAuthorizationBoundaries,
} from '../src/shared/tenantAuthorizationBoundaryAssessment.ts';
import {
  VCEC_CONTRACT_VERSION,
  VcecFindingCode,
} from '../src/shared/valuationCostEvidenceConsistency.ts';
import {
  WRCC_CONTRACT_VERSION,
  WrccFindingCode,
} from '../src/shared/warehouseReservationCustodyConsistency.ts';

test('classifies all 15 supported exception categories plus explicit UNKNOWN_UNSUPPORTED fallback', () => {
  const findings: RawDiagnosticFindingInput[] = [
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.TenantIdSpoofingDetected,
      sourceSeverity: 'critical',
      sourceStatus: 'FAIL',
      domain: IntegrationSourceDomain.P36Warehouse,
      reason: 'Header tenant mismatch.',
    },
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.MissingWarehouseAuthorization,
      sourceSeverity: 'high',
      sourceStatus: 'UNVERIFIED',
      domain: IntegrationSourceDomain.P36Warehouse,
      reason: 'MW-GAP-10 grant missing.',
    },
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.WarehouseScopeEscalation,
      sourceSeverity: 'critical',
      sourceStatus: 'FAIL',
      domain: IntegrationSourceDomain.P36Warehouse,
      reason: 'Warehouse outside allowlist.',
    },
    {
      sourceModule: 'P3_10_5_WRCC',
      sourceContractVersion: WRCC_CONTRACT_VERSION,
      originalCode: WrccFindingCode.MissingReservationWarehouseIdentity,
      sourceSeverity: 'warning',
      sourceStatus: 'UNSUPPORTED',
      domain: IntegrationSourceDomain.P35Reservation,
      reason: 'Reservation lacks warehouseId.',
    },
    {
      sourceModule: 'P3_10_5_WRCC',
      sourceContractVersion: WRCC_CONTRACT_VERSION,
      originalCode: WrccFindingCode.VehicleUsedAsCustodianViolation,
      sourceSeverity: 'error',
      sourceStatus: 'INCONSISTENT',
      domain: IntegrationSourceDomain.P37Distribution,
      reason: 'Vehicle assigned as custodian.',
    },
    {
      sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
      sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
      originalCode: ReconciliationEnvelopeFindingCode.QuantityMismatch,
      sourceSeverity: 'error',
      sourceStatus: 'INCONSISTENT',
      domain: IntegrationSourceDomain.P38Intelligence,
      reason: 'Quantity mismatch across slices.',
    },
    {
      sourceModule: 'P3_10_6_VCEC',
      sourceContractVersion: VCEC_CONTRACT_VERSION,
      originalCode: VcecFindingCode.PartialValuationCoverage,
      sourceSeverity: 'warning',
      sourceStatus: 'INCOMPLETE',
      domain: IntegrationSourceDomain.P39CostIntelligence,
      reason: 'Partial valuation coverage.',
    },
    {
      sourceModule: 'P3_10_6_VCEC',
      sourceContractVersion: VCEC_CONTRACT_VERSION,
      originalCode: VcecFindingCode.TransferCostDiscontinuity,
      sourceSeverity: 'error',
      sourceStatus: 'INCONSISTENT',
      domain: IntegrationSourceDomain.P39CostIntelligence,
      reason: 'Cost continuity broken on transfer.',
    },
    {
      sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
      sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
      originalCode: ReconciliationEnvelopeFindingCode.MissingInventoryEvidence,
      sourceSeverity: 'warning',
      sourceStatus: 'INCOMPLETE',
      domain: IntegrationSourceDomain.P37Distribution,
      reason: 'Inventory evidence absent.',
    },
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.IncompleteAuthorizationEvidence,
      sourceSeverity: 'medium',
      sourceStatus: 'INCOMPLETE',
      domain: IntegrationSourceDomain.P36Warehouse,
      reason: 'Auth metadata incomplete.',
    },
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.StaleAuthorizationEvidence,
      sourceSeverity: 'medium',
      sourceStatus: 'UNVERIFIED',
      domain: IntegrationSourceDomain.P36Warehouse,
      reason: 'Auth evidence stale.',
    },
    {
      sourceModule: 'P3_10_2_CROSS_DOMAIN_CONTRACT',
      sourceContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
      originalCode: CrossDomainIntegrationFindingCode.UnsupportedContractVersion,
      sourceSeverity: 'error',
      sourceStatus: null,
      domain: null,
      reason: 'Unsupported contract version.',
    },
    {
      sourceModule: 'P3_10_3_DEPENDENCY_GRAPH',
      sourceContractVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
      originalCode: DependencyGraphFindingCode.CircularDependency,
      sourceSeverity: 'critical',
      sourceStatus: null,
      domain: null,
      reason: 'Circular dependency detected.',
    },
    {
      sourceModule: 'P3_10_7_TABA',
      sourceContractVersion: TABA_CONTRACT_VERSION,
      originalCode: TabaFindingCode.MissingReservationWarehouseId,
      sourceSeverity: 'medium',
      sourceStatus: 'UNSUPPORTED',
      domain: IntegrationSourceDomain.P35Reservation,
      reason: 'Unsupported reservation comparison.',
    },
    {
      sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
      sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
      originalCode: ReconciliationEnvelopeFindingCode.UnverifiedSourceEvidence,
      sourceSeverity: 'warning',
      sourceStatus: 'UNVERIFIED',
      domain: IntegrationSourceDomain.P38Intelligence,
      reason: 'Source evidence unverified.',
    },
    {
      sourceModule: 'P3_10_6_VCEC',
      sourceContractVersion: VCEC_CONTRACT_VERSION,
      originalCode: 'CUSTOM_UNMAPPED_EXOTIC_CODE',
      sourceSeverity: null,
      sourceStatus: 'UNKNOWN',
      domain: IntegrationSourceDomain.P39CostIntelligence,
      reason: 'Unrecognized exotic code.',
    },
  ];

  const result = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-run-all-cats',
    findings,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'DIAGNOSED');
  assert.equal(result.contractVersion, DIAGNOSTICS_CONTRACT_VERSION);
  assert.equal(result.taxonomyVersion, EXCEPTION_TAXONOMY_VERSION);
  assert.equal(result.derivedSummaries.unknownCategoryCount, 1);

  const presentCategories = new Set(result.rootDiagnostics.map((d) => d.category));
  for (const cat of SUPPORTED_EXCEPTION_CATEGORIES) {
    assert.equal(presentCategories.has(cat), true, `Missing supported category: ${cat}`);
  }
  assert.equal(presentCategories.has(ExceptionCategory.UnknownUnsupported), true);

  // Unknown code must preserve UNASSIGNED severity and never be a confirmed failure
  const unknownDiag = result.rootDiagnostics.find(
    (d) => d.originalCode === 'CUSTOM_UNMAPPED_EXOTIC_CODE',
  );
  assert.ok(unknownDiag);
  assert.equal(unknownDiag.severity, 'UNASSIGNED');
  assert.equal(unknownDiag.severityBasis, 'UNASSIGNED_NO_SOURCE_SEVERITY');
  assert.equal(unknownDiag.isConfirmedFailure, false);
  assert.equal(unknownDiag.remediationOwner, null);

  // Missing/unverified evidence must never be marked confirmed failure
  const unverifiedAuth = result.rootDiagnostics.find(
    (d) => d.originalCode === TabaFindingCode.MissingWarehouseAuthorization,
  );
  assert.ok(unverifiedAuth);
  assert.equal(unverifiedAuth.isConfirmedFailure, false);
  assert.equal(unverifiedAuth.sourceStatus, 'UNVERIFIED');

  // Non-claims and open blockers preserved
  assert.equal(result.nonClaims.createsBusinessAuthority, false);
  assert.equal(result.nonClaims.createsSecurityAuthority, false);
  assert.equal(result.nonClaims.createsReconciliationAuthority, false);
  assert.equal(result.nonClaims.createsRemediationAuthority, false);
  assert.equal(result.nonClaims.performsAutoRepairOrRetry, false);
  assert.equal(result.nonClaims.infersCausalityFromCorrelation, false);
  assert.equal(result.nonClaims.closesUpstreamDefects, false);
  assert.equal(result.nonClaims.mwGap10Resolved, false);
  assert.equal(result.nonClaims.p35High01Resolved, false);
  assert.equal(result.nonClaims.persistsDiagnostics, false);
  assert.equal(result.nonClaims.redactsSensitiveIdentifiers, true);
  assert.equal(result.nonClaims.aiAuthorityLevel, AiAuthorityLevel.AdvisoryOnly);
  assert.ok(result.openBlockers.includes('MW_GAP_10_NO_PERSISTED_WAREHOUSE_AUTHORIZATION'));
  assert.ok(result.openBlockers.includes('P3_5_HIGH_01_UNRESOLVED'));
  assert.ok(result.observations.some((o) => o.id === 'OBS-P3713-01'));
  assert.ok(result.observations.some((o) => o.id === 'OBS-P3713-02'));
  assert.ok(result.observations.some((o) => o.id === 'OBS-P3713-03'));
  assert.deepEqual(DIAGNOSTIC_SEVERITY_PRECEDENCE, [
    'CRITICAL',
    'HIGH',
    'MEDIUM',
    'LOW',
    'INFORMATIONAL',
    'UNASSIGNED',
  ]);
});

test('detects duplicates, conflicting statuses/severities, cross-domain groups without proving causality', () => {
  const sharedFinding: RawDiagnosticFindingInput = {
    sourceModule: 'P3_10_6_VCEC',
    sourceContractVersion: VCEC_CONTRACT_VERSION,
    originalFindingId: 'vcec-dup-1',
    originalCode: VcecFindingCode.CostProvenanceMismatch,
    sourceSeverity: 'error',
    sourceStatus: 'INCONSISTENT',
    domain: IntegrationSourceDomain.P39CostIntelligence,
    reason: 'Batch cost layer provenance mismatch.',
  };

  const result = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-run-corr',
    findings: [
      sharedFinding,
      { ...sharedFinding },
      {
        sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
        sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
        originalFindingId: 'ire-001',
        originalCode: ReconciliationEnvelopeFindingCode.FifoFefoConflationDetected,
        sourceSeverity: 'warning',
        sourceStatus: 'UNVERIFIED',
        domain: IntegrationSourceDomain.P38Intelligence,
        reason: 'FIFO/FEFO conflation detected.',
      },
    ],
  });

  assert.equal(result.derivedSummaries.duplicateClusters.length, 1);
  assert.equal(result.derivedSummaries.duplicateClusters[0].count, 2);

  const costGroup = result.derivedSummaries.correlationGroups.find(
    (g) => g.category === ExceptionCategory.CostProvenance,
  );
  assert.ok(costGroup);
  assert.equal(costGroup.correlationKind, 'CROSS_DOMAIN_CONFLICT');
  assert.equal(costGroup.hasConflictingStatusesOrSeverities, true);
  assert.equal(costGroup.causalityProven, false);
  assert.equal(costGroup.upstreamDefectsClosed, false);
  assert.equal(costGroup.highestSeverity, 'HIGH');
  assert.ok(costGroup.domains.includes(IntegrationSourceDomain.P38Intelligence));
  assert.ok(costGroup.domains.includes(IntegrationSourceDomain.P39CostIntelligence));
});

test('handles missing provenance, incompatible contract versions, unverified scope, and established remediation owner', () => {
  const result = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-run-prov',
    findings: [
      {
        sourceModule: 'P3_10_5_WRCC',
        sourceContractVersion: 'p3.10.5.v999',
        originalCode: WrccFindingCode.WarehouseMismatch,
        sourceSeverity: 'error',
        sourceStatus: 'INCONSISTENT',
        reason: 'Version mismatch finding.',
        scope: {
          warehouseId: 'WH-UNVERIFIED',
          scopeVerified: false,
        },
        establishedRemediationOwner: 'owner-team-ops',
      },
      {
        sourceModule: 'P3_10_6_VCEC',
        sourceContractVersion: VCEC_CONTRACT_VERSION,
        originalCode: VcecFindingCode.BatchMismatch,
        sourceSeverity: 'info',
        reason: 'Verified scope test.',
        scope: {
          warehouseId: 'WH-01',
          productId: 'PROD-99',
          batchId: 'BATCH-7',
          scopeVerified: true,
        },
      },
    ],
  });

  assert.equal(result.derivedSummaries.incompatibleContractCount, 1);

  const badVer = result.rootDiagnostics.find(
    (d) => d.originalCode === WrccFindingCode.WarehouseMismatch,
  );
  assert.ok(badVer);
  assert.equal(badVer.contractCompatible, false);
  assert.equal(badVer.category, ExceptionCategory.ContractIncompatible);
  assert.equal(badVer.categoryBasis, 'CONTRACT_VERSION_MISMATCH');
  assert.equal(badVer.affectedScope, null);
  assert.equal(badVer.remediationOwner, 'owner-team-ops');
  assert.equal(badVer.domain, null);

  const goodScope = result.rootDiagnostics.find(
    (d) => d.originalCode === VcecFindingCode.BatchMismatch,
  );
  assert.ok(goodScope);
  assert.deepEqual(goodScope.affectedScope, {
    warehouseId: 'WH-01',
    productId: 'PROD-99',
    batchId: 'BATCH-7',
    tenantScopeTag: null,
  });
  assert.equal(goodScope.remediationOwner, null);
});

test('detects cross-tenant references and redacts JWT, bearer, secret, and tenant identifiers', () => {
  const secretTenant = 'tenant-ultra-secret-999';
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456';
  const result = classifyAndCorrelateExceptions(
    {
      contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
      diagnosticsRunId: 'diag-run-redact',
      findings: [
        {
          sourceModule: 'P3_10_7_TABA',
          sourceContractVersion: TABA_CONTRACT_VERSION,
          originalCode: TabaFindingCode.CrossTenantEvidenceInjection,
          sourceSeverity: 'critical',
          sourceStatus: 'FAIL',
          domain: IntegrationSourceDomain.P39CostIntelligence,
          scope: {
            tenantId: secretTenant,
            scopeVerified: true,
            warehouseId: 'WH-1',
          },
          reason: `Leak ${secretTenant} jwt=${fakeJwt} Bearer abcdef123456 token=superSecret99 password=myPass123`,
        },
      ],
    },
    {
      trustedTenantId: 'tenant-owner-001',
      sensitiveValues: ['superSecret99'],
    },
  );

  assert.equal(result.derivedSummaries.crossTenantReferencesDetected, true);
  const d = result.rootDiagnostics[0];
  assert.equal(d.crossTenantReference, true);
  assert.equal(d.redactionApplied, true);
  assert.ok(d.redactionCount >= 4);
  assert.equal(d.reason.includes(secretTenant), false);
  assert.equal(d.reason.includes(fakeJwt), false);
  assert.equal(d.reason.includes('abcdef123456'), false);
  assert.equal(d.reason.includes('superSecret99'), false);
  assert.equal(d.reason.includes('myPass123'), false);
  assert.equal(d.affectedScope?.tenantScopeTag, '[redacted:cross_tenant]');

  const tenantGroup = result.derivedSummaries.correlationGroups.find(
    (g) => g.correlationKind === 'TENANT_BOUNDARY_ALERT',
  );
  assert.ok(tenantGroup);

  // Multi-tenant batch without trustedTenantId also triggers cross-tenant detection
  const multiTenant = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-run-multi-tenant',
    findings: [
      {
        sourceModule: 'P3_10_6_VCEC',
        sourceContractVersion: VCEC_CONTRACT_VERSION,
        originalCode: VcecFindingCode.TenantMismatch,
        sourceSeverity: 'critical',
        sourceStatus: 'INCONSISTENT',
        domain: IntegrationSourceDomain.P39CostIntelligence,
        scope: { tenantId: 'tenant-one', scopeVerified: true, warehouseId: 'WH-1' },
        reason: 'Conflict for tenant-one.',
      },
      {
        sourceModule: 'P3_10_5_WRCC',
        sourceContractVersion: WRCC_CONTRACT_VERSION,
        originalCode: WrccFindingCode.TenantMismatch,
        sourceSeverity: 'critical',
        sourceStatus: 'INCONSISTENT',
        domain: IntegrationSourceDomain.P37Distribution,
        scope: { tenantId: 'tenant-two', scopeVerified: true, warehouseId: 'WH-2' },
        reason: 'Conflict for tenant-two.',
      },
    ],
  });
  assert.equal(multiTenant.derivedSummaries.crossTenantReferencesDetected, true);
  assert.equal(multiTenant.rootDiagnostics.every((x) => x.crossTenantReference), true);
  assert.equal(
    multiTenant.rootDiagnostics.some(
      (x) => x.reason.includes('tenant-one') || x.reason.includes('tenant-two'),
    ),
    false,
  );
});

test('deterministic ordering, stable IDs across input permutations, and deep-frozen outputs', () => {
  const fA: RawDiagnosticFindingInput = {
    sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
    sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    originalFindingId: 'f-a',
    originalCode: ReconciliationEnvelopeFindingCode.QuantityMismatch,
    sourceSeverity: 'warning',
    sourceStatus: 'INCONSISTENT',
    domain: IntegrationSourceDomain.P38Intelligence,
    reason: 'Mismatch A.',
  };
  const fB: RawDiagnosticFindingInput = {
    sourceModule: 'P3_10_7_TABA',
    sourceContractVersion: TABA_CONTRACT_VERSION,
    originalFindingId: 'f-b',
    originalCode: TabaFindingCode.TenantIdSpoofingDetected,
    sourceSeverity: 'critical',
    sourceStatus: 'FAIL',
    domain: IntegrationSourceDomain.P36Warehouse,
    reason: 'Spoofing B.',
  };

  const r1 = classifyAndCorrelateExceptions(
    Object.freeze({
      contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
      diagnosticsRunId: 'diag-det-1',
      findings: Object.freeze([Object.freeze(fA), Object.freeze(fB)]),
    }),
  );
  const r2 = classifyAndCorrelateExceptions({
    diagnosticsRunId: 'diag-det-1',
    findings: [fB, fA],
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
  });

  assert.equal(
    serializeDiagnosticsDeterministically(r1),
    serializeDiagnosticsDeterministically(r2),
  );
  assert.equal(r1.rootDiagnostics[0].severity, 'CRITICAL');
  assert.equal(r1.rootDiagnostics[1].severity, 'MEDIUM');
  assert.equal(Object.isFrozen(r1), true);
  assert.equal(Object.isFrozen(r1.rootDiagnostics), true);
  assert.equal(Object.isFrozen(r1.derivedSummaries), true);
  assert.equal(Object.isFrozen(DIAGNOSTICS_NON_CLAIMS), true);
});

test('handles empty, partial malformed, oversized, prototype-polluted, circular, and accessor inputs', () => {
  // Empty collection
  const empty = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-empty',
    findings: [],
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.status, 'DIAGNOSED');
  assert.equal(empty.derivedSummaries.highestSeverity, 'UNASSIGNED');
  assert.equal(empty.derivedSummaries.totalNormalizedDiagnostics, 0);

  // Partial malformed entry preserves valid sibling finding
  const partial = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-partial',
    findings: [
      null as unknown as RawDiagnosticFindingInput,
      {
        sourceModule: 'P3_10_6_VCEC',
        sourceContractVersion: VCEC_CONTRACT_VERSION,
        originalCode: VcecFindingCode.MissingCostEvidence,
        sourceSeverity: 'warning',
        reason: 'Missing cost evidence.',
      },
    ],
  });
  assert.equal(partial.ok, false);
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.derivedSummaries.malformedEntryCount, 1);
  assert.equal(partial.derivedSummaries.totalNormalizedDiagnostics, 1);

  // Oversized collection -> FAIL_CLOSED
  const tooMany = Array.from({ length: MAX_DIAGNOSTICS_ITEMS + 1 }, (_, i) => ({
    sourceModule: 'P3_10_6_VCEC',
    sourceContractVersion: VCEC_CONTRACT_VERSION,
    originalCode: VcecFindingCode.MissingCostEvidence,
    sourceSeverity: 'warning',
    reason: `Item ${i}`,
  }));
  const overRes = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-over',
    findings: tooMany,
  });
  assert.equal(overRes.status, 'FAIL_CLOSED');

  // Prototype pollution
  const polluted = JSON.parse(
    `{"contractVersion":"${DIAGNOSTICS_CONTRACT_VERSION}","diagnosticsRunId":"diag-pol","__proto__":{"x":1},"findings":[]}`,
  );
  assert.equal(classifyAndCorrelateExceptions(polluted).status, 'FAIL_CLOSED');

  // Circular reference
  const circ: Record<string, unknown> = {
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-circ',
    findings: [],
  };
  circ.self = circ;
  assert.equal(classifyAndCorrelateExceptions(circ).status, 'FAIL_CLOSED');

  // Accessor getter must NOT execute
  let called = false;
  const trapped: Record<string, unknown> = {
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-trap',
    findings: [],
  };
  Object.defineProperty(trapped, 'secret', {
    enumerable: true,
    get() {
      called = true;
      return 'boom';
    },
  });
  const trappedRes = classifyAndCorrelateExceptions(trapped);
  assert.equal(called, false);
  assert.equal(trappedRes.status, 'FAIL_CLOSED');
});

test('compatibility adapters ingest real P3.10.2–P3.10.7 finding shapes including live P3.10.7 assessment', () => {
  const taba = assessTenantAuthorizationBoundaries({
    contractVersion: TABA_CONTRACT_VERSION,
    assessmentId: 'taba-live-bridge',
    domainEvidence: [
      {
        sourceRefId: 'res-live-01',
        domain: IntegrationSourceDomain.P35Reservation,
        tenantId: 'tenant-1',
        warehouseId: null,
      },
    ],
  });

  const combined = [
    ...adaptP3102Findings([
      {
        code: CrossDomainIntegrationFindingCode.MissingWarehouseScope,
        severity: 'warning',
        field: 'warehouseScope',
        envelopeId: 'env-1',
        explanation: 'Warehouse scope missing.',
      },
    ]),
    ...adaptP3103Findings([
      {
        code: DependencyGraphFindingCode.TypeOnlyDependencyCycle,
        severity: 'info',
        target: 'OBS-P3713-01',
        explanation: 'Type-only cycle erased at runtime.',
        relatedIds: ['batchInventory.ts'],
      },
    ]),
    ...adaptP3104Findings([
      {
        code: ReconciliationEnvelopeFindingCode.ExplicitUnvaluedStock,
        severity: 'warning',
        classificationImpact: 'INCOMPLETE',
        field: 'valuation',
        sourceDomains: [IntegrationSourceDomain.P39CostIntelligence],
        explanation: 'Explicit unvalued stock preserved.',
      },
    ]),
    ...adaptP3105Findings([
      {
        findingId: 'wrcc-1',
        code: WrccFindingCode.MissingReservationWarehouseIdentity,
        severity: 'warning',
        classificationImpact: 'UNSUPPORTED',
        domain: IntegrationSourceDomain.P35Reservation,
        authoritativeModule: 'reservationAllocation',
        sourceRefId: 'res-1',
        field: 'warehouseId',
        reason: 'Reservation lacks warehouseId.',
        missingEvidence: ['warehouseId'],
      },
    ]),
    ...adaptP3106Findings([
      {
        findingId: 'vcec-1',
        code: VcecFindingCode.ZeroCostSubstitutionViolation,
        severity: 'error',
        classificationImpact: 'INCONSISTENT',
        rule: 'NO_ZERO_COST_SUBSTITUTION',
        domain: IntegrationSourceDomain.P39CostIntelligence,
        sourceRefId: 'val-1',
        field: 'unitCostPaisa',
        reason: 'Missing cost coerced to zero.',
        missingEvidence: ['costLayer'],
      },
    ]),
    ...adaptP3107Findings(taba.findings),
  ];

  const result = classifyAndCorrelateExceptions({
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    diagnosticsRunId: 'diag-live-bridge',
    findings: combined,
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, 'DIAGNOSED');
  assert.equal(result.derivedSummaries.totalNormalizedDiagnostics, combined.length);
  assert.equal(result.derivedSummaries.incompatibleContractCount, 0);
  assert.equal(result.derivedSummaries.unknownCategoryCount, 0);
  assert.equal(result.derivedSummaries.highestSeverity, 'CRITICAL');
});

test('module source maintains strict runtime purity', () => {
  const srcPath = path.resolve(
    process.cwd(),
    'src/shared/crossDomainExceptionDiagnostics.ts',
  );
  const source = fs.readFileSync(srcPath, 'utf8');
  const codeOnly = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const forbidden: readonly RegExp[] = [
    /\bDate\.now\s*\(/,
    /\bnew\s+Date\s*\(/,
    /\bMath\.random\s*\(/,
    /\.localeCompare\s*\(/,
    /\bprocess\.env\b/,
    /\bfetch\s*\(/,
    /\bfrom\s+['"]node:/,
    /\brequire\s*\(/,
    /\bsetTimeout\s*\(/,
    /\bsetInterval\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
    /\bconsole\./,
  ];
  for (const re of forbidden) {
    assert.equal(re.test(codeOnly), false, `Forbidden runtime construct matched: ${re}`);
  }
});
