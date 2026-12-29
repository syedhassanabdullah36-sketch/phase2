/**
 * P9.11 — Delivery Confirmation & Discrepancy Management Contracts.
 *
 * Pure, DB-agnostic, isomorphic TypeScript contracts capturing and validating
 * delivery declarations, quantity reconciliation, discrepancies, customer
 * acknowledgements, and evidence references while P8 retains exclusive
 * authoritative delivery and reverse-logistics control.
 *
 * REUSED CANONICAL AUTHORITIES (ZERO DUPLICATION):
 * - Platform Security: `TenantId`, `ActorId`, `ActorKind`, `PermissionCode` (`./security.ts`)
 * - P3 Catalogue & Quantities: `ProductId` (`./catalogue.ts`), `UnitId`, `UnitDimension`
 *   (`./catalogueTaxonomy.ts`), `ScaledQuantity` (`./quantity.ts`), `QUANTITY_SCALE` (`./constants.ts`)
 * - P5 Identity: `PartyId`, `CustomerId` (`./partyIdentityContracts.ts`), `OutletId` (`./outletIdentityContracts.ts`)
 * - P6 Sales Order Refs: `SalesOrderId`, `SalesOrderLineId` (`./salesOrderContracts.ts`)
 * - P7 Authority Map: `WAREHOUSE_AUTHORITY_MAP` (`./warehouseReliabilityContracts.ts`)
 * - P8 Delivery Authority (refs & unions): `DELIVERY_LOCK_SUB_TIER` (`'5.75'`),
 *   `DeliveryAttemptId`, `DeliveryExceptionCategory`, `DeliveryExceptionId`,
 *   `DeliveryExceptionSeverity`, `DeliveryExecutionOutcome`, `DeliveryTripId`,
 *   `DeliveryTripStopId`, `DeliveryTripStopLineId`, `PodEvidenceKind`,
 *   `PodRecordId`, `PodVerificationId` (`./deliveryContracts.ts`)
 * - P9.02 / P9.04: `CustomerVisitId`, `VanDeliveryLinkId`, `VanTripId`,
 *   `AdapterAvailabilityState`, `VAN_SALES_LOCK_SUB_TIER_PROPOSED` (`'5.85'`),
 *   `CustomerRefVerificationState`
 *
 * STRICT NON-CLAIM BOUNDARIES:
 * - Driver declarations, customer declarations, evidence, and authoritative
 *   verification are EXPLICITLY SEPARATE.
 * - `READY_FOR_P8_REVALIDATION` is ONLY a readiness status, NEVER an approval.
 * - NEVER approves delivery, mutates order state, posts stock, creates authoritative
 *   returns, issues credit notes, authorizes refunds, or posts financials.
 * - Preserves `DELIVERY_LOCK_SUB_TIER = '5.75'`, `WAREHOUSE_POSTING_DISABLED`, `NO_AI`.
 * - Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import type { ProductId } from './catalogue.ts';
import type { UnitDimension, UnitId } from './catalogueTaxonomy.ts';
import { AiAuthorityLevel, DomainId, QUANTITY_SCALE } from './constants.ts';
import {
  DELIVERY_LOCK_SUB_TIER,
  type DeliveryAttemptId,
  type DeliveryExceptionCategory,
  type DeliveryExceptionId,
  type DeliveryExceptionSeverity,
  type DeliveryExecutionOutcome,
  type DeliveryTripId,
  type DeliveryTripStopId,
  type DeliveryTripStopLineId,
  type PodEvidenceKind,
  type PodRecordId,
  type PodVerificationId,
} from './deliveryContracts.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type { CustomerId, PartyId } from './partyIdentityContracts.ts';
import type { ScaledQuantity } from './quantity.ts';
import type { CustomerRefVerificationState } from './routeTerritoryContracts.ts';
import type { SalesOrderId, SalesOrderLineId } from './salesOrderContracts.ts';
import type { ActorId, ActorKind, PermissionCode, TenantId } from './security.ts';
import {
  VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  type AdapterAvailabilityState,
  type CustomerVisitId,
  type VanDeliveryLinkId,
  type VanTripId,
} from './vanSalesContracts.ts';
import { WAREHOUSE_AUTHORITY_MAP } from './warehouseReliabilityContracts.ts';

// ---------------------------------------------------------------------------
// Version, Limits & Governance Non-Claims
// ---------------------------------------------------------------------------

export const VAN_DELIVERY_CONFIRMATION_VERSION = 'p9.11.v1' as const;
export const VAN_DELIVERY_QUANTITY_SCALE = QUANTITY_SCALE;
export const VAN_DELIVERY_PRESERVED_LOCK_SUB_TIER = DELIVERY_LOCK_SUB_TIER;
export const VAN_DELIVERY_PROPOSED_LOCK_SUB_TIER = VAN_SALES_LOCK_SUB_TIER_PROPOSED;

export const MAX_CONFIRMATION_LINES = 500 as const;
export const MAX_DISCREPANCIES_PER_LINE = 10 as const;
export const MAX_CONFIRMATION_EVIDENCE_REFS = 30 as const;
export const MAX_CONFIRMATION_TEXT_LENGTH = 512 as const;
export const MAX_EVIDENCE_AGE_MINUTES_CAP = 10_080 as const; // 7 days
/** Explicit overflow ceiling for exact BigInt scaled quantity arithmetic. */
export const MAX_SAFE_SCALED_QUANTITY = 1_000_000_000_000_000n;

