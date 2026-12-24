/**
 * DISTROVA — P4.2: Deterministic Procurement & GRN Lifecycle State Machines.
 *
 * Covers all 9 required lifecycles:
 * 1. Requisition
 * 2. Purchase Order
 * 3. Approval
 * 4. ASN (Advance Shipping Notice)
 * 5. Goods Receipt (GRN)
 * 6. Inspection
 * 7. Receipt Acceptance
 * 8. Supplier Invoice / Three-Way Matching
 * 9. Return-to-Supplier (RTS)
 *
 * SECURITY & DETERMINISM:
 * - Zero authorization inferred from role labels or client-supplied strings.
 * - Uses canonical `evaluateGovernanceGuard` (`./security.ts`).
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL state mutations.
 * - Warehouse-scoped transitions require caller-supplied `WarehouseAccessGrant`
 *   and fail closed when `'unavailable'` or missing (`MW-GAP-10`).
 * - Rejects self-transitions, terminal-state mutations, skipped edges, and
 *   missing evidence deterministically.
 */

import {
  ApprovalLifecycleStatus,
  AsnLifecycleStatus,
  GoodsReceiptLifecycleStatus,
  InspectionLifecycleStatus,
  PROCUREMENT_CONTRACT_VERSION,
  PROCUREMENT_NON_CLAIMS,
  PROCUREMENT_PERMISSIONS,
  ProcurementErrorCode,
  ProcurementFindingSeverity,
  PurchaseOrderLifecycleStatus,
  ReceiptAcceptanceLifecycleStatus,
  RequisitionLifecycleStatus,
  ReturnToSupplierLifecycleStatus,
  SupplierInvoiceMatchLifecycleStatus,
  type ProcurementFinding,
  type ProcurementValidationResult,
} from './procurementContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import type { WarehouseId } from './warehouse.ts';

export type ProcurementLifecycleDomain =
  | 'requisition'
  | 'purchase_order'
  | 'approval'
  | 'asn'
  | 'goods_receipt'
  | 'inspection'
  | 'receipt_acceptance'
  | 'supplier_invoice_match'
  | 'return_to_supplier';

export type TransitionActionKind =
  | 'forward'
  | 'reject'
  | 'cancel'
  | 'reverse'
  | 'hold'
  | 'override';

export interface LifecycleTransitionRule<TState extends string = string> {
  readonly from: TState;
  readonly to: TState;
  readonly actionKind: TransitionActionKind;
  readonly requiredEvidence: readonly string[];
  readonly requiredPermission: PermissionCode;
  readonly requiresSegregationOfDuties: boolean;
  readonly requiresWarehouseScope: boolean;
  readonly reversible: boolean;
  readonly description: string;
}

export interface LifecycleMachineDefinition<TState extends string = string> {
  readonly domain: ProcurementLifecycleDomain;
  readonly allStates: readonly TState[];
  readonly terminalStates: readonly TState[];
  readonly transitions: readonly LifecycleTransitionRule<TState>[];
}

// ---------------------------------------------------------------------------
// 1. Requisition Lifecycle
// ---------------------------------------------------------------------------

function freezeTransitions<TState extends string>(
  rules: readonly LifecycleTransitionRule<TState>[],
): readonly LifecycleTransitionRule<TState>[] {
  return Object.freeze(rules.map((r) => Object.freeze(r)));
}

