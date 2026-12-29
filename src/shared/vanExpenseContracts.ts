/**
 * P9.14 — Van Operational Expenses & Evidence Integration Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts capturing, classifying,
 * validating, and reconciling van-sales operational expense declarations and
 * supporting evidence references while preserving P6 financial authority and
 * existing approval / segregation-of-duties boundaries.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - Money & Currency: `PaisaAmount` (`./money.ts`), `SUPPORTED_COST_CURRENCY` (`'PKR'`),
 *   `SupportedCostCurrency`, `MAX_COST_PAISA` (`./costEvidenceContracts.ts`),
 *   `MONEY_DECIMALS`, `PAISA_PER_UNIT`, `AiAuthorityLevel`, `DomainId` (`./constants.ts`)
 * - P3 Catalogue / Supplier Ref: `SupplierId` (`./catalogue.ts`)
 * - P3.7 Fleet Ref: `VehicleRefId` (`./custodyContracts.ts`)
 * - P5 Identity: `PartyId` (`./partyIdentityContracts.ts`) — NO invented `EmployeeId`!
 * - P6 Approval Ref: `SalesApprovalRefId` (`./salesOrderContracts.ts`)
 *   (NOTE: No authoritative expense policy/ledger/approval-limit service exists
 *   in `server/sales/`; P9.14 invents zero missing upstream interfaces.)
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery / Route / Trip Refs: `DELIVERY_LOCK_SUB_TIER` (`'5.75'`),
 *   `DeliveryRouteId`, `DeliveryTripId`, `DeliveryOfflineOpId` (`./deliveryContracts.ts`)
 * - P9.02: `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`), `AdapterAvailabilityState`,
 *   `VanCrewAssignmentId`, `VanExpenseId`, `ExpenseEvidenceId`, `VanTripId`
 *
 * SIX STRICTLY SEPARATED LAYERS (NEVER COLLAPSED):
 * 1. Expense declaration (`ExpenseDeclarationLayer`)
 * 2. Supporting evidence (`ExpenseSupportingEvidenceRef`)
 * 3. Policy eligibility non-claim (`ExpensePolicyEligibilityNonClaim`)
 * 4. Approval decision non-claim (`ExpenseApprovalDecisionNonClaim`)
 * 5. Authoritative financial posting non-claim (`ExpenseFinancialPostingNonClaim`)
 * 6. Actual payment settlement non-claim (`ExpensePaymentSettlementNonClaim`)
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Readiness statuses (`READY_FOR_POLICY_REVALIDATION`,
 *   `READY_FOR_APPROVAL_REVALIDATION`, `READY_FOR_P6_FINANCIAL_REVALIDATION`)
 *   NEVER imply approval, payment, or financial posting.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { SupplierId } from './catalogue.ts';
import {
  AiAuthorityLevel,
  DomainId,
  MONEY_DECIMALS,
  PAISA_PER_UNIT,
} from './constants.ts';
import {
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import type { VehicleRefId } from './custodyContracts.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryOfflineOpId,
  type DeliveryRouteId,
  type DeliveryTripId,
} from './deliveryContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { PartyId } from './partyIdentityContracts.ts';
import type { SalesApprovalRefId } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type ExpenseEvidenceId,
  type VanCrewAssignmentId,
  type VanExpenseId,
  type VanTripId,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Limits, Currency & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_EXPENSE_CONTRACT_VERSION = 'p9.14.v1' as const;
export const VAN_EXPENSE_CURRENCY: SupportedCostCurrency = SUPPORTED_COST_CURRENCY;
export const VAN_EXPENSE_MONEY_DECIMALS = MONEY_DECIMALS;
export const VAN_EXPENSE_PAISA_PER_UNIT = PAISA_PER_UNIT;
export const VAN_EXPENSE_PRESERVED_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_EXPENSE_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

/** Explicit integer paisa overflow ceiling aligned with `MAX_COST_PAISA`. */
export const MAX_SAFE_EXPENSE_PAISA = MAX_COST_PAISA;
export const MAX_EXPENSE_ALLOCATIONS = 50 as const;
export const MAX_EXPENSE_EVIDENCE_REFS = 20 as const;
export const MAX_EXPENSE_SUMMARY_ITEMS = 1_000 as const;
export const MAX_EXPENSE_TEXT_LENGTH = 512 as const;
export const MAX_EXPENSE_EVIDENCE_AGE_MINUTES_CAP = 43_200 as const; // 30 days

