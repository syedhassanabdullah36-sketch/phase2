/**
 * DISTROVA — P3.10.8 Pure, Deterministic, Non-Persistent Exception Classification & Diagnostics.
 *
 * Classifies, normalizes, and correlates cross-domain findings produced by P3.10.2–P3.10.7
 * without creating new business, security, reconciliation, or remediation authorities.
 *
 * STRICT BOUNDARIES:
 * - Pure, deterministic, read-only, non-persistent diagnostic layer ONLY.
 * - Preserves original finding meaning, source status, and source severity verbatim.
 * - Never silently upgrades, downgrades, or discards findings.
 * - Never forces unsupported or unrecognized findings into a guessed category.
 * - Never treats missing/unverified evidence as a confirmed security breach or failure.
 * - Never infers causality from correlation alone; never claims upstream defects are closed.
 * - Never invents remediation owners when source evidence does not establish one.
 * - Redacts sensitive identifier/secret patterns in diagnostic descriptions.
 * - ZERO `Date.now()`, zero `new Date()`, zero `Math.random()`, zero `.localeCompare()`,
 *   zero `process.env`, zero credentials/secrets, zero DB/API/network/filesystem access.
 */

import { AiAuthorityLevel } from './constants.ts';
import {
  CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  CrossDomainIntegrationFindingCode,
  IntegrationSourceDomain,
  PRESERVED_OPEN_BLOCKERS,
  UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
  type CrossDomainIntegrationFinding,
  type CrossDomainIntegrationNonClaims,
} from './crossDomainIntegrationContracts.ts';
import {
  DOMAIN_DEPENDENCY_GRAPH_VERSION,
  DependencyGraphFindingCode,
  HISTORICAL_OBSERVATIONS,
  type DependencyGraphFinding,
  type HistoricalObservationRecord,
} from './domainDependencyGraph.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import {
  INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  ReconciliationEnvelopeFindingCode,
  type ReconciliationEnvelopeFinding,
} from './inventoryReconciliationEnvelope.ts';
import {
  TABA_CONTRACT_VERSION,
  TabaFindingCode,
  type TabaFinding,
} from './tenantAuthorizationBoundaryAssessment.ts';
import {
  VCEC_CONTRACT_VERSION,
  VcecFindingCode,
  type VcecFinding,
} from './valuationCostEvidenceConsistency.ts';
import {
  WRCC_CONTRACT_VERSION,
  WrccFindingCode,
  type WrccFinding,
} from './warehouseReservationCustodyConsistency.ts';

// ---------------------------------------------------------------------------
// 1. Versions, Bounds, Non-Claims & Taxonomy
// ---------------------------------------------------------------------------

export const DIAGNOSTICS_CONTRACT_VERSION = 'p3.10.8.v1' as const;
export const EXCEPTION_TAXONOMY_VERSION = 'p3.10.8.taxonomy.v1' as const;

export const MAX_DIAGNOSTICS_ITEMS = 500 as const;
export const MAX_DIAGNOSTICS_DEPTH = 10 as const;
export const MAX_DIAGNOSTICS_NODES = 6_000 as const;
export const MAX_DIAGNOSTICS_REASON_LENGTH = 512 as const;

export enum ExceptionCategory {
  TenantBoundary = 'TENANT_BOUNDARY',
  AuthorizationBoundary = 'AUTHORIZATION_BOUNDARY',
  WarehouseScope = 'WAREHOUSE_SCOPE',
  ReservationConsistency = 'RESERVATION_CONSISTENCY',
  CustodyConsistency = 'CUSTODY_CONSISTENCY',
  InventoryReconciliation = 'INVENTORY_RECONCILIATION',
  ValuationCoverage = 'VALUATION_COVERAGE',
  CostProvenance = 'COST_PROVENANCE',
  EvidenceMissing = 'EVIDENCE_MISSING',
  EvidenceIncomplete = 'EVIDENCE_INCOMPLETE',
  EvidenceStale = 'EVIDENCE_STALE',
  ContractIncompatible = 'CONTRACT_INCOMPATIBLE',
  DependencyConflict = 'DEPENDENCY_CONFLICT',
  UnsupportedComparison = 'UNSUPPORTED_COMPARISON',
  UnverifiedCondition = 'UNVERIFIED_CONDITION',
  UnknownUnsupported = 'UNKNOWN_UNSUPPORTED',
}

export const SUPPORTED_EXCEPTION_CATEGORIES: readonly ExceptionCategory[] = Object.freeze([
  ExceptionCategory.TenantBoundary,
  ExceptionCategory.AuthorizationBoundary,
  ExceptionCategory.WarehouseScope,
  ExceptionCategory.ReservationConsistency,
  ExceptionCategory.CustodyConsistency,
  ExceptionCategory.InventoryReconciliation,
  ExceptionCategory.ValuationCoverage,
  ExceptionCategory.CostProvenance,
  ExceptionCategory.EvidenceMissing,
  ExceptionCategory.EvidenceIncomplete,
  ExceptionCategory.EvidenceStale,
  ExceptionCategory.ContractIncompatible,
  ExceptionCategory.DependencyConflict,
  ExceptionCategory.UnsupportedComparison,
  ExceptionCategory.UnverifiedCondition,
]);

export type DiagnosticSeverity =
  | 'CRITICAL'
  | 'HIGH'
  | 'MEDIUM'
  | 'LOW'
  | 'INFORMATIONAL'
  | 'UNASSIGNED';

export const DIAGNOSTIC_SEVERITY_PRECEDENCE: readonly DiagnosticSeverity[] = Object.freeze([
  'CRITICAL',
  'HIGH',
  'MEDIUM',
  'LOW',
  'INFORMATIONAL',
  'UNASSIGNED',
]);

export type DiagnosticSourceModule =
  | 'P3_10_2_CROSS_DOMAIN_CONTRACT'
  | 'P3_10_3_DEPENDENCY_GRAPH'
  | 'P3_10_4_RECONCILIATION_ENVELOPE'
  | 'P3_10_5_WRCC'
  | 'P3_10_6_VCEC'
  | 'P3_10_7_TABA'
  | 'UNKNOWN_MODULE';

export const SUPPORTED_SOURCE_MODULE_VERSIONS: Readonly<Record<Exclude<DiagnosticSourceModule, 'UNKNOWN_MODULE'>, string>> =
  Object.freeze({
    P3_10_2_CROSS_DOMAIN_CONTRACT: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    P3_10_3_DEPENDENCY_GRAPH: DOMAIN_DEPENDENCY_GRAPH_VERSION,
    P3_10_4_RECONCILIATION_ENVELOPE: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    P3_10_5_WRCC: WRCC_CONTRACT_VERSION,
    P3_10_6_VCEC: VCEC_CONTRACT_VERSION,
    P3_10_7_TABA: TABA_CONTRACT_VERSION,
  });

export type DiagnosticAssessmentStatus = 'DIAGNOSED' | 'PARTIAL' | 'FAIL_CLOSED';

export interface DiagnosticsNonClaims extends CrossDomainIntegrationNonClaims {
  readonly baseIntegrationContractVersion: typeof CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION;
  readonly baseDependencyGraphVersion: typeof DOMAIN_DEPENDENCY_GRAPH_VERSION;
  readonly baseReconciliationEnvelopeVersion: typeof INVENTORY_RECONCILIATION_ENVELOPE_VERSION;
  readonly baseWrccContractVersion: typeof WRCC_CONTRACT_VERSION;
  readonly baseVcecContractVersion: typeof VCEC_CONTRACT_VERSION;
  readonly baseTabaContractVersion: typeof TABA_CONTRACT_VERSION;
  readonly taxonomyVersion: typeof EXCEPTION_TAXONOMY_VERSION;
  readonly createsBusinessAuthority: false;
  readonly createsSecurityAuthority: false;
  readonly createsReconciliationAuthority: false;
  readonly createsRemediationAuthority: false;
  readonly performsAutoRepairOrRetry: false;
  readonly infersCausalityFromCorrelation: false;
  readonly closesUpstreamDefects: false;
  readonly mwGap10Resolved: false;
  readonly p35High01Resolved: false;
  readonly persistsDiagnostics: false;
  readonly redactsSensitiveIdentifiers: true;
}

