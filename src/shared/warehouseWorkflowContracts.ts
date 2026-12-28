/**
 * P7.06 — Warehouse Operational Workflow Contracts, Cross-Domain Invariants &
 * Explicit State Machines.
 *
 * Pure, DB-agnostic, isomorphic contract foundation reusing P3.2–P3.7, P4.8,
 * P6, and P7.02–P7.05 canonical identities without duplicating stock ledger,
 * reservation, party, or sales-order entities.
 *
 * STRICT AUTHORITY & NON-CLAIM BOUNDARIES:
 * - P3.3 `StockLedgerService` remains SOLE stock ledger & movement authority.
 * - P3.5 `ReservationLifecycleService` remains SOLE reservation authority.
 * - P6 Sales & Order Management remains SOLE sales fulfilment demand authority.
 * - P7 owns operational workflow metadata and location labels ONLY.
 * - Zero workflow transition in this module changes stock quantities, mutates
 *   reservations, modifies sales demand, or posts to any ledger.
 * - `WAREHOUSE_POSTING_DISABLED` and all unresolved owner decisions remain
 *   strictly fail-closed.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { BatchId } from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import type { ReceivingSessionId } from './goodsReceiptReceivingContracts.ts';
import { INVENTORY_PERMISSIONS } from './inventory.ts';
import type { ReservationId } from './inventoryReservation.ts';
import type { SalesOrderId } from './salesOrderContracts.ts';
import type {
  ActorId,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { TRANSFER_PERMISSIONS, type TransferId } from './transferContracts.ts';
import { WAREHOUSE_PERMISSIONS, type WarehouseId } from './warehouse.ts';
import type { WarehouseLocationId } from './warehouseLocationContracts.ts';
import {
  WAREHOUSE_AUTHORITY_MAP,
  WarehouseSodOperation,
} from './warehouseReliabilityContracts.ts';
import type { HandlingUnitId } from './warehouseStockDimensions.ts';

export const WAREHOUSE_WORKFLOW_CONTRACT_VERSION = 'p7.06.v1' as const;
export const WAREHOUSE_WORKFLOW_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_EVIDENCE_KEYS = 24 as const;
export const MAX_REASON_LENGTH = 512 as const;
export const MAX_ID_LENGTH = 128 as const;

// ---------------------------------------------------------------------------
// Branded Operational Workflow IDs (Only New Workflow Refs — No Duplication)
// ---------------------------------------------------------------------------

declare const warehouseTaskIdBrand: unique symbol;
declare const putawayWorkflowIdBrand: unique symbol;
declare const pickWorkflowIdBrand: unique symbol;
declare const packStagingWorkflowIdBrand: unique symbol;
declare const countWorkflowIdBrand: unique symbol;

export type WarehouseTaskId = string & { readonly [warehouseTaskIdBrand]: true };
export type PutawayWorkflowId = string & { readonly [putawayWorkflowIdBrand]: true };
export type PickWorkflowId = string & { readonly [pickWorkflowIdBrand]: true };
export type PackStagingWorkflowId = string & { readonly [packStagingWorkflowIdBrand]: true };
export type CountWorkflowId = string & { readonly [countWorkflowIdBrand]: true };

export function asWarehouseTaskId(v: string): WarehouseTaskId {
  return v as WarehouseTaskId;
}
export function asPutawayWorkflowId(v: string): PutawayWorkflowId {
  return v as PutawayWorkflowId;
}
export function asPickWorkflowId(v: string): PickWorkflowId {
  return v as PickWorkflowId;
}
export function asPackStagingWorkflowId(v: string): PackStagingWorkflowId {
  return v as PackStagingWorkflowId;
}
export function asCountWorkflowId(v: string): CountWorkflowId {
  return v as CountWorkflowId;
}

// ---------------------------------------------------------------------------
// Non-Claims & Unresolved Policy Gates (Fail Closed)
// ---------------------------------------------------------------------------

export interface WarehouseWorkflowNonClaims {
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly changesStockQuantities: false;
  readonly mutatesReservations: false;
  readonly modifiesSalesDemand: false;
  readonly isInventoryLedger: false;
  readonly isReservationAuthority: false;
  readonly isPersisted: false;
  readonly enablesWarehousePosting: false;
  readonly soleStockAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleStockAuthority;
  readonly soleReservationAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority;
  readonly soleSalesDemandAuthority: typeof WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority;
}

export const WAREHOUSE_WORKFLOW_NON_CLAIMS: WarehouseWorkflowNonClaims = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  changesStockQuantities: false,
  mutatesReservations: false,
  modifiesSalesDemand: false,
  isInventoryLedger: false,
  isReservationAuthority: false,
  isPersisted: false,
  enablesWarehousePosting: false,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  soleReservationAuthority: WAREHOUSE_AUTHORITY_MAP.soleReservationAuthority,
  soleSalesDemandAuthority: WAREHOUSE_AUTHORITY_MAP.soleSalesDemandAuthority,
});

export const UNRESOLVED_WORKFLOW_POLICY_GATES = Object.freeze([
  'WAREHOUSE_POSTING_DISABLED',
  'P6-OD-01_stock_deduction_timing',
  'P6-OD-06_short_pick_and_partial_fulfilment',
  'P6-OD-07_return_and_quarantine_release',
  'P6-OD-09_rbac_and_sod_thresholds',
  'P6-OD-10_offline_staleness_sla',
  'P7-OD-01_optional_location_on_p3_3',
  'P7-OD-02_min_shelf_life_and_fefo_override',
  'P7-OD-03_cycle_count_variance_thresholds',
] as const);

export type WorkflowPolicyGate = (typeof UNRESOLVED_WORKFLOW_POLICY_GATES)[number];

// ---------------------------------------------------------------------------
// Error Codes
// ---------------------------------------------------------------------------

export enum WarehouseWorkflowErrorCode {
  MalformedInput = 'WH_WF_MALFORMED_INPUT',
  HostileInput = 'WH_WF_HOSTILE_INPUT',
  UnknownField = 'WH_WF_UNKNOWN_FIELD',
  ForgedClientClaim = 'WH_WF_FORGED_CLIENT_CLAIM',
  InvalidState = 'WH_WF_INVALID_STATE',
  IllegalTransition = 'WH_WF_ILLEGAL_TRANSITION',
  TerminalStateLocked = 'WH_WF_TERMINAL_STATE_LOCKED',
  MissingEvidence = 'WH_WF_MISSING_EVIDENCE',
  PolicyGateBlocked = 'WH_WF_POLICY_GATE_BLOCKED',
  PostingDisabled = 'WAREHOUSE_POSTING_DISABLED',
  UnverifiedTenantContext = 'WH_WF_UNVERIFIED_TENANT_CONTEXT',
  CrossTenantMismatch = 'WH_WF_CROSS_TENANT_MISMATCH',
  WarehouseMismatch = 'WH_WF_WAREHOUSE_MISMATCH',
  WarehouseAccessUnavailable = 'WH_WF_WAREHOUSE_ACCESS_UNAVAILABLE',
  WarehouseAccessDenied = 'WH_WF_WAREHOUSE_ACCESS_DENIED',
  PermissionDenied = 'WH_WF_PERMISSION_DENIED',
  AiMutationForbidden = 'WH_WF_AI_MUTATION_FORBIDDEN',
  SodViolation = 'WH_WF_SOD_VIOLATION',
  MissingApprovalEvidence = 'WH_WF_MISSING_APPROVAL_EVIDENCE',
  VersionConflict = 'WH_WF_VERSION_CONFLICT',
  DoubleCountViolation = 'WH_WF_DOUBLE_COUNT_VIOLATION',
  NonClaimViolated = 'WH_WF_NON_CLAIM_VIOLATED',
}

// ---------------------------------------------------------------------------
// Explicit Workflow State Enums (6 Required State Machines)
// ---------------------------------------------------------------------------

export enum WarehouseTaskKind {
  Putaway = 'putaway',
  Pick = 'pick',
  Pack = 'pack',
  CycleCount = 'cycle_count',
  TransferMove = 'transfer_move',
  Inspection = 'inspection',
}

export enum WarehouseTaskStatus {
  Open = 'open',
  Assigned = 'assigned',
  InProgress = 'in_progress',
  Blocked = 'blocked',
  Completed = 'completed',
  Cancelled = 'cancelled',
}

export enum ReceivingWorkflowStatus {
  Draft = 'draft',
  Inspecting = 'inspecting',
  PendingApproval = 'pending_approval',
  AcceptedPendingPosting = 'accepted_pending_posting',
  Quarantined = 'quarantined',
  Rejected = 'rejected',
  Cancelled = 'cancelled',
}

export enum PutawayWorkflowStatus {
  Pending = 'pending',
  Assigned = 'assigned',
  InProgress = 'in_progress',
  Completed = 'completed',
  Cancelled = 'cancelled',
}

export enum PickWorkflowStatus {
  Planned = 'planned',
  Picking = 'picking',
  ShortPickReview = 'short_pick_review',
  PickedVerified = 'picked_verified',
  Cancelled = 'cancelled',
}

export enum PackStagingWorkflowStatus {
  Open = 'open',
  Packed = 'packed',
  Staged = 'staged',
  ReadyForHandover = 'ready_for_handover',
  Cancelled = 'cancelled',
}

export enum TransferWorkflowStatus {
  Draft = 'draft',
  Submitted = 'submitted',
  Approved = 'approved',
  DispatchedPendingPosting = 'dispatched_pending_posting',
  InTransit = 'in_transit',
  ReceivingInspection = 'receiving_inspection',
  DiscrepancyReview = 'discrepancy_review',
  ClosedReconciled = 'closed_reconciled',
  Cancelled = 'cancelled',
}

export enum CountInspectionWorkflowStatus {
  Open = 'open',
  Counting = 'counting',
  Review = 'review',
  ApprovedPendingAdjustment = 'approved_pending_adjustment',
  Rejected = 'rejected',
  Cancelled = 'cancelled',
}

export type WarehouseWorkflowDomain =
  | 'warehouse_task'
  | 'receiving'
  | 'putaway'
  | 'picking'
  | 'packing_staging'
  | 'transfer';

export type IdempotencyExpectation =
  | 'required_unique_key_per_tenant_and_transition'
  | 'required_separate_key_per_leg';

// ---------------------------------------------------------------------------
// Formal Transition Rule Shape
// ---------------------------------------------------------------------------

export interface WorkflowTransitionRule<TState extends string> {
  readonly from: TState;
  readonly to: TState;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly sodOperation: WarehouseSodOperation | null;
  readonly requiresDualWarehouseAuth: boolean;
  readonly idempotencyExpectation: IdempotencyExpectation;
  /** Non-null policy gate blocks transition fail-closed until ratified/cleared. */
  readonly policyGate: WorkflowPolicyGate | null;
  readonly isTerminalTarget: boolean;
}

