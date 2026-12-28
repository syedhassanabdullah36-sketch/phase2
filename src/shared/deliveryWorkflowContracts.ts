/**
 * P8.04 — Delivery State Machines, Transition Rules & Workflow Governance Contracts.
 *
 * Pure, DB-agnostic, isomorphic governance layer implementing the 12 explicit
 * delivery lifecycle state machines over P8.03 contracts (`deliveryContracts.ts`)
 * and P8.02 authority boundaries.
 *
 * CRITICAL SEPARATION RULES:
 * - Delivery state != inventory state (P3.3 remains sole stock authority).
 * - Driver return declaration != warehouse physical receipt (P7.15).
 * - Warehouse physical receipt != commercial return / credit note / refund (P6).
 * - Collection declaration != verified cash != authoritative receipt posting (P6).
 * - POD capture != POD verification (requires write-once integrity + SoD).
 * - Delivery reconciliation != inventory or ledger posting.
 * - Lock sub-tier `5.75` and `WAREHOUSE_POSTING_DISABLED` remain intact.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import {
  DELIVERY_AUTHORITY_MAP,
  DELIVERY_LOCK_SUB_TIER,
  DELIVERY_OPEN_BLOCKERS,
  DELIVERY_PROVISIONAL_PERMISSIONS,
  UNRESOLVED_DELIVERY_POLICY_DECISIONS,
  type CollectionDeclarationStatus,
  type CustodyHandoverOutcome,
  type DeliveryAssignmentStatus,
  type DeliveryExceptionStatus,
  type DeliveryReconciliationStatus,
  type DeliveryStopStatus,
  type DeliveryTripStatus,
  type DispatchManifestStatus,
  type DriverReturnDeclarationStatus,
  type DriverSettlementStatus,
  type PodStatus,
  type WarehouseReturnHandoverStatus,
} from './deliveryContracts.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';

export const DELIVERY_WORKFLOW_CONTRACT_VERSION = 'p8.04.v1' as const;
export const DELIVERY_WORKFLOW_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const MAX_WORKFLOW_EVIDENCE_KEYS = 24 as const;
export const MAX_WORKFLOW_REF_KEYS = 24 as const;
export const MAX_WORKFLOW_REASON_LENGTH = 512 as const;

// ---------------------------------------------------------------------------
// Non-Claims & Policy Gate Types
// ---------------------------------------------------------------------------

export type DeliveryPolicyGate =
  | (typeof UNRESOLVED_DELIVERY_POLICY_DECISIONS)[number]
  | 'WAREHOUSE_POSTING_DISABLED';

export const DELIVERY_WORKFLOW_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  lockSubTier: DELIVERY_LOCK_SUB_TIER,
  changesStockQuantities: false as const,
  mutatesReservations: false as const,
  postsFinancialReceipt: false as const,
  issuesCommercialReturnOrRefund: false as const,
  enablesWarehousePosting: false as const,
  isPersisted: false as const,
  durableIdempotencyVerified: false as const,
  auditPersisted: false as const,
  productionAuthVerified: false as const,
  liveObjectStorageVerified: false as const,
  soleStockAuthority: DELIVERY_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: DELIVERY_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: DELIVERY_AUTHORITY_MAP.soleSalesDemandAuthority,
  soleWarehouseAuthority: DELIVERY_AUTHORITY_MAP.soleWarehouseOperationsAuthority,
  solePaymentsAuthority: DELIVERY_AUTHORITY_MAP.solePaymentsAuthority,
  openBlockers: DELIVERY_OPEN_BLOCKERS,
});

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum DeliveryWorkflowErrorCode {
  MalformedInput = 'DLV_WF_MALFORMED_INPUT',
  HostileInput = 'DLV_WF_HOSTILE_INPUT',
  ForgedOverrideKey = 'DLV_WF_FORGED_OVERRIDE_KEY',
  UnverifiedTenantContext = 'DLV_WF_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantMismatch = 'DLV_WF_CROSS_TENANT_MISMATCH',
  InvalidDomain = 'DLV_WF_INVALID_DOMAIN',
  InvalidState = 'DLV_WF_INVALID_STATE',
  IllegalTransition = 'DLV_WF_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'DLV_WF_TERMINAL_STATE_LOCKED',
  PermissionDenied = 'DLV_WF_PERMISSION_DENIED',
  AiMutationForbidden = 'DLV_WF_AI_MUTATION_FORBIDDEN',
  SodViolation = 'DLV_WF_SOD_VIOLATION',
  MissingApproval = 'DLV_WF_MISSING_APPROVAL',
  VersionConflict = 'DLV_WF_VERSION_CONFLICT',
  InvalidIdempotency = 'DLV_WF_INVALID_IDEMPOTENCY',
  DuplicateIdempotentAck = 'DLV_WF_DUPLICATE_IDEMPOTENT_ACK',
  IdempotencyPayloadConflict = 'DLV_WF_IDEMPOTENCY_PAYLOAD_CONFLICT',
  MissingEvidence = 'DLV_WF_MISSING_EVIDENCE',
  MissingReference = 'DLV_WF_MISSING_REFERENCE',
  MissingReason = 'DLV_WF_MISSING_REASON',
  WarehouseReadinessRequired = 'DLV_WF_WAREHOUSE_READINESS_REQUIRED',
  ManifestImmutable = 'DLV_WF_MANIFEST_IMMUTABLE',
  DeliveryAccountingIncomplete = 'DLV_WF_DELIVERY_ACCOUNTING_INCOMPLETE',
  FailedDeliveryDeliveredQty = 'DLV_WF_FAILED_DELIVERY_DELIVERED_QTY',
  AutoStockReturnForbidden = 'DLV_WF_AUTO_STOCK_RETURN_FORBIDDEN',
  PodPersistenceRequired = 'DLV_WF_POD_PERSISTENCE_REQUIRED',
  PodOverwriteForbidden = 'DLV_WF_POD_OVERWRITE_FORBIDDEN',
  CashDeclarationOnlyForbidden = 'DLV_WF_CASH_DECLARATION_ONLY_FORBIDDEN',
  CashVarianceUnresolved = 'DLV_WF_CASH_VARIANCE_UNRESOLVED',
  ReconciliationUnresolved = 'DLV_WF_RECONCILIATION_UNRESOLVED',
  ReturnDiscrepancyRequired = 'DLV_WF_RETURN_DISCREPANCY_REQUIRED',
  ReturnBoundaryViolation = 'DLV_WF_RETURN_BOUNDARY_VIOLATION',
  VehicleAsCustodianForbidden = 'DLV_WF_VEHICLE_AS_CUSTODIAN_FORBIDDEN',
  ActiveAssignmentRequired = 'DLV_WF_ACTIVE_ASSIGNMENT_REQUIRED',
  PolicyGateBlocked = 'DLV_WF_POLICY_GATE_BLOCKED',
  ExternalAuthorityBoundary = 'DLV_WF_EXTERNAL_AUTHORITY_BOUNDARY',
}

// ---------------------------------------------------------------------------
// 12 Workflow Domains & Minimal Wrapper States (Reusing P8.03 Literals)
// ---------------------------------------------------------------------------

export type DeliveryWorkflowDomain =
  | 'delivery_trip'
  | 'delivery_assignment'
  | 'dispatch_manifest'
  | 'custody_handover'
  | 'delivery_stop'
  | 'delivery_execution'
  | 'pod_evidence'
  | 'delivery_exception'
  | 'driver_return_declaration'
  | 'warehouse_return_handover'
  | 'collection_evidence'
  | 'delivery_reconciliation';

/** Pre-handover state added solely for explicit handover transition evaluation. */
export type CustodyHandoverWorkflowState = 'pending_handover' | CustodyHandoverOutcome;

/** Attempt-level workflow wrapper over P8.03 `DeliveryExecution` (never mutates original lines). */
export type DeliveryExecutionWorkflowState =
  | 'pending_attempt'
  | 'recorded'
  | 'pending_pod'
  | 'verified'
  | 'failed_recorded'
  | 'disputed_correction_pending';

/** Unified collection declaration + verification + settlement lifecycle reusing P8.03 literals verbatim. */
export type CollectionWorkflowState =
  | CollectionDeclarationStatus
  | Exclude<DriverSettlementStatus, 'draft' | 'pending_cashier_verification'>;