export const DIAGNOSTICS_NON_CLAIMS: DiagnosticsNonClaims = Object.freeze({
  ...CROSS_DOMAIN_INTEGRATION_NON_CLAIMS,
  aiAuthorityLevel: AiAuthorityLevel.AdvisoryOnly,
  baseIntegrationContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
  baseDependencyGraphVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
  baseReconciliationEnvelopeVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
  baseWrccContractVersion: WRCC_CONTRACT_VERSION,
  baseVcecContractVersion: VCEC_CONTRACT_VERSION,
  baseTabaContractVersion: TABA_CONTRACT_VERSION,
  taxonomyVersion: EXCEPTION_TAXONOMY_VERSION,
  createsBusinessAuthority: false,
  createsSecurityAuthority: false,
  createsReconciliationAuthority: false,
  createsRemediationAuthority: false,
  performsAutoRepairOrRetry: false,
  infersCausalityFromCorrelation: false,
  closesUpstreamDefects: false,
  mwGap10Resolved: false,
  p35High01Resolved: false,
  persistsDiagnostics: false,
  redactsSensitiveIdentifiers: true,
});

// ---------------------------------------------------------------------------
// 2. Evidence-Backed Finding Code -> Exception Category Table
// ---------------------------------------------------------------------------

export const KNOWN_FINDING_CODE_TO_CATEGORY: Readonly<Record<string, ExceptionCategory>> =
  Object.freeze({
    // P3.10.2 Cross-Domain Integration Contract
    [CrossDomainIntegrationFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.UnsupportedContractVersion]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.UntrustedTenantContext]: ExceptionCategory.TenantBoundary,
    [CrossDomainIntegrationFindingCode.MissingTenantContext]: ExceptionCategory.TenantBoundary,
    [CrossDomainIntegrationFindingCode.CrossTenantReference]: ExceptionCategory.TenantBoundary,
    [CrossDomainIntegrationFindingCode.MissingWarehouseScope]: ExceptionCategory.WarehouseScope,
    [CrossDomainIntegrationFindingCode.WarehouseAccessUnavailable]: ExceptionCategory.AuthorizationBoundary,
    [CrossDomainIntegrationFindingCode.WarehouseAccessDenied]: ExceptionCategory.AuthorizationBoundary,
    [CrossDomainIntegrationFindingCode.InvalidWarehouseId]: ExceptionCategory.WarehouseScope,
    [CrossDomainIntegrationFindingCode.InvalidBatchId]: ExceptionCategory.InventoryReconciliation,
    [CrossDomainIntegrationFindingCode.UnsupportedSourceDomain]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.MissingSourceReference]: ExceptionCategory.EvidenceMissing,
    [CrossDomainIntegrationFindingCode.DomainPayloadMismatch]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.UnsupportedPayloadSchemaVersion]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.InvalidDigestFormat]: ExceptionCategory.ContractIncompatible,
    [CrossDomainIntegrationFindingCode.InvalidTimestamp]: ExceptionCategory.EvidenceIncomplete,
    [CrossDomainIntegrationFindingCode.InconsistentTemporalOrder]: ExceptionCategory.EvidenceStale,
    [CrossDomainIntegrationFindingCode.StaleEvidence]: ExceptionCategory.EvidenceStale,
    [CrossDomainIntegrationFindingCode.FutureDatedEvidence]: ExceptionCategory.EvidenceStale,
    [CrossDomainIntegrationFindingCode.InvalidQuantityValue]: ExceptionCategory.InventoryReconciliation,
    [CrossDomainIntegrationFindingCode.InvalidMonetaryValue]: ExceptionCategory.CostProvenance,
    [CrossDomainIntegrationFindingCode.MissingVsZeroViolation]: ExceptionCategory.ValuationCoverage,
    [CrossDomainIntegrationFindingCode.UnsupportedCurrency]: ExceptionCategory.CostProvenance,
    [CrossDomainIntegrationFindingCode.MonetaryOverflow]: ExceptionCategory.CostProvenance,
    [CrossDomainIntegrationFindingCode.DuplicateEnvelopeId]: ExceptionCategory.InventoryReconciliation,
    [CrossDomainIntegrationFindingCode.ConflictingDuplicateEvidence]: ExceptionCategory.InventoryReconciliation,
    [CrossDomainIntegrationFindingCode.InvalidReconciliationRef]: ExceptionCategory.InventoryReconciliation,
    [CrossDomainIntegrationFindingCode.DimensionContradiction]: ExceptionCategory.InventoryReconciliation,

    // P3.10.3 Domain Dependency Graph
    [DependencyGraphFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.UnsupportedGraphVersion]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.InvalidDomainId]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.InvalidNodeRole]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.InvalidEdgeClassification]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.InvalidRequirement]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.DuplicateNodeId]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.DuplicateEdgeId]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.DuplicateAuthorityKey]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.MissingSourceNode]: ExceptionCategory.EvidenceMissing,
    [DependencyGraphFindingCode.MissingTargetNode]: ExceptionCategory.EvidenceMissing,
    [DependencyGraphFindingCode.SelfDependency]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.CircularDependency]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.TypeOnlyDependencyCycle]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.UnsupportedContractVersion]: ExceptionCategory.ContractIncompatible,
    [DependencyGraphFindingCode.UnsupportedEdge]: ExceptionCategory.UnsupportedComparison,
    [DependencyGraphFindingCode.UnverifiedEdge]: ExceptionCategory.UnverifiedCondition,
    [DependencyGraphFindingCode.AuthorityOwnershipConflict]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.UnauthorizedAuthorityReplacement]: ExceptionCategory.AuthorizationBoundary,
    [DependencyGraphFindingCode.InvalidDependencyDirection]: ExceptionCategory.DependencyConflict,
    [DependencyGraphFindingCode.MissingSourceReference]: ExceptionCategory.EvidenceMissing,

    // P3.10.4 Inventory Reconciliation Envelope
    [ReconciliationEnvelopeFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.UnsupportedEnvelopeVersion]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.MissingTenantContext]: ExceptionCategory.TenantBoundary,
    [ReconciliationEnvelopeFindingCode.UntrustedTenantContext]: ExceptionCategory.TenantBoundary,
    [ReconciliationEnvelopeFindingCode.TenantMismatch]: ExceptionCategory.TenantBoundary,
    [ReconciliationEnvelopeFindingCode.WarehouseAccessUnavailable]: ExceptionCategory.AuthorizationBoundary,
    [ReconciliationEnvelopeFindingCode.WarehouseAccessDenied]: ExceptionCategory.AuthorizationBoundary,
    [ReconciliationEnvelopeFindingCode.WarehouseMismatch]: ExceptionCategory.WarehouseScope,
    [ReconciliationEnvelopeFindingCode.ProductMismatch]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.BatchMismatch]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.QuantityMismatch]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.UnitMismatch]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.InvalidQuantityValue]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.InvalidMonetaryValue]: ExceptionCategory.CostProvenance,
    [ReconciliationEnvelopeFindingCode.MonetaryOverflow]: ExceptionCategory.CostProvenance,
    [ReconciliationEnvelopeFindingCode.UnsupportedCurrency]: ExceptionCategory.CostProvenance,
    [ReconciliationEnvelopeFindingCode.CustodyInconsistency]: ExceptionCategory.CustodyConsistency,
    [ReconciliationEnvelopeFindingCode.MissingInventoryEvidence]: ExceptionCategory.EvidenceMissing,
    [ReconciliationEnvelopeFindingCode.MissingIntelligenceEvidence]: ExceptionCategory.EvidenceMissing,
    [ReconciliationEnvelopeFindingCode.MissingValuationEvidence]: ExceptionCategory.ValuationCoverage,
    [ReconciliationEnvelopeFindingCode.PartialValuationCoverage]: ExceptionCategory.ValuationCoverage,
    [ReconciliationEnvelopeFindingCode.ExplicitUnvaluedStock]: ExceptionCategory.ValuationCoverage,
    [ReconciliationEnvelopeFindingCode.MissingValuationCoercedToZero]: ExceptionCategory.ValuationCoverage,
    [ReconciliationEnvelopeFindingCode.FifoFefoConflationDetected]: ExceptionCategory.CostProvenance,
    [ReconciliationEnvelopeFindingCode.UnsupportedSourceVersion]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.ConflictingSourceVersions]: ExceptionCategory.ContractIncompatible,
    [ReconciliationEnvelopeFindingCode.DuplicateEvidenceRef]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.ConflictingDuplicateEvidence]: ExceptionCategory.InventoryReconciliation,
    [ReconciliationEnvelopeFindingCode.IncompleteSnapshotMetadata]: ExceptionCategory.EvidenceIncomplete,
    [ReconciliationEnvelopeFindingCode.StaleSnapshotEvidence]: ExceptionCategory.EvidenceStale,
    [ReconciliationEnvelopeFindingCode.FutureDatedEvidence]: ExceptionCategory.EvidenceStale,
    [ReconciliationEnvelopeFindingCode.InvalidTimestamp]: ExceptionCategory.EvidenceIncomplete,
    [ReconciliationEnvelopeFindingCode.UnverifiedReferenceTime]: ExceptionCategory.UnverifiedCondition,
    [ReconciliationEnvelopeFindingCode.UnverifiedSourceEvidence]: ExceptionCategory.UnverifiedCondition,
    [ReconciliationEnvelopeFindingCode.UnsupportedComparison]: ExceptionCategory.UnsupportedComparison,

    // P3.10.5 Warehouse, Reservation & Custody Consistency
    [WrccFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.UnsupportedContractVersion]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.MissingTenantContext]: ExceptionCategory.TenantBoundary,
    [WrccFindingCode.UntrustedTenantContext]: ExceptionCategory.TenantBoundary,
    [WrccFindingCode.TenantMismatch]: ExceptionCategory.TenantBoundary,
    [WrccFindingCode.WarehouseAccessUnavailable]: ExceptionCategory.AuthorizationBoundary,
    [WrccFindingCode.WarehouseAccessDenied]: ExceptionCategory.AuthorizationBoundary,
    [WrccFindingCode.WarehouseMismatch]: ExceptionCategory.WarehouseScope,
    [WrccFindingCode.MissingReservationWarehouseIdentity]: ExceptionCategory.ReservationConsistency,
    [WrccFindingCode.MissingWarehouseEvidence]: ExceptionCategory.EvidenceMissing,
    [WrccFindingCode.MissingReservationEvidence]: ExceptionCategory.EvidenceMissing,
    [WrccFindingCode.MissingCustodyEvidence]: ExceptionCategory.EvidenceMissing,
    [WrccFindingCode.ProductMismatch]: ExceptionCategory.ReservationConsistency,
    [WrccFindingCode.BatchMismatch]: ExceptionCategory.ReservationConsistency,
    [WrccFindingCode.CustodyLocationMismatch]: ExceptionCategory.CustodyConsistency,
    [WrccFindingCode.CrossTenantCustodyReference]: ExceptionCategory.TenantBoundary,
    [WrccFindingCode.InvalidTransferEndpoints]: ExceptionCategory.CustodyConsistency,
    [WrccFindingCode.CrossTenantTransferReference]: ExceptionCategory.TenantBoundary,
    [WrccFindingCode.MissingOrIncompleteHandover]: ExceptionCategory.CustodyConsistency,
    [WrccFindingCode.VehicleUsedAsCustodianViolation]: ExceptionCategory.CustodyConsistency,
    [WrccFindingCode.UnsupportedSourceVersion]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.ConflictingSourceVersions]: ExceptionCategory.ContractIncompatible,
    [WrccFindingCode.DuplicateEvidenceIdentifier]: ExceptionCategory.ReservationConsistency,
    [WrccFindingCode.ConflictingDuplicateEvidence]: ExceptionCategory.ReservationConsistency,
    [WrccFindingCode.IncompleteEvidenceMetadata]: ExceptionCategory.EvidenceIncomplete,
    [WrccFindingCode.StaleEvidence]: ExceptionCategory.EvidenceStale,
    [WrccFindingCode.FutureDatedEvidence]: ExceptionCategory.EvidenceStale,
    [WrccFindingCode.InvalidTimestamp]: ExceptionCategory.EvidenceIncomplete,
    [WrccFindingCode.UnverifiedReferenceTime]: ExceptionCategory.UnverifiedCondition,
    [WrccFindingCode.UnverifiedSourceEvidence]: ExceptionCategory.UnverifiedCondition,
    [WrccFindingCode.UnsupportedComparison]: ExceptionCategory.UnsupportedComparison,

    // P3.10.6 Valuation & Cost Evidence Consistency
    [VcecFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.UnsupportedContractVersion]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.MissingTenantContext]: ExceptionCategory.TenantBoundary,
    [VcecFindingCode.UntrustedTenantContext]: ExceptionCategory.TenantBoundary,
    [VcecFindingCode.TenantMismatch]: ExceptionCategory.TenantBoundary,
    [VcecFindingCode.WarehouseAccessUnavailable]: ExceptionCategory.AuthorizationBoundary,
    [VcecFindingCode.WarehouseAccessDenied]: ExceptionCategory.AuthorizationBoundary,
    [VcecFindingCode.WarehouseMismatch]: ExceptionCategory.WarehouseScope,
    [VcecFindingCode.ProductMismatch]: ExceptionCategory.InventoryReconciliation,
    [VcecFindingCode.BatchMismatch]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.UnitMismatch]: ExceptionCategory.InventoryReconciliation,
    [VcecFindingCode.IncompatibleQuantityRepresentation]: ExceptionCategory.InventoryReconciliation,
    [VcecFindingCode.IncompatibleMonetaryRepresentation]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.MonetaryOverflow]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.UnsupportedCurrency]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.QuantityCoverageMismatch]: ExceptionCategory.ValuationCoverage,
    [VcecFindingCode.PartialValuationCoverage]: ExceptionCategory.ValuationCoverage,
    [VcecFindingCode.ExplicitUnvaluedInventory]: ExceptionCategory.ValuationCoverage,
    [VcecFindingCode.MissingCostEvidence]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.ZeroCostSubstitutionViolation]: ExceptionCategory.ValuationCoverage,
    [VcecFindingCode.DuplicateCostLayer]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.ConflictingCostLayer]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.CostProvenanceMismatch]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.BatchTraceabilityViolation]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.TransferCostDiscontinuity]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.FifoFefoSemanticConfusion]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.UnsupportedCostingMethod]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.CostingMethodMismatch]: ExceptionCategory.CostProvenance,
    [VcecFindingCode.UnsupportedSourceVersion]: ExceptionCategory.ContractIncompatible,
    [VcecFindingCode.MissingInventoryEvidence]: ExceptionCategory.EvidenceMissing,
    [VcecFindingCode.MissingValuationEvidence]: ExceptionCategory.ValuationCoverage,
    [VcecFindingCode.IncompleteSnapshotMetadata]: ExceptionCategory.EvidenceIncomplete,
    [VcecFindingCode.StaleSnapshotEvidence]: ExceptionCategory.EvidenceStale,
    [VcecFindingCode.FutureDatedEvidence]: ExceptionCategory.EvidenceStale,
    [VcecFindingCode.InvalidTimestamp]: ExceptionCategory.EvidenceIncomplete,
    [VcecFindingCode.UnverifiedReferenceTime]: ExceptionCategory.UnverifiedCondition,
    [VcecFindingCode.UnverifiedSourceEvidence]: ExceptionCategory.UnverifiedCondition,
    [VcecFindingCode.UnsupportedComparison]: ExceptionCategory.UnsupportedComparison,

    // P3.10.7 Tenant & Authorization Boundary Assessment
    [TabaFindingCode.MalformedInput]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.UnsafeObjectStructure]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.PrototypePollutionKey]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.StructureLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.CollectionLimitExceeded]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.UnsupportedContractVersion]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.InvalidIdentifier]: ExceptionCategory.ContractIncompatible,
    [TabaFindingCode.MissingTenantContext]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.UntrustedTenantContext]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.CallerControlledContextClaim]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.TenantIdSpoofingDetected]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.CrossTenantEvidenceInjection]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.ActorTenantConflict]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.AiPrivilegeEscalationAttempt]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.MissingWarehouseAuthorization]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.WarehouseAccessUnavailable]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.WarehouseScopeEscalation]: ExceptionCategory.WarehouseScope,
    [TabaFindingCode.WarehouseGrantTenantMismatch]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.DuplicateAuthorizationGrant]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.ConflictingAuthorizationGrant]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.MissingReservationWarehouseId]: ExceptionCategory.UnsupportedComparison,
    [TabaFindingCode.CrossTenantCustodyReference]: ExceptionCategory.TenantBoundary,
    [TabaFindingCode.VehicleOwnershipAssumption]: ExceptionCategory.CustodyConsistency,
    [TabaFindingCode.UnauthorizedAuthorityReplacement]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.UnsupportedPrivilegeEscalation]: ExceptionCategory.AuthorizationBoundary,
    [TabaFindingCode.StaleAuthorizationEvidence]: ExceptionCategory.EvidenceStale,
    [TabaFindingCode.FutureDatedAuthorizationEvidence]: ExceptionCategory.EvidenceStale,
    [TabaFindingCode.IncompleteAuthorizationEvidence]: ExceptionCategory.EvidenceIncomplete,
    [TabaFindingCode.InvalidTimestamp]: ExceptionCategory.EvidenceIncomplete,
    [TabaFindingCode.UnverifiedReferenceTime]: ExceptionCategory.UnverifiedCondition,
    [TabaFindingCode.UnsupportedBoundaryComparison]: ExceptionCategory.UnsupportedComparison,
  });

