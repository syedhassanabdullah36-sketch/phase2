/**
 * P8.09 — Dispatch Manifest, Load Sheet & Custody Handover Contracts.
 *
 * Pure, DB-agnostic, immutable contracts extending P8.03–P8.08 with versioned
 * manifest/load-sheet verification, exact BigInt conservation equations, and
 * strictly separated physical custody handover governance.
 *
 * STRICT SEPARATION & NON-CLAIM BOUNDARIES:
 * - Manifest prepared != load verified.
 * - Load verified != custody transferred.
 * - Handover proposal valid != authorized handover.
 * - Acknowledgement recorded != live server authorization verified.
 * - Zero P3.3 stock ledger or P3.5 reservation mutations (`WAREHOUSE_POSTING_DISABLED`).
 * - Zero invented P5 `EmployeeId`.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type CustodyHandoverOutcome,
  type DeliveryTripId,
  type DeliveryTripStatus,
  type DeliveryTripStopId,
  type DispatchManifestLineId,
  type DispatchManifestStatus,
} from './deliveryContracts.ts';
import type { UntrustedClientClaims } from './deliveryWorkflowEngine.ts';
import type { DeliveryWorkflowDiagnostic } from './deliveryWorkflowErrors.ts';
import type { AuthorityBoundaryClaims } from './deliveryWorkflowInvariants.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { SalesOrderId, SalesOrderLineId } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, TenantId } from './security.ts';
import type { CustodianRefId, DispatchManifestId } from './transferContracts.ts';
import type { DriverAssignmentRefId } from './vanLoadPlanningContracts.ts';
import type { WarehouseId } from './warehouse.ts';
import type {
  DispatchReadinessResult,
  HandoverRefId,
  PackingPackageId,
} from './warehousePackingDispatchContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';
import type { PackStagingWorkflowId } from './warehouseWorkflowContracts.ts';

export const DELIVERY_MANIFEST_GOVERNANCE_VERSION = 'p8.09.v1' as const;

export const MANIFEST_NON_CLAIMS = Object.freeze({
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  manifestPreparedImpliesLoadVerified: false as const,
  loadVerifiedImpliesCustodyTransferred: false as const,
  handoverProposalImpliesAuthorizedHandover: false as const,
  acknowledgementImpliesLiveAuthVerified: false as const,
  executesCustodyTransfer: false as const,
  executesDispatch: false as const,
  modifiesStockLedger: false as const,
  mutatesReservations: false as const,
  enablesWarehousePosting: false as const,
  hasCanonicalP5EmployeeId: false as const,
  isLiveAuthorization: false as const,
  isPersisted: false as const,
});

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryManifestErrorCode {
  CrossTenantMismatch = 'DLV_MAN_CROSS_TENANT_MISMATCH',
  WarehouseMismatch = 'DLV_MAN_WAREHOUSE_MISMATCH',
  TripStateInvalid = 'DLV_MAN_TRIP_STATE_INVALID',
  TerminalTripForbidden = 'DLV_MAN_TERMINAL_TRIP_FORBIDDEN',
  AssignmentNotReady = 'DLV_MAN_ASSIGNMENT_NOT_READY',
  DispatchReadinessMissing = 'DLV_MAN_DISPATCH_READINESS_MISSING',
  DispatchReadinessBlocked = 'DLV_MAN_DISPATCH_READINESS_BLOCKED',
  DuplicateLine = 'DLV_MAN_DUPLICATE_LINE',
  DuplicateOperation = 'DLV_MAN_DUPLICATE_OPERATION',
  IdempotencyPayloadConflict = 'DLV_MAN_IDEMPOTENCY_CONFLICT',
  StaleVersion = 'DLV_MAN_STALE_VERSION',
  InvalidDigest = 'DLV_MAN_INVALID_DIGEST',
  InvalidQuantity = 'DLV_MAN_INVALID_QUANTITY',
  LoadConservationViolation = 'DLV_MAN_LOAD_CONSERVATION_VIOLATION',
  HandoverConservationViolation = 'DLV_MAN_HANDOVER_CONSERVATION_VIOLATION',
  UnitOrBatchMismatch = 'DLV_MAN_UNIT_OR_BATCH_MISMATCH',
  LoadDiscrepancyUnexplained = 'DLV_MAN_LOAD_DISCREPANCY_UNEXPLAINED',
  LoadVerificationContradictory = 'DLV_MAN_LOAD_VERIFICATION_CONTRADICTORY',
  LoadVerificationRequired = 'DLV_MAN_LOAD_VERIFICATION_REQUIRED',
  AmendmentImmutable = 'DLV_MAN_AMENDMENT_IMMUTABLE',
  AmendmentHistoryInvalid = 'DLV_MAN_AMENDMENT_HISTORY_INVALID',
  AmendmentReasonRequired = 'DLV_MAN_AMENDMENT_REASON_REQUIRED',
  AuthUnavailable = 'DLV_MAN_AUTH_UNAVAILABLE',
  WarehouseAccessUnavailable = 'DLV_MAN_WAREHOUSE_ACCESS_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_MAN_UNTRUSTED_AUTH_CLAIM',
  ApprovalUnavailableOrInvalid = 'DLV_MAN_APPROVAL_INVALID',
  SodViolation = 'DLV_MAN_SOD_VIOLATION',
  AiActorForbidden = 'DLV_MAN_AI_ACTOR_FORBIDDEN',
  VehicleAsCustodian = 'DLV_MAN_VEHICLE_AS_CUSTODIAN',
  HandoverEvidenceMissing = 'DLV_MAN_HANDOVER_EVIDENCE_MISSING',
  AcknowledgementConflict = 'DLV_MAN_ACKNOWLEDGEMENT_CONFLICT',
  NonClaimBoundaryBreach = 'DLV_MAN_NON_CLAIM_BREACH',
}

export interface ManifestGovernanceIssue {
  readonly code: DeliveryManifestErrorCode;
  readonly severity: 'error' | 'warning';
  readonly ref: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}

// ---------------------------------------------------------------------------
// Load Sheet & Manifest Contracts
// ---------------------------------------------------------------------------

export type LoadSheetStatus = 'draft' | 'verified' | 'discrepancy_flagged';

export interface LoadSheetLineRecord {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly stopId: DeliveryTripStopId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly packStagingId: PackStagingWorkflowId;
  readonly packageId: PackingPackageId;
  readonly handlingUnitId: HandlingUnitId | null;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly expectedBaseUnitId?: UnitId;
  readonly batchId: BatchId | null;
  readonly expectedBatchId?: BatchId | null;
  /** Exact BigInt scaled integer (`QUANTITY_SCALE = 1000`). */
  readonly expectedQty: ScaledQuantity;
  readonly loadedQty: ScaledQuantity;
  readonly notLoadedQty: ScaledQuantity;
  readonly discrepancyRef: string | null;
}