export type DeliverySodRule =
  | 'warehouse_issuer_ne_driver'
  | 'pod_verifier_ne_driver'
  | 'return_receiver_ne_driver'
  | 'cashier_verifier_ne_driver'
  | 'exception_resolver_ne_driver'
  | 'approver_ne_initiator';

export type DeliveryExternalAuthorityRequestKind =
  | 'p3_3_stock_issue_intent'
  | 'p3_3_stock_return_intent_after_p7_inspection'
  | 'p7_15_return_inspection_request'
  | 'p6_sales_return_request'
  | 'p6_payment_receipt_intent'
  | 'p6_exception_commercial_review_request';

export type DeliveryPreconditionKey =
  | 'warehouse_readiness_verified'
  | 'active_assignment_present'
  | 'driver_not_vehicle'
  | 'manifest_digest_present'
  | 'manifest_pre_handover_only'
  | 'delivery_line_accounting_complete'
  | 'failed_delivery_zero_delivered'
  | 'no_auto_stock_return'
  | 'pod_persisted_and_integrity_verified'
  | 'pod_immutable_no_overwrite'
  | 'cash_independent_verification_present'
  | 'cash_variance_explained_and_approved'
  | 'reconciliation_balanced'
  | 'return_handover_discrepancy_flagged'
  | 'return_physical_only'
  | 'explicit_reason_present'
  | 'versioned_amendment_metadata_present';

export interface DeliveryTransitionRule<TState extends string = string> {
  readonly from: TState;
  readonly to: TState;
  readonly requiredPermission: PermissionCode;
  readonly requiredEvidence: readonly string[];
  readonly requiredReferences: readonly string[];
  readonly preconditions: readonly DeliveryPreconditionKey[];
  readonly sodRule: DeliverySodRule | null;
  readonly requiresApproval: boolean;
  readonly idempotencyScope: string;
  readonly expectedVersionRequired: boolean;
  readonly policyGate: DeliveryPolicyGate | null;
  readonly externalAuthorityRequest: DeliveryExternalAuthorityRequestKind | null;
  readonly isTerminalTarget: boolean;
  readonly isCorrectionOrRecovery: boolean;
  readonly failureCode: DeliveryWorkflowErrorCode;
  readonly recoveryPath: string;
}

const P = DELIVERY_PROVISIONAL_PERMISSIONS;

function freezeRule<TState extends string>(
  rule: DeliveryTransitionRule<TState>,
): DeliveryTransitionRule<TState> {
  return Object.freeze({
    ...rule,
    requiredEvidence: Object.freeze([...rule.requiredEvidence]),
    requiredReferences: Object.freeze([...rule.requiredReferences]),
    preconditions: Object.freeze([...rule.preconditions]),
  });
}

// ---------------------------------------------------------------------------
// 1. DeliveryTrip State Machine (10 states)
// ---------------------------------------------------------------------------

export const DELIVERY_TRIP_STATES: readonly DeliveryTripStatus[] = Object.freeze([
  'draft',
  'planned',
  'assigned',
  'manifested',
  'dispatched',
  'in_progress',
  'returning',
  'reconciling',
  'closed',
  'cancelled_pre_dispatch',
]);

export const DELIVERY_TRIP_TERMINALS: ReadonlySet<DeliveryTripStatus> = new Set([
  'closed',
  'cancelled_pre_dispatch',
]);