// ---------------------------------------------------------------------------
// 3. Input & Output Contracts
// ---------------------------------------------------------------------------

export interface RawDiagnosticScope {
  readonly tenantId?: string | null;
  readonly tenantScopeVerified?: boolean;
  readonly warehouseId?: string | null;
  readonly productId?: string | null;
  readonly batchId?: string | null;
  readonly scopeVerified?: boolean;
}

export interface RawDiagnosticFindingInput {
  readonly sourceModule: DiagnosticSourceModule | string;
  readonly sourceContractVersion: string;
  readonly originalFindingId?: string | null;
  readonly originalCode: string;
  readonly sourceSeverity?: string | null;
  readonly sourceStatus?: string | null;
  readonly domain?: IntegrationSourceDomain | string | null;
  readonly authoritativeModule?: string | null;
  readonly reason: string;
  readonly evidenceRefs?: readonly string[] | null;
  readonly missingEvidence?: readonly string[] | null;
  readonly limitations?: readonly string[] | null;
  readonly scope?: RawDiagnosticScope | null;
  readonly establishedRemediationOwner?: string | null;
}

export interface RawDiagnosticsAssessmentInput {
  readonly contractVersion: string;
  readonly diagnosticsRunId: string;
  readonly findings: readonly RawDiagnosticFindingInput[];
}