export const DELIVERY_CONFIRMATION_CONCURRENCY_BOUNDARY_NOTE =
  'In-memory P9.11 contracts and validators capture and verify delivery declarations and discrepancies ONLY. READY_FOR_P8_REVALIDATION never approves delivery, mutates orders, posts stock, creates returns, issues credit notes, or authorizes refunds. Live delivery verification, object storage, and durable persistence remain blocked by IR-01 / RC-DB-01 / RC-IDEM-01 / MW-GAP-10 / NO_OBJECT_STORAGE_FOR_POD_EVIDENCE / WAREHOUSE_POSTING_DISABLED.' as const;

export const VAN_DELIVERY_CONFIRMATION_NON_CLAIMS = Object.freeze({
  domainId: DomainId.CoreDistribution,
  aiAuthorityLevel: AiAuthorityLevel.None,
  soleStockAuthority: WAREHOUSE_AUTHORITY_MAP.soleStockAuthority,
  warehousePostingFlag: WAREHOUSE_AUTHORITY_MAP.warehousePostingFlag,
  preservedDeliveryLockSubTier: DELIVERY_LOCK_SUB_TIER,
  proposedVanSalesLockSubTier: VAN_SALES_LOCK_SUB_TIER_PROPOSED,
  approvesDelivery: false as const,
  isAuthoritativeP8Verification: false as const,
  mutatesOrderState: false as const,
  postsStock: false as const,
  createsAuthoritativeReturn: false as const,
  issuesCreditNote: false as const,
  authorizesRefund: false as const,
  postsFinancials: false as const,
  enablesWarehousePosting: false as const,
  isLiveDeliveryExecution: false as const,
  isLiveObjectStorageVerified: false as const,
  providesConcurrencySafety: false as const,
  isPersisted: false as const,
});

export const DELIVERY_CONFIRMATION_PERMISSIONS = Object.freeze({
  CONFIRMATION_READ: `${DomainId.CoreDistribution}:van:delivery_confirm:read` as PermissionCode,
  CONFIRMATION_DECLARE:
    `${DomainId.CoreDistribution}:van:delivery_confirm:declare` as PermissionCode,
  DISCREPANCY_RECORD:
    `${DomainId.CoreDistribution}:van:delivery_confirm:discrepancy` as PermissionCode,
  CONFIRMATION_SUBMIT_P8:
    `${DomainId.CoreDistribution}:van:delivery_confirm:submit_p8` as PermissionCode,
});

// ---------------------------------------------------------------------------
// P9.11-Only Branded Identifiers
// ---------------------------------------------------------------------------

declare const vanDeliveryConfirmationIdBrand: unique symbol;
declare const vanDeliveryConfirmationLineIdBrand: unique symbol;
declare const vanDeliveryDiscrepancyIdBrand: unique symbol;
declare const vanDeliveryEvidenceRefIdBrand: unique symbol;
declare const vanDeliveryConfirmOpIdBrand: unique symbol;

export type VanDeliveryConfirmationId = string & {
  readonly [vanDeliveryConfirmationIdBrand]: true;
};
export type VanDeliveryConfirmationLineId = string & {
  readonly [vanDeliveryConfirmationLineIdBrand]: true;
};
export type VanDeliveryDiscrepancyId = string & {
  readonly [vanDeliveryDiscrepancyIdBrand]: true;
};
export type VanDeliveryEvidenceRefId = string & {
  readonly [vanDeliveryEvidenceRefIdBrand]: true;
};
export type VanDeliveryConfirmOpId = string & {
  readonly [vanDeliveryConfirmOpIdBrand]: true;
};