export const DELIVERY_TRIP_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryTripStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'draft',
      to: 'planned',
      requiredPermission: P.TRIP_PLAN,
      requiredEvidence: ['planned_date_ref'],
      requiredReferences: ['warehouse_id', 'stop_ids'],
      preconditions: [],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.plan',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Keep trip in draft and attach valid warehouse and stop references.',
    }),
    freezeRule({
      from: 'planned',
      to: 'assigned',
      requiredPermission: P.TRIP_ASSIGN,
      requiredEvidence: ['assignment_ref'],
      requiredReferences: ['active_assignment_ref_id', 'vehicle_ref_id', 'driver_actor_id'],
      preconditions: ['active_assignment_present', 'driver_not_vehicle'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.assign',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ActiveAssignmentRequired,
      recoveryPath: 'Assign an active authorized human driver and separate vehicle reference.',
    }),
    freezeRule({
      from: 'assigned',
      to: 'manifested',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['manifest_digest_sha256'],
      requiredReferences: ['manifest_ids', 'pack_staging_ids'],
      preconditions: ['warehouse_readiness_verified', 'manifest_digest_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.manifest',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.WarehouseReadinessRequired,
      recoveryPath: 'Complete P7.11 packing/staging dispatch readiness and finalize manifest digest.',
    }),
    freezeRule({
      from: 'manifested',
      to: 'dispatched',
      requiredPermission: P.HANDOVER_ISSUE,
      requiredEvidence: ['handover_acceptance_ref', 'manifest_digest_sha256'],
      requiredReferences: ['handover_ref_id', 'manifest_ids', 'active_assignment_ref_id'],
      preconditions: [
        'warehouse_readiness_verified',
        'active_assignment_present',
        'manifest_digest_present',
      ],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.dispatch',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p3_3_stock_issue_intent',
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.WarehouseReadinessRequired,
      recoveryPath: 'Resolve handover exceptions or confirm dual-party acceptance before dispatching.',
    }),
    freezeRule({
      from: 'dispatched',
      to: 'in_progress',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['departure_marker'],
      requiredReferences: ['trip_id', 'active_assignment_ref_id'],
      preconditions: ['active_assignment_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.start',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Confirm active driver departure marker from dispatched trip.',
    }),
    freezeRule({
      from: 'in_progress',
      to: 'returning',
      requiredPermission: P.RETURN_DECLARE,
      requiredEvidence: ['stops_accounted_summary'],
      requiredReferences: ['trip_id', 'manifest_ids'],
      preconditions: [],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.returning',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Account for every stop outcome before marking trip returning.',
    }),
    freezeRule({
      from: 'returning',
      to: 'reconciling',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['return_handover_ref'],
      requiredReferences: ['trip_id', 'return_handover_id'],
      preconditions: ['return_physical_only'],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.reconcile_start',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p7_15_return_inspection_request',
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
      recoveryPath: 'Record independent dock return handover before entering reconciliation.',
    }),
    freezeRule({
      from: 'reconciling',
      to: 'closed',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reconciliation_snapshot_ref', 'approval_ref'],
      requiredReferences: ['trip_id', 'reconciliation_ref'],
      preconditions: ['reconciliation_balanced'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.trip.close',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReconciliationUnresolved,
      recoveryPath: 'Keep trip in reconciling until all quantity deltas, exceptions, and cash variances are resolved.',
    }),
    freezeRule({
      from: 'draft',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.TRIP_PLAN,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Provide explicit cancellation reason; post-dispatch requires exception/recall workflow.',
    }),
    freezeRule({
      from: 'planned',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.TRIP_PLAN,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.trip.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Provide explicit cancellation reason prior to assignment/dispatch.',
    }),
    freezeRule({
      from: 'assigned',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.TRIP_ASSIGN,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['trip_id', 'active_assignment_ref_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: true,
      idempotencyScope: 'delivery.trip.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Obtain supervisor approval and explicit reason to cancel assigned pre-dispatch trip.',
    }),
    freezeRule({
      from: 'manifested',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['trip_id', 'manifest_ids'],
      preconditions: ['explicit_reason_present', 'manifest_pre_handover_only'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.trip.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Cancel strictly before handover; after handover use post-dispatch recall exception.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 2. DeliveryAssignment State Machine (4 states)
// ---------------------------------------------------------------------------

export const DELIVERY_ASSIGNMENT_STATES: readonly DeliveryAssignmentStatus[] = Object.freeze([
  'active',
  'superseded',
  'revoked',
  'completed',
]);

export const DELIVERY_ASSIGNMENT_TERMINALS: ReadonlySet<DeliveryAssignmentStatus> = new Set([
  'superseded',
  'revoked',
  'completed',
]);

export const DELIVERY_ASSIGNMENT_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryAssignmentStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'active',
      to: 'superseded',
      requiredPermission: P.TRIP_ASSIGN,
      requiredEvidence: ['reassignment_reason', 'replacement_assignment_ref'],
      requiredReferences: ['assignment_ref_id', 'supersedes_assignment_ref_id'],
      preconditions: ['explicit_reason_present', 'driver_not_vehicle'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.assignment.supersede',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Create a new versioned active assignment referencing the superseded assignment ID with explicit reason.',
    }),
    freezeRule({
      from: 'active',
      to: 'revoked',
      requiredPermission: P.TRIP_ASSIGN,
      requiredEvidence: ['revocation_reason'],
      requiredReferences: ['assignment_ref_id', 'trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.assignment.revoke',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Revoke with supervisor approval and halt trip dispatch until valid reassignment exists.',
    }),
    freezeRule({
      from: 'active',
      to: 'completed',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['trip_closed_ref'],
      requiredReferences: ['assignment_ref_id', 'trip_id'],
      preconditions: ['reconciliation_balanced'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.assignment.complete',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReconciliationUnresolved,
      recoveryPath: 'Complete assignment only after trip reaches balanced reconciliation closure.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 3. DispatchManifest State Machine (6 states)
// ---------------------------------------------------------------------------

export const DISPATCH_MANIFEST_STATES: readonly DispatchManifestStatus[] = Object.freeze([
  'draft',
  'pending_warehouse_ready',
  'ready_for_handover',
  'handed_over',
  'amended',
  'cancelled_pre_dispatch',
]);

export const DISPATCH_MANIFEST_TERMINALS: ReadonlySet<DispatchManifestStatus> = new Set([
  'handed_over',
  'amended',
  'cancelled_pre_dispatch',
]);

export const DISPATCH_MANIFEST_TRANSITIONS: readonly DeliveryTransitionRule<DispatchManifestStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'draft',
      to: 'pending_warehouse_ready',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['manifest_lines_digest'],
      requiredReferences: ['manifest_id', 'trip_id', 'pack_staging_ids'],
      preconditions: ['manifest_digest_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.submit_readiness',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Populate manifest lines and SHA-256 digest before awaiting warehouse readiness.',
    }),
    freezeRule({
      from: 'pending_warehouse_ready',
      to: 'ready_for_handover',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['warehouse_readiness_ref', 'manifest_digest_sha256'],
      requiredReferences: ['manifest_id', 'pack_staging_ids'],
      preconditions: ['warehouse_readiness_verified', 'manifest_digest_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.ready',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.WarehouseReadinessRequired,
      recoveryPath: 'Wait for P7.11 packing/staging DispatchReadinessResult ready_pending_authorization.',
    }),
    freezeRule({
      from: 'ready_for_handover',
      to: 'handed_over',
      requiredPermission: P.HANDOVER_ISSUE,
      requiredEvidence: ['handover_acceptance_ref', 'manifest_digest_sha256'],
      requiredReferences: ['manifest_id', 'handover_ref_id', 'driver_actor_id'],
      preconditions: ['warehouse_readiness_verified', 'manifest_digest_present', 'active_assignment_present'],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.handover',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p3_3_stock_issue_intent',
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Once handed_over, manifest is immutable; use compensating DeliveryException or return events.',
    }),
    freezeRule({
      from: 'pending_warehouse_ready',
      to: 'amended',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['amendment_reason', 'superseding_manifest_digest'],
      requiredReferences: ['manifest_id', 'supersedes_manifest_id'],
      preconditions: ['manifest_pre_handover_only', 'versioned_amendment_metadata_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.amend',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Create new draft manifest version (manifestVersion + 1) referencing superseded manifestId.',
    }),
    freezeRule({
      from: 'ready_for_handover',
      to: 'amended',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['amendment_reason', 'superseding_manifest_digest'],
      requiredReferences: ['manifest_id', 'supersedes_manifest_id'],
      preconditions: ['manifest_pre_handover_only', 'versioned_amendment_metadata_present'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.manifest.amend',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Amend strictly before handover with supervisor approval; create versioned replacement manifest.',
    }),
    freezeRule({
      from: 'draft',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['manifest_id'],
      preconditions: ['explicit_reason_present', 'manifest_pre_handover_only'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Provide explicit reason to cancel draft manifest.',
    }),
    freezeRule({
      from: 'pending_warehouse_ready',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['manifest_id'],
      preconditions: ['explicit_reason_present', 'manifest_pre_handover_only'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.manifest.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Cancel strictly before handover and release P7 staging references through warehouse workflow.',
    }),
    freezeRule({
      from: 'ready_for_handover',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.MANIFEST_FINALIZE,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['manifest_id'],
      preconditions: ['explicit_reason_present', 'manifest_pre_handover_only'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.manifest.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Cancel strictly before handover with supervisor approval; post-handover requires recall exception.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 4. CustodyHandover State Machine (5 states incl. pending_handover)
// ---------------------------------------------------------------------------

export const CUSTODY_HANDOVER_STATES: readonly CustodyHandoverWorkflowState[] = Object.freeze([
  'pending_handover',
  'accepted',
  'rejected',
  'partial_exception',
  'ambiguous_pending_reconciliation',
]);

export const CUSTODY_HANDOVER_TERMINALS: ReadonlySet<CustodyHandoverWorkflowState> = new Set([
  'accepted',
  'rejected',
  'partial_exception',
]);

export const CUSTODY_HANDOVER_TRANSITIONS: readonly DeliveryTransitionRule<CustodyHandoverWorkflowState>[] =
  Object.freeze([
    freezeRule({
      from: 'pending_handover',
      to: 'accepted',
      requiredPermission: P.HANDOVER_ACCEPT,
      requiredEvidence: ['acceptance_evidence_ref', 'manifest_digest_sha256'],
      requiredReferences: ['handover_ref_id', 'manifest_id', 'vehicle_ref_id', 'driver_actor_id'],
      preconditions: ['warehouse_readiness_verified', 'driver_not_vehicle', 'active_assignment_present'],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.handover.accept',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p3_3_stock_issue_intent',
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.SodViolation,
      recoveryPath: 'Require independent receiving driver acceptance and confirmed warehouse readiness.',
    }),
    freezeRule({
      from: 'pending_handover',
      to: 'rejected',
      requiredPermission: P.HANDOVER_ACCEPT,
      requiredEvidence: ['exception_reason'],
      requiredReferences: ['handover_ref_id', 'manifest_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.handover.reject',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Goods remain in warehouse custody; amend manifest or open new handover attempt.',
    }),
    freezeRule({
      from: 'pending_handover',
      to: 'partial_exception',
      requiredPermission: P.HANDOVER_ISSUE,
      requiredEvidence: ['exception_reason', 'short_load_evidence_ref'],
      requiredReferences: ['handover_ref_id', 'manifest_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: true,
      idempotencyScope: 'delivery.handover.partial_exception',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Open DeliveryException for variance and retain unhanded qty in warehouse custody.',
    }),
    freezeRule({
      from: 'pending_handover',
      to: 'ambiguous_pending_reconciliation',
      requiredPermission: P.HANDOVER_ISSUE,
      requiredEvidence: ['interruption_reason'],
      requiredReferences: ['handover_ref_id', 'operation_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.handover.ambiguous',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.IdempotencyPayloadConflict,
      recoveryPath: 'Halt blind resend; perform reconcile_before_resend verification against dock state and operationId.',
    }),
    freezeRule({
      from: 'ambiguous_pending_reconciliation',
      to: 'accepted',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reconciliation_proof_ref', 'acceptance_evidence_ref'],
      requiredReferences: ['handover_ref_id', 'operation_id'],
      preconditions: ['warehouse_readiness_verified', 'driver_not_vehicle'],
      sodRule: 'warehouse_issuer_ne_driver',
      requiresApproval: true,
      idempotencyScope: 'delivery.handover.reconcile_accept',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p3_3_stock_issue_intent',
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Confirm physical dock custody independently with supervisor approval before accepting.',
    }),
    freezeRule({
      from: 'ambiguous_pending_reconciliation',
      to: 'rejected',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reconciliation_proof_ref', 'exception_reason'],
      requiredReferences: ['handover_ref_id', 'operation_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.handover.reconcile_reject',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Confirm goods never departed warehouse and issue fresh handover attempt with new operationId.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 5. DeliveryStop State Machine (10 states)
// ---------------------------------------------------------------------------

export const DELIVERY_STOP_STATES: readonly DeliveryStopStatus[] = Object.freeze([
  'pending',
  'arrived',
  'delivered_pending_pod',
  'delivered_verified',
  'partially_delivered_pending_pod',
  'partially_delivered',
  'failed_pending_return',
  'returned_to_warehouse_uninspected',
  'rescheduled',
  'cancelled_pre_dispatch',
]);

export const DELIVERY_STOP_TERMINALS: ReadonlySet<DeliveryStopStatus> = new Set([
  'delivered_verified',
  'partially_delivered',
  'returned_to_warehouse_uninspected',
  'rescheduled',
  'cancelled_pre_dispatch',
]);

export const DELIVERY_STOP_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryStopStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'pending',
      to: 'arrived',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['arrival_marker'],
      requiredReferences: ['stop_id', 'trip_id'],
      preconditions: ['active_assignment_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.arrive',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Record driver arrival before submitting stop outcome.',
    }),
    freezeRule({
      from: 'arrived',
      to: 'delivered_pending_pod',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['line_accounting_ref'],
      requiredReferences: ['stop_id', 'attempt_id', 'manifest_id'],
      preconditions: ['delivery_line_accounting_complete', 'active_assignment_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.deliver_pending_pod',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete,
      recoveryPath: 'Submit exact BigInt delivered/returned/unresolved line accounting before claiming delivered_pending_pod.',
    }),
    freezeRule({
      from: 'delivered_pending_pod',
      to: 'delivered_verified',
      requiredPermission: P.POD_VERIFY,
      requiredEvidence: ['pod_verification_ref', 'pod_sha256_digest'],
      requiredReferences: ['stop_id', 'pod_record_id'],
      preconditions: ['pod_persisted_and_integrity_verified', 'delivery_line_accounting_complete'],
      sodRule: 'pod_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.deliver_verify',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.PodPersistenceRequired,
      recoveryPath: 'Upload and integrity-verify write-once POD evidence with independent verifier SoD.',
    }),
    freezeRule({
      from: 'arrived',
      to: 'partially_delivered_pending_pod',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['line_accounting_ref', 'partial_reason_ref'],
      requiredReferences: ['stop_id', 'attempt_id', 'manifest_id'],
      preconditions: ['delivery_line_accounting_complete', 'no_auto_stock_return'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.partial_pending_pod',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_exception_commercial_review_request',
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete,
      recoveryPath: 'Account for delivered, vehicle-return, and unresolved quantities with zero automatic stock return.',
    }),
    freezeRule({
      from: 'partially_delivered_pending_pod',
      to: 'partially_delivered',
      requiredPermission: P.POD_VERIFY,
      requiredEvidence: ['pod_verification_ref', 'pod_sha256_digest'],
      requiredReferences: ['stop_id', 'pod_record_id'],
      preconditions: ['pod_persisted_and_integrity_verified', 'delivery_line_accounting_complete'],
      sodRule: 'pod_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.partial_verify',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.PodPersistenceRequired,
      recoveryPath: 'Complete write-once POD verification before finalizing partial delivery stop state.',
    }),
    freezeRule({
      from: 'arrived',
      to: 'failed_pending_return',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['failure_reason', 'line_accounting_ref'],
      requiredReferences: ['stop_id', 'attempt_id'],
      preconditions: [
        'explicit_reason_present',
        'delivery_line_accounting_complete',
        'failed_delivery_zero_delivered',
        'no_auto_stock_return',
      ],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.fail',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.FailedDeliveryDeliveredQty,
      recoveryPath: 'Keep failed quantities in vehicle custody pending physical return handover; never auto-restock.',
    }),
    freezeRule({
      from: 'failed_pending_return',
      to: 'returned_to_warehouse_uninspected',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['return_handover_ref'],
      requiredReferences: ['stop_id', 'return_handover_id'],
      preconditions: ['return_physical_only', 'no_auto_stock_return'],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.return_handover',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p7_15_return_inspection_request',
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
      recoveryPath: 'Hand off physically to warehouse dock uninspected; route to P7.15 inspection.',
    }),
    freezeRule({
      from: 'failed_pending_return',
      to: 'rescheduled',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reschedule_reason'],
      requiredReferences: ['stop_id', 'reschedule_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: true,
      idempotencyScope: 'delivery.stop.reschedule',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Record explicit reschedule ID and supervisor approval for follow-up trip planning.',
    }),
    freezeRule({
      from: 'pending',
      to: 'cancelled_pre_dispatch',
      requiredPermission: P.TRIP_PLAN,
      requiredEvidence: ['cancel_reason'],
      requiredReferences: ['stop_id', 'trip_id'],
      preconditions: ['explicit_reason_present', 'manifest_pre_handover_only'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.stop.cancel',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ManifestImmutable,
      recoveryPath: 'Cancel stop strictly before handover; post-dispatch cancellation requires recall exception.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 6. DeliveryExecution State Machine (Stop-Level Attempt Lifecycle — 6 states)
// ---------------------------------------------------------------------------

export const DELIVERY_EXECUTION_STATES: readonly DeliveryExecutionWorkflowState[] = Object.freeze([
  'pending_attempt',
  'recorded',
  'pending_pod',
  'verified',
  'failed_recorded',
  'disputed_correction_pending',
]);

export const DELIVERY_EXECUTION_TERMINALS: ReadonlySet<DeliveryExecutionWorkflowState> = new Set([
  'verified',
  'failed_recorded',
]);

export const DELIVERY_EXECUTION_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryExecutionWorkflowState>[] =
  Object.freeze([
    freezeRule({
      from: 'pending_attempt',
      to: 'recorded',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['line_accounting_ref'],
      requiredReferences: ['attempt_id', 'stop_id', 'manifest_id'],
      preconditions: ['delivery_line_accounting_complete', 'active_assignment_present', 'no_auto_stock_return'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.record',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete,
      recoveryPath: 'Record exact BigInt delivered, returnedToVehicle, and unresolved line quantities.',
    }),
    freezeRule({
      from: 'pending_attempt',
      to: 'failed_recorded',
      requiredPermission: P.STOP_RECORD_OUTCOME,
      requiredEvidence: ['failure_reason', 'line_accounting_ref'],
      requiredReferences: ['attempt_id', 'stop_id', 'manifest_id'],
      preconditions: [
        'explicit_reason_present',
        'delivery_line_accounting_complete',
        'failed_delivery_zero_delivered',
        'no_auto_stock_return',
      ],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.fail',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.FailedDeliveryDeliveredQty,
      recoveryPath: 'Preserve failed attempt immutably; route vehicle qty through return declaration and dock handover.',
    }),
    freezeRule({
      from: 'recorded',
      to: 'pending_pod',
      requiredPermission: P.POD_UPLOAD,
      requiredEvidence: ['pod_record_ref'],
      requiredReferences: ['attempt_id', 'pod_record_id'],
      preconditions: [],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.await_pod',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Link captured POD metadata record to attempt before verification.',
    }),
    freezeRule({
      from: 'pending_pod',
      to: 'verified',
      requiredPermission: P.POD_VERIFY,
      requiredEvidence: ['pod_verification_ref', 'pod_sha256_digest'],
      requiredReferences: ['attempt_id', 'pod_record_id'],
      preconditions: ['pod_persisted_and_integrity_verified', 'delivery_line_accounting_complete'],
      sodRule: 'pod_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.verify',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.PodPersistenceRequired,
      recoveryPath: 'Complete write-once POD verification before verifying execution attempt.',
    }),
    freezeRule({
      from: 'pending_pod',
      to: 'disputed_correction_pending',
      requiredPermission: P.POD_VERIFY,
      requiredEvidence: ['dispute_reason'],
      requiredReferences: ['attempt_id', 'exception_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'pod_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.dispute',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Open compensating DeliveryException and capture replacement POD rather than rewriting original attempt.',
    }),
    freezeRule({
      from: 'disputed_correction_pending',
      to: 'pending_pod',
      requiredPermission: P.POD_UPLOAD,
      requiredEvidence: ['replacement_pod_ref'],
      requiredReferences: ['attempt_id', 'pod_record_id', 'exception_id'],
      preconditions: ['pod_immutable_no_overwrite'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.execution.reattach_pod',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.PodOverwriteForbidden,
      recoveryPath: 'Attach a new superseding PodRecordId linked to the exception.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 7. ProofOfDelivery Evidence State Machine (6 states)
// ---------------------------------------------------------------------------

export const POD_EVIDENCE_STATES: readonly PodStatus[] = Object.freeze([
  'pending_upload',
  'uploaded_unverified',
  'verified',
  'rejected_tampered',
  'rejected_insufficient',
  'expired_disputed',
]);

export const POD_EVIDENCE_TERMINALS: ReadonlySet<PodStatus> = new Set([
  'verified',
  'rejected_tampered',
  'rejected_insufficient',
  'expired_disputed',
]);

export const POD_EVIDENCE_TRANSITIONS: readonly DeliveryTransitionRule<PodStatus>[] = Object.freeze([
  freezeRule({
    from: 'pending_upload',
    to: 'uploaded_unverified',
    requiredPermission: P.POD_UPLOAD,
    requiredEvidence: ['object_key', 'pod_sha256_digest', 'byte_length_ref'],
    requiredReferences: ['pod_record_id', 'attempt_id', 'stop_id'],
    preconditions: ['pod_persisted_and_integrity_verified', 'pod_immutable_no_overwrite'],
    sodRule: null,
    requiresApproval: false,
    idempotencyScope: 'delivery.pod.upload_confirm',
    expectedVersionRequired: true,
    policyGate: null,
    externalAuthorityRequest: null,
    isTerminalTarget: false,
    isCorrectionOrRecovery: false,
    failureCode: DeliveryWorkflowErrorCode.PodPersistenceRequired,
    recoveryPath: 'Keep POD in pending_upload until write-once storage confirms persistence and SHA-256 integrity.',
  }),
  freezeRule({
    from: 'uploaded_unverified',
    to: 'verified',
    requiredPermission: P.POD_VERIFY,
    requiredEvidence: ['pod_verification_ref', 'pod_sha256_digest'],
    requiredReferences: ['pod_record_id', 'attempt_id'],
    preconditions: ['pod_persisted_and_integrity_verified', 'pod_immutable_no_overwrite'],
    sodRule: 'pod_verifier_ne_driver',
    requiresApproval: false,
    idempotencyScope: 'delivery.pod.verify',
    expectedVersionRequired: true,
    policyGate: null,
    externalAuthorityRequest: null,
    isTerminalTarget: true,
    isCorrectionOrRecovery: false,
    failureCode: DeliveryWorkflowErrorCode.PodPersistenceRequired,
    recoveryPath: 'Verify integrity digest and independent reviewer SoD; never verify unpersisted or self-captured POD.',
  }),
  freezeRule({
    from: 'uploaded_unverified',
    to: 'rejected_tampered',
    requiredPermission: P.POD_VERIFY,
    requiredEvidence: ['tamper_reason'],
    requiredReferences: ['pod_record_id', 'exception_id'],
    preconditions: ['explicit_reason_present'],
    sodRule: 'pod_verifier_ne_driver',
    requiresApproval: false,
    idempotencyScope: 'delivery.pod.reject_tampered',
    expectedVersionRequired: true,
    policyGate: null,
    externalAuthorityRequest: null,
    isTerminalTarget: true,
    isCorrectionOrRecovery: true,
    failureCode: DeliveryWorkflowErrorCode.MissingReason,
    recoveryPath: 'Preserve rejected record immutably, open critical pod_tampered exception, and capture new superseding POD.',
  }),
  freezeRule({
    from: 'uploaded_unverified',
    to: 'rejected_insufficient',
    requiredPermission: P.POD_VERIFY,
    requiredEvidence: ['rejection_reason'],
    requiredReferences: ['pod_record_id', 'attempt_id'],
    preconditions: ['explicit_reason_present'],
    sodRule: 'pod_verifier_ne_driver',
    requiresApproval: false,
    idempotencyScope: 'delivery.pod.reject_insufficient',
    expectedVersionRequired: true,
    policyGate: null,
    externalAuthorityRequest: null,
    isTerminalTarget: true,
    isCorrectionOrRecovery: true,
    failureCode: DeliveryWorkflowErrorCode.MissingReason,
    recoveryPath: 'Create a new superseding PodRecordId referencing the rejected record; never overwrite original bytes.',
  }),
  freezeRule({
    from: 'uploaded_unverified',
    to: 'expired_disputed',
    requiredPermission: P.EXCEPTION_RESOLVE,
    requiredEvidence: ['dispute_reason'],
    requiredReferences: ['pod_record_id', 'exception_id'],
    preconditions: ['explicit_reason_present'],
    sodRule: 'pod_verifier_ne_driver',
    requiresApproval: true,
    idempotencyScope: 'delivery.pod.dispute',
    expectedVersionRequired: true,
    policyGate: null,
    externalAuthorityRequest: null,
    isTerminalTarget: true,
    isCorrectionOrRecovery: true,
    failureCode: DeliveryWorkflowErrorCode.MissingApproval,
    recoveryPath: 'Escalate disputed/expired POD to supervisor exception resolution; never overwrite.',
  }),
]);

// ---------------------------------------------------------------------------
// 8. DeliveryException State Machine (4 states)
// ---------------------------------------------------------------------------

export const DELIVERY_EXCEPTION_STATES: readonly DeliveryExceptionStatus[] = Object.freeze([
  'open',
  'under_investigation',
  'resolved',
  'escalated',
]);

export const DELIVERY_EXCEPTION_TERMINALS: ReadonlySet<DeliveryExceptionStatus> = new Set([
  'resolved',
]);

export const DELIVERY_EXCEPTION_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryExceptionStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'open',
      to: 'under_investigation',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['investigation_owner_ref'],
      requiredReferences: ['exception_id', 'trip_id'],
      preconditions: [],
      sodRule: 'exception_resolver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.exception.investigate',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.SodViolation,
      recoveryPath: 'Assign an independent investigator (not the trip driver).',
    }),
    freezeRule({
      from: 'open',
      to: 'escalated',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['escalation_reason'],
      requiredReferences: ['exception_id', 'trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.exception.escalate',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_exception_commercial_review_request',
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Escalate directly with explicit reason for supervisor/commercial review.',
    }),
    freezeRule({
      from: 'under_investigation',
      to: 'escalated',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['escalation_reason'],
      requiredReferences: ['exception_id', 'trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.exception.escalate',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_exception_commercial_review_request',
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Document escalation rationale and await independent approval.',
    }),
    freezeRule({
      from: 'under_investigation',
      to: 'resolved',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['resolution_note'],
      requiredReferences: ['exception_id', 'trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'exception_resolver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.exception.resolve',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.SodViolation,
      recoveryPath: 'Resolve only via independent investigator with explicit auditable resolution note.',
    }),
    freezeRule({
      from: 'escalated',
      to: 'resolved',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['resolution_note', 'approval_ref'],
      requiredReferences: ['exception_id', 'trip_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.exception.resolve_escalated',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Escalated exceptions require independent supervisor approval and resolution note.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 9. DriverReturnDeclaration State Machine (4 states)
// ---------------------------------------------------------------------------

export const DRIVER_RETURN_DECLARATION_STATES: readonly DriverReturnDeclarationStatus[] =
  Object.freeze([
    'declared_by_driver',
    'pending_warehouse_unload',
    'handed_over_uninspected',
    'handover_discrepancy',
  ]);

export const DRIVER_RETURN_DECLARATION_TERMINALS: ReadonlySet<DriverReturnDeclarationStatus> =
  new Set(['handed_over_uninspected', 'handover_discrepancy']);

export const DRIVER_RETURN_DECLARATION_TRANSITIONS: readonly DeliveryTransitionRule<DriverReturnDeclarationStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'declared_by_driver',
      to: 'pending_warehouse_unload',
      requiredPermission: P.RETURN_DECLARE,
      requiredEvidence: ['declared_lines_digest'],
      requiredReferences: ['declaration_id', 'trip_id', 'destination_warehouse_id'],
      preconditions: ['return_physical_only', 'no_auto_stock_return'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.return.declare_queue',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
      recoveryPath: 'Declaration remains unverified claim until independent warehouse dock handover.',
    }),
    freezeRule({
      from: 'pending_warehouse_unload',
      to: 'handed_over_uninspected',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['dock_count_ref'],
      requiredReferences: ['declaration_id', 'return_handover_id'],
      preconditions: ['return_physical_only', 'no_auto_stock_return'],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.return.handover_match',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p7_15_return_inspection_request',
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.SodViolation,
      recoveryPath: 'Complete dock count by independent warehouse actor; hand over to P7.15 uninspected.',
    }),
    freezeRule({
      from: 'pending_warehouse_unload',
      to: 'handover_discrepancy',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['dock_count_ref', 'discrepancy_note'],
      requiredReferences: ['declaration_id', 'return_handover_id', 'exception_id'],
      preconditions: [
        'return_handover_discrepancy_flagged',
        'return_physical_only',
        'explicit_reason_present',
      ],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.return.handover_discrepancy',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p7_15_return_inspection_request',
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired,
      recoveryPath: 'Record exact varianceQty = physicallyReceivedQty - declaredQty and open investigation exception.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 10. WarehouseReturnHandover State Machine (3 states)
// ---------------------------------------------------------------------------

export const WAREHOUSE_RETURN_HANDOVER_STATES: readonly WarehouseReturnHandoverStatus[] =
  Object.freeze([
    'handed_over_uninspected',
    'handover_discrepancy',
    'closed_physical_handover',
  ]);

export const WAREHOUSE_RETURN_HANDOVER_TERMINALS: ReadonlySet<WarehouseReturnHandoverStatus> =
  new Set(['closed_physical_handover']);

export const WAREHOUSE_RETURN_HANDOVER_TRANSITIONS: readonly DeliveryTransitionRule<WarehouseReturnHandoverStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'handed_over_uninspected',
      to: 'handover_discrepancy',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['discrepancy_note', 'dock_recount_ref'],
      requiredReferences: ['return_handover_id', 'exception_id'],
      preconditions: [
        'return_handover_discrepancy_flagged',
        'return_physical_only',
        'explicit_reason_present',
      ],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.return_handover.flag_discrepancy',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p7_15_return_inspection_request',
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired,
      recoveryPath: 'Flag dock variance and open DeliveryException before closing physical handover.',
    }),
    freezeRule({
      from: 'handed_over_uninspected',
      to: 'closed_physical_handover',
      requiredPermission: P.RETURN_RECEIVE_HANDOVER,
      requiredEvidence: ['p7_return_session_ref'],
      requiredReferences: ['return_handover_id', 'p7_return_session_id'],
      preconditions: ['return_physical_only', 'no_auto_stock_return'],
      sodRule: 'return_receiver_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.return_handover.close_physical',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p3_3_stock_return_intent_after_p7_inspection',
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
      recoveryPath: 'Close physical dock custody only; commercial returns/credit notes remain separate P6 requests.',
    }),
    freezeRule({
      from: 'handover_discrepancy',
      to: 'closed_physical_handover',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['discrepancy_resolution_ref', 'approval_ref', 'p7_return_session_ref'],
      requiredReferences: ['return_handover_id', 'p7_return_session_id', 'exception_id'],
      preconditions: ['return_physical_only', 'explicit_reason_present', 'no_auto_stock_return'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.return_handover.close_after_discrepancy',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_sales_return_request',
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingApproval,
      recoveryPath: 'Require independent approval resolving missing/excess qty before closing physical handover.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 11. CollectionEvidence & Verification State Machine (8 states)
// ---------------------------------------------------------------------------

export const COLLECTION_EVIDENCE_STATES: readonly CollectionWorkflowState[] = Object.freeze([
  'declared',
  'pending_verification',
  'verified',
  'discrepancy',
  'rejected',
  'discrepancy_escalated',
  'verified_pending_p6_receipt',
  'closed_reconciled',
]);

export const COLLECTION_EVIDENCE_TERMINALS: ReadonlySet<CollectionWorkflowState> = new Set([
  'rejected',
  'closed_reconciled',
]);

export const COLLECTION_EVIDENCE_TRANSITIONS: readonly DeliveryTransitionRule<CollectionWorkflowState>[] =
  Object.freeze([
    freezeRule({
      from: 'declared',
      to: 'pending_verification',
      requiredPermission: P.COLLECTION_DECLARE,
      requiredEvidence: ['declaration_amount_ref'],
      requiredReferences: ['declaration_id', 'expected_collection_id', 'trip_id'],
      preconditions: [],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.queue_verify',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden,
      recoveryPath: 'Queue driver declaration for independent cashier verification; never treat declaration as receipt.',
    }),
    freezeRule({
      from: 'pending_verification',
      to: 'verified',
      requiredPermission: P.SETTLEMENT_VERIFY,
      requiredEvidence: ['cashier_count_ref'],
      requiredReferences: ['declaration_id', 'trip_id'],
      preconditions: ['cash_independent_verification_present', 'cash_variance_explained_and_approved'],
      sodRule: 'cashier_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.verify',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden,
      recoveryPath: 'Require independent cashier count matching declared amount (zero unexplained variance).',
    }),
    freezeRule({
      from: 'pending_verification',
      to: 'discrepancy',
      requiredPermission: P.SETTLEMENT_VERIFY,
      requiredEvidence: ['cashier_count_ref', 'variance_reason'],
      requiredReferences: ['declaration_id', 'exception_id'],
      preconditions: ['cash_independent_verification_present', 'explicit_reason_present'],
      sodRule: 'cashier_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.flag_discrepancy',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
      recoveryPath: 'Record exact variancePaisa and escalate; zero automatic cash variance write-off.',
    }),
    freezeRule({
      from: 'pending_verification',
      to: 'rejected',
      requiredPermission: P.SETTLEMENT_VERIFY,
      requiredEvidence: ['rejection_reason'],
      requiredReferences: ['declaration_id'],
      preconditions: ['cash_independent_verification_present', 'explicit_reason_present'],
      sodRule: 'cashier_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.reject',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Preserve rejected declaration immutably and submit new compensating declaration if corrected.',
    }),
    freezeRule({
      from: 'discrepancy',
      to: 'discrepancy_escalated',
      requiredPermission: P.SETTLEMENT_VERIFY,
      requiredEvidence: ['variance_reason', 'escalation_note'],
      requiredReferences: ['declaration_id', 'exception_id'],
      preconditions: ['explicit_reason_present'],
      sodRule: 'cashier_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.escalate',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
      recoveryPath: 'Escalate variance to independent supervisor under P6-OD-08 / P8-OD-02.',
    }),
    freezeRule({
      from: 'verified',
      to: 'verified_pending_p6_receipt',
      requiredPermission: P.SETTLEMENT_VERIFY,
      requiredEvidence: ['settlement_proposal_ref'],
      requiredReferences: ['declaration_id', 'settlement_id'],
      preconditions: ['cash_independent_verification_present', 'cash_variance_explained_and_approved'],
      sodRule: 'cashier_verifier_ne_driver',
      requiresApproval: false,
      idempotencyScope: 'delivery.collection.emit_receipt_intent',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_payment_receipt_intent',
      isTerminalTarget: false,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ExternalAuthorityBoundary,
      recoveryPath: 'Emit non-posting PaymentReceipt intent to P6 Payments authority; do not claim posted receipt.',
    }),
    freezeRule({
      from: 'discrepancy_escalated',
      to: 'verified_pending_p6_receipt',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['approval_ref', 'variance_reason'],
      requiredReferences: ['declaration_id', 'settlement_id', 'exception_id'],
      preconditions: ['cash_independent_verification_present', 'cash_variance_explained_and_approved'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.collection.approve_variance_intent',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: 'p6_payment_receipt_intent',
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
      recoveryPath: 'Obtain independent supervisor approval for variance disposition before emitting P6 receipt intent.',
    }),
    freezeRule({
      from: 'verified_pending_p6_receipt',
      to: 'closed_reconciled',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['p6_receipt_confirmation_ref'],
      requiredReferences: ['settlement_id', 'linked_payment_receipt_ref_id'],
      preconditions: ['cash_independent_verification_present', 'cash_variance_explained_and_approved'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.collection.close',
      expectedVersionRequired: true,
      policyGate: 'P6-OD-08_cod_collection_and_settlement_rules',
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.PolicyGateBlocked,
      recoveryPath: 'Remain in verified_pending_p6_receipt until P6-OD-08 is ratified and P6 Payments service confirms receipt.',
    }),
  ]);

// ---------------------------------------------------------------------------
// 12. DeliveryReconciliation State Machine (3 states)
// ---------------------------------------------------------------------------

export const DELIVERY_RECONCILIATION_STATES: readonly DeliveryReconciliationStatus[] =
  Object.freeze(['balanced', 'unresolved_discrepancies', 'incomplete']);

export const DELIVERY_RECONCILIATION_TERMINALS: ReadonlySet<DeliveryReconciliationStatus> =
  new Set(['balanced']);

export const DELIVERY_RECONCILIATION_TRANSITIONS: readonly DeliveryTransitionRule<DeliveryReconciliationStatus>[] =
  Object.freeze([
    freezeRule({
      from: 'incomplete',
      to: 'unresolved_discrepancies',
      requiredPermission: P.RECONCILIATION_READ,
      requiredEvidence: ['reconciliation_snapshot_ref'],
      requiredReferences: ['trip_id', 'exception_ids'],
      preconditions: [],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.reconciliation.flag_unresolved',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.IllegalTransition,
      recoveryPath: 'Surface unresolved quantity deltas and cash variances explicitly; never auto-close.',
    }),
    freezeRule({
      from: 'incomplete',
      to: 'balanced',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reconciliation_snapshot_ref', 'approval_ref'],
      requiredReferences: ['trip_id', 'reconciliation_ref'],
      preconditions: ['reconciliation_balanced'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.reconciliation.balance',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: false,
      failureCode: DeliveryWorkflowErrorCode.ReconciliationUnresolved,
      recoveryPath: 'Move to unresolved_discrepancies until conservation delta, unresolved qty, open exceptions, and cash variance are all zero.',
    }),
    freezeRule({
      from: 'unresolved_discrepancies',
      to: 'balanced',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reconciliation_snapshot_ref', 'approval_ref', 'resolution_summary_ref'],
      requiredReferences: ['trip_id', 'reconciliation_ref'],
      preconditions: ['reconciliation_balanced', 'explicit_reason_present'],
      sodRule: 'approver_ne_initiator',
      requiresApproval: true,
      idempotencyScope: 'delivery.reconciliation.balance_after_recovery',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: true,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.ReconciliationUnresolved,
      recoveryPath: 'Resolve every linked DeliveryException and verify exact conservation before re-running reconciliation.',
    }),
    freezeRule({
      from: 'unresolved_discrepancies',
      to: 'incomplete',
      requiredPermission: P.EXCEPTION_RESOLVE,
      requiredEvidence: ['reopen_reason'],
      requiredReferences: ['trip_id', 'reconciliation_ref'],
      preconditions: ['explicit_reason_present'],
      sodRule: null,
      requiresApproval: false,
      idempotencyScope: 'delivery.reconciliation.resume',
      expectedVersionRequired: true,
      policyGate: null,
      externalAuthorityRequest: null,
      isTerminalTarget: false,
      isCorrectionOrRecovery: true,
      failureCode: DeliveryWorkflowErrorCode.MissingReason,
      recoveryPath: 'Resume interrupted reconciliation with explicit reason after missing stop/handover data arrives.',
    }),
  ]);

// ---------------------------------------------------------------------------
// Unified Registry Across All 12 State Machines
// ---------------------------------------------------------------------------

export interface DeliveryStateMachineSpec<TState extends string = string> {
  readonly domain: DeliveryWorkflowDomain;
  readonly states: readonly TState[];
  readonly terminals: ReadonlySet<TState>;
  readonly transitions: readonly DeliveryTransitionRule<TState>[];
}

export const DELIVERY_WORKFLOW_MACHINES: Readonly<
  Record<DeliveryWorkflowDomain, DeliveryStateMachineSpec<string>>
> = Object.freeze({
  delivery_trip: {
    domain: 'delivery_trip',
    states: DELIVERY_TRIP_STATES,
    terminals: DELIVERY_TRIP_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_TRIP_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  delivery_assignment: {
    domain: 'delivery_assignment',
    states: DELIVERY_ASSIGNMENT_STATES,
    terminals: DELIVERY_ASSIGNMENT_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_ASSIGNMENT_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  dispatch_manifest: {
    domain: 'dispatch_manifest',
    states: DISPATCH_MANIFEST_STATES,
    terminals: DISPATCH_MANIFEST_TERMINALS as ReadonlySet<string>,
    transitions: DISPATCH_MANIFEST_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  custody_handover: {
    domain: 'custody_handover',
    states: CUSTODY_HANDOVER_STATES,
    terminals: CUSTODY_HANDOVER_TERMINALS as ReadonlySet<string>,
    transitions: CUSTODY_HANDOVER_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  delivery_stop: {
    domain: 'delivery_stop',
    states: DELIVERY_STOP_STATES,
    terminals: DELIVERY_STOP_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_STOP_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  delivery_execution: {
    domain: 'delivery_execution',
    states: DELIVERY_EXECUTION_STATES,
    terminals: DELIVERY_EXECUTION_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_EXECUTION_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  pod_evidence: {
    domain: 'pod_evidence',
    states: POD_EVIDENCE_STATES,
    terminals: POD_EVIDENCE_TERMINALS as ReadonlySet<string>,
    transitions: POD_EVIDENCE_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  delivery_exception: {
    domain: 'delivery_exception',
    states: DELIVERY_EXCEPTION_STATES,
    terminals: DELIVERY_EXCEPTION_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_EXCEPTION_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  driver_return_declaration: {
    domain: 'driver_return_declaration',
    states: DRIVER_RETURN_DECLARATION_STATES,
    terminals: DRIVER_RETURN_DECLARATION_TERMINALS as ReadonlySet<string>,
    transitions: DRIVER_RETURN_DECLARATION_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  warehouse_return_handover: {
    domain: 'warehouse_return_handover',
    states: WAREHOUSE_RETURN_HANDOVER_STATES,
    terminals: WAREHOUSE_RETURN_HANDOVER_TERMINALS as ReadonlySet<string>,
    transitions: WAREHOUSE_RETURN_HANDOVER_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  collection_evidence: {
    domain: 'collection_evidence',
    states: COLLECTION_EVIDENCE_STATES,
    terminals: COLLECTION_EVIDENCE_TERMINALS as ReadonlySet<string>,
    transitions: COLLECTION_EVIDENCE_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
  delivery_reconciliation: {
    domain: 'delivery_reconciliation',
    states: DELIVERY_RECONCILIATION_STATES,
    terminals: DELIVERY_RECONCILIATION_TERMINALS as ReadonlySet<string>,
    transitions: DELIVERY_RECONCILIATION_TRANSITIONS as readonly DeliveryTransitionRule<string>[],
  },
});

// ---------------------------------------------------------------------------
// 8 Explicit Auditable Recovery & Correction Playbooks
// ---------------------------------------------------------------------------

export type DeliveryCorrectionWorkflowKind =
  | 'wrong_assignment'
  | 'manifest_amendment_pre_dispatch'
  | 'interrupted_custody_handover'
  | 'partial_or_failed_delivery'
  | 'pod_evidence_rejection'
  | 'return_quantity_discrepancy'
  | 'cash_discrepancy'
  | 'interrupted_reconciliation';

export interface DeliveryRecoveryPlaybookEntry {
  readonly kind: DeliveryCorrectionWorkflowKind;
  readonly affectedDomains: readonly DeliveryWorkflowDomain[];
  readonly requiresApproval: boolean;
  readonly sodRequired: boolean;
  readonly neverResetsTerminalState: true;
  readonly mechanism: 'versioned_amendment' | 'compensating_event' | 'reconcile_before_resend';
  readonly steps: readonly string[];
}

export const DELIVERY_RECOVERY_PLAYBOOK: Readonly<
  Record<DeliveryCorrectionWorkflowKind, DeliveryRecoveryPlaybookEntry>
> = Object.freeze({
  wrong_assignment: Object.freeze({
    kind: 'wrong_assignment',
    affectedDomains: Object.freeze(['delivery_assignment', 'delivery_trip'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'versioned_amendment',
    steps: Object.freeze([
      'Transition active assignment to superseded (with reassignment_reason) or revoked.',
      'Create a new DeliveryAssignment referencing supersedesAssignmentRefId.',
      'Update trip activeAssignmentRefId under expectedVersion check.',
    ]),
  }),
  manifest_amendment_pre_dispatch: Object.freeze({
    kind: 'manifest_amendment_pre_dispatch',
    affectedDomains: Object.freeze(['dispatch_manifest'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'versioned_amendment',
    steps: Object.freeze([
      'Verify current manifest status is strictly pre-handover.',
      'Transition current manifest to amended with explicit amendment_reason.',
      'Create new draft manifest with manifestVersion + 1 and supersedesManifestId.',
    ]),
  }),
  interrupted_custody_handover: Object.freeze({
    kind: 'interrupted_custody_handover',
    affectedDomains: Object.freeze(['custody_handover'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'reconcile_before_resend',
    steps: Object.freeze([
      'Record ambiguous_pending_reconciliation and halt blind resend.',
      'Reconcile physical dock state and original operationId.',
      'Close via supervised accepted or rejected transition with reconciliation_proof_ref.',
    ]),
  }),
  partial_or_failed_delivery: Object.freeze({
    kind: 'partial_or_failed_delivery',
    affectedDomains: Object.freeze(['delivery_stop', 'delivery_execution', 'delivery_exception'] as const),
    requiresApproval: false,
    sodRequired: false,
    neverResetsTerminalState: true,
    mechanism: 'compensating_event',
    steps: Object.freeze([
      'Preserve original attempt record immutably with exact BigInt line accounting.',
      'Leave undelivered/failed quantities in vehicle custody (zero auto-restock).',
      'Open DeliveryException for unresolved qty and route returns via declaration -> dock handover -> P7.15.',
    ]),
  }),
  pod_evidence_rejection: Object.freeze({
    kind: 'pod_evidence_rejection',
    affectedDomains: Object.freeze(['pod_evidence', 'delivery_execution', 'delivery_exception'] as const),
    requiresApproval: false,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'versioned_amendment',
    steps: Object.freeze([
      'Mark original POD rejected_tampered or rejected_insufficient immutably (never overwrite bytes).',
      'Transition execution attempt to disputed_correction_pending and open DeliveryException.',
      'Upload new superseding PodRecordId linked via supersedesPodRecordId.',
    ]),
  }),
  return_quantity_discrepancy: Object.freeze({
    kind: 'return_quantity_discrepancy',
    affectedDomains: Object.freeze(['driver_return_declaration', 'warehouse_return_handover', 'delivery_exception'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'compensating_event',
    steps: Object.freeze([
      'Record handover_discrepancy with exact varianceQty = physicallyReceivedQty - declaredQty.',
      'Open DeliveryException; retain missing qty under driver custody attribution.',
      'Close physical handover only after independent approval; keep commercial return/credit note separate in P6.',
    ]),
  }),
  cash_discrepancy: Object.freeze({
    kind: 'cash_discrepancy',
    affectedDomains: Object.freeze(['collection_evidence', 'delivery_exception'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'compensating_event',
    steps: Object.freeze([
      'Flag discrepancy with independent cashier count and exact variancePaisa (no auto-write-off).',
      'Escalate to discrepancy_escalated with DeliveryException reference.',
      'Require independent supervisor approval before emitting any P6 receipt intent.',
    ]),
  }),
  interrupted_reconciliation: Object.freeze({
    kind: 'interrupted_reconciliation',
    affectedDomains: Object.freeze(['delivery_reconciliation'] as const),
    requiresApproval: true,
    sodRequired: true,
    neverResetsTerminalState: true,
    mechanism: 'reconcile_before_resend',
    steps: Object.freeze([
      'Keep or reopen reconciliation as incomplete / unresolved_discrepancies with explicit reason.',
      'Await missing stop, handover, or exception resolution data.',
      'Transition to balanced only when quantity delta, unresolved qty, open exceptions, and cash variance are all zero.',
    ]),
  }),
});

// ---------------------------------------------------------------------------
// Command, Precondition Facts & Evaluation Result Shapes
// ---------------------------------------------------------------------------

export interface DeliveryTransitionCommand {
  readonly contractVersion: typeof DELIVERY_WORKFLOW_CONTRACT_VERSION;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly expectedVersion: number;
  readonly occurredAtUtc: string;
  readonly evidenceKeys: readonly string[];
  readonly referenceKeys: readonly string[];
  readonly referenceTenantIds?: readonly TenantId[];
  readonly reason: string | null;
  readonly approvalRefId: string | null;
  readonly initiatorActorId: ActorId | null;
  readonly approverActorId?: ActorId | null;
}

export interface DeliveryTransitionPreconditionFacts {
  readonly warehouseReadinessStatus?: 'ready_pending_authorization' | 'blocked' | 'missing';
  readonly activeAssignmentValid?: boolean;
  readonly driverIsVehicle?: boolean;
  readonly manifestStatusBefore?: DispatchManifestStatus;
  readonly manifestDigestSha256?: string | null;
  readonly supersedesManifestId?: string | null;
  readonly nextManifestVersion?: number;
  readonly expectedQtyScaled?: bigint;
  readonly deliveredQtyScaled?: bigint;
  readonly returnedToVehicleQtyScaled?: bigint;
  readonly unresolvedQtyScaled?: bigint;
  readonly autoRestockRequested?: boolean;
  readonly podWriteOnce?: boolean;
  readonly podStorageConfirmed?: boolean;
  readonly podIntegrityVerified?: boolean;
  readonly podSha256Digest?: string | null;
  readonly podByteLength?: number;
  readonly podAlreadyVerified?: boolean;
  readonly cashVerificationRecordPresent?: boolean;
  readonly cashDeclaredPaisa?: bigint;
  readonly cashVerifiedPaisa?: bigint;
  readonly cashVariancePaisa?: bigint;
  readonly cashVarianceApproved?: boolean;
  readonly reconciliationDeltaQtyScaled?: bigint;
  readonly reconciliationUnresolvedQtyScaled?: bigint;
  readonly reconciliationCashVariancePaisa?: bigint;
  readonly openExceptionCount?: number;
  readonly returnDeclaredQtyScaled?: bigint;
  readonly returnPhysicallyReceivedQtyScaled?: bigint;
  readonly returnClaimsCommercialOrFinancial?: boolean;
  readonly warehouseIssuerActorId?: ActorId | null;
  readonly receivingDriverActorId?: ActorId | null;
  readonly driverActorId?: ActorId | null;
}

export interface DeliveryTransitionRequest {
  readonly domain: DeliveryWorkflowDomain;
  readonly tenantId: TenantId;
  readonly currentState: string;
  readonly targetState: string;
  readonly currentVersion: number;
  readonly command: DeliveryTransitionCommand;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly facts?: DeliveryTransitionPreconditionFacts | null;
  /** Optional prior operation ID -> SHA-256 hash map for deterministic duplicate/conflict detection. */
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  /** Optional ratified policy gates cleared by owner configuration (WAREHOUSE_POSTING_DISABLED is never liftable here). */
  readonly ratifiedPolicyGates?: ReadonlySet<DeliveryPolicyGate>;
}

export interface DeliveryExternalAuthorityRequest {
  readonly kind: DeliveryExternalAuthorityRequestKind;
  readonly tenantId: TenantId;
  readonly operationId: string;
  readonly nonPosting: true;
  readonly note: string;
}

export interface DeliveryTransitionEvaluation {
  readonly allowed: boolean;
  readonly code: DeliveryWorkflowErrorCode | null;
  readonly reason: string;
  readonly domain: DeliveryWorkflowDomain;
  readonly from: string;
  readonly to: string;
  readonly nextVersion: number | null;
  readonly isTerminalTarget: boolean;
  readonly isCorrectionOrRecovery: boolean;
  readonly idempotentReplay: boolean;
  readonly requiredPermission: PermissionCode | null;
  readonly idempotencyScope: string | null;
  readonly policyGate: DeliveryPolicyGate | null;
  readonly recoveryPath: string;
  readonly emittedExternalRequests: readonly DeliveryExternalAuthorityRequest[];
  readonly changesStockQuantities: false;
  readonly mutatesReservations: false;
  readonly postsFinancialReceipt: false;
  readonly issuesCommercialReturnOrRefund: false;
  readonly enablesWarehousePosting: false;
}