export interface DiagnosticsOptions {
  readonly trustedTenantId?: string | null;
  readonly sensitiveValues?: readonly string[] | null;
}

export interface NormalizedVerifiedScope {
  readonly warehouseId: string | null;
  readonly productId: string | null;
  readonly batchId: string | null;
  readonly tenantScopeTag: string | null;
}

export interface NormalizedDiagnostic {
  readonly diagnosticId: string;
  readonly originalFindingId: string | null;
  readonly originalCode: string;
  readonly sourceModule: DiagnosticSourceModule;
  readonly sourceContractVersion: string;
  readonly contractCompatible: boolean;
  readonly category: ExceptionCategory;
  readonly categoryBasis: 'TAXONOMY_MAPPED' | 'CONTRACT_VERSION_MISMATCH' | 'UNSUPPORTED_UNKNOWN_CODE';
  readonly severity: DiagnosticSeverity;
  readonly severityBasis: 'SOURCE_AUTHORITATIVE' | 'UNASSIGNED_NO_SOURCE_SEVERITY';
  readonly sourceSeverity: string | null;
  readonly sourceStatus: string | null;
  readonly isConfirmedFailure: boolean;
  readonly domain: IntegrationSourceDomain | null;
  readonly authoritativeModule: string | null;
  readonly affectedScope: NormalizedVerifiedScope | null;
  readonly reason: string;
  readonly redactionApplied: boolean;
  readonly redactionCount: number;
  readonly evidenceRefs: readonly string[];
  readonly relatedDiagnosticIds: readonly string[];
  readonly missingEvidence: readonly string[];
  readonly limitations: readonly string[];
  readonly remediationOwner: string | null;
  readonly crossTenantReference: boolean;
}

export interface DuplicateClusterSummary {
  readonly clusterId: string;
  readonly fingerprintKey: string;
  readonly category: ExceptionCategory;
  readonly originalCode: string;
  readonly memberDiagnosticIds: readonly string[];
  readonly count: number;
}

export interface CorrelationGroupSummary {
  readonly groupId: string;
  readonly correlationKey: string;
  readonly correlationKind: 'CATEGORY_GROUP' | 'CROSS_DOMAIN_CONFLICT' | 'TENANT_BOUNDARY_ALERT';
  readonly category: ExceptionCategory;
  readonly domains: readonly IntegrationSourceDomain[];
  readonly memberDiagnosticIds: readonly string[];
  readonly distinctSourceStatuses: readonly string[];
  readonly distinctSourceSeverities: readonly string[];
  readonly hasConflictingStatusesOrSeverities: boolean;
  readonly highestSeverity: DiagnosticSeverity;
  readonly causalityProven: false;
  readonly upstreamDefectsClosed: false;
}

export interface DiagnosticsDerivedSummaries {
  readonly totalInputFindings: number;
  readonly totalNormalizedDiagnostics: number;
  readonly malformedEntryCount: number;
  readonly unknownCategoryCount: number;
  readonly incompatibleContractCount: number;
  readonly crossTenantReferencesDetected: boolean;
  readonly highestSeverity: DiagnosticSeverity;
  readonly severityCounts: Readonly<Record<DiagnosticSeverity, number>>;
  readonly categoryCounts: Readonly<Record<string, number>>;
  readonly statusCounts: Readonly<Record<string, number>>;
  readonly duplicateClusters: readonly DuplicateClusterSummary[];
  readonly correlationGroups: readonly CorrelationGroupSummary[];
}