export const asVanDeliveryConfirmationId = (v: string): VanDeliveryConfirmationId =>
  v as VanDeliveryConfirmationId;
export const asVanDeliveryConfirmationLineId = (v: string): VanDeliveryConfirmationLineId =>
  v as VanDeliveryConfirmationLineId;
export const asVanDeliveryDiscrepancyId = (v: string): VanDeliveryDiscrepancyId =>
  v as VanDeliveryDiscrepancyId;
export const asVanDeliveryEvidenceRefId = (v: string): VanDeliveryEvidenceRefId =>
  v as VanDeliveryEvidenceRefId;
export const asVanDeliveryConfirmOpId = (v: string): VanDeliveryConfirmOpId =>
  v as VanDeliveryConfirmOpId;

// ---------------------------------------------------------------------------
// Error Codes & Closed Domain Unions
// ---------------------------------------------------------------------------

export enum VanDeliveryConfirmationErrorCode {
  MalformedInput = 'VDC_MALFORMED_INPUT',
  HostileInput = 'VDC_HOSTILE_INPUT',
  PayloadOversized = 'VDC_PAYLOAD_OVERSIZED',
  InvalidIdentifier = 'VDC_INVALID_IDENTIFIER',
  CrossTenantReference = 'VDC_CROSS_TENANT_REFERENCE',
  ReferenceMismatch = 'VDC_REFERENCE_MISMATCH',
  InvalidQuantity = 'VDC_INVALID_QUANTITY',
  QuantityOverflow = 'VDC_QUANTITY_OVERFLOW',
  DeliveredExceedsDispatched = 'VDC_DELIVERED_EXCEEDS_DISPATCHED',
  QuantityReconciliationMismatch = 'VDC_QUANTITY_RECONCILIATION_MISMATCH',
  MissingDiscrepancyDetails = 'VDC_MISSING_DISCREPANCY_DETAILS',
  MissingMandatoryEvidence = 'VDC_MISSING_MANDATORY_EVIDENCE',
  InvalidDiscrepancyResolution = 'VDC_INVALID_DISCREPANCY_RESOLUTION',
  EvidenceAltered = 'VDC_EVIDENCE_ALTERED',
  EvidenceExpired = 'VDC_EVIDENCE_EXPIRED',
  EvidenceStale = 'VDC_EVIDENCE_STALE',
  EvidenceSuperseded = 'VDC_EVIDENCE_SUPERSEDED',
  EvidenceInvalid = 'VDC_EVIDENCE_INVALID',
  CustomerIdentityUnverified = 'VDC_CUSTOMER_IDENTITY_UNVERIFIED',
  DeclarationConfusion = 'VDC_DECLARATION_CONFUSION',
  DuplicateConfirmation = 'VDC_DUPLICATE_CONFIRMATION',
  ConflictingSubmission = 'VDC_CONFLICTING_SUBMISSION',
  SupersededConfirmation = 'VDC_SUPERSEDED_CONFIRMATION',
  InvalidTimestamp = 'VDC_INVALID_TIMESTAMP',
  InvalidChronology = 'VDC_INVALID_CHRONOLOGY',
  InvalidStatus = 'VDC_INVALID_STATUS',
  InvalidTransition = 'VDC_INVALID_TRANSITION',
  TerminalStateLocked = 'VDC_TERMINAL_STATE_LOCKED',
  InvalidVersion = 'VDC_INVALID_VERSION',
  AuthorityUnavailable = 'VDC_AUTHORITY_UNAVAILABLE',
  UnsupportedApprovalClaim = 'VDC_UNSUPPORTED_APPROVAL_CLAIM',
  OrderAuthorityForbidden = 'VDC_ORDER_AUTHORITY_FORBIDDEN',
  StockAuthorityForbidden = 'VDC_STOCK_AUTHORITY_FORBIDDEN',
  ReturnAuthorityForbidden = 'VDC_RETURN_AUTHORITY_FORBIDDEN',
  FinancialAuthorityForbidden = 'VDC_FINANCIAL_AUTHORITY_FORBIDDEN',
  ClientAuthClaimForbidden = 'VDC_CLIENT_AUTH_CLAIM_FORBIDDEN',
  AiActorForbidden = 'VDC_AI_ACTOR_FORBIDDEN',
  NonClaimBoundaryViolation = 'VDC_NON_CLAIM_BOUNDARY_VIOLATION',
}