export interface LoadSheetRecord {
  readonly loadSheetId: string;
  readonly manifestId: DispatchManifestId;
  readonly tripId: DeliveryTripId;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly manifestVersion: number;
  readonly status: LoadSheetStatus;
  readonly lines: readonly LoadSheetLineRecord[];
  readonly preparedByActorId: ActorId;
  readonly verifiedByActorId: ActorId | null;
  readonly verifiedAtUtc: string | null;
  readonly isCustodyTransferred: false;
}

export interface ManifestAmendmentHistoryEntry {
  readonly manifestId: DispatchManifestId;
  readonly manifestVersion: number;
  readonly supersedesManifestId: DispatchManifestId | null;
  readonly amendmentReason: string | null;
  readonly amendedByActorId: ActorId;
  readonly approvedByActorId: ActorId | null;
  readonly occurredAtUtc: string;
}

export interface AssignmentHandoverReadinessRef {
  readonly assignmentRefId: DriverAssignmentRefId;
  readonly tenantId: TenantId;
  readonly tripId: DeliveryTripId;
  readonly warehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly driverActorId: ActorId;
  readonly custodianRefId: CustodianRefId;
  readonly handoverReady: boolean;
}

export interface ManifestSourceReadinessRef {
  readonly packStagingId: PackStagingWorkflowId;
  readonly tenantId: TenantId;
  readonly result: DispatchReadinessResult;
}

export interface ManifestAuthContext {
  readonly authResolverAvailable: boolean;
  readonly warehouseAccessVerified: boolean | null;
  readonly approvalAuthorityAvailable: boolean;
  readonly approvalRefId: string | null;
  readonly approvalStatus: 'approved' | 'rejected' | 'pending' | 'expired' | 'not_provided';
  readonly untrustedClientClaims?: UntrustedClientClaims | null;
}

export interface ManifestRoleActors {
  readonly proposerActorId: ActorId;
  readonly proposerActorKind: ActorKind;
  readonly verifierActorId: ActorId | null;
  readonly verifierActorKind: ActorKind | null;
  readonly approverActorId: ActorId | null;
  readonly approverActorKind: ActorKind | null;
}