export interface CrossDomainDiagnosticsResult {
  readonly ok: boolean;
  readonly status: DiagnosticAssessmentStatus;
  readonly contractVersion: typeof DIAGNOSTICS_CONTRACT_VERSION;
  readonly taxonomyVersion: typeof EXCEPTION_TAXONOMY_VERSION;
  readonly diagnosticsRunId: string | null;
  readonly rootDiagnostics: readonly NormalizedDiagnostic[];
  readonly derivedSummaries: DiagnosticsDerivedSummaries;
  readonly rejectedEntries: readonly string[];
  readonly unsupportedLimitations: readonly string[];
  readonly observations: readonly HistoricalObservationRecord[];
  readonly openBlockers: readonly string[];
  readonly nonClaims: DiagnosticsNonClaims;
}

// ---------------------------------------------------------------------------
// 4. Internal Pure Helpers (Zero Date.now, Math.random, localeCompare, crypto)
// ---------------------------------------------------------------------------

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const VALID_DOMAINS = new Set<string>(Object.values(IntegrationSourceDomain));
const VALID_SOURCE_MODULES = new Set<string>([
  'P3_10_2_CROSS_DOMAIN_CONTRACT',
  'P3_10_3_DEPENDENCY_GRAPH',
  'P3_10_4_RECONCILIATION_ENVELOPE',
  'P3_10_5_WRCC',
  'P3_10_6_VCEC',
  'P3_10_7_TABA',
]);

const NON_CONFIRMED_STATUSES = new Set<string>([
  'UNVERIFIED',
  'UNSUPPORTED',
  'INCOMPLETE',
  'UNKNOWN',
  'NOT_PROVIDED',
  'UNAVAILABLE',
  'PARTIAL',
]);

const NON_CONFIRMED_CATEGORIES = new Set<ExceptionCategory>([
  ExceptionCategory.EvidenceMissing,
  ExceptionCategory.EvidenceIncomplete,
  ExceptionCategory.EvidenceStale,
  ExceptionCategory.UnsupportedComparison,
  ExceptionCategory.UnverifiedCondition,
  ExceptionCategory.UnknownUnsupported,
]);

function compareAscii(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  const seen = new WeakSet<object>();
  const walk = (target: object): void => {
    if (seen.has(target)) return;
    seen.add(target);
    if (!Object.isFrozen(target)) Object.freeze(target);
    const keys = Object.keys(target);
    for (let i = 0; i < keys.length; i += 1) {
      const child = (target as Record<string, unknown>)[keys[i]];
      if (child !== null && typeof child === 'object') walk(child);
    }
  };
  walk(value as unknown as object);
  return value;
}

/**
 * Pure deterministic 64-bit FNV-1a hex digest for stable diagnostic/group IDs.
 * Uses BigInt arithmetic; zero Node crypto or randomness.
 */
function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

function validateSafeId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!SAFE_ID_RE.test(raw)) return null;
  return raw;
}

function maxSeverity(a: DiagnosticSeverity, b: DiagnosticSeverity): DiagnosticSeverity {
  return DIAGNOSTIC_SEVERITY_PRECEDENCE.indexOf(a) <=
    DIAGNOSTIC_SEVERITY_PRECEDENCE.indexOf(b)
    ? a
    : b;
}

function mapSourceSeverity(rawSeverity: string | null | undefined): {
  severity: DiagnosticSeverity;
  basis: 'SOURCE_AUTHORITATIVE' | 'UNASSIGNED_NO_SOURCE_SEVERITY';
} {
  if (typeof rawSeverity !== 'string' || rawSeverity.trim().length === 0) {
    return { severity: 'UNASSIGNED', basis: 'UNASSIGNED_NO_SOURCE_SEVERITY' };
  }
  const normalized = rawSeverity.trim().toLowerCase();
  switch (normalized) {
    case 'critical':
      return { severity: 'CRITICAL', basis: 'SOURCE_AUTHORITATIVE' };
    case 'high':
    case 'error':
      return { severity: 'HIGH', basis: 'SOURCE_AUTHORITATIVE' };
    case 'medium':
    case 'warning':
      return { severity: 'MEDIUM', basis: 'SOURCE_AUTHORITATIVE' };
    case 'low':
      return { severity: 'LOW', basis: 'SOURCE_AUTHORITATIVE' };
    case 'info':
    case 'informational':
      return { severity: 'INFORMATIONAL', basis: 'SOURCE_AUTHORITATIVE' };
    default:
      return { severity: 'UNASSIGNED', basis: 'UNASSIGNED_NO_SOURCE_SEVERITY' };
  }
}

function redactSensitiveText(
  rawText: string,
  extraSensitiveValues: readonly string[],
): { text: string; redacted: boolean; count: number } {
  let out = rawText.slice(0, MAX_DIAGNOSTICS_REASON_LENGTH);
  let count = 0;

  const replacePattern = (re: RegExp, replacement: string): void => {
    out = out.replace(re, () => {
      count += 1;
      return replacement;
    });
  };

  // Redact explicit JWTs, bearer tokens, and secret/password/token key-value pairs
  replacePattern(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted:jwt]');
  replacePattern(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, 'Bearer [redacted:token]');
  replacePattern(
    /\b(api[_-]?key|secret|password|passwd|access[_-]?token|refresh[_-]?token)\s*[:=]\s*[^\s,;]+/gi,
    '$1=[redacted:secret]',
  );

  // Redact caller-supplied sensitive literal identifiers (longest first)
  const sortedSecrets = [...extraSensitiveValues]
    .filter((v) => typeof v === 'string' && v.length >= 3)
    .sort((a, b) => b.length - a.length || compareAscii(a, b));
  for (let i = 0; i < sortedSecrets.length; i += 1) {
    const val = sortedSecrets[i];
    if (out.includes(val)) {
      const parts = out.split(val);
      count += parts.length - 1;
      out = parts.join('[redacted:identifier]');
    }
  }

  return { text: out, redacted: count > 0, count };
}

function inspectObjectSafety(root: unknown): { ok: boolean; reason: string | null } {
  let totalNodes = 0;
  const activeStack = new WeakSet<object>();

  const visit = (value: unknown, path: string, depth: number): string | null => {
    totalNodes += 1;
    if (totalNodes > MAX_DIAGNOSTICS_NODES) {
      return `Input exceeds MAX_DIAGNOSTICS_NODES (${MAX_DIAGNOSTICS_NODES}).`;
    }
    if (depth > MAX_DIAGNOSTICS_DEPTH) {
      return `Input exceeds MAX_DIAGNOSTICS_DEPTH (${MAX_DIAGNOSTICS_DEPTH}).`;
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        return `Disallowed primitive type (${typeof value}) at ${path}.`;
      }
      return null;
    }
    const obj = value as object;
    if (activeStack.has(obj)) {
      return `Circular reference detected at ${path}.`;
    }
    if (Array.isArray(obj)) {
      if (obj.length > MAX_DIAGNOSTICS_ITEMS) {
        return `Array at ${path} exceeds MAX_DIAGNOSTICS_ITEMS (${MAX_DIAGNOSTICS_ITEMS}).`;
      }
      activeStack.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          return `Accessor property disallowed at ${path}[${i}].`;
        }
        const err = visit(obj[i], `${path}[${i}]`, depth + 1);
        if (err) return err;
      }
      activeStack.delete(obj);
      return null;
    }
    if (!isPlainObject(obj)) {
      return `Non-plain object rejected at ${path}.`;
    }
    activeStack.add(obj);
    const keys = Object.getOwnPropertyNames(obj).sort(compareAscii);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
        return `Forbidden prototype key "${k}" rejected at ${path}.${k}.`;
      }
      const desc = Object.getOwnPropertyDescriptor(obj, k);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        return `Accessor property disallowed at ${path}.${k}.`;
      }
      const err = visit(obj[k], `${path}.${k}`, depth + 1);
      if (err) return err;
    }
    activeStack.delete(obj);
    return null;
  };

  const err = visit(root, '$', 0);
  return { ok: err === null, reason: err };
}

function normalizeStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    if (typeof raw[i] === 'string' && raw[i].trim().length > 0) {
      unique.add(raw[i].trim().slice(0, 128));
    }
  }
  return [...unique].sort(compareAscii);
}

function emptySeverityCounts(): Record<DiagnosticSeverity, number> {
  return {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    INFORMATIONAL: 0,
    UNASSIGNED: 0,
  };
}

function failClosedResult(reason: string): CrossDomainDiagnosticsResult {
  return deepFreeze({
    ok: false,
    status: 'FAIL_CLOSED',
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    taxonomyVersion: EXCEPTION_TAXONOMY_VERSION,
    diagnosticsRunId: null,
    rootDiagnostics: [],
    derivedSummaries: {
      totalInputFindings: 0,
      totalNormalizedDiagnostics: 0,
      malformedEntryCount: 0,
      unknownCategoryCount: 0,
      incompatibleContractCount: 0,
      crossTenantReferencesDetected: false,
      highestSeverity: 'UNASSIGNED',
      severityCounts: emptySeverityCounts(),
      categoryCounts: {},
      statusCounts: {},
      duplicateClusters: [],
      correlationGroups: [],
    },
    rejectedEntries: [reason],
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: DIAGNOSTICS_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 5. Typed Source-Module Adapters (P3.10.2 – P3.10.7 -> RawDiagnosticFindingInput)
// ---------------------------------------------------------------------------

export function adaptP3102Findings(
  findings: readonly CrossDomainIntegrationFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_2_CROSS_DOMAIN_CONTRACT',
    sourceContractVersion: CROSS_DOMAIN_INTEGRATION_CONTRACT_VERSION,
    originalFindingId: f.envelopeId,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: null,
    domain: null,
    authoritativeModule: 'crossDomainIntegrationContracts',
    reason: f.explanation,
    evidenceRefs: f.field ? [f.field] : [],
  }));
}

export function adaptP3103Findings(
  findings: readonly DependencyGraphFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_3_DEPENDENCY_GRAPH',
    sourceContractVersion: DOMAIN_DEPENDENCY_GRAPH_VERSION,
    originalFindingId: f.target,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: null,
    domain: null,
    authoritativeModule: 'domainDependencyGraph',
    reason: f.explanation,
    evidenceRefs: f.relatedIds,
  }));
}

export function adaptP3104Findings(
  findings: readonly ReconciliationEnvelopeFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_4_RECONCILIATION_ENVELOPE',
    sourceContractVersion: INVENTORY_RECONCILIATION_ENVELOPE_VERSION,
    originalFindingId: null,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: f.classificationImpact,
    domain: f.sourceDomains.length > 0 ? f.sourceDomains[0] : null,
    authoritativeModule: 'inventoryReconciliationEnvelope',
    reason: f.explanation,
    evidenceRefs: f.field ? [f.field] : [],
  }));
}

export function adaptP3105Findings(
  findings: readonly WrccFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_5_WRCC',
    sourceContractVersion: WRCC_CONTRACT_VERSION,
    originalFindingId: f.findingId,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: f.classificationImpact,
    domain: f.domain,
    authoritativeModule: f.authoritativeModule,
    reason: f.reason,
    evidenceRefs: [f.field, ...(f.sourceRefId ? [f.sourceRefId] : [])],
    missingEvidence: f.missingEvidence,
  }));
}

export function adaptP3106Findings(
  findings: readonly VcecFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_6_VCEC',
    sourceContractVersion: VCEC_CONTRACT_VERSION,
    originalFindingId: f.findingId,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: f.classificationImpact,
    domain: f.domain,
    authoritativeModule: 'valuationCostEvidenceConsistency',
    reason: f.reason,
    evidenceRefs: [f.rule, f.field, ...(f.sourceRefId ? [f.sourceRefId] : [])],
    missingEvidence: f.missingEvidence,
  }));
}

export function adaptP3107Findings(
  findings: readonly TabaFinding[],
): readonly RawDiagnosticFindingInput[] {
  return findings.map((f) => ({
    sourceModule: 'P3_10_7_TABA',
    sourceContractVersion: TABA_CONTRACT_VERSION,
    originalFindingId: f.findingId,
    originalCode: f.code,
    sourceSeverity: f.severity,
    sourceStatus: f.statusImpact,
    domain: f.affectedDomain,
    authoritativeModule: 'tenantAuthorizationBoundaryAssessment',
    reason: f.reason,
    evidenceRefs: [f.rule, ...(f.sourceRefId ? [f.sourceRefId] : [])],
    missingEvidence: f.missingEvidence,
  }));
}

// ---------------------------------------------------------------------------
// 6. Pure Classification, Correlation & Aggregation Engine
// ---------------------------------------------------------------------------