// ---------------------------------------------------------------------------
// 1. WarehouseTask State Machine
// ---------------------------------------------------------------------------

export const WAREHOUSE_TASK_TERMINALS: ReadonlySet<WarehouseTaskStatus> = new Set([
  WarehouseTaskStatus.Completed,
  WarehouseTaskStatus.Cancelled,
]);

export const WAREHOUSE_TASK_TRANSITIONS: readonly WorkflowTransitionRule<WarehouseTaskStatus>[] =
  Object.freeze([
    {
      from: WarehouseTaskStatus.Open,
      to: WarehouseTaskStatus.Assigned,
      requiredEvidence: Object.freeze(['assignee_id'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: WarehouseTaskStatus.Assigned,
      to: WarehouseTaskStatus.InProgress,
      requiredEvidence: Object.freeze(['started_marker'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: WarehouseTaskStatus.InProgress,
      to: WarehouseTaskStatus.Blocked,
      requiredEvidence: Object.freeze(['exception_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: WarehouseTaskStatus.Blocked,
      to: WarehouseTaskStatus.InProgress,
      requiredEvidence: Object.freeze(['unblock_resolution'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: WarehouseTaskStatus.InProgress,
      to: WarehouseTaskStatus.Completed,
      requiredEvidence: Object.freeze(['completion_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
    {
      from: WarehouseTaskStatus.Open,
      to: WarehouseTaskStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
    {
      from: WarehouseTaskStatus.Assigned,
      to: WarehouseTaskStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// 2. Receiving & Inspection State Machine
// ---------------------------------------------------------------------------

export const RECEIVING_WORKFLOW_TERMINALS: ReadonlySet<ReceivingWorkflowStatus> = new Set([
  ReceivingWorkflowStatus.AcceptedPendingPosting,
  ReceivingWorkflowStatus.Rejected,
  ReceivingWorkflowStatus.Cancelled,
]);

export const RECEIVING_WORKFLOW_TRANSITIONS: readonly WorkflowTransitionRule<ReceivingWorkflowStatus>[] =
  Object.freeze([
    {
      from: ReceivingWorkflowStatus.Draft,
      to: ReceivingWorkflowStatus.Inspecting,
      requiredEvidence: Object.freeze(['delivery_ref', 'line_count_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: ReceivingWorkflowStatus.Inspecting,
      to: ReceivingWorkflowStatus.PendingApproval,
      requiredEvidence: Object.freeze(['inspection_summary_ref', 'expiry_check_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: ReceivingWorkflowStatus.Inspecting,
      to: ReceivingWorkflowStatus.Quarantined,
      requiredEvidence: Object.freeze(['quarantine_reason_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: ReceivingWorkflowStatus.PendingApproval,
      to: ReceivingWorkflowStatus.AcceptedPendingPosting,
      requiredEvidence: Object.freeze(['inspection_summary_ref', 'approval_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: WarehouseSodOperation.QuarantineRelease,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: 'WAREHOUSE_POSTING_DISABLED',
      isTerminalTarget: true,
    },
    {
      from: ReceivingWorkflowStatus.Quarantined,
      to: ReceivingWorkflowStatus.PendingApproval,
      requiredEvidence: Object.freeze(['reinspection_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: 'P6-OD-07_return_and_quarantine_release',
      isTerminalTarget: false,
    },
    {
      from: ReceivingWorkflowStatus.PendingApproval,
      to: ReceivingWorkflowStatus.Rejected,
      requiredEvidence: Object.freeze(['rejection_reason_ref'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
    {
      from: ReceivingWorkflowStatus.Draft,
      to: ReceivingWorkflowStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: INVENTORY_PERMISSIONS.WRITE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// 3. Putaway State Machine (Metadata Location Placement Only — Zero Stock Change)
// ---------------------------------------------------------------------------

export const PUTAWAY_WORKFLOW_TERMINALS: ReadonlySet<PutawayWorkflowStatus> = new Set([
  PutawayWorkflowStatus.Completed,
  PutawayWorkflowStatus.Cancelled,
]);

export const PUTAWAY_WORKFLOW_TRANSITIONS: readonly WorkflowTransitionRule<PutawayWorkflowStatus>[] =
  Object.freeze([
    {
      from: PutawayWorkflowStatus.Pending,
      to: PutawayWorkflowStatus.Assigned,
      requiredEvidence: Object.freeze(['assignee_id', 'target_location_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: PutawayWorkflowStatus.Assigned,
      to: PutawayWorkflowStatus.InProgress,
      requiredEvidence: Object.freeze(['started_marker'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: PutawayWorkflowStatus.InProgress,
      to: PutawayWorkflowStatus.Completed,
      requiredEvidence: Object.freeze(['target_location_ref', 'placement_scan_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
    {
      from: PutawayWorkflowStatus.Pending,
      to: PutawayWorkflowStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// 4. Picking & Verification State Machine
// ---------------------------------------------------------------------------

export const PICK_WORKFLOW_TERMINALS: ReadonlySet<PickWorkflowStatus> = new Set([
  PickWorkflowStatus.PickedVerified,
  PickWorkflowStatus.Cancelled,
]);

export const PICK_WORKFLOW_TRANSITIONS: readonly WorkflowTransitionRule<PickWorkflowStatus>[] =
  Object.freeze([
    {
      from: PickWorkflowStatus.Planned,
      to: PickWorkflowStatus.Picking,
      requiredEvidence: Object.freeze(['reservation_ref', 'picker_id'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: PickWorkflowStatus.Picking,
      to: PickWorkflowStatus.PickedVerified,
      requiredEvidence: Object.freeze(['scan_verification_ref', 'batch_check_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
    {
      from: PickWorkflowStatus.Picking,
      to: PickWorkflowStatus.ShortPickReview,
      requiredEvidence: Object.freeze(['short_pick_reason_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: 'P6-OD-06_short_pick_and_partial_fulfilment',
      isTerminalTarget: false,
    },
    {
      from: PickWorkflowStatus.ShortPickReview,
      to: PickWorkflowStatus.PickedVerified,
      requiredEvidence: Object.freeze(['short_pick_approval_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: WarehouseSodOperation.FefoOverride,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: 'P6-OD-06_short_pick_and_partial_fulfilment',
      isTerminalTarget: true,
    },
    {
      from: PickWorkflowStatus.Planned,
      to: PickWorkflowStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// 5. Packing & Staging State Machine
// ---------------------------------------------------------------------------

export const PACK_STAGING_TERMINALS: ReadonlySet<PackStagingWorkflowStatus> = new Set([
  PackStagingWorkflowStatus.ReadyForHandover,
  PackStagingWorkflowStatus.Cancelled,
]);

export const PACK_STAGING_TRANSITIONS: readonly WorkflowTransitionRule<PackStagingWorkflowStatus>[] =
  Object.freeze([
    {
      from: PackStagingWorkflowStatus.Open,
      to: PackStagingWorkflowStatus.Packed,
      requiredEvidence: Object.freeze(['pick_verified_ref', 'package_count_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: PackStagingWorkflowStatus.Packed,
      to: PackStagingWorkflowStatus.Staged,
      requiredEvidence: Object.freeze(['staging_location_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: PackStagingWorkflowStatus.Staged,
      to: PackStagingWorkflowStatus.ReadyForHandover,
      requiredEvidence: Object.freeze(['handover_checklist_ref'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: 'P6-OD-01_stock_deduction_timing',
      isTerminalTarget: true,
    },
    {
      from: PackStagingWorkflowStatus.Open,
      to: PackStagingWorkflowStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: WAREHOUSE_PERMISSIONS.UPDATE,
      sodOperation: null,
      requiresDualWarehouseAuth: false,
      idempotencyExpectation: 'required_unique_key_per_tenant_and_transition',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// 6. Transfer Workflow State Machine (Dual-Warehouse Auth on EVERY Transition)
// ---------------------------------------------------------------------------

export const TRANSFER_WORKFLOW_TERMINALS: ReadonlySet<TransferWorkflowStatus> = new Set([
  TransferWorkflowStatus.ClosedReconciled,
  TransferWorkflowStatus.Cancelled,
]);

export const TRANSFER_WORKFLOW_TRANSITIONS: readonly WorkflowTransitionRule<TransferWorkflowStatus>[] =
  Object.freeze([
    {
      from: TransferWorkflowStatus.Draft,
      to: TransferWorkflowStatus.Submitted,
      requiredEvidence: Object.freeze(['transfer_plan_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.SUBMIT,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.Submitted,
      to: TransferWorkflowStatus.Approved,
      requiredEvidence: Object.freeze(['approval_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.APPROVE,
      sodOperation: WarehouseSodOperation.TransferDiscrepancyClose,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.Approved,
      to: TransferWorkflowStatus.DispatchedPendingPosting,
      requiredEvidence: Object.freeze(['dispatch_manifest_ref', 'seal_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.DISPATCH,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: 'WAREHOUSE_POSTING_DISABLED',
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.DispatchedPendingPosting,
      to: TransferWorkflowStatus.InTransit,
      requiredEvidence: Object.freeze(['handover_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.HANDOVER,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: 'WAREHOUSE_POSTING_DISABLED',
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.InTransit,
      to: TransferWorkflowStatus.ReceivingInspection,
      requiredEvidence: Object.freeze(['arrival_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.RECEIVE,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.ReceivingInspection,
      to: TransferWorkflowStatus.DiscrepancyReview,
      requiredEvidence: Object.freeze(['discrepancy_report_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.RECEIVE,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: null,
      isTerminalTarget: false,
    },
    {
      from: TransferWorkflowStatus.DiscrepancyReview,
      to: TransferWorkflowStatus.ClosedReconciled,
      requiredEvidence: Object.freeze(['discrepancy_resolution_ref', 'approval_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.APPROVE,
      sodOperation: WarehouseSodOperation.TransferDiscrepancyClose,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: 'WAREHOUSE_POSTING_DISABLED',
      isTerminalTarget: true,
    },
    {
      from: TransferWorkflowStatus.ReceivingInspection,
      to: TransferWorkflowStatus.ClosedReconciled,
      requiredEvidence: Object.freeze(['receipt_reconciliation_ref'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.RECEIVE,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: 'WAREHOUSE_POSTING_DISABLED',
      isTerminalTarget: true,
    },
    {
      from: TransferWorkflowStatus.Draft,
      to: TransferWorkflowStatus.Cancelled,
      requiredEvidence: Object.freeze(['cancel_reason'] as const),
      requiredPermission: TRANSFER_PERMISSIONS.CANCEL,
      sodOperation: null,
      requiresDualWarehouseAuth: true,
      idempotencyExpectation: 'required_separate_key_per_leg',
      policyGate: null,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Minimal Operational Workflow Reference Contracts (Zero Authority Duplication)
// ---------------------------------------------------------------------------

interface BaseWorkflowRef extends WarehouseWorkflowNonClaims {
  readonly contractVersion: typeof WAREHOUSE_WORKFLOW_CONTRACT_VERSION;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
}

export interface WarehouseTaskRef extends BaseWorkflowRef {
  readonly kind: 'warehouse_task';
  readonly taskId: WarehouseTaskId;
  readonly taskKind: WarehouseTaskKind;
  readonly status: WarehouseTaskStatus;
  readonly assigneeActorId: ActorId | null;
  readonly locationId: WarehouseLocationId | null;
  readonly relatedSalesOrderId: SalesOrderId | null;
  readonly relatedReceivingSessionId: ReceivingSessionId | null;
  readonly relatedTransferId: TransferId | null;
}

export interface ReceivingWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'receiving';
  readonly receivingSessionId: ReceivingSessionId;
  readonly status: ReceivingWorkflowStatus;
  readonly receivingLocationId: WarehouseLocationId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
}

export interface PutawayWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'putaway';
  readonly putawayId: PutawayWorkflowId;
  readonly status: PutawayWorkflowStatus;
  readonly receivingSessionId: ReceivingSessionId | null;
  readonly sourceLocationId: WarehouseLocationId | null;
  readonly targetLocationId: WarehouseLocationId;
  readonly handlingUnitId: HandlingUnitId | null;
}

export interface PickWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'picking';
  readonly pickId: PickWorkflowId;
  readonly status: PickWorkflowStatus;
  readonly salesOrderId: SalesOrderId;
  readonly reservationId: ReservationId;
  readonly productId: ProductId;
  readonly batchId: BatchId | null;
  readonly locationId: WarehouseLocationId | null;
}

export interface PackStagingWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'packing_staging';
  readonly packStagingId: PackStagingWorkflowId;
  readonly status: PackStagingWorkflowStatus;
  readonly pickId: PickWorkflowId;
  readonly salesOrderId: SalesOrderId;
  readonly reservationId: ReservationId;
  readonly stagingLocationId: WarehouseLocationId | null;
  readonly handlingUnitId: HandlingUnitId | null;
}

export interface TransferWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'transfer';
  readonly transferId: TransferId;
  readonly status: TransferWorkflowStatus;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId;
}

export interface CountInspectionWorkflowRef extends BaseWorkflowRef {
  readonly kind: 'count_inspection';
  readonly countId: CountWorkflowId;
  readonly status: CountInspectionWorkflowStatus;
  readonly locationId: WarehouseLocationId | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly blindCount: boolean;
}

export type WarehouseWorkflowRef =
  | WarehouseTaskRef
  | ReceivingWorkflowRef
  | PutawayWorkflowRef
  | PickWorkflowRef
  | PackStagingWorkflowRef
  | TransferWorkflowRef
  | CountInspectionWorkflowRef;

/**
 * Explicit non-double-counting quantity subset check (`QUANTITY_SCALE = 1000`).
 * `reserved >= allocated >= pickedOrStaged >= 0` (exact BigInt decimal strings).
 */
export interface WarehouseQuantitySubsetRef {
  readonly reservedScaled: string;
  readonly allocatedScaled: string;
  readonly pickedOrStagedScaled: string;
}

export interface WorkflowTransitionEvidence {
  readonly evidenceKeys: readonly string[];
  readonly reason: string | null;
  readonly approvalRefId: string | null;
  readonly initiatorActorId: ActorId | null;
}

export interface WarehouseWorkflowCommandEnvelope {
  readonly contractVersion: typeof WAREHOUSE_WORKFLOW_CONTRACT_VERSION;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly requestHashSha256: string;
  readonly expectedVersion: number;
  readonly occurredAtUtc: string;
  readonly evidence: WorkflowTransitionEvidence;
}

export interface WorkflowTransitionRequest<TState extends string> {
  readonly domain: WarehouseWorkflowDomain;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly secondaryWarehouseId?: WarehouseId | null;
  readonly currentState: TState;
  readonly targetState: TState;
  readonly currentVersion: number;
  readonly command: WarehouseWorkflowCommandEnvelope;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  /** Optional quantity subset snapshot checked against double-counting. */
  readonly quantitySubsets?: WarehouseQuantitySubsetRef | null;
}

export interface WorkflowTransitionEvaluation {
  readonly allowed: boolean;
  readonly code: WarehouseWorkflowErrorCode | null;
  readonly reason: string;
  readonly domain: WarehouseWorkflowDomain;
  readonly from: string;
  readonly to: string;
  readonly nextVersion: number | null;
  readonly isTerminalTarget: boolean;
  readonly requiredPermission: PermissionCode | null;
  readonly idempotencyExpectation: IdempotencyExpectation | null;
  readonly policyGate: WorkflowPolicyGate | null;
  readonly changesStockQuantities: false;
  readonly mutatesReservations: false;
  readonly modifiesSalesDemand: false;
}