export interface EvaluateManifestInput {
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly tripId: DeliveryTripId;
  readonly tripStatus: DeliveryTripStatus;
  readonly manifestId: DispatchManifestId;
  readonly manifestStatus: DispatchManifestStatus;
  readonly manifestVersion: number;
  readonly currentVersion: number;
  readonly expectedVersion: number;
  readonly contentDigestSha256: string;
  readonly previousManifest?: {
    readonly manifestId: DispatchManifestId;
    readonly manifestVersion: number;
    readonly status: DispatchManifestStatus;
    readonly loadSheetStatus: LoadSheetStatus;
  } | null;
  readonly supersedesManifestId: DispatchManifestId | null;
  readonly amendmentReason: string | null;
  readonly amendmentHistory: readonly ManifestAmendmentHistoryEntry[];
  readonly assignmentReadiness: AssignmentHandoverReadinessRef | null;
  readonly sourceReadinessRefs: readonly ManifestSourceReadinessRef[];
  readonly loadSheet: LoadSheetRecord;
  readonly actors: ManifestRoleActors;
  readonly auth: ManifestAuthContext;
  readonly createdAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export interface ManifestEvaluationOutcome {
  readonly governanceVersion: typeof DELIVERY_MANIFEST_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly stage: 'manifest_prepared' | 'load_verified' | 'blocked';
  readonly nextVersion: number | null;
  readonly loadConservationBalanced: boolean;
  readonly preservedHistory: readonly ManifestAmendmentHistoryEntry[];
  readonly issues: readonly ManifestGovernanceIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly manifestPreparedImpliesLoadVerified: false;
  readonly loadVerifiedImpliesCustodyTransferred: false;
  readonly handoverProposalImpliesAuthorizedHandover: false;
  readonly acknowledgementImpliesLiveAuthVerified: false;
  readonly executesCustodyTransfer: false;
  readonly executesDispatch: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly enablesWarehousePosting: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// Custody Handover Evaluation Contracts
// ---------------------------------------------------------------------------

export interface CustodyHandoverLineAccounting {
  readonly manifestLineId: DispatchManifestLineId;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId | null;
  /** Exact BigInt scaled integer (`QUANTITY_SCALE = 1000`). */
  readonly loadedQty: ScaledQuantity;
  readonly acknowledgedQty: ScaledQuantity;
  readonly disputedQty: ScaledQuantity;
  readonly unresolvedQty: ScaledQuantity;
  readonly discrepancyRef: string | null;
}

export interface HandoverRoleActors extends ManifestRoleActors {
  readonly releasingActorId: ActorId;
  readonly releasingActorKind: ActorKind;
  readonly receivingDriverActorId: ActorId;
  readonly receivingDriverActorKind: ActorKind;
}

export type HandoverAcknowledgementStatus =
  | 'acknowledged'
  | 'rejected'
  | 'disputed'
  | 'pending'
  | 'interrupted';

export interface EvaluateCustodyHandoverInput {
  readonly handoverRefId: HandoverRefId;
  readonly operationId: string;
  readonly requestHashSha256: string;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly tripId: DeliveryTripId;
  readonly tripStatus: DeliveryTripStatus;
  readonly manifestId: DispatchManifestId;
  readonly manifestStatus: DispatchManifestStatus;
  readonly manifestDigestSha256: string;
  readonly loadSheetStatus: LoadSheetStatus;
  readonly currentVersion: number;
  readonly expectedVersion: number;
  readonly assignmentReadiness: AssignmentHandoverReadinessRef | null;
  readonly fromCustodianRefId: CustodianRefId;
  readonly toCustodianRefId: CustodianRefId;
  readonly vehicleRefId: VehicleRefId;
  readonly requestedOutcome: CustodyHandoverOutcome;
  readonly driverAcknowledgementStatus: HandoverAcknowledgementStatus;
  readonly acceptanceEvidenceRef: string | null;
  readonly exceptionReason: string | null;
  readonly lines: readonly CustodyHandoverLineAccounting[];
  readonly actors: HandoverRoleActors;
  readonly auth: ManifestAuthContext;
  readonly occurredAtUtc: string;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly requestedAuthorityClaims?: AuthorityBoundaryClaims | null;
}

export type HandoverEvaluationStatus =
  | 'handover_proposal_valid'
  | 'rejected'
  | 'disputed'
  | 'interrupted_pending_reconciliation'
  | 'blocked';

export interface CustodyHandoverEvaluationOutcome {
  readonly governanceVersion: typeof DELIVERY_MANIFEST_GOVERNANCE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly idempotentReplay: boolean;
  readonly evaluationStatus: HandoverEvaluationStatus;
  readonly nextVersion: number | null;
  readonly handoverConservationBalanced: boolean;
  readonly requiresServerSideAuthorization: true;
  readonly issues: readonly ManifestGovernanceIssue[];
  readonly workflowDiagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly manifestPreparedImpliesLoadVerified: false;
  readonly loadVerifiedImpliesCustodyTransferred: false;
  readonly handoverProposalImpliesAuthorizedHandover: false;
  readonly acknowledgementImpliesLiveAuthVerified: false;
  readonly executesCustodyTransfer: false;
  readonly executesDispatch: false;
  readonly modifiesStockLedger: false;
  readonly mutatesReservations: false;
  readonly enablesWarehousePosting: false;
  readonly hasCanonicalP5EmployeeId: false;
  readonly isLiveAuthorization: false;
  readonly isPersisted: false;
}

// ---------------------------------------------------------------------------
// 9 History-Preserving Recovery Playbooks
// ---------------------------------------------------------------------------

export type ManifestRecoveryScenario =
  | 'wrong_or_missing_goods'
  | 'loading_discrepancy'
  | 'incorrect_batch_or_unit'
  | 'post_verification_amendment'
  | 'stale_or_duplicate_handover'
  | 'driver_or_vehicle_replacement'
  | 'rejected_custody_acknowledgement'
  | 'interrupted_handover'
  | 'trip_cancellation_or_terminal_conflict';

export interface ManifestRecoveryPlaybook {
  readonly scenario: ManifestRecoveryScenario;
  readonly preservesHistory: true;
  readonly overwritesPriorManifest: false;
  readonly requiresNewVersionedManifest: boolean;
  readonly requiresIndependentApproval: boolean;
  readonly autoAuthorizesHandover: false;
  readonly recommendedAction: string;
}

export const MANIFEST_RECOVERY_PLAYBOOKS: Readonly<
  Record<ManifestRecoveryScenario, ManifestRecoveryPlaybook>
> = Object.freeze({
  wrong_or_missing_goods: Object.freeze({
    scenario: 'wrong_or_missing_goods',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: true,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Flag discrepancy_flagged on load sheet, record exact notLoadedQty with discrepancyRef, and issue versioned manifest amendment referencing supersedesManifestId.',
  }),
  loading_discrepancy: Object.freeze({
    scenario: 'loading_discrepancy',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: true,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Hold handover, preserve Q_expected = Q_loaded + Q_not_loaded with discrepancyRef, and re-verify load sheet before proposing handover.',
  }),
  incorrect_batch_or_unit: Object.freeze({
    scenario: 'incorrect_batch_or_unit',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: true,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Reject mismatched batch/unit line, keep original load sheet record intact, and submit superseding manifest aligned with P7 staging evidence.',
  }),
  post_verification_amendment: Object.freeze({
    scenario: 'post_verification_amendment',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: true,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Never overwrite verified manifest; create manifestVersion + 1 referencing supersedesManifestId with explicit reason and independent approval, then re-verify load sheet.',
  }),
  stale_or_duplicate_handover: Object.freeze({
    scenario: 'stale_or_duplicate_handover',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: false,
    requiresIndependentApproval: false,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Reload latest manifest version; return idempotent acknowledgement only when operationId and SHA-256 payload digest match identically.',
  }),
  driver_or_vehicle_replacement: Object.freeze({
    scenario: 'driver_or_vehicle_replacement',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: false,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Complete P8.08 replace_reassign preserving prior assignment history, then re-evaluate assignment handover readiness before re-proposing handover.',
  }),
  rejected_custody_acknowledgement: Object.freeze({
    scenario: 'rejected_custody_acknowledgement',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: false,
    requiresIndependentApproval: false,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Retain goods under warehouse custody; record rejection reason immutably and resolve discrepancy via new amendment or handover proposal.',
  }),
  interrupted_handover: Object.freeze({
    scenario: 'interrupted_handover',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: false,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Halt blind retry (reconcile_before_resend); transition to ambiguous_pending_reconciliation and confirm physical dock state with independent supervisor approval.',
  }),
  trip_cancellation_or_terminal_conflict: Object.freeze({
    scenario: 'trip_cancellation_or_terminal_conflict',
    preservesHistory: true,
    overwritesPriorManifest: false,
    requiresNewVersionedManifest: false,
    requiresIndependentApproval: true,
    autoAuthorizesHandover: false,
    recommendedAction:
      'Block manifest edits and handover on closed/cancelled trips; preserve historical manifest evidence and plan a new trip if demand remains eligible.',
  }),
});

export function getManifestRecoveryPlaybook(
  scenario: ManifestRecoveryScenario,
): ManifestRecoveryPlaybook {
  return MANIFEST_RECOVERY_PLAYBOOKS[scenario];
}