export function classifyAndCorrelateExceptions(
  rawInput: unknown,
  options: DiagnosticsOptions = {},
): CrossDomainDiagnosticsResult {
  if (!isPlainObject(rawInput)) {
    return failClosedResult('Diagnostics input must be a plain object.');
  }

  const safety = inspectObjectSafety(rawInput);
  if (!safety.ok) {
    return failClosedResult(safety.reason ?? 'Unsafe input structure rejected.');
  }

  if (rawInput.contractVersion !== DIAGNOSTICS_CONTRACT_VERSION) {
    return failClosedResult(
      `Unsupported contractVersion; expected "${DIAGNOSTICS_CONTRACT_VERSION}".`,
    );
  }

  const runId = validateSafeId(rawInput.diagnosticsRunId);
  if (!runId) {
    return failClosedResult('Invalid or missing diagnosticsRunId.');
  }

  if (!Array.isArray(rawInput.findings)) {
    return failClosedResult('findings must be an array.');
  }

  const extraSensitive: string[] = [];
  if (Array.isArray(options.sensitiveValues)) {
    for (let i = 0; i < options.sensitiveValues.length; i += 1) {
      if (typeof options.sensitiveValues[i] === 'string') {
        extraSensitive.push(options.sensitiveValues[i]);
      }
    }
  }
  const trustedTenantId =
    typeof options.trustedTenantId === 'string' && options.trustedTenantId.trim().length > 0
      ? options.trustedTenantId.trim()
      : null;

  const rejectedEntries: string[] = [];
  const rawDiagnostics: Array<
    Omit<NormalizedDiagnostic, 'relatedDiagnosticIds'> & {
      readonly duplicateFingerprint: string;
      readonly rawTenantId: string | null;
    }
  > = [];

  const observedTenantIds = new Set<string>();
  let incompatibleContractCount = 0;
  let unknownCategoryCount = 0;

  for (let i = 0; i < rawInput.findings.length; i += 1) {
    const entry = rawInput.findings[i];
    if (!isPlainObject(entry)) {
      rejectedEntries.push(`findings[${i}]: entry must be a plain object.`);
      continue;
    }
    const rawCode = entry.originalCode;
    const rawReason = entry.reason;
    const rawVersion = entry.sourceContractVersion;
    if (
      typeof rawCode !== 'string' ||
      rawCode.trim().length === 0 ||
      typeof rawReason !== 'string' ||
      typeof rawVersion !== 'string' ||
      rawVersion.trim().length === 0
    ) {
      rejectedEntries.push(
        `findings[${i}]: missing required originalCode, sourceContractVersion, or reason.`,
      );
      continue;
    }

    const originalCode = rawCode.trim().slice(0, 128);
    const sourceContractVersion = rawVersion.trim().slice(0, 64);
    const sourceModule: DiagnosticSourceModule =
      typeof entry.sourceModule === 'string' && VALID_SOURCE_MODULES.has(entry.sourceModule)
        ? (entry.sourceModule as DiagnosticSourceModule)
        : 'UNKNOWN_MODULE';

    const expectedVersion =
      sourceModule !== 'UNKNOWN_MODULE'
        ? SUPPORTED_SOURCE_MODULE_VERSIONS[sourceModule]
        : null;
    const contractCompatible =
      expectedVersion !== null && sourceContractVersion === expectedVersion;
    if (!contractCompatible) incompatibleContractCount += 1;

    const mappedCategory = KNOWN_FINDING_CODE_TO_CATEGORY[originalCode];
    let category: ExceptionCategory;
    let categoryBasis: NormalizedDiagnostic['categoryBasis'];
    if (!contractCompatible) {
      category = ExceptionCategory.ContractIncompatible;
      categoryBasis = 'CONTRACT_VERSION_MISMATCH';
    } else if (mappedCategory !== undefined) {
      category = mappedCategory;
      categoryBasis = 'TAXONOMY_MAPPED';
    } else {
      category = ExceptionCategory.UnknownUnsupported;
      categoryBasis = 'UNSUPPORTED_UNKNOWN_CODE';
    }
    if (category === ExceptionCategory.UnknownUnsupported) unknownCategoryCount += 1;

    const sev = mapSourceSeverity(
      typeof entry.sourceSeverity === 'string' ? entry.sourceSeverity : null,
    );
    const sourceStatus =
      typeof entry.sourceStatus === 'string' && entry.sourceStatus.trim().length > 0
        ? entry.sourceStatus.trim().toUpperCase().slice(0, 64)
        : null;

    const isConfirmedFailure =
      !NON_CONFIRMED_CATEGORIES.has(category) &&
      (sourceStatus === null || !NON_CONFIRMED_STATUSES.has(sourceStatus)) &&
      sev.severity !== 'INFORMATIONAL' &&
      sev.severity !== 'UNASSIGNED';

    const domain: IntegrationSourceDomain | null =
      typeof entry.domain === 'string' && VALID_DOMAINS.has(entry.domain)
        ? (entry.domain as IntegrationSourceDomain)
        : null;

    const originalFindingId = validateSafeId(entry.originalFindingId);
    const authoritativeModule = validateSafeId(entry.authoritativeModule);
    const remediationOwner = validateSafeId(entry.establishedRemediationOwner);

    // Affected scope is populated ONLY when scopeVerified === true
    let affectedScope: NormalizedVerifiedScope | null = null;
    let rawTenantId: string | null = null;
    let crossTenantReference = false;
    if (isPlainObject(entry.scope)) {
      const s = entry.scope as RawDiagnosticScope;
      if (typeof s.tenantId === 'string' && s.tenantId.trim().length > 0) {
        rawTenantId = s.tenantId.trim();
        observedTenantIds.add(rawTenantId);
        if (trustedTenantId !== null && rawTenantId !== trustedTenantId) {
          crossTenantReference = true;
        }
      }
      if (s.scopeVerified === true) {
        affectedScope = {
          warehouseId: validateSafeId(s.warehouseId),
          productId: validateSafeId(s.productId),
          batchId: validateSafeId(s.batchId),
          tenantScopeTag:
            rawTenantId !== null
              ? crossTenantReference
                ? '[redacted:cross_tenant]'
                : s.tenantScopeVerified === true
                  ? '[redacted:verified_tenant]'
                  : '[redacted:unverified_tenant]'
              : null,
        };
      }
    }

    // Build redaction list (automatically redact cross-tenant or raw tenant IDs in text)
    const entrySecrets = rawTenantId ? [...extraSensitive, rawTenantId] : extraSensitive;
    const redacted = redactSensitiveText(rawReason, entrySecrets);
    const evidenceRefs = normalizeStringArray(entry.evidenceRefs);
    const missingEvidence = normalizeStringArray(entry.missingEvidence);
    const limitations = normalizeStringArray(entry.limitations);

    const scopeKey = affectedScope
      ? `${affectedScope.warehouseId ?? ''}|${affectedScope.productId ?? ''}|${affectedScope.batchId ?? ''}`
      : 'unverified';
    const duplicateFingerprint = fnv1a64Hex(
      `${sourceModule}|${originalCode}|${domain ?? ''}|${scopeKey}|${redacted.text}`,
    );
    const diagnosticId = `diag-${fnv1a64Hex(
      `${sourceModule}|${sourceContractVersion}|${originalFindingId ?? ''}|${originalCode}|${domain ?? ''}|${scopeKey}|${redacted.text}`,
    )}`;

    rawDiagnostics.push({
      diagnosticId,
      originalFindingId,
      originalCode,
      sourceModule,
      sourceContractVersion,
      contractCompatible,
      category,
      categoryBasis,
      severity: sev.severity,
      severityBasis: sev.basis,
      sourceSeverity:
        typeof entry.sourceSeverity === 'string' ? entry.sourceSeverity.trim() : null,
      sourceStatus,
      isConfirmedFailure,
      domain,
      authoritativeModule,
      affectedScope,
      reason: redacted.text,
      redactionApplied: redacted.redacted,
      redactionCount: redacted.count,
      evidenceRefs,
      missingEvidence,
      limitations,
      remediationOwner,
      crossTenantReference,
      duplicateFingerprint,
      rawTenantId,
    });
  }

  // Detect multi-tenant references even when no trustedTenantId was passed
  const crossTenantAcrossSet = observedTenantIds.size > 1;
  const finalizedPreSort = rawDiagnostics.map((d) => ({
    ...d,
    crossTenantReference:
      d.crossTenantReference || (crossTenantAcrossSet && d.rawTenantId !== null),
  }));
  const crossTenantReferencesDetected = finalizedPreSort.some((d) => d.crossTenantReference);

  // Deterministic ordering: severity precedence -> category ASCII -> diagnosticId ASCII
  finalizedPreSort.sort((a, b) => {
    const sevDiff =
      DIAGNOSTIC_SEVERITY_PRECEDENCE.indexOf(a.severity) -
      DIAGNOSTIC_SEVERITY_PRECEDENCE.indexOf(b.severity);
    if (sevDiff !== 0) return sevDiff;
    const catDiff = compareAscii(a.category, b.category);
    if (catDiff !== 0) return catDiff;
    return compareAscii(a.diagnosticId, b.diagnosticId);
  });

  // Duplicate cluster detection
  const dupBuckets = new Map<
    string,
    { category: ExceptionCategory; code: string; ids: string[] }
  >();
  for (let i = 0; i < finalizedPreSort.length; i += 1) {
    const d = finalizedPreSort[i];
    const bucket = dupBuckets.get(d.duplicateFingerprint);
    if (bucket) {
      bucket.ids.push(d.diagnosticId);
    } else {
      dupBuckets.set(d.duplicateFingerprint, {
        category: d.category,
        code: d.originalCode,
        ids: [d.diagnosticId],
      });
    }
  }
  const duplicateClusters: DuplicateClusterSummary[] = [];
  for (const [fp, bucket] of dupBuckets.entries()) {
    if (bucket.ids.length > 1) {
      const sortedIds = [...bucket.ids].sort(compareAscii);
      duplicateClusters.push({
        clusterId: `dup-${fp}`,
        fingerprintKey: fp,
        category: bucket.category,
        originalCode: bucket.code,
        memberDiagnosticIds: sortedIds,
        count: sortedIds.length,
      });
    }
  }
  duplicateClusters.sort((a, b) => compareAscii(a.clusterId, b.clusterId));

  // Category & cross-domain correlation groups (NEVER implies causality)
  const categoryBuckets = new Map<ExceptionCategory, typeof finalizedPreSort>();
  for (let i = 0; i < finalizedPreSort.length; i += 1) {
    const d = finalizedPreSort[i];
    const list = categoryBuckets.get(d.category);
    if (list) list.push(d);
    else categoryBuckets.set(d.category, [d]);
  }

  const correlationGroups: CorrelationGroupSummary[] = [];
  for (const [category, members] of categoryBuckets.entries()) {
    const memberIds = [...new Set(members.map((m) => m.diagnosticId))].sort(compareAscii);
    const domains = [
      ...new Set(
        members
          .map((m) => m.domain)
          .filter((x): x is IntegrationSourceDomain => x !== null),
      ),
    ].sort(compareAscii);
    const distinctStatuses = [
      ...new Set(
        members
          .map((m) => m.sourceStatus)
          .filter((x): x is string => x !== null),
      ),
    ].sort(compareAscii);
    const distinctSeverities = [
      ...new Set(members.map((m) => m.severity)),
    ].sort(compareAscii);
    let highest: DiagnosticSeverity = 'UNASSIGNED';
    for (let i = 0; i < members.length; i += 1) {
      highest = maxSeverity(highest, members[i].severity);
    }
    const isTenantAlert =
      category === ExceptionCategory.TenantBoundary ||
      members.some((m) => m.crossTenantReference);
    const isCrossDomain = domains.length > 1;
    const correlationKind: CorrelationGroupSummary['correlationKind'] = isTenantAlert
      ? 'TENANT_BOUNDARY_ALERT'
      : isCrossDomain
        ? 'CROSS_DOMAIN_CONFLICT'
        : 'CATEGORY_GROUP';
    const correlationKey = `${correlationKind}|${category}|${domains.join(',')}`;
    correlationGroups.push({
      groupId: `grp-${fnv1a64Hex(correlationKey)}`,
      correlationKey,
      correlationKind,
      category,
      domains,
      memberDiagnosticIds: memberIds,
      distinctSourceStatuses: distinctStatuses,
      distinctSourceSeverities: distinctSeverities,
      hasConflictingStatusesOrSeverities:
        distinctStatuses.length > 1 || distinctSeverities.length > 1,
      highestSeverity: highest,
      causalityProven: false,
      upstreamDefectsClosed: false,
    });
  }
  correlationGroups.sort((a, b) => compareAscii(a.groupId, b.groupId));

  // Build relatedDiagnosticIds map (other members sharing the same category group)
  const relatedMap = new Map<string, Set<string>>();
  for (let i = 0; i < finalizedPreSort.length; i += 1) {
    relatedMap.set(finalizedPreSort[i].diagnosticId, new Set<string>());
  }
  for (let i = 0; i < correlationGroups.length; i += 1) {
    const members = correlationGroups[i].memberDiagnosticIds;
    if (members.length < 2) continue;
    for (let j = 0; j < members.length; j += 1) {
      const target = relatedMap.get(members[j]);
      if (!target) continue;
      for (let k = 0; k < members.length; k += 1) {
        if (members[k] !== members[j]) target.add(members[k]);
      }
    }
  }

  // Finalize rootDiagnostics (stripping internal fields) & compute summary counts
  const severityCounts = emptySeverityCounts();
  const categoryCounts: Record<string, number> = {};
  const statusCounts: Record<string, number> = {};
  let highestSeverity: DiagnosticSeverity = 'UNASSIGNED';

  const rootDiagnostics: NormalizedDiagnostic[] = finalizedPreSort.map((d) => {
    severityCounts[d.severity] += 1;
    categoryCounts[d.category] = (categoryCounts[d.category] ?? 0) + 1;
    const statusKey = d.sourceStatus ?? 'UNSPECIFIED';
    statusCounts[statusKey] = (statusCounts[statusKey] ?? 0) + 1;
    highestSeverity = maxSeverity(highestSeverity, d.severity);
    const relSet = relatedMap.get(d.diagnosticId);
    return {
      diagnosticId: d.diagnosticId,
      originalFindingId: d.originalFindingId,
      originalCode: d.originalCode,
      sourceModule: d.sourceModule,
      sourceContractVersion: d.sourceContractVersion,
      contractCompatible: d.contractCompatible,
      category: d.category,
      categoryBasis: d.categoryBasis,
      severity: d.severity,
      severityBasis: d.severityBasis,
      sourceSeverity: d.sourceSeverity,
      sourceStatus: d.sourceStatus,
      isConfirmedFailure: d.isConfirmedFailure,
      domain: d.domain,
      authoritativeModule: d.authoritativeModule,
      affectedScope: d.affectedScope,
      reason: d.reason,
      redactionApplied: d.redactionApplied,
      redactionCount: d.redactionCount,
      evidenceRefs: d.evidenceRefs,
      relatedDiagnosticIds: relSet ? [...relSet].sort(compareAscii) : [],
      missingEvidence: d.missingEvidence,
      limitations: d.limitations,
      remediationOwner: d.remediationOwner,
      crossTenantReference: d.crossTenantReference,
    };
  });

  const sortedCategoryCounts: Record<string, number> = {};
  for (const k of Object.keys(categoryCounts).sort(compareAscii)) {
    sortedCategoryCounts[k] = categoryCounts[k];
  }
  const sortedStatusCounts: Record<string, number> = {};
  for (const k of Object.keys(statusCounts).sort(compareAscii)) {
    sortedStatusCounts[k] = statusCounts[k];
  }

  const status: DiagnosticAssessmentStatus =
    rejectedEntries.length > 0 ? 'PARTIAL' : 'DIAGNOSED';

  return deepFreeze({
    ok: status === 'DIAGNOSED',
    status,
    contractVersion: DIAGNOSTICS_CONTRACT_VERSION,
    taxonomyVersion: EXCEPTION_TAXONOMY_VERSION,
    diagnosticsRunId: runId,
    rootDiagnostics,
    derivedSummaries: {
      totalInputFindings: rawInput.findings.length,
      totalNormalizedDiagnostics: rootDiagnostics.length,
      malformedEntryCount: rejectedEntries.length,
      unknownCategoryCount,
      incompatibleContractCount,
      crossTenantReferencesDetected,
      highestSeverity,
      severityCounts,
      categoryCounts: sortedCategoryCounts,
      statusCounts: sortedStatusCounts,
      duplicateClusters,
      correlationGroups,
    },
    rejectedEntries,
    unsupportedLimitations: UNSUPPORTED_SOURCE_FIELDS_AND_GAPS,
    observations: HISTORICAL_OBSERVATIONS,
    openBlockers: PRESERVED_OPEN_BLOCKERS,
    nonClaims: DIAGNOSTICS_NON_CLAIMS,
  });
}

// ---------------------------------------------------------------------------
// 7. Deterministic JSON Serialization Helper
// ---------------------------------------------------------------------------

function canonicalizeForJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeForJson(item));
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort(compareAscii);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    out[k] = canonicalizeForJson(record[k]);
  }
  return out;
}

export function serializeDiagnosticsDeterministically(value: unknown): string {
  return JSON.stringify(canonicalizeForJson(value));
}