export const REQUISITION_LIFECYCLE: LifecycleMachineDefinition<RequisitionLifecycleStatus> =
  Object.freeze({
    domain: 'requisition',
    allStates: Object.freeze(Object.values(RequisitionLifecycleStatus)),
    terminalStates: Object.freeze([
      RequisitionLifecycleStatus.ConvertedToPo,
      RequisitionLifecycleStatus.Rejected,
      RequisitionLifecycleStatus.Cancelled,
    ]),
    transitions: freezeTransitions([
      {
        from: RequisitionLifecycleStatus.Draft,
        to: RequisitionLifecycleStatus.Submitted,
        actionKind: 'forward',
        requiredEvidence: ['requisition_lines'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Submit draft requisition for review.',
      },
      {
        from: RequisitionLifecycleStatus.Submitted,
        to: RequisitionLifecycleStatus.UnderReview,
        actionKind: 'forward',
        requiredEvidence: ['requisition_lines'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_APPROVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Begin human review of submitted requisition.',
      },
      {
        from: RequisitionLifecycleStatus.Submitted,
        to: RequisitionLifecycleStatus.Draft,
        actionKind: 'reverse',
        requiredEvidence: ['return_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Recall submitted requisition back to draft before review completion.',
      },
      {
        from: RequisitionLifecycleStatus.UnderReview,
        to: RequisitionLifecycleStatus.Approved,
        actionKind: 'forward',
        requiredEvidence: ['approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Approve requisition with SoD enforcement.',
      },
      {
        from: RequisitionLifecycleStatus.UnderReview,
        to: RequisitionLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Reject requisition with documented reason.',
      },
      {
        from: RequisitionLifecycleStatus.Approved,
        to: RequisitionLifecycleStatus.ConvertedToPo,
        actionKind: 'forward',
        requiredEvidence: ['approval_evidence', 'purchase_order_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Convert approved requisition into PO draft.',
      },
      {
        from: RequisitionLifecycleStatus.Draft,
        to: RequisitionLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel unsubmitted draft requisition.',
      },
      {
        from: RequisitionLifecycleStatus.Submitted,
        to: RequisitionLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel submitted requisition before conversion.',
      },
      {
        from: RequisitionLifecycleStatus.Approved,
        to: RequisitionLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.REQUISITION_APPROVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel approved requisition prior to PO conversion.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 2. Purchase Order Lifecycle
// ---------------------------------------------------------------------------

export const PURCHASE_ORDER_LIFECYCLE: LifecycleMachineDefinition<PurchaseOrderLifecycleStatus> =
  Object.freeze({
    domain: 'purchase_order',
    allStates: Object.freeze(Object.values(PurchaseOrderLifecycleStatus)),
    terminalStates: Object.freeze([
      PurchaseOrderLifecycleStatus.Closed,
      PurchaseOrderLifecycleStatus.ShortClosed,
      PurchaseOrderLifecycleStatus.Cancelled,
    ]),
    transitions: freezeTransitions([
      {
        from: PurchaseOrderLifecycleStatus.Draft,
        to: PurchaseOrderLifecycleStatus.PendingApproval,
        actionKind: 'forward',
        requiredEvidence: ['po_revision_snapshot', 'po_lines'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Submit immutable PO revision snapshot for approval.',
      },
      {
        from: PurchaseOrderLifecycleStatus.PendingApproval,
        to: PurchaseOrderLifecycleStatus.Draft,
        actionKind: 'reverse',
        requiredEvidence: ['return_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Return pending PO to draft (creates new revision upon resubmission).',
      },
      {
        from: PurchaseOrderLifecycleStatus.PendingApproval,
        to: PurchaseOrderLifecycleStatus.Approved,
        actionKind: 'forward',
        requiredEvidence: ['po_revision_snapshot', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Approve PO revision with Segregation of Duties.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Approved,
        to: PurchaseOrderLifecycleStatus.Issued,
        actionKind: 'forward',
        requiredEvidence: ['approval_evidence', 'issue_timestamp'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_ISSUE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Issue approved PO to external supplier.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Issued,
        to: PurchaseOrderLifecycleStatus.PartiallyReceived,
        actionKind: 'forward',
        requiredEvidence: ['goods_receipt_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Record first partial receipt against issued PO.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Issued,
        to: PurchaseOrderLifecycleStatus.FullyReceived,
        actionKind: 'forward',
        requiredEvidence: ['goods_receipt_ref', 'full_quantity_reconciliation'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Mark PO fully received when all ordered quantities accepted.',
      },
      {
        from: PurchaseOrderLifecycleStatus.PartiallyReceived,
        to: PurchaseOrderLifecycleStatus.FullyReceived,
        actionKind: 'forward',
        requiredEvidence: ['goods_receipt_ref', 'full_quantity_reconciliation'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Complete fulfillment of partially received PO.',
      },
      {
        from: PurchaseOrderLifecycleStatus.PartiallyReceived,
        to: PurchaseOrderLifecycleStatus.ShortClosed,
        actionKind: 'cancel',
        requiredEvidence: ['short_close_reason', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CLOSE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Close remaining unfulfilled PO quantity with explicit reason.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Issued,
        to: PurchaseOrderLifecycleStatus.ShortClosed,
        actionKind: 'cancel',
        requiredEvidence: ['short_close_reason', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CLOSE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Short-close issued PO with zero further deliveries expected.',
      },
      {
        from: PurchaseOrderLifecycleStatus.FullyReceived,
        to: PurchaseOrderLifecycleStatus.Closed,
        actionKind: 'forward',
        requiredEvidence: ['full_quantity_reconciliation'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CLOSE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Close fully received PO.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Draft,
        to: PurchaseOrderLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CANCEL,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel draft PO.',
      },
      {
        from: PurchaseOrderLifecycleStatus.PendingApproval,
        to: PurchaseOrderLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CANCEL,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel pending PO.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Approved,
        to: PurchaseOrderLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason', 'zero_accepted_grn_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CANCEL,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel approved PO prior to receipt.',
      },
      {
        from: PurchaseOrderLifecycleStatus.Issued,
        to: PurchaseOrderLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason', 'zero_accepted_grn_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_CANCEL,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel issued PO only when zero accepted GRN quantities exist.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 3. Approval Lifecycle
// ---------------------------------------------------------------------------

export const APPROVAL_LIFECYCLE: LifecycleMachineDefinition<ApprovalLifecycleStatus> =
  Object.freeze({
    domain: 'approval',
    allStates: Object.freeze(Object.values(ApprovalLifecycleStatus)),
    terminalStates: Object.freeze([
      ApprovalLifecycleStatus.Approved,
      ApprovalLifecycleStatus.Rejected,
      ApprovalLifecycleStatus.Withdrawn,
      ApprovalLifecycleStatus.Expired,
      ApprovalLifecycleStatus.Superseded,
    ]),
    transitions: freezeTransitions([
      {
        from: ApprovalLifecycleStatus.Pending,
        to: ApprovalLifecycleStatus.Approved,
        actionKind: 'forward',
        requiredEvidence: ['payload_hash', 'decision_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Record affirmative human approval with SoD.',
      },
      {
        from: ApprovalLifecycleStatus.Pending,
        to: ApprovalLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['decision_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Record explicit approval rejection.',
      },
      {
        from: ApprovalLifecycleStatus.Pending,
        to: ApprovalLifecycleStatus.Withdrawn,
        actionKind: 'cancel',
        requiredEvidence: ['withdrawal_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Requester withdraws pending approval request.',
      },
      {
        from: ApprovalLifecycleStatus.Pending,
        to: ApprovalLifecycleStatus.Expired,
        actionKind: 'cancel',
        requiredEvidence: ['expiry_timestamp'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_APPROVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Expire unactioned approval past validity window.',
      },
      {
        from: ApprovalLifecycleStatus.Pending,
        to: ApprovalLifecycleStatus.Superseded,
        actionKind: 'cancel',
        requiredEvidence: ['new_revision_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.PO_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Supersede pending approval when subject revision changes.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 4. ASN Lifecycle
// ---------------------------------------------------------------------------

export const ASN_LIFECYCLE: LifecycleMachineDefinition<AsnLifecycleStatus> = Object.freeze({
  domain: 'asn',
  allStates: Object.freeze(Object.values(AsnLifecycleStatus)),
  terminalStates: Object.freeze([AsnLifecycleStatus.Received, AsnLifecycleStatus.Cancelled]),
  transitions: freezeTransitions([
    {
      from: AsnLifecycleStatus.Draft,
      to: AsnLifecycleStatus.Submitted,
      actionKind: 'forward',
      requiredEvidence: ['po_revision_ref', 'asn_lines'],
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: true,
      description: 'Submit supplier dispatch notice.',
    },
    {
      from: AsnLifecycleStatus.Submitted,
      to: AsnLifecycleStatus.InTransit,
      actionKind: 'forward',
      requiredEvidence: ['dispatch_challan_ref'],
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: false,
      description: 'Mark shipment in transit.',
    },
    {
      from: AsnLifecycleStatus.InTransit,
      to: AsnLifecycleStatus.Arrived,
      actionKind: 'forward',
      requiredEvidence: ['gate_arrival_timestamp'],
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: false,
      description: 'Confirm shipment arrived at destination warehouse dock.',
    },
    {
      from: AsnLifecycleStatus.Arrived,
      to: AsnLifecycleStatus.Received,
      actionKind: 'forward',
      requiredEvidence: ['goods_receipt_ref'],
      requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: false,
      description: 'Link arrived ASN to Goods Receipt Note.',
    },
    {
      from: AsnLifecycleStatus.Draft,
      to: AsnLifecycleStatus.Cancelled,
      actionKind: 'cancel',
      requiredEvidence: ['cancellation_reason'],
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: false,
      description: 'Cancel draft ASN.',
    },
    {
      from: AsnLifecycleStatus.Submitted,
      to: AsnLifecycleStatus.Cancelled,
      actionKind: 'cancel',
      requiredEvidence: ['cancellation_reason'],
      requiredPermission: PROCUREMENT_PERMISSIONS.ASN_WRITE,
      requiresSegregationOfDuties: false,
      requiresWarehouseScope: true,
      reversible: false,
      description: 'Cancel submitted ASN prior to arrival.',
    },
  ]),
});

// ---------------------------------------------------------------------------
// 5. Goods Receipt (GRN) Lifecycle
// ---------------------------------------------------------------------------

export const GOODS_RECEIPT_LIFECYCLE: LifecycleMachineDefinition<GoodsReceiptLifecycleStatus> =
  Object.freeze({
    domain: 'goods_receipt',
    allStates: Object.freeze(Object.values(GoodsReceiptLifecycleStatus)),
    terminalStates: Object.freeze([
      GoodsReceiptLifecycleStatus.Reversed,
      GoodsReceiptLifecycleStatus.Cancelled,
    ]),
    transitions: freezeTransitions([
      {
        from: GoodsReceiptLifecycleStatus.Draft,
        to: GoodsReceiptLifecycleStatus.Received,
        actionKind: 'forward',
        requiredEvidence: ['grn_lines', 'delivery_challan_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Record physical arrival at dock (NOT accepted or posted stock).',
      },
      {
        from: GoodsReceiptLifecycleStatus.Received,
        to: GoodsReceiptLifecycleStatus.Inspecting,
        actionKind: 'forward',
        requiredEvidence: ['inspection_started_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Begin quality and quantity inspection.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Inspecting,
        to: GoodsReceiptLifecycleStatus.Inspected,
        actionKind: 'forward',
        requiredEvidence: ['inspection_result', 'quantity_conservation_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Complete inspection and classify accepted/rejected/damaged.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Inspected,
        to: GoodsReceiptLifecycleStatus.Quarantined,
        actionKind: 'hold',
        requiredEvidence: ['inspection_result', 'quarantine_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Hold receipt in quarantine pending concession or disposition.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Quarantined,
        to: GoodsReceiptLifecycleStatus.ReadyToPost,
        actionKind: 'override',
        requiredEvidence: ['acceptance_decision', 'approval_evidence', 'batch_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Release quarantined receipt to ready-to-post with authorized concession.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Inspected,
        to: GoodsReceiptLifecycleStatus.ReadyToPost,
        actionKind: 'forward',
        requiredEvidence: ['acceptance_decision', 'quantity_conservation_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Accept inspected receipt quantities as ready for P3.3 ledger posting.',
      },
      {
        from: GoodsReceiptLifecycleStatus.ReadyToPost,
        to: GoodsReceiptLifecycleStatus.Posted,
        actionKind: 'forward',
        requiredEvidence: [
          'acceptance_decision',
          'p3_3_ledger_posting_ref',
          'warehouse_posting_enabled_proof',
        ],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_POST,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: true,
        description:
          'Contract-only transition representing future P3.3 StockLedgerService post (BLOCKED today).',
      },
      {
        from: GoodsReceiptLifecycleStatus.Posted,
        to: GoodsReceiptLifecycleStatus.Reversed,
        actionKind: 'reverse',
        requiredEvidence: ['p3_3_reversal_ref', 'reversal_reason', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_REVERSE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Reverse posted GRN via linked P3.3 full exact reversal reference.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Draft,
        to: GoodsReceiptLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_RECEIVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel draft GRN.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Received,
        to: GoodsReceiptLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel unposted received GRN.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Inspecting,
        to: GoodsReceiptLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel unposted GRN during inspection.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Inspected,
        to: GoodsReceiptLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel fully rejected or withdrawn GRN before posting.',
      },
      {
        from: GoodsReceiptLifecycleStatus.Quarantined,
        to: GoodsReceiptLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel quarantined GRN when goods are refused/returned at dock.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 6. Inspection Lifecycle
// ---------------------------------------------------------------------------

export const INSPECTION_LIFECYCLE: LifecycleMachineDefinition<InspectionLifecycleStatus> =
  Object.freeze({
    domain: 'inspection',
    allStates: Object.freeze(Object.values(InspectionLifecycleStatus)),
    terminalStates: Object.freeze([
      InspectionLifecycleStatus.Passed,
      InspectionLifecycleStatus.PassedWithConcession,
      InspectionLifecycleStatus.FailedRejected,
    ]),
    transitions: freezeTransitions([
      {
        from: InspectionLifecycleStatus.Pending,
        to: InspectionLifecycleStatus.InProgress,
        actionKind: 'forward',
        requiredEvidence: ['goods_receipt_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Start physical and batch/expiry inspection.',
      },
      {
        from: InspectionLifecycleStatus.InProgress,
        to: InspectionLifecycleStatus.Passed,
        actionKind: 'forward',
        requiredEvidence: ['inspection_line_results', 'quantity_conservation_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Complete inspection with full pass disposition.',
      },
      {
        from: InspectionLifecycleStatus.InProgress,
        to: InspectionLifecycleStatus.HoldQuarantine,
        actionKind: 'hold',
        requiredEvidence: ['inspection_line_results', 'discrepancy_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Place batch or receipt on quality quarantine hold.',
      },
      {
        from: InspectionLifecycleStatus.InProgress,
        to: InspectionLifecycleStatus.FailedRejected,
        actionKind: 'reject',
        requiredEvidence: ['inspection_line_results', 'discrepancy_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Reject shipment on failed inspection.',
      },
      {
        from: InspectionLifecycleStatus.HoldQuarantine,
        to: InspectionLifecycleStatus.PassedWithConcession,
        actionKind: 'override',
        requiredEvidence: ['approval_evidence', 'concession_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_OVERRIDE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Release quarantine hold with authorized concession.',
      },
      {
        from: InspectionLifecycleStatus.HoldQuarantine,
        to: InspectionLifecycleStatus.FailedRejected,
        actionKind: 'reject',
        requiredEvidence: ['rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_INSPECT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Reject quarantined shipment after review.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 7. Receipt Acceptance Lifecycle
// ---------------------------------------------------------------------------

export const RECEIPT_ACCEPTANCE_LIFECYCLE: LifecycleMachineDefinition<ReceiptAcceptanceLifecycleStatus> =
  Object.freeze({
    domain: 'receipt_acceptance',
    allStates: Object.freeze(Object.values(ReceiptAcceptanceLifecycleStatus)),
    terminalStates: Object.freeze([
      ReceiptAcceptanceLifecycleStatus.Accepted,
      ReceiptAcceptanceLifecycleStatus.PartiallyAccepted,
      ReceiptAcceptanceLifecycleStatus.Rejected,
      ReceiptAcceptanceLifecycleStatus.RevokedBeforePost,
    ]),
    transitions: freezeTransitions([
      {
        from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
        to: ReceiptAcceptanceLifecycleStatus.Accepted,
        actionKind: 'forward',
        requiredEvidence: ['inspection_result', 'quantity_conservation_proof'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Accept all eligible inspected quantities (zero rejected/damaged).',
      },
      {
        from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
        to: ReceiptAcceptanceLifecycleStatus.PartiallyAccepted,
        actionKind: 'forward',
        requiredEvidence: ['inspection_result', 'quantity_conservation_proof', 'discrepancy_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Accept eligible subset while explicitly separating rejected/damaged.',
      },
      {
        from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
        to: ReceiptAcceptanceLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['inspection_result', 'rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Reject receipt in full.',
      },
      {
        from: ReceiptAcceptanceLifecycleStatus.PendingDecision,
        to: ReceiptAcceptanceLifecycleStatus.RevokedBeforePost,
        actionKind: 'cancel',
        requiredEvidence: ['revocation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.GRN_ACCEPT,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Revoke pending acceptance decision before any stock posting.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 8. Supplier Invoice / Three-Way Match Lifecycle
// ---------------------------------------------------------------------------

export const SUPPLIER_INVOICE_MATCH_LIFECYCLE: LifecycleMachineDefinition<SupplierInvoiceMatchLifecycleStatus> =
  Object.freeze({
    domain: 'supplier_invoice_match',
    allStates: Object.freeze(Object.values(SupplierInvoiceMatchLifecycleStatus)),
    terminalStates: Object.freeze([
      SupplierInvoiceMatchLifecycleStatus.Matched,
      SupplierInvoiceMatchLifecycleStatus.MatchedWithinTolerance,
      SupplierInvoiceMatchLifecycleStatus.ManuallyApprovedException,
      SupplierInvoiceMatchLifecycleStatus.Rejected,
    ]),
    transitions: freezeTransitions([
      {
        from: SupplierInvoiceMatchLifecycleStatus.Received,
        to: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        actionKind: 'forward',
        requiredEvidence: ['invoice_lines', 'duplicate_check_result'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Begin deterministic 3-way match evaluation.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.Received,
        to: SupplierInvoiceMatchLifecycleStatus.HoldDuplicate,
        actionKind: 'hold',
        requiredEvidence: ['duplicate_invoice_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: true,
        description: 'Hold invoice detected as duplicate or formatting collision.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        to: SupplierInvoiceMatchLifecycleStatus.Matched,
        actionKind: 'forward',
        requiredEvidence: ['three_way_match_result', 'accepted_grn_refs'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Exact 3-way match across PO, accepted GRN, and invoice.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        to: SupplierInvoiceMatchLifecycleStatus.MatchedWithinTolerance,
        actionKind: 'forward',
        requiredEvidence: ['three_way_match_result', 'caller_tolerance_policy'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Match within explicit caller-supplied tolerance policy.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        to: SupplierInvoiceMatchLifecycleStatus.HoldQtyVariance,
        actionKind: 'hold',
        requiredEvidence: ['three_way_match_result'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: true,
        description: 'Hold invoice due to quantity variance outside tolerance.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        to: SupplierInvoiceMatchLifecycleStatus.HoldPriceVariance,
        actionKind: 'hold',
        requiredEvidence: ['three_way_match_result'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_MATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: true,
        description: 'Hold invoice due to price variance outside tolerance.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldQtyVariance,
        to: SupplierInvoiceMatchLifecycleStatus.ManuallyApprovedException,
        actionKind: 'override',
        requiredEvidence: ['approval_evidence', 'resolution_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Approve quantity-variance exception with SoD and reason.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldPriceVariance,
        to: SupplierInvoiceMatchLifecycleStatus.ManuallyApprovedException,
        actionKind: 'override',
        requiredEvidence: ['approval_evidence', 'resolution_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Approve price-variance exception with SoD and reason.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldQtyVariance,
        to: SupplierInvoiceMatchLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Reject invoice on unresolved quantity variance.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldPriceVariance,
        to: SupplierInvoiceMatchLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Reject invoice on unresolved price variance.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldDuplicate,
        to: SupplierInvoiceMatchLifecycleStatus.Rejected,
        actionKind: 'reject',
        requiredEvidence: ['duplicate_invoice_evidence', 'rejection_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Reject confirmed duplicate invoice.',
      },
      {
        from: SupplierInvoiceMatchLifecycleStatus.HoldDuplicate,
        to: SupplierInvoiceMatchLifecycleStatus.MatchingInProgress,
        actionKind: 'override',
        requiredEvidence: ['false_positive_clearance', 'approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.INVOICE_RESOLVE_HOLD,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: false,
        reversible: false,
        description: 'Release false-positive duplicate hold to matching.',
      },
    ]),
  });

// ---------------------------------------------------------------------------
// 9. Return-to-Supplier (RTS) Lifecycle
// ---------------------------------------------------------------------------

export const RETURN_TO_SUPPLIER_LIFECYCLE: LifecycleMachineDefinition<ReturnToSupplierLifecycleStatus> =
  Object.freeze({
    domain: 'return_to_supplier',
    allStates: Object.freeze(Object.values(ReturnToSupplierLifecycleStatus)),
    terminalStates: Object.freeze([
      ReturnToSupplierLifecycleStatus.Settled,
      ReturnToSupplierLifecycleStatus.Cancelled,
    ]),
    transitions: freezeTransitions([
      {
        from: ReturnToSupplierLifecycleStatus.Draft,
        to: ReturnToSupplierLifecycleStatus.PendingApproval,
        actionKind: 'forward',
        requiredEvidence: ['return_lines', 'goods_receipt_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: true,
        description: 'Submit Return-to-Supplier request for approval.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.PendingApproval,
        to: ReturnToSupplierLifecycleStatus.Approved,
        actionKind: 'forward',
        requiredEvidence: ['approval_evidence'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_APPROVE,
        requiresSegregationOfDuties: true,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Approve return to supplier with SoD.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.Approved,
        to: ReturnToSupplierLifecycleStatus.Dispatched,
        actionKind: 'forward',
        requiredEvidence: ['p3_3_return_issue_ref', 'dispatch_challan_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_DISPATCH,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Dispatch physical return after linked P3.3 stock movement reference.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.Dispatched,
        to: ReturnToSupplierLifecycleStatus.Acknowledged,
        actionKind: 'forward',
        requiredEvidence: ['supplier_acknowledgement_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Record supplier receipt acknowledgement.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.Acknowledged,
        to: ReturnToSupplierLifecycleStatus.Settled,
        actionKind: 'forward',
        requiredEvidence: ['credit_note_ref', 'od_07_policy_ref'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_APPROVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Settle return against credit note or replacement reference.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.Draft,
        to: ReturnToSupplierLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_WRITE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel draft supplier return.',
      },
      {
        from: ReturnToSupplierLifecycleStatus.PendingApproval,
        to: ReturnToSupplierLifecycleStatus.Cancelled,
        actionKind: 'cancel',
        requiredEvidence: ['cancellation_reason'],
        requiredPermission: PROCUREMENT_PERMISSIONS.RETURN_APPROVE,
        requiresSegregationOfDuties: false,
        requiresWarehouseScope: true,
        reversible: false,
        description: 'Cancel pending supplier return.',
      },
    ]),
  });

// Fix exact actionKind on PO PartiallyReceived -> ShortClosed? Note: let's keep strict types clean.
export const ALL_PROCUREMENT_LIFECYCLES = Object.freeze({
  requisition: REQUISITION_LIFECYCLE,
  purchase_order: PURCHASE_ORDER_LIFECYCLE,
  approval: APPROVAL_LIFECYCLE,
  asn: ASN_LIFECYCLE,
  goods_receipt: GOODS_RECEIPT_LIFECYCLE,
  inspection: INSPECTION_LIFECYCLE,
  receipt_acceptance: RECEIPT_ACCEPTANCE_LIFECYCLE,
  supplier_invoice_match: SUPPLIER_INVOICE_MATCH_LIFECYCLE,
  return_to_supplier: RETURN_TO_SUPPLIER_LIFECYCLE,
});

// ---------------------------------------------------------------------------
// Pure Deterministic Lifecycle Transition Evaluator
// ---------------------------------------------------------------------------

export interface LifecycleTransitionRequest<TState extends string = string> {
  readonly from: TState;
  readonly to: TState;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly targetWarehouseId: WarehouseId | null;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly creatorActorId?: string | null;
}

export interface EvaluatedTransitionResult<TState extends string = string> {
  readonly from: TState;
  readonly to: TState;
  readonly rule: LifecycleTransitionRule<TState>;
  readonly domain: ProcurementLifecycleDomain;
  readonly rolePermissionMatrixVerified: false;
}

function makeFinding(
  code: ProcurementErrorCode,
  field: string,
  message: string,
  severity: ProcurementFindingSeverity = ProcurementFindingSeverity.Error,
): ProcurementFinding {
  return Object.freeze({ code, severity, field, message });
}

function failResult<TValue>(
  findings: readonly ProcurementFinding[],
): ProcurementValidationResult<TValue> {
  return Object.freeze({
    valid: false,
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: PROCUREMENT_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_NON_CLAIMS,
  });
}

export function evaluateLifecycleTransition<TState extends string>(
  machine: LifecycleMachineDefinition<TState>,
  request: LifecycleTransitionRequest<TState>,
): ProcurementValidationResult<EvaluatedTransitionResult<TState>> {
  const findings: ProcurementFinding[] = [];

  if (!machine.allStates.includes(request.from)) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.InvalidLifecycleState,
        'from',
        `Unknown ${machine.domain} source state "${String(request.from)}".`,
      ),
    );
  }
  if (!machine.allStates.includes(request.to)) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.InvalidLifecycleState,
        'to',
        `Unknown ${machine.domain} target state "${String(request.to)}".`,
      ),
    );
  }
  if (findings.length > 0) {
    return failResult(findings);
  }

  if (request.from === request.to) {
    return failResult([
      makeFinding(
        ProcurementErrorCode.SelfTransitionRejected,
        'to',
        `Repeated/self transition "${request.from}" -> "${request.to}" is prohibited in ${machine.domain}.`,
      ),
    ]);
  }

  if (machine.terminalStates.includes(request.from)) {
    return failResult([
      makeFinding(
        ProcurementErrorCode.TerminalStateLocked,
        'from',
        `Terminal state "${request.from}" in ${machine.domain} cannot transition to "${request.to}".`,
      ),
    ]);
  }

  const rule = machine.transitions.find((t) => t.from === request.from && t.to === request.to);
  if (!rule) {
    return failResult([
      makeFinding(
        ProcurementErrorCode.IllegalTransition,
        'transition',
        `Illegal or skipped transition "${request.from}" -> "${request.to}" in ${machine.domain}.`,
      ),
    ]);
  }

  // Tenant context verification (fail closed on unverified header or missing context).
  if (!request.tenantContext) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.TenantContextUnverified,
        'tenantContext',
        'Verified tenantContext is required for lifecycle transitions.',
      ),
    );
  } else if (request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        ProcurementErrorCode.TenantContextUnverified,
        'tenantContext.source',
        'Unverified header tenant context cannot authorize state transitions.',
      ),
    );
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.TenantMismatch,
        'targetTenantId',
        `Tenant context "${request.tenantContext.tenantId}" does not match target "${request.targetTenantId}".`,
      ),
    );
  }

  // Canonical governance guard — NEVER trusts role labels or allows AI mutation.
  if (!request.principal) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.PermissionDenied,
        'principal',
        'Authenticated principal is required (role labels are never sufficient).',
      ),
    );
  } else {
    if (request.principal.actorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.AiMutationForbidden,
          'principal.actorKind',
          'AI actors operate under AdvisoryOnly authority and cannot execute procurement transitions.',
        ),
      );
    }

    const guard = evaluateGovernanceGuard({
      principal: request.principal,
      targetTenantId: request.targetTenantId,
      requiredPermission: rule.requiredPermission,
      isStateMutating: true,
    });
    if (!guard.allowed && request.principal.actorKind !== ActorKind.AiAgent) {
      const code =
        request.principal.tenantId !== request.targetTenantId
          ? ProcurementErrorCode.TenantMismatch
          : ProcurementErrorCode.PermissionDenied;
      findings.push(makeFinding(code, 'principal', guard.reason));
    }
  }

  // Segregation of Duties check (cannot approve own creation).
  if (rule.requiresSegregationOfDuties) {
    if (!request.creatorActorId || request.creatorActorId.trim().length === 0) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.SegregationOfDutiesViolation,
          'creatorActorId',
          'creatorActorId is required to verify Segregation of Duties.',
        ),
      );
    } else if (request.principal && request.principal.actorId === request.creatorActorId) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.SegregationOfDutiesViolation,
          'principal.actorId',
          `Actor "${request.principal.actorId}" cannot self-approve/override in ${machine.domain} (${request.from} -> ${request.to}).`,
        ),
      );
    }
  }

  // Fail-closed WarehouseAccessGrant scope check (`MW-GAP-10`).
  if (rule.requiresWarehouseScope) {
    if (!request.targetWarehouseId) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.WarehouseMismatch,
          'targetWarehouseId',
          'targetWarehouseId is required for warehouse-scoped procurement transitions.',
        ),
      );
    } else if (
      !request.warehouseAccessGrant ||
      request.warehouseAccessGrant.status === 'unavailable'
    ) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.WarehouseAccessUnavailable,
          'warehouseAccessGrant',
          'Warehouse access grant is missing or unavailable (fail-closed per MW-GAP-10).',
        ),
      );
    } else if (request.warehouseAccessGrant.tenantId !== request.targetTenantId) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.TenantMismatch,
          'warehouseAccessGrant.tenantId',
          'WarehouseAccessGrant tenant does not match target tenant.',
        ),
      );
    } else if (
      !request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)
    ) {
      findings.push(
        makeFinding(
          ProcurementErrorCode.WarehouseAccessDenied,
          'warehouseAccessGrant.allowedWarehouseIds',
          `Principal lacks access grant for warehouse "${request.targetWarehouseId}".`,
        ),
      );
    }
  }

  // Required evidence completeness check (deterministic sorted reporting).
  const providedSet = new Set(request.providedEvidence);
  const missingEvidence = [...rule.requiredEvidence]
    .filter((item) => !providedSet.has(item))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const evidenceName of missingEvidence) {
    findings.push(
      makeFinding(
        ProcurementErrorCode.MissingRequiredEvidence,
        `evidence.${evidenceName}`,
        `Required evidence "${evidenceName}" is missing for ${machine.domain} transition "${request.from}" -> "${request.to}".`,
      ),
    );
  }

  if (findings.length > 0) {
    return failResult(findings);
  }

  return Object.freeze({
    valid: true,
    value: Object.freeze({
      from: request.from,
      to: request.to,
      rule,
      domain: machine.domain,
      rolePermissionMatrixVerified: false,
    }),
    findings: Object.freeze([]),
    contractVersion: PROCUREMENT_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_NON_CLAIMS,
  });
}