export type VanDeliveryConfirmationStatus =
  | 'DRAFT'
  | 'DECLARED'
  | 'DISCREPANCY_OPEN'
  | 'INCOMPLETE'
  | 'BLOCKED'
  | 'READY_FOR_P8_REVALIDATION'
  | 'SUPERSEDED'
  | 'CANCELLED';

export const DELIVERY_CONFIRMATION_TERMINAL_STATUSES: ReadonlySet<VanDeliveryConfirmationStatus> =
  new Set(['SUPERSEDED', 'CANCELLED']);

/** P9.11 cannot resolve or approve discrepancies authoritatively — only P8/P6/P7 can. */
export type VanDiscrepancyResolutionState =
  | 'unassigned'
  | 'pending_review'
  | 'pending_p8_revalidation'
  | 'escalated';

export type DeliveryConfirmationActorRole = 'driver' | 'salesman' | 'supervisor' | 'dispatcher';

export interface DeliveryConfirmationTransitionRule {
  readonly fromStatus: VanDeliveryConfirmationStatus;
  readonly toStatus: VanDeliveryConfirmationStatus;
  readonly authorizedRoles: readonly DeliveryConfirmationActorRole[];
  readonly requiresReason: boolean;
  readonly isTerminalTarget: boolean;
}

export const DELIVERY_CONFIRMATION_TRANSITION_RULES: readonly DeliveryConfirmationTransitionRule[] =
  Object.freeze([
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
      toStatus: 'DISCREPANCY_OPEN',
      authorizedRoles: ['driver', 'salesman', 'supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'INCOMPLETE',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'READY_FOR_P8_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: false,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DECLARED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'READY_FOR_P8_REVALIDATION',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: false,
    },
    {
      fromStatus: 'DISCREPANCY_OPEN',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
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
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'BLOCKED',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
    {
      fromStatus: 'READY_FOR_P8_REVALIDATION',
      toStatus: 'SUPERSEDED',
      authorizedRoles: ['supervisor', 'dispatcher'],
      requiresReason: true,
      isTerminalTarget: true,
    },
  ]);

// ---------------------------------------------------------------------------
// Separate Declarations, Evidence & Authoritative Verification Contracts
// ---------------------------------------------------------------------------

export interface DriverDeliveryDeclaration {
  readonly declarationParty: 'driver';
  readonly actorId: ActorId;
  readonly actorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly declaredAtUtc: string;
  readonly note: string | null;
  readonly isCustomerAcknowledgement: false;
  readonly isAuthoritativeVerification: false;
}

export interface CustomerAcknowledgementDeclaration {
  readonly declarationParty: 'customer';
  readonly customerActorId: ActorId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly customerVerificationState: CustomerRefVerificationState;
  readonly channel: PodEvidenceKind;
  readonly acknowledgedAtUtc: string;
  readonly note: string | null;
  readonly isDriverDeclaration: false;
  readonly isAuthoritativeVerification: false;
}

export interface DeliveryEvidenceRef {
  readonly evidenceRefId: VanDeliveryEvidenceRefId;
  readonly tenantId: TenantId;
  readonly confirmationId: VanDeliveryConfirmationId;
  readonly kind: PodEvidenceKind;
  readonly digestSha256: string;
  readonly provenanceSource: string;
  readonly capturedByActorId: ActorId;
  readonly capturedAtUtc: string;
  readonly validUntilUtc: string;
  readonly storageAvailability: AdapterAvailabilityState;
  readonly supersededByEvidenceRefId: VanDeliveryEvidenceRefId | null;
  readonly isLiveStorageVerified: false;
  readonly isAuthoritativeVerification: false;
}

/** Explicitly marks that P9.11 NEVER holds authoritative P8 verification or approval. */
export interface DeliveryVerificationNonClaim {
  readonly verificationState: 'not_verified_in_p9';
  readonly p8PodVerificationId: PodVerificationId | null;
  readonly isAuthoritativeP8Approval: false;
}

// ---------------------------------------------------------------------------
// Line, Discrepancy & Confirmation Record Contracts
// ---------------------------------------------------------------------------

export interface VanDeliveryDiscrepancy {
  readonly discrepancyId: VanDeliveryDiscrepancyId;
  readonly exceptionIdRef: DeliveryExceptionId | null;
  readonly category: DeliveryExceptionCategory;
  readonly severity: DeliveryExceptionSeverity;
  readonly reasonCode: string;
  readonly description: string;
  /** Exact `BigInt` scaled quantity (`> 0n`, never float). */
  readonly quantity: ScaledQuantity;
  readonly resolutionState: VanDiscrepancyResolutionState;
  readonly evidenceRefIds: readonly VanDeliveryEvidenceRefId[];
  readonly createsAuthoritativeReturn: false;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
}

export interface VanDeliveryConfirmationLine {
  readonly lineId: VanDeliveryConfirmationLineId;
  readonly tenantId: TenantId;
  readonly salesOrderId: SalesOrderId;
  readonly salesOrderLineId: SalesOrderLineId;
  readonly deliveryTripStopLineId: DeliveryTripStopLineId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly unitDimension: UnitDimension;
  /** Exact `BigInt` scaled quantities (`>= 0n`, never float). */
  readonly orderedQty: ScaledQuantity;
  readonly dispatchedQty: ScaledQuantity;
  readonly deliveredQty: ScaledQuantity;
  readonly undeliveredQty: ScaledQuantity;
  readonly discrepancies: readonly VanDeliveryDiscrepancy[];
  readonly lineOutcome: DeliveryExecutionOutcome;
}

export interface VanDeliveryConfirmationRecord {
  readonly contractVersion: typeof VAN_DELIVERY_CONFIRMATION_VERSION;
  readonly confirmationId: VanDeliveryConfirmationId;
  readonly submissionDigestSha256: string;
  readonly tenantId: TenantId;
  readonly vanTripId: VanTripId;
  readonly customerVisitId: CustomerVisitId;
  readonly vanDeliveryLinkId: VanDeliveryLinkId | null;
  readonly deliveryTripId: DeliveryTripId;
  readonly deliveryTripStopId: DeliveryTripStopId;
  readonly deliveryAttemptId: DeliveryAttemptId;
  readonly podRecordIdRef: PodRecordId | null;
  readonly salesOrderId: SalesOrderId;
  readonly partyId: PartyId;
  readonly customerId: CustomerId;
  readonly outletId: OutletId;
  readonly outcome: DeliveryExecutionOutcome;
  readonly status: VanDeliveryConfirmationStatus;
  readonly statusReason: string | null;
  readonly supersedesConfirmationId: VanDeliveryConfirmationId | null;
  readonly driverDeclaration: DriverDeliveryDeclaration;
  readonly customerAcknowledgement: CustomerAcknowledgementDeclaration | null;
  readonly evidenceRefs: readonly DeliveryEvidenceRef[];
  readonly verificationClaim: DeliveryVerificationNonClaim;
  readonly lines: readonly VanDeliveryConfirmationLine[];
  readonly version: number;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly approvesDelivery: false;
  readonly mutatesOrderState: false;
  readonly postsStock: false;
  readonly createsAuthoritativeReturn: false;
  readonly issuesCreditNote: false;
  readonly authorizesRefund: false;
  readonly postsFinancials: false;
  readonly enablesWarehousePosting: false;
  readonly providesConcurrencySafety: false;
}

export interface TransitionDeliveryConfirmationRequest {
  readonly contractVersion: typeof VAN_DELIVERY_CONFIRMATION_VERSION;
  readonly operationId: VanDeliveryConfirmOpId;
  readonly tenantId: TenantId;
  readonly confirmationId: VanDeliveryConfirmationId;
  readonly expectedVersion: number;
  readonly targetStatus: VanDeliveryConfirmationStatus;
  readonly reason: string | null;
  readonly requestedByActorId: ActorId;
  readonly requestedByActorKind: Exclude<ActorKind, ActorKind.AiAgent>;
  readonly requestedByRole: DeliveryConfirmationActorRole;
  readonly requestedAtUtc: string;
}

export interface DeliveryConfirmationAuthorityAvailability {
  readonly p8DeliveryAuthority: AdapterAvailabilityState;
  readonly p6OrderAuthority: AdapterAvailabilityState;
  readonly p5IdentityAuthority: AdapterAvailabilityState;
  readonly evidenceStorageAuthority: AdapterAvailabilityState;
  readonly persistenceAuthority: AdapterAvailabilityState;
}