export const VAN_EXPENSE_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  supportedCurrency: SUPPORTED_COST_CURRENCY,
  moneyDecimals: MONEY_DECIMALS,
  paisaPerUnit: PAISA_PER_UNIT,
  createsFinancialLedgerEntries: false as const,
  postsIntoKhata: false as const,
  executesPayments: false as const,
  authorizesRefunds: false as const,
  approvesExpenses: false as const,
  treatsEvidenceAsProofOfPayment: false as const,
  treatsDriverDeclarationAsApproved: false as const,
  modifiesSupplierBalances: false as const,
  overridesExpensePolicies: false as const,
  inventsEmployeeIdentity: false as const,
  inventsApprovalLimits: false as const,
  enablesWarehousePosting: false as const,
  isLiveExpenseExecution: false as const,
  isBinaryStorageVerified: false as const,
  isCryptographicallyVerifiedLive: false as const,
  isDurableRetentionVerified: false as const,
  hasDurableOfflineStorage: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const VAN_EXPENSE_PERMISSIONS = Object.freeze({
  EXPENSE_READ: `${DomainId.CoreDistribution}:van:expense:read` as PermissionCode,
  EXPENSE_DECLARE: `${DomainId.CoreDistribution}:van:expense:declare` as PermissionCode,
  EXPENSE_SUBMIT_REVALIDATION:
    `${DomainId.CoreDistribution}:van:expense:submit_revalidation` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.14-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const vanExpenseDeclarationIdBrand: unique symbol;
declare const vanExpenseAllocationIdBrand: unique symbol;
declare const vanExpenseEvidenceRefIdBrand: unique symbol;
declare const vanExpenseOpIdBrand: unique symbol;
declare const vanExpenseSummaryIdBrand: unique symbol;

export type VanExpenseDeclarationId = string & { readonly [vanExpenseDeclarationIdBrand]: true };
export type VanExpenseAllocationId = string & { readonly [vanExpenseAllocationIdBrand]: true };
export type VanExpenseEvidenceRefId = string & { readonly [vanExpenseEvidenceRefIdBrand]: true };
export type VanExpenseOpId = string & { readonly [vanExpenseOpIdBrand]: true };
export type VanExpenseSummaryId = string & { readonly [vanExpenseSummaryIdBrand]: true };

export const asVanExpenseDeclarationId = (v: string): VanExpenseDeclarationId =>
  v as VanExpenseDeclarationId;
export const asVanExpenseAllocationId = (v: string): VanExpenseAllocationId =>
  v as VanExpenseAllocationId;
export const asVanExpenseEvidenceRefId = (v: string): VanExpenseEvidenceRefId =>
  v as VanExpenseEvidenceRefId;
export const asVanExpenseOpId = (v: string): VanExpenseOpId => v as VanExpenseOpId;
export const asVanExpenseSummaryId = (v: string): VanExpenseSummaryId => v as VanExpenseSummaryId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanExpenseErrorCode {
  MalformedInput = 'VEX_MALFORMED_INPUT',
  HostileInput = 'VEX_HOSTILE_INPUT',
  PayloadOversized = 'VEX_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VEX_INVALID_IDENTIFIER',
  CrossTenantReference = 'VEX_CROSS_TENANT_REFERENCE',
  ReferenceMismatch = 'VEX_REFERENCE_MISMATCH',
  InvalidCurrency = 'VEX_INVALID_CURRENCY',
  InvalidAmount = 'VEX_INVALID_AMOUNT',
  NegativeAmountForbidden = 'VEX_NEGATIVE_AMOUNT_FORBIDDEN',
  FloatingPointForbidden = 'VEX_FLOATING_POINT_FORBIDDEN',
  AmountOverflow = 'VEX_AMOUNT_OVERFLOW',
  InvalidCategory = 'VEX_INVALID_CATEGORY',
  MissingBusinessPurpose = 'VEX_MISSING_BUSINESS_PURPOSE',
  MissingPolicyRef = 'VEX_MISSING_POLICY_REF',
  UnverifiedIdentityClaim = 'VEX_UNVERIFIED_IDENTITY_CLAIM',
  AllocationMismatch = 'VEX_ALLOCATION_MISMATCH',
  DuplicateAllocation = 'VEX_DUPLICATE_ALLOCATION',
  MissingMandatoryEvidence = 'VEX_MISSING_MANDATORY_EVIDENCE',
  DuplicateEvidenceRef = 'VEX_DUPLICATE_EVIDENCE_REF',
  EvidenceAltered = 'VEX_EVIDENCE_ALTERED',
  EvidenceExpired = 'VEX_EVIDENCE_EXPIRED',
  EvidenceStale = 'VEX_EVIDENCE_STALE',
  EvidenceSuperseded = 'VEX_EVIDENCE_SUPERSEDED',
  EvidenceInvalid = 'VEX_EVIDENCE_INVALID',
  DuplicateExpense = 'VEX_DUPLICATE_EXPENSE',
  ConflictingSubmission = 'VEX_CONFLICTING_SUBMISSION',
  SupersededExpense = 'VEX_SUPERSEDED_EXPENSE',
  OfflineReplayMutation = 'VEX_OFFLINE_REPLAY_MUTATION',
  DuplicateOperationId = 'VEX_DUPLICATE_OPERATION_ID',
  SegregationOfDutiesViolation = 'VEX_SOD_VIOLATION',
  UnsupportedApprovalClaim = 'VEX_UNSUPPORTED_APPROVAL_CLAIM',
  LayerConfusion = 'VEX_LAYER_CONFUSION',
  FinancialAuthorityForbidden = 'VEX_FINANCIAL_AUTHORITY_FORBIDDEN',
  PaymentAuthorityForbidden = 'VEX_PAYMENT_AUTHORITY_FORBIDDEN',
  SupplierBalanceForbidden = 'VEX_SUPPLIER_BALANCE_FORBIDDEN',
  PolicyOverrideForbidden = 'VEX_POLICY_OVERRIDE_FORBIDDEN',
  InvalidTimestamp = 'VEX_INVALID_TIMESTAMP',
  InvalidChronology = 'VEX_INVALID_CHRONOLOGY',
  InvalidStatus = 'VEX_INVALID_STATUS',
  InvalidTransition = 'VEX_INVALID_TRANSITION',
  TerminalStateLocked = 'VEX_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'VEX_INVALID_VERSION',
  AuthorityUnavailable = 'VEX_AUTHORITY_UNAVAILABLE',
  ClientAuthClaimForbidden = 'VEX_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VEX_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VEX_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VanOperationalExpenseCategory =
  | 'fuel'
  | 'vehicle_maintenance'
  | 'loading_unloading'
  | 'parking_and_tolls'
  | 'route_transportation'
  | 'driver_allowance'
  | 'operational_supplies'
  | 'other_policy_approved';

export type VanExpenseReadinessStatus =
  | 'READY_FOR_POLICY_REVALIDATION'
  | 'READY_FOR_APPROVAL_REVALIDATION'
  | 'READY_FOR_P6_FINANCIAL_REVALIDATION';

export type VanExpenseDeclarationStatus =
  | 'DRAFT'
  | 'DECLARED'
  | 'DISPUTED'
  | 'REJECTED_DECLARED'
  | 'INCOMPLETE'
  | 'BLOCKED'
  | VanExpenseReadinessStatus
  | 'SUPERSEDED'
  | 'CANCELLED';

export const EXPENSE_TERMINAL_STATUSES: ReadonlySet<VanExpenseDeclarationStatus> = new Set([
  'REJECTED_DECLARED',
  'SUPERSEDED',
  'CANCELLED',
]);

export type VanExpenseEvidenceKind =
  | 'fuel_receipt'
  | 'maintenance_invoice'
  | 'loading_slip'
  | 'toll_or_parking_ticket'
  | 'transport_voucher'
  | 'allowance_sheet'
  | 'supply_receipt'
  | 'policy_reference_doc'
  | 'dispute_note';

export type VanExpenseActorRole = 'driver' | 'salesman' | 'supervisor' | 'dispatcher' | 'accountant';

export type IdentityVerificationState = 'verified_authority_ref' | 'unverified' | 'unavailable';

export type VanExpenseOfflineSyncState =
  | 'online_declaration'
  | 'offline_queued_local_unverified'
  | 'offline_replay_pending';

export type VanExpenseReconciliationStatus =
  | 'DECLARED_BALANCED'
  | 'DISCREPANCY_OR_DISPUTED_OPEN'
  | 'INCOMPLETE'
  | 'BLOCKED';

export interface ExpenseTransitionRule {
  readonly fromStatus: VanExpenseDeclarationStatus;
  readonly toStatus: VanExpenseDeclarationStatus;
  readonly authorizedRoles: readonly VanExpenseActorRole[];
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const EXPENSE_TRANSITION_RULES: readonly ExpenseTransitionRule[] = Object.freeze([
  {
    fromStatus: 'DRAFT',
    toStatus: 'DECLARED',
    authorizedRoles: ['driver', 'salesman'],
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DRAFT',
    toStatus: 'CANCELLED',
    authorizedRoles: ['driver', 'salesman', 'supervisor'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'DISPUTED',
    authorizedRoles: ['supervisor', 'dispatcher', 'accountant'],
    requiresReason: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'REJECTED_DECLARED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'INCOMPLETE',
    authorizedRoles: ['supervisor', 'dispatcher', 'accountant'],
    requiresReason: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'READY_FOR_POLICY_REVALIDATION',
    authorizedRoles: ['supervisor', 'dispatcher', 'accountant'],
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'READY_FOR_APPROVAL_REVALIDATION',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'READY_FOR_P6_FINANCIAL_REVALIDATION',
    authorizedRoles: ['accountant'],
    requiresReason: false,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DECLARED',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'DISPUTED',
    toStatus: 'REJECTED_DECLARED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'DISPUTED',
    toStatus: 'READY_FOR_POLICY_REVALIDATION',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'DISPUTED',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'INCOMPLETE',
    toStatus: 'DECLARED',
    authorizedRoles: ['driver', 'salesman', 'supervisor'],
    requiresReason: true,
    isTerminalTarget: false,
  },
  {
    fromStatus: 'INCOMPLETE',
    toStatus: 'CANCELLED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'BLOCKED',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'READY_FOR_POLICY_REVALIDATION',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'READY_FOR_APPROVAL_REVALIDATION',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
  {
    fromStatus: 'READY_FOR_P6_FINANCIAL_REVALIDATION',
    toStatus: 'SUPERSEDED',
    authorizedRoles: ['supervisor', 'accountant'],
    requiresReason: true,
    isTerminalTarget: true,
  },
]);

// ---------------------------------------------------------------------------
// Six Strictly Separated Expense Layers
// ---------------------------------------------------------------------------

/** Layer 1: Expense declaration (uses ActorId/PartyId — NO invented EmployeeId). */
export interface ExpenseDeclarationLayer {
  readonly layer: 'expense_declaration';
  readonly declarerActorId: ActorId;
  readonly declarerActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly declarerPartyIdRef: PartyId | null;
  readonly declarerVerificationState: IdentityVerificationState;
  readonly declaredAtUtc: string;
  readonly businessPurpose: string;
  readonly isApprovedExpense: false;
  readonly isProofOfPayment: false;
  readonly isFinancialPosting: false;
}

/** Layer 2: Supporting evidence metadata (no binary storage or live crypto claims). */
export interface ExpenseSupportingEvidenceRef {
  readonly layer: 'supporting_evidence';
  readonly evidenceRefId: VanExpenseEvidenceRefId;
  readonly legacyExpenseEvidenceIdRef: ExpenseEvidenceId | null;
  readonly tenantId: TenantId;
  readonly expenseId: VanExpenseDeclarationId;
  readonly kind: VanExpenseEvidenceKind;
  readonly declaredPurpose: string;
  readonly ownerActorId: ActorId;
  readonly digestSha256: string;
  readonly provenanceSource: string;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly supersededByEvidenceRefId: VanExpenseEvidenceRefId | null;
  readonly isBinaryStorageVerified: false;
  readonly isCryptographicallyVerifiedLive: false;
  readonly isDurableRetentionVerified: false;
  readonly isProofOfPayment: false;
}

/** Layer 3: Policy eligibility non-claim (no invented limits or overrides). */
export interface ExpensePolicyEligibilityNonClaim {
  readonly layer: 'policy_eligibility_non_claim';
  readonly evaluationState: 'not_evaluated_in_p9';
  readonly policyRefId: string | null;
  readonly policyLimitInvented: false;
  readonly overridesPolicyLimit: false;
}

/** Layer 4: Approval decision non-claim (no self-approval or invented authority). */
export interface ExpenseApprovalDecisionNonClaim {
  readonly layer: 'approval_decision_non_claim';
  readonly decisionState: 'not_approved_in_p9';
  readonly approvalRefId: SalesApprovalRefId | null;
  readonly approverActorId: ActorId | null;
  readonly approvedAmountPaisa: null;
  readonly isAuthoritativeApproval: false;
}

/** Layer 5: Authoritative financial posting non-claim (P6 owns accounting/Khata). */
export interface ExpenseFinancialPostingNonClaim {
  readonly layer: 'financial_posting_non_claim';
  readonly postingState: 'not_posted_in_p9';
  readonly postedAmountPaisa: null;
  readonly createsLedgerEntry: false;
  readonly postsIntoKhata: false;
  readonly modifiesSupplierBalance: false;
}

/** Layer 6: Actual payment settlement non-claim (P9.14 never pays or refunds). */
export interface ExpensePaymentSettlementNonClaim {
  readonly layer: 'payment_settlement_non_claim';
  readonly settlementState: 'not_settled_in_p9';
  readonly settledAmountPaisa: null;
  readonly executesPayment: false;
  readonly authorizesRefund: false;
}

// ---------------------------------------------------------------------------
// Vendor Ref, Allocations, Offline Replay, Primary Record & Summary
// ---------------------------------------------------------------------------

export interface ExpenseVendorRef {
  readonly supplierIdRef: SupplierId | null;
  readonly partyIdRef: PartyId | null;
  readonly vendorDisplayName: string;
  readonly verificationState: IdentityVerificationState;
}

export interface ExpenseAllocationEntry {
  readonly allocationId: VanExpenseAllocationId;
  readonly tenantId: TenantId;
  readonly expenseId: VanExpenseDeclarationId;
  readonly vanTripId: VanTripId;
  readonly vehicleRefId: VehicleRefId;
  readonly costCenterRef: string | null;
  readonly currency: SupportedCostCurrency;
  readonly allocatedAmountPaisa: PaisaAmount;
}

export interface ExpenseOfflineReplayMeta {
  readonly offlineOpId: DeliveryOfflineOpId | null;
  readonly syncState: VanExpenseOfflineSyncState;
  readonly attemptNumber: number;
  readonly payloadDigestSha256: string;
  readonly recordedOfflineAtUtc: string | null;
  readonly replayedAtUtc: string | null;
  readonly isDurableQueueVerified: false;
}

export interface VanExpenseDeclarationRecord {
  readonly contractVersion: typeof VAN_EXPENSE_CONTRACT_VERSION;
  readonly expenseId: VanExpenseDeclarationId;
  readonly legacyVanExpenseIdRef: VanExpenseId | null;
  readonly operationId: VanExpenseOpId;
  readonly submissionDigestSha256: string;
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vanTripId: VanTripId;
  readonly vanCrewAssignmentIdRef: VanCrewAssignmentId | null;
  readonly deliveryRouteIdRef: DeliveryRouteId | null;
  readonly deliveryTripIdRef: DeliveryTripId | null;
  readonly category: VanOperationalExpenseCategory;
  readonly description: string;
  readonly expenseDateIso: string;
  readonly currency: SupportedCostCurrency;
  readonly declaredAmountPaisa: PaisaAmount;
  readonly allocatedAmountPaisa: PaisaAmount;
  readonly unallocatedAmountPaisa: PaisaAmount;
  readonly vendorRef: ExpenseVendorRef | null;
  readonly status: VanExpenseDeclarationStatus;
  readonly statusReason: string | null;
  readonly supersedesExpenseId: VanExpenseDeclarationId | null;
  readonly declaration: ExpenseDeclarationLayer;
  readonly evidenceRefs: readonly ExpenseSupportingEvidenceRef[];
  readonly policyNonClaim: ExpensePolicyEligibilityNonClaim;
  readonly approvalNonClaim: ExpenseApprovalDecisionNonClaim;
  readonly financialPostingNonClaim: ExpenseFinancialPostingNonClaim;
  readonly paymentSettlementNonClaim: ExpensePaymentSettlementNonClaim;
  readonly allocations: readonly ExpenseAllocationEntry[];
  readonly offlineReplay: ExpenseOfflineReplayMeta;
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly createsFinancialLedgerEntries: false;
  readonly postsIntoKhata: false;
  readonly executesPayments: false;
  readonly authorizesRefunds: false;
  readonly approvesExpenses: false;
  readonly modifiesSupplierBalances: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface VanExpenseReconciliationSummary {
  readonly contractVersion: typeof VAN_EXPENSE_CONTRACT_VERSION;
  readonly summaryId: VanExpenseSummaryId;
  readonly tenantId: TenantId;
  readonly businessDateIso: string;
  readonly currency: SupportedCostCurrency;
  readonly expenseIds: readonly VanExpenseDeclarationId[];
  readonly declaredTotalPaisa: PaisaAmount;
  readonly allocatedTotalPaisa: PaisaAmount;
  readonly unallocatedTotalPaisa: PaisaAmount;
  readonly disputedTotalPaisa: PaisaAmount;
  readonly rejectedTotalPaisa: PaisaAmount;
  readonly categoryTotalsPaisa: Readonly<Partial<Record<VanOperationalExpenseCategory, PaisaAmount>>>;
  readonly tripTotalsPaisa: Readonly<Record<string, PaisaAmount>>;
  readonly vehicleTotalsPaisa: Readonly<Record<string, PaisaAmount>>;
  readonly incompleteCount: number;
  readonly blockedCount: number;
  readonly duplicateCount: number;
  readonly reconciliationStatus: VanExpenseReconciliationStatus;
  readonly authoritativeApprovedTotalPaisa: null;
  readonly authoritativePostedTotalPaisa: null;
  readonly isAuthoritativeFinancialClose: false;
  readonly postsIntoKhata: false;
  readonly executesPayments: false;
}

export interface TransitionVanExpenseRequest {
  readonly contractVersion: typeof VAN_EXPENSE_CONTRACT_VERSION;
  readonly operationId: VanExpenseOpId;
  readonly tenantId: TenantId;
  readonly expenseId: VanExpenseDeclarationId;
  readonly expectedVersion: number;
  readonly targetStatus: VanExpenseDeclarationStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByRole: VanExpenseActorRole;
  readonly requestedAtUtc: string;
}

export interface VanExpenseAuthorityAvailability {
  readonly p6FinancialAuthority: AdapterAvailabilityState;
  readonly p5IdentityAuthority: AdapterAvailabilityState;
  readonly workforceIdentityAuthority: AdapterAvailabilityState;
  readonly approvalGovernanceAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}
