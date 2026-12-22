/**
 * Canonical Inventory Custody Contracts & Quantity Conservation Invariants
 * for DISTROVA Phase 2 (P3.7.2-B).
 *
 * DB-agnostic and isomorphic (safe for browser and Node.js).
 * Extends P3.7.2-A (`transferContracts.ts`) without duplicating or altering its
 * transfer lifecycle, and reuses P3.1–P3.6 canonical authorities:
 * - `WarehouseId`, `WarehouseAttributionRef`, `validateWarehouseAttributionRef` (`warehouse.ts`)
 * - `ProductId` (`catalogue.ts`)
 * - `UnitId` (`catalogueTaxonomy.ts`)
 * - `BatchId`, `validateBatchIdentifierStrict`, `validateIsoDateOnly` (`batchInventory.ts`)
 * - `ScaledQuantity`, `addQuantity`, `asScaledQuantity`, `subtractQuantity`,
 *   `serializeScaledQuantity` (`quantity.ts`)
 * - `MAX_INVENTORY_SCALED_QUANTITY`, `parseInventoryScaledQuantity` (`inventory.ts`)
 * - `TenantId`, `ActorId`, `PermissionCode` (`security.ts`)
 * - `DomainId` (`constants.ts`)
 * - `TransferId`, `TransferLineId`, `TransferAllocationId`, `DispatchManifestId`,
 *   `CustodianRefId`, `TransferDiscrepancyId`, `TransferLifecycleStatus`,
 *   `TransferTrackingMode`, `TransferAggregate`, `isPreDispatchTransferStatus`,
 *   `isTerminalTransferStatus` (`transferContracts.ts`)
 *
 * STRICT SCOPE BOUNDARIES (P3.7.2-B):
 * - Pure custody domain contracts, deterministic custody transition validation,
 *   batch-level quantity conservation models, receiving disposition/discrepancy
 *   contracts, and transfer-to-custody consistency validation ONLY.
 * - NO database schemas, repositories, API routes, UI components, FEFO logic,
 *   unit conversions, planning DTOs (P3.7.2-C), offline execution, or stock
 *   ledger posting (`WAREHOUSE_POSTING_DISABLED` remains intact and untouched).
 * - Custody records in this pure contract layer are auditable domain evidence
 *   shapes ONLY — they provide ZERO cryptographic immutability, ZERO persistence
 *   guarantees, ZERO authorization enforcement, ZERO locking/concurrency safety,
 *   and ZERO database-enforced idempotency.
 * - Accepted quantities in disposition buckets do NOT independently establish
 *   sellable inventory; P3.6 availability rules remain authoritative.
 */

import {
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from './batchInventory.ts';
import type { ProductId } from './catalogue.ts';
import type { UnitId } from './catalogueTaxonomy.ts';
import { DomainId } from './constants.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from './inventory.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from './quantity.ts';
import type { ActorId, PermissionCode, TenantId } from './security.ts';
import {
  asCustodianRefId,
  asDispatchManifestId,
  asTransferAllocationId,
  asTransferDiscrepancyId,
  asTransferId,
  asTransferLineId,
  isPreDispatchTransferStatus,
  TransferLifecycleStatus,
  type CustodianRefId,
  type DispatchManifestId,
  type TransferAggregate,
  type TransferAllocationId,
  type TransferDiscrepancyId,
  type TransferId,
  type TransferLineId,
  type TransferTrackingMode,
} from './transferContracts.ts';
import {
  validateWarehouseAttributionRef,
  type WarehouseAttributionRef,
} from './warehouse.ts';

// ---------------------------------------------------------------------------
// Branded Opaque Identifiers (Reusing P3.7.2-A IDs Where Applicable)
// ---------------------------------------------------------------------------

declare const custodyRecordIdBrand: unique symbol;
declare const custodyChainIdBrand: unique symbol;
declare const custodyEvidenceIdBrand: unique symbol;
declare const vehicleRefIdBrand: unique symbol;
declare const transitRefIdBrand: unique symbol;
declare const excessReceiptIdBrand: unique symbol;
declare const claimIdBrand: unique symbol;

export type CustodyRecordId = string & { readonly [custodyRecordIdBrand]: true };
export type CustodyChainId = string & { readonly [custodyChainIdBrand]: true };
export type CustodyEvidenceId = string & { readonly [custodyEvidenceIdBrand]: true };
export type VehicleRefId = string & { readonly [vehicleRefIdBrand]: true };
export type TransitRefId = string & { readonly [transitRefIdBrand]: true };
export type ExcessReceiptId = string & { readonly [excessReceiptIdBrand]: true };
export type ExclusiveCustodyClaimId = string & { readonly [claimIdBrand]: true };

export function asCustodyRecordId(value: string): CustodyRecordId {
  return value as CustodyRecordId;
}

export function asCustodyChainId(value: string): CustodyChainId {
  return value as CustodyChainId;
}

export function asCustodyEvidenceId(value: string): CustodyEvidenceId {
  return value as CustodyEvidenceId;
}

export function asVehicleRefId(value: string): VehicleRefId {
  return value as VehicleRefId;
}

export function asTransitRefId(value: string): TransitRefId {
  return value as TransitRefId;
}

export function asExcessReceiptId(value: string): ExcessReceiptId {
  return value as ExcessReceiptId;
}

export function asExclusiveCustodyClaimId(value: string): ExclusiveCustodyClaimId {
  return value as ExclusiveCustodyClaimId;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Permissions & Custody Event Types (No Enforcement Here)
// ---------------------------------------------------------------------------

/**
 * Provisional RBAC permission codes for future server-side enforcement.
 * Pure validators NEVER grant permissions or authenticate actors.
 * AI actors remain permanently denied on mutations via `evaluateGovernanceGuard`.
 */
export const CUSTODY_PERMISSIONS = {
  READ: `${DomainId.CoreDistribution}:custody:read` as PermissionCode,
  STAGE: `${DomainId.CoreDistribution}:custody:stage` as PermissionCode,
  FINALIZE_MANIFEST: `${DomainId.CoreDistribution}:custody:finalize_manifest` as PermissionCode,
  HANDOVER: `${DomainId.CoreDistribution}:custody:handover` as PermissionCode,
  RECEIVE: `${DomainId.CoreDistribution}:custody:receive` as PermissionCode,
  INSPECT: `${DomainId.CoreDistribution}:custody:inspect` as PermissionCode,
  QUARANTINE: `${DomainId.CoreDistribution}:custody:quarantine` as PermissionCode,
  VERIFY_RETURN: `${DomainId.CoreDistribution}:custody:verify_return` as PermissionCode,
  APPROVE_LOSS: `${DomainId.CoreDistribution}:custody:approve_loss` as PermissionCode,
  RECORD_EXCESS: `${DomainId.CoreDistribution}:custody:record_excess` as PermissionCode,
} as const;

export const CUSTODY_EVENT_TYPES = {
  WAREHOUSE_STAGED: 'core.distribution.custody.warehouse_staged',
  MANIFEST_FINALIZED: 'core.distribution.custody.manifest_finalized',
  PHYSICAL_HANDOVER_TO_CARRIER: 'core.distribution.custody.physical_handover_to_carrier',
  VEHICLE_CUSTODY_TRANSFERRED: 'core.distribution.custody.vehicle_custody_transferred',
  DESTINATION_RECEIVING_HANDOVER: 'core.distribution.custody.destination_receiving_handover',
  INSPECTION_CUSTODY_ASSIGNED: 'core.distribution.custody.inspection_custody_assigned',
  QUARANTINE_CUSTODY_ASSIGNED: 'core.distribution.custody.quarantine_custody_assigned',
  VERIFIED_RETURN_TO_ORIGIN: 'core.distribution.custody.verified_return_to_origin',
} as const;

export type CustodyEventType =
  (typeof CUSTODY_EVENT_TYPES)[keyof typeof CUSTODY_EVENT_TYPES];

// ---------------------------------------------------------------------------
// Stable Typed Error Codes & Envelopes
// ---------------------------------------------------------------------------

export enum CustodyErrorCode {
  ValidationError = 'CUSTODY_VALIDATION_ERROR',
  UnknownField = 'CUSTODY_UNKNOWN_FIELD',
  TenantMismatch = 'CUSTODY_TENANT_MISMATCH',
  InvalidLocation = 'CUSTODY_INVALID_LOCATION',
  InvalidCustodian = 'CUSTODY_INVALID_CUSTODIAN',
  VehicleIdentityConfusion = 'CUSTODY_VEHICLE_IDENTITY_CONFUSION',
  MissingEvidence = 'CUSTODY_MISSING_EVIDENCE',
  ManifestMismatch = 'CUSTODY_MANIFEST_MISMATCH',
  StaleRevision = 'CUSTODY_STALE_REVISION',
  DuplicateEvent = 'CUSTODY_DUPLICATE_EVENT',
  InvalidTransition = 'CUSTODY_INVALID_TRANSITION',
  HandoverRequired = 'CUSTODY_HANDOVER_REQUIRED',
  HistoricalRewriteBlocked = 'CUSTODY_HISTORICAL_REWRITE_BLOCKED',
  ExclusiveClaimConflict = 'CUSTODY_EXCLUSIVE_CLAIM_CONFLICT',
  QuantityInvalid = 'CUSTODY_QUANTITY_INVALID',
  QuantityOverflow = 'CUSTODY_QUANTITY_OVERFLOW',
  ConservationViolation = 'CUSTODY_CONSERVATION_VIOLATION',
  DoubleCountingDetected = 'CUSTODY_DOUBLE_COUNTING_DETECTED',
  BatchIdentityMismatch = 'CUSTODY_BATCH_IDENTITY_MISMATCH',
  ExpiryReferenceMismatch = 'CUSTODY_EXPIRY_REFERENCE_MISMATCH',
  UnverifiedReturnBlocked = 'CUSTODY_UNVERIFIED_RETURN_BLOCKED',
  UnapprovedLossBlocked = 'CUSTODY_UNAPPROVED_LOSS_BLOCKED',
  ExcessSeparationViolation = 'CUSTODY_EXCESS_QUANTITY_SEPARATION_VIOLATION',
  DiscrepancyInvalid = 'CUSTODY_DISCREPANCY_INVALID',
  TransferConsistencyViolation = 'CUSTODY_TRANSFER_CONSISTENCY_VIOLATION',
  SellableAvailabilityViolation = 'CUSTODY_SELLABLE_AVAILABILITY_VIOLATION',
}

export class CustodyError extends Error {
  readonly code: CustodyErrorCode;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: CustodyErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message);
    this.name = 'CustodyError';
    this.code = code;
    this.details = details;
  }
}

export interface CustodyDomainFailure {
  readonly valid: false;
  readonly code: CustodyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type CustodyValidationResult<TValue = true> =
  | { readonly valid: true; readonly value: TValue }
  | CustodyDomainFailure;

// ---------------------------------------------------------------------------
// A. Physical Location (Strictly Independent From Responsible Custodian)
// ---------------------------------------------------------------------------

export interface OriginWarehouseLocation {
  readonly kind: 'origin_warehouse';
  readonly warehouse: WarehouseAttributionRef;
}

export interface DestinationWarehouseLocation {
  readonly kind: 'destination_warehouse';
  readonly warehouse: WarehouseAttributionRef;
}

export interface InTransitLocation {
  readonly kind: 'in_transit';
  readonly tenantId: TenantId;
  readonly transitRefId: TransitRefId;
  readonly manifestId: DispatchManifestId;
}

/**
 * Physical vehicle/van location.
 * A vehicle is a physical location/reference ONLY — NEVER proof of driver
 * responsibility.
 */
export interface VehicleLocation {
  readonly kind: 'vehicle';
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vehicleCode: string;
}

export interface ReceivingInspectionLocation {
  readonly kind: 'receiving_inspection';
  readonly warehouse: WarehouseAttributionRef;
  readonly bayCode: string | null;
}

export interface QuarantineLocation {
  readonly kind: 'quarantine';
  readonly warehouse: WarehouseAttributionRef;
  readonly zoneCode: string | null;
}

export type CustodyPhysicalLocation =
  | OriginWarehouseLocation
  | DestinationWarehouseLocation
  | InTransitLocation
  | VehicleLocation
  | ReceivingInspectionLocation
  | QuarantineLocation;

export type CustodyLocationKind = CustodyPhysicalLocation['kind'];

// ---------------------------------------------------------------------------
// B. Responsible Custodian & Vehicle Reference (Strictly Separate Fields)
// ---------------------------------------------------------------------------

export interface HumanActorCustodian {
  readonly kind: 'human_actor';
  readonly tenantId: TenantId;
  readonly custodianRefId: CustodianRefId;
  readonly actorId: ActorId;
  readonly displayName: string;
}

/**
 * Assigned driver responsible for physical goods AFTER explicit handover.
 * Driver assignment alone NEVER proves physical receipt or custody transfer.
 */
export interface AssignedDriverCustodian {
  readonly kind: 'assigned_driver';
  readonly tenantId: TenantId;
  readonly custodianRefId: CustodianRefId;
  readonly actorId: ActorId;
  readonly displayName: string;
  readonly driverAssignmentRef: string;
}

export interface AuthorizedOperationalCustodian {
  readonly kind: 'authorized_operational_custodian';
  readonly tenantId: TenantId;
  readonly custodianRefId: CustodianRefId;
  readonly actorId: ActorId;
  readonly displayName: string;
  readonly authorityRef: string;
}

/**
 * Responsible custodian union.
 * Intentionally excludes vehicles — vehicles are modeled separately via
 * `VehicleLocation` and `VehicleCustodyReference`.
 */
export type ResponsibleCustodian =
  | HumanActorCustodian
  | AssignedDriverCustodian
  | AuthorizedOperationalCustodian;

/**
 * Separate vehicle reference for vehicle-based custody.
 * Distinct from both `CustodyPhysicalLocation` and `ResponsibleCustodian`.
 */
export interface VehicleCustodyReference {
  readonly tenantId: TenantId;
  readonly vehicleRefId: VehicleRefId;
  readonly vehicleCode: string;
}

// ---------------------------------------------------------------------------
// C. Batch-Aware Position Reference & Evidence Reference Contracts
// ---------------------------------------------------------------------------

export interface BatchTrackedCustodyPositionRef {
  readonly trackingMode: 'batch_tracked';
  readonly transferLineId: TransferLineId;
  readonly allocationId: TransferAllocationId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: BatchId;
  /** Strict `YYYY-MM-DD` expiry reference or null if product policy allows. */
  readonly expiryDate: string | null;
}

export interface NonBatchCustodyPositionRef {
  readonly trackingMode: 'non_batch';
  readonly transferLineId: TransferLineId;
  readonly allocationId: TransferAllocationId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  readonly batchId: null;
  readonly expiryDate: null;
}

export type CustodyPositionRef =
  | BatchTrackedCustodyPositionRef
  | NonBatchCustodyPositionRef;

export type CustodyEvidenceType =
  | 'staging_slip'
  | 'dispatch_manifest'
  | 'handover_receipt'
  | 'vehicle_load_sheet'
  | 'receiving_grn'
  | 'inspection_report'
  | 'quarantine_notice'
  | 'return_verification'
  | 'loss_approval'
  | 'excess_report';

export interface CustodyEvidenceRef {
  readonly evidenceId: CustodyEvidenceId;
  readonly evidenceType: CustodyEvidenceType;
  readonly referenceCode: string;
  readonly verifiedBy: ActorId;
  readonly verifiedAt: string;
}

// ---------------------------------------------------------------------------
// D. Custody Stage, Record & Chain Snapshot
// ---------------------------------------------------------------------------

export enum CustodyStage {
  StagedAtOrigin = 'STAGED_AT_ORIGIN',
  ManifestFinalized = 'MANIFEST_FINALIZED',
  InCarrierCustody = 'IN_CARRIER_CUSTODY',
  InVehicleCustody = 'IN_VEHICLE_CUSTODY',
  AtDestinationReceiving = 'AT_DESTINATION_RECEIVING',
  InInspection = 'IN_INSPECTION',
  InQuarantine = 'IN_QUARANTINE',
  ReturnedToOrigin = 'RETURNED_TO_ORIGIN',
}

/**
 * Auditable domain evidence shape for a single custody event.
 *
 * IMPORTANT: Pure TypeScript contracts do NOT provide cryptographic
 * immutability, durable persistence, or database-enforced append-only storage.
 */
export interface CustodyRecord {
  readonly custodyRecordId: CustodyRecordId;
  readonly chainId: CustodyChainId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId | null;
  readonly position: CustodyPositionRef;
  /** Strictly positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly quantity: string;
  readonly previousLocation: CustodyPhysicalLocation | null;
  readonly nextLocation: CustodyPhysicalLocation;
  readonly previousCustodian: ResponsibleCustodian | null;
  readonly nextCustodian: ResponsibleCustodian;
  /** Explicit vehicle reference when location is vehicle-based; distinct from custodian. */
  readonly vehicleRef: VehicleCustodyReference | null;
  readonly eventType: CustodyEventType;
  readonly custodyStage: CustodyStage;
  readonly physicalHandoverProven: boolean;
  readonly actorId: ActorId;
  readonly evidenceRefs: readonly CustodyEvidenceRef[];
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly sequence: number;
  readonly expectedPriorSequence: number;
  /** Always null: historical custody events may never be silently rewritten. */
  readonly supersedesRecordId: null;
  /** Explicit non-claim flags for this pure contract layer. */
  readonly isPersisted: false;
  readonly isCryptographicallyImmutable: false;
  readonly isInventoryPosted: false;
}

export interface CustodyChainSnapshot {
  readonly chainId: CustodyChainId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId | null;
  readonly position: CustodyPositionRef;
  readonly quantity: string;
  readonly currentStage: CustodyStage;
  readonly currentSequence: number;
  readonly currentLocation: CustodyPhysicalLocation;
  readonly currentCustodian: ResponsibleCustodian;
  readonly currentVehicleRef: VehicleCustodyReference | null;
  readonly physicalHandoverProven: boolean;
  readonly records: readonly CustodyRecord[];
  readonly isPersisted: false;
  readonly isCryptographicallyImmutable: false;
  readonly isInventoryPosted: false;
}

export interface ProposedCustodyTransitionInput {
  readonly custodyRecordId: CustodyRecordId;
  readonly chainId: CustodyChainId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId | null;
  readonly position: CustodyPositionRef;
  readonly quantity: string;
  readonly nextLocation: CustodyPhysicalLocation;
  readonly nextCustodian: ResponsibleCustodian;
  readonly vehicleRef: VehicleCustodyReference | null;
  readonly eventType: CustodyEventType;
  readonly actorId: ActorId;
  readonly evidenceRefs: readonly CustodyEvidenceRef[];
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly expectedPriorSequence: number;
  readonly supersedesRecordId: null;
  /** Optional current P3.7.2-A transfer status for cross-state guard checks. */
  readonly transferStatus?: TransferLifecycleStatus;
}

export interface CustodyTransitionRule {
  readonly eventType: CustodyEventType;
  readonly allowedFromStages: readonly CustodyStage[];
  readonly resultingStage: CustodyStage;
  readonly requiredLocationKind: CustodyLocationKind;
  readonly requiredEvidenceTypes: readonly CustodyEvidenceType[];
  readonly requiresManifestId: boolean;
  readonly provesPhysicalHandover: boolean;
  readonly requiresVehicleRef: boolean;
  readonly allowedTransferStatuses: readonly TransferLifecycleStatus[];
}

export const CUSTODY_TRANSITION_MATRIX: Readonly<
  Record<CustodyEventType, CustodyTransitionRule>
> = Object.freeze({
  [CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED,
    allowedFromStages: Object.freeze([] as readonly CustodyStage[]),
    resultingStage: CustodyStage.StagedAtOrigin,
    requiredLocationKind: 'origin_warehouse',
    requiredEvidenceTypes: Object.freeze(['staging_slip'] as const),
    requiresManifestId: false,
    provesPhysicalHandover: false,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.Approved,
      TransferLifecycleStatus.Allocated,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.MANIFEST_FINALIZED,
    allowedFromStages: Object.freeze([CustodyStage.StagedAtOrigin] as const),
    resultingStage: CustodyStage.ManifestFinalized,
    requiredLocationKind: 'origin_warehouse',
    requiredEvidenceTypes: Object.freeze(['dispatch_manifest'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: false,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.Allocated,
      TransferLifecycleStatus.Dispatched,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.PHYSICAL_HANDOVER_TO_CARRIER,
    allowedFromStages: Object.freeze([CustodyStage.ManifestFinalized] as const),
    resultingStage: CustodyStage.InCarrierCustody,
    requiredLocationKind: 'in_transit',
    requiredEvidenceTypes: Object.freeze(['handover_receipt'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.Dispatched,
      TransferLifecycleStatus.InTransit,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.VEHICLE_CUSTODY_TRANSFERRED,
    allowedFromStages: Object.freeze([
      CustodyStage.ManifestFinalized,
      CustodyStage.InCarrierCustody,
    ] as const),
    resultingStage: CustodyStage.InVehicleCustody,
    requiredLocationKind: 'vehicle',
    requiredEvidenceTypes: Object.freeze(['vehicle_load_sheet'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: true,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.Dispatched,
      TransferLifecycleStatus.InTransit,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER,
    allowedFromStages: Object.freeze([
      CustodyStage.InCarrierCustody,
      CustodyStage.InVehicleCustody,
    ] as const),
    resultingStage: CustodyStage.AtDestinationReceiving,
    requiredLocationKind: 'destination_warehouse',
    requiredEvidenceTypes: Object.freeze(['receiving_grn'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.InTransit,
      TransferLifecycleStatus.PartiallyReceived,
      TransferLifecycleStatus.Received,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.INSPECTION_CUSTODY_ASSIGNED]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.INSPECTION_CUSTODY_ASSIGNED,
    allowedFromStages: Object.freeze([CustodyStage.AtDestinationReceiving] as const),
    resultingStage: CustodyStage.InInspection,
    requiredLocationKind: 'receiving_inspection',
    requiredEvidenceTypes: Object.freeze(['inspection_report'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.InTransit,
      TransferLifecycleStatus.PartiallyReceived,
      TransferLifecycleStatus.Received,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.QUARANTINE_CUSTODY_ASSIGNED]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.QUARANTINE_CUSTODY_ASSIGNED,
    allowedFromStages: Object.freeze([
      CustodyStage.AtDestinationReceiving,
      CustodyStage.InInspection,
    ] as const),
    resultingStage: CustodyStage.InQuarantine,
    requiredLocationKind: 'quarantine',
    requiredEvidenceTypes: Object.freeze(['quarantine_notice'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.InTransit,
      TransferLifecycleStatus.PartiallyReceived,
      TransferLifecycleStatus.Received,
    ] as const),
  }),
  [CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN]: Object.freeze({
    eventType: CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN,
    allowedFromStages: Object.freeze([
      CustodyStage.InCarrierCustody,
      CustodyStage.InVehicleCustody,
      CustodyStage.AtDestinationReceiving,
      CustodyStage.InInspection,
      CustodyStage.InQuarantine,
    ] as const),
    resultingStage: CustodyStage.ReturnedToOrigin,
    requiredLocationKind: 'origin_warehouse',
    requiredEvidenceTypes: Object.freeze(['return_verification'] as const),
    requiresManifestId: true,
    provesPhysicalHandover: true,
    requiresVehicleRef: false,
    allowedTransferStatuses: Object.freeze([
      TransferLifecycleStatus.InTransit,
      TransferLifecycleStatus.PartiallyReceived,
      TransferLifecycleStatus.Received,
    ] as const),
  }),
});

export interface ExclusiveCustodyClaim {
  readonly claimId: ExclusiveCustodyClaimId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly position: CustodyPositionRef;
  readonly custodian: ResponsibleCustodian;
  readonly location: CustodyPhysicalLocation;
  readonly vehicleRef: VehicleCustodyReference | null;
  readonly claimedQty: string;
  readonly exclusive: true;
  readonly custodyRecordId: CustodyRecordId;
}

export interface CustodyTransitionSuccess {
  readonly ok: true;
  readonly chain: CustodyChainSnapshot;
  readonly record: CustodyRecord;
  readonly physicalHandoverProven: boolean;
  readonly isPersisted: false;
  readonly isCryptographicallyImmutable: false;
  readonly isInventoryPosted: false;
}

export interface CustodyTransitionRejection {
  readonly ok: false;
  readonly code: CustodyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type CustodyTransitionResult =
  | CustodyTransitionSuccess
  | CustodyTransitionRejection;

// ---------------------------------------------------------------------------
// E. Mutually Exclusive Quantity Disposition & Discrepancy Contracts
// ---------------------------------------------------------------------------

export const DISPOSITION_BUCKET_KEYS = [
  'in_transit_unreceived',
  'received_pending_inspection',
  'accepted',
  'quarantined',
  'rejected_pending_return',
  'returned_verified_origin',
  'confirmed_loss',
] as const;

export type DispositionBucketKey = (typeof DISPOSITION_BUCKET_KEYS)[number];

export const NON_SELLABLE_DISPOSITION_BUCKETS: ReadonlySet<DispositionBucketKey> = new Set([
  'in_transit_unreceived',
  'received_pending_inspection',
  'quarantined',
  'rejected_pending_return',
  'returned_verified_origin',
  'confirmed_loss',
]);

/**
 * Exact mutually exclusive disposition buckets for a single dispatched
 * transfer allocation.
 *
 * Invariant:
 * `dispatchedQty === sum(all 7 buckets)` (exact BigInt, `QUANTITY_SCALE = 1000`).
 */
export interface DispositionBuckets {
  readonly in_transit_unreceived: string;
  readonly received_pending_inspection: string;
  readonly accepted: string;
  readonly quarantined: string;
  readonly rejected_pending_return: string;
  readonly returned_verified_origin: string;
  readonly confirmed_loss: string;
}

export type ReceivingDiscrepancyType =
  | 'shortage'
  | 'excess'
  | 'damage'
  | 'wrong_batch'
  | 'expired_on_arrival'
  | 'rejected_quality';

export type ReceivingDiscrepancyStatus = 'open' | 'pending_approval' | 'resolved';

export interface ReceivingDiscrepancyRecord {
  readonly discrepancyId: TransferDiscrepancyId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId;
  readonly position: CustodyPositionRef;
  readonly discrepancyType: ReceivingDiscrepancyType;
  readonly status: ReceivingDiscrepancyStatus;
  /** Non-negative scaled integer string representing affected quantity. */
  readonly affectedQty: string;
  readonly evidenceRef: CustodyEvidenceRef;
  readonly reason: string;
  readonly recordedBy: ActorId;
  readonly recordedAt: string;
  readonly resolutionRef: string | null;
}

/**
 * Excess receiving record kept strictly OUTSIDE the dispatched-quantity
 * conservation equation. It never increases `dispatchedQty` or becomes
 * sellable inventory without a separate authorized workflow.
 */
export interface ExcessReceiptDiscrepancy {
  readonly excessReceiptId: ExcessReceiptId;
  readonly discrepancyId: TransferDiscrepancyId;
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId;
  readonly position: CustodyPositionRef;
  /** Strictly positive scaled integer string (`> 0`). */
  readonly excessQty: string;
  readonly includedInDispatchedQty: false;
  readonly includedInAvailableStock: false;
  readonly requiresSeparateWorkflow: true;
  readonly evidenceRef: CustodyEvidenceRef;
  readonly recordedBy: ActorId;
  readonly recordedAt: string;
}

export interface AllocationDispositionHistoryEntry {
  readonly revision: number;
  readonly commandType: 'INITIALIZE' | 'MOVE_DISPOSITION' | 'RECORD_EXCESS';
  readonly fromBucket: DispositionBucketKey | null;
  readonly toBucket: DispositionBucketKey | null;
  readonly quantity: string;
  readonly evidenceRef: CustodyEvidenceRef;
  readonly lossApprovalPolicyRef: string | null;
  readonly actorId: ActorId;
  readonly occurredAt: string;
}

export interface AllocationDispositionSnapshot {
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId;
  readonly position: CustodyPositionRef;
  /** Strictly positive base-10 scaled integer string (`QUANTITY_SCALE = 1000`). */
  readonly dispatchedQty: string;
  readonly revision: number;
  readonly buckets: DispositionBuckets;
  /** Derived sum of inspection-pending + quarantined + rejected_pending_return. */
  readonly nonSellableReceivedQty: string;
  /** Equals `accepted`, explicitly NOT proof of sellable availability (P3.6 authoritative). */
  readonly acceptedPendingAvailabilityQty: string;
  /** Explicitly false: pure disposition never establishes sellable availability. */
  readonly sellableQtyEstablished: false;
  readonly excessDiscrepancies: readonly ExcessReceiptDiscrepancy[];
  readonly discrepancies: readonly ReceivingDiscrepancyRecord[];
  readonly history: readonly AllocationDispositionHistoryEntry[];
}

export interface TaggedDispositionSlice {
  readonly sliceId: string;
  readonly position: CustodyPositionRef;
  readonly bucket: DispositionBucketKey;
  readonly quantity: string;
}

export interface MoveDispositionCommand {
  readonly type: 'MOVE_DISPOSITION';
  readonly expectedRevision: number;
  readonly fromBucket: DispositionBucketKey;
  readonly toBucket: DispositionBucketKey;
  readonly quantity: string;
  readonly evidenceRef: CustodyEvidenceRef;
  /** Required when `toBucket === 'confirmed_loss'`. */
  readonly lossApprovalPolicyRef: string | null;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  /** Optional discrepancy record attached atomically with this disposition move. */
  readonly discrepancy?: ReceivingDiscrepancyRecord;
}

export interface RecordExcessReceiptCommand {
  readonly type: 'RECORD_EXCESS_RECEIPT';
  readonly expectedRevision: number;
  readonly excess: ExcessReceiptDiscrepancy;
  readonly actorId: ActorId;
  readonly occurredAt: string;
}

export type DispositionCommand = MoveDispositionCommand | RecordExcessReceiptCommand;

export interface DispositionTransitionSuccess {
  readonly ok: true;
  readonly snapshot: AllocationDispositionSnapshot;
  readonly sellableQtyEstablished: false;
  readonly isInventoryPosted: false;
}

export interface DispositionTransitionRejection {
  readonly ok: false;
  readonly code: CustodyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export type DispositionTransitionResult =
  | DispositionTransitionSuccess
  | DispositionTransitionRejection;

const ALLOWED_DISPOSITION_MOVES: Readonly<
  Record<DispositionBucketKey, ReadonlySet<DispositionBucketKey>>
> = Object.freeze({
  in_transit_unreceived: new Set<DispositionBucketKey>([
    'received_pending_inspection',
    'accepted',
    'quarantined',
    'rejected_pending_return',
    'returned_verified_origin',
    'confirmed_loss',
  ]),
  received_pending_inspection: new Set<DispositionBucketKey>([
    'accepted',
    'quarantined',
    'rejected_pending_return',
    'returned_verified_origin',
    'confirmed_loss',
  ]),
  quarantined: new Set<DispositionBucketKey>([
    'accepted',
    'rejected_pending_return',
    'returned_verified_origin',
    'confirmed_loss',
  ]),
  rejected_pending_return: new Set<DispositionBucketKey>([
    'returned_verified_origin',
    'confirmed_loss',
  ]),
  accepted: new Set<DispositionBucketKey>(),
  returned_verified_origin: new Set<DispositionBucketKey>(),
  confirmed_loss: new Set<DispositionBucketKey>(),
});

// ---------------------------------------------------------------------------
// F. Transfer-to-Custody Consistency Types
// ---------------------------------------------------------------------------

export interface TransferCustodyConsistencyViolation {
  readonly code: CustodyErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface TransferCustodyConsistencyInput {
  readonly transfer: TransferAggregate;
  readonly custodyChains: readonly CustodyChainSnapshot[];
  readonly dispositions: readonly AllocationDispositionSnapshot[];
  readonly activeExclusiveClaims?: readonly ExclusiveCustodyClaim[];
}

export type TransferCustodyConsistencyResult =
  | {
      readonly ok: true;
      readonly checkedAllocations: number;
      readonly conservationVerified: true;
      readonly physicalHandoverProven: boolean;
      readonly sellableAvailabilityEstablished: false;
      readonly isInventoryPosted: false;
    }
  | {
      readonly ok: false;
      readonly violations: readonly TransferCustodyConsistencyViolation[];
      readonly sellableAvailabilityEstablished: false;
      readonly isInventoryPosted: false;
    };

// ---------------------------------------------------------------------------
// Internal Strict Validation Helpers
// ---------------------------------------------------------------------------

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const STRICT_PRINTABLE_ASCII_NO_EDGE_WS = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
const ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const MAX_CODE_LENGTH = 64;
const MAX_NAME_LENGTH = 160;
const MAX_TEXT_LENGTH = 500;

const VALID_EVENT_TYPES = new Set<string>(Object.values(CUSTODY_EVENT_TYPES));
const VALID_EVIDENCE_TYPES = new Set<string>([
  'staging_slip',
  'dispatch_manifest',
  'handover_receipt',
  'vehicle_load_sheet',
  'receiving_grn',
  'inspection_report',
  'quarantine_notice',
  'return_verification',
  'loss_approval',
  'excess_report',
]);
const VALID_DISCREPANCY_TYPES = new Set<string>([
  'shortage',
  'excess',
  'damage',
  'wrong_batch',
  'expired_on_arrival',
  'rejected_quality',
]);
const VALID_DISCREPANCY_STATUSES = new Set<string>(['open', 'pending_approval', 'resolved']);
const VALID_BUCKET_KEYS = new Set<string>(DISPOSITION_BUCKET_KEYS);

const ALLOWED_VEHICLE_REF_KEYS = new Set(['tenantId', 'vehicleRefId', 'vehicleCode']);
const ALLOWED_POSITION_KEYS = new Set([
  'trackingMode',
  'transferLineId',
  'allocationId',
  'productId',
  'baseUnitId',
  'batchId',
  'expiryDate',
]);
const ALLOWED_EVIDENCE_KEYS = new Set([
  'evidenceId',
  'evidenceType',
  'referenceCode',
  'verifiedBy',
  'verifiedAt',
]);
const ALLOWED_TRANSITION_INPUT_KEYS = new Set([
  'custodyRecordId',
  'chainId',
  'tenantId',
  'transferId',
  'manifestId',
  'position',
  'quantity',
  'nextLocation',
  'nextCustodian',
  'vehicleRef',
  'eventType',
  'actorId',
  'evidenceRefs',
  'occurredAt',
  'recordedAt',
  'expectedPriorSequence',
  'supersedesRecordId',
  'transferStatus',
]);
const ALLOWED_BUCKETS_KEYS = new Set<string>(DISPOSITION_BUCKET_KEYS);
const ALLOWED_DISCREPANCY_KEYS = new Set([
  'discrepancyId',
  'tenantId',
  'transferId',
  'manifestId',
  'position',
  'discrepancyType',
  'status',
  'affectedQty',
  'evidenceRef',
  'reason',
  'recordedBy',
  'recordedAt',
  'resolutionRef',
]);
const ALLOWED_EXCESS_KEYS = new Set([
  'excessReceiptId',
  'discrepancyId',
  'tenantId',
  'transferId',
  'manifestId',
  'position',
  'excessQty',
  'includedInDispatchedQty',
  'includedInAvailableStock',
  'requiresSeparateWorkflow',
  'evidenceRef',
  'recordedBy',
  'recordedAt',
]);
const ALLOWED_MOVE_CMD_KEYS = new Set([
  'type',
  'expectedRevision',
  'fromBucket',
  'toBucket',
  'quantity',
  'evidenceRef',
  'lossApprovalPolicyRef',
  'actorId',
  'occurredAt',
  'discrepancy',
]);
const ALLOWED_EXCESS_CMD_KEYS = new Set([
  'type',
  'expectedRevision',
  'excess',
  'actorId',
  'occurredAt',
]);

function fail(
  code: CustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): CustodyDomainFailure {
  return { valid: false, code, message, ...(details ? { details } : {}) };
}

function rejectCustody(
  code: CustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): CustodyTransitionRejection {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function rejectDisposition(
  code: CustodyErrorCode,
  message: string,
  details?: Readonly<Record<string, string | number | boolean | null>>,
): DispositionTransitionRejection {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (Object.getPrototypeOf(raw) === Object.prototype || Object.getPrototypeOf(raw) === null)
  );
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): CustodyDomainFailure | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return fail(
        CustodyErrorCode.UnknownField,
        `Unexpected field "${key}" in ${context}.`,
        { field: key, context },
      );
    }
  }
  return null;
}

function validateStrictId(raw: unknown, fieldName: string): CustodyValidationResult<string> {
  const res = validateBatchIdentifierStrict(raw, fieldName);
  if (!res.valid) {
    return fail(CustodyErrorCode.ValidationError, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function validateText(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): CustodyValidationResult<string> {
  if (typeof raw !== 'string') {
    return fail(CustodyErrorCode.ValidationError, `${fieldName} must be a non-empty string.`, {
      field: fieldName,
    });
  }
  if (raw.length === 0 || raw !== raw.trim()) {
    return fail(
      CustodyErrorCode.ValidationError,
      `${fieldName} cannot be empty or contain leading/trailing whitespace.`,
      { field: fieldName },
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    return fail(
      CustodyErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
      { field: fieldName },
    );
  }
  if (raw.length > maxLength) {
    return fail(
      CustodyErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${maxLength}.`,
      { field: fieldName, maxLength },
    );
  }
  return { valid: true, value: raw };
}

function validateCode(raw: unknown, fieldName: string): CustodyValidationResult<string> {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > MAX_CODE_LENGTH ||
    !STRICT_PRINTABLE_ASCII_NO_EDGE_WS.test(raw)
  ) {
    return fail(
      CustodyErrorCode.ValidationError,
      `${fieldName} must be 1–${MAX_CODE_LENGTH} printable ASCII characters without leading/trailing whitespace or control characters.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validateTimestamp(raw: unknown, fieldName: string): CustodyValidationResult<string> {
  if (typeof raw !== 'string' || !ISO_DATETIME_PATTERN.test(raw) || Number.isNaN(Date.parse(raw))) {
    return fail(
      CustodyErrorCode.ValidationError,
      `${fieldName} must be a valid ISO-8601 timestamp with timezone offset or Z.`,
      { field: fieldName },
    );
  }
  return { valid: true, value: raw };
}

function validatePositiveScaledQty(
  raw: unknown,
  fieldName: string,
): CustodyValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    const code =
      res.code === 'QUANTITY_OVERFLOW'
        ? CustodyErrorCode.QuantityOverflow
        : CustodyErrorCode.QuantityInvalid;
    return fail(code, res.message, { field: fieldName });
  }
  if (res.value <= 0n) {
    return fail(
      CustodyErrorCode.QuantityInvalid,
      `${fieldName} must be strictly positive (> 0).`,
      { field: fieldName },
    );
  }
  return { valid: true, value: res.value };
}

function validateNonNegativeScaledQty(
  raw: unknown,
  fieldName: string,
): CustodyValidationResult<ScaledQuantity> {
  const res = parseInventoryScaledQuantity(raw, { allowNegative: false, fieldName });
  if (!res.valid) {
    const code =
      res.code === 'QUANTITY_OVERFLOW'
        ? CustodyErrorCode.QuantityOverflow
        : CustodyErrorCode.QuantityInvalid;
    return fail(code, res.message, { field: fieldName });
  }
  return { valid: true, value: res.value };
}

function checkedAddQty(
  a: ScaledQuantity,
  b: ScaledQuantity,
  context: string,
): CustodyValidationResult<ScaledQuantity> {
  const sum = addQuantity(a, b);
  if (sum > MAX_INVENTORY_SCALED_QUANTITY || sum < -MAX_INVENTORY_SCALED_QUANTITY) {
    return fail(
      CustodyErrorCode.QuantityOverflow,
      `${context} exceeds supported 64-bit scaled quantity range.`,
      { context },
    );
  }
  return { valid: true, value: sum };
}

/** Deterministic key including transferLineId, allocationId, productId, trackingMode & batchId. */
export function buildCustodyAllocationKey(pos: CustodyPositionRef): string {
  return JSON.stringify([
    pos.transferLineId,
    pos.allocationId,
    pos.productId,
    pos.trackingMode,
    pos.batchId,
  ]);
}

/** Deterministic line+product+batch key (for matching P3.7.2-A dispatched lines). */
export function buildDispatchedPositionKey(
  lineId: string,
  trackingMode: TransferTrackingMode,
  batchId: string | null,
): string {
  return JSON.stringify([lineId, trackingMode, batchId]);
}

function positionsEqual(a: CustodyPositionRef, b: CustodyPositionRef): boolean {
  return (
    a.trackingMode === b.trackingMode &&
    a.transferLineId === b.transferLineId &&
    a.allocationId === b.allocationId &&
    a.productId === b.productId &&
    a.baseUnitId === b.baseUnitId &&
    a.batchId === b.batchId &&
    a.expiryDate === b.expiryDate
  );
}

function locationsEqual(a: CustodyPhysicalLocation, b: CustodyPhysicalLocation): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'origin_warehouse':
    case 'destination_warehouse': {
      const bb = b as OriginWarehouseLocation | DestinationWarehouseLocation;
      return a.warehouse.tenantId === bb.warehouse.tenantId && a.warehouse.warehouseId === bb.warehouse.warehouseId;
    }
    case 'in_transit': {
      const bb = b as InTransitLocation;
      return a.tenantId === bb.tenantId && a.transitRefId === bb.transitRefId && a.manifestId === bb.manifestId;
    }
    case 'vehicle': {
      const bb = b as VehicleLocation;
      return a.tenantId === bb.tenantId && a.vehicleRefId === bb.vehicleRefId && a.vehicleCode === bb.vehicleCode;
    }
    case 'receiving_inspection': {
      const bb = b as ReceivingInspectionLocation;
      return a.warehouse.tenantId === bb.warehouse.tenantId && a.warehouse.warehouseId === bb.warehouse.warehouseId && a.bayCode === bb.bayCode;
    }
    case 'quarantine': {
      const bb = b as QuarantineLocation;
      return a.warehouse.tenantId === bb.warehouse.tenantId && a.warehouse.warehouseId === bb.warehouse.warehouseId && a.zoneCode === bb.zoneCode;
    }
  }
}

function custodiansEqual(a: ResponsibleCustodian, b: ResponsibleCustodian): boolean {
  return (
    a.kind === b.kind &&
    a.tenantId === b.tenantId &&
    a.custodianRefId === b.custodianRefId &&
    a.actorId === b.actorId
  );
}

function getLocationTenantId(loc: CustodyPhysicalLocation): TenantId {
  switch (loc.kind) {
    case 'origin_warehouse':
    case 'destination_warehouse':
    case 'receiving_inspection':
    case 'quarantine':
      return loc.warehouse.tenantId;
    case 'in_transit':
    case 'vehicle':
      return loc.tenantId;
  }
}

// ---------------------------------------------------------------------------
// Public Structural Validators
// ---------------------------------------------------------------------------

export function validateVehicleCustodyReference(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyValidationResult<VehicleCustodyReference> {
  if (!isPlainObject(raw)) {
    return fail(
      CustodyErrorCode.VehicleIdentityConfusion,
      'vehicleRef must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_VEHICLE_REF_KEYS, 'VehicleCustodyReference');
  if (unknownErr) return unknownErr;

  const tenantRes = validateStrictId(raw.tenantId, 'vehicleRef.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (expectedTenantId && tenantRes.value !== expectedTenantId) {
    return fail(
      CustodyErrorCode.TenantMismatch,
      'vehicleRef tenantId does not match expected tenant scope.',
    );
  }
  const idRes = validateStrictId(raw.vehicleRefId, 'vehicleRef.vehicleRefId');
  if (!idRes.valid) return fail(CustodyErrorCode.VehicleIdentityConfusion, idRes.message);
  const codeRes = validateCode(raw.vehicleCode, 'vehicleRef.vehicleCode');
  if (!codeRes.valid) return fail(CustodyErrorCode.VehicleIdentityConfusion, codeRes.message);

  return {
    valid: true,
    value: Object.freeze({
      tenantId: tenantRes.value as TenantId,
      vehicleRefId: asVehicleRefId(idRes.value),
      vehicleCode: codeRes.value,
    }),
  };
}

export function validateCustodyPhysicalLocation(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyValidationResult<CustodyPhysicalLocation> {
  if (!isPlainObject(raw)) {
    return fail(CustodyErrorCode.InvalidLocation, 'Physical location must be a plain object.');
  }
  const kind = raw.kind;

  if (kind === 'origin_warehouse' || kind === 'destination_warehouse') {
    const unknownErr = assertAllowedKeys(raw, new Set(['kind', 'warehouse']), `location(${kind})`);
    if (unknownErr) return unknownErr;
    const whRes = validateWarehouseAttributionRef(raw.warehouse);
    if (!whRes.valid) {
      return fail(CustodyErrorCode.InvalidLocation, `location.warehouse: ${whRes.message}`);
    }
    if (expectedTenantId && whRes.value.tenantId !== expectedTenantId) {
      return fail(
        CustodyErrorCode.TenantMismatch,
        'Physical location warehouse tenantId does not match expected tenant scope.',
      );
    }
    return {
      valid: true,
      value: Object.freeze({ kind, warehouse: whRes.value }),
    };
  }

  if (kind === 'in_transit') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'tenantId', 'transitRefId', 'manifestId']),
      'location(in_transit)',
    );
    if (unknownErr) return unknownErr;
    const tenantRes = validateStrictId(raw.tenantId, 'location.tenantId');
    if (!tenantRes.valid) return tenantRes;
    if (expectedTenantId && tenantRes.value !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'in_transit location tenantId mismatch.');
    }
    const transitRes = validateStrictId(raw.transitRefId, 'location.transitRefId');
    if (!transitRes.valid) return fail(CustodyErrorCode.InvalidLocation, transitRes.message);
    const manRes = validateStrictId(raw.manifestId, 'location.manifestId');
    if (!manRes.valid) return fail(CustodyErrorCode.ManifestMismatch, manRes.message);
    return {
      valid: true,
      value: Object.freeze({
        kind: 'in_transit',
        tenantId: tenantRes.value as TenantId,
        transitRefId: asTransitRefId(transitRes.value),
        manifestId: asDispatchManifestId(manRes.value),
      }),
    };
  }

  if (kind === 'vehicle') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'tenantId', 'vehicleRefId', 'vehicleCode']),
      'location(vehicle)',
    );
    if (unknownErr) return unknownErr;
    const tenantRes = validateStrictId(raw.tenantId, 'location.tenantId');
    if (!tenantRes.valid) return tenantRes;
    if (expectedTenantId && tenantRes.value !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'vehicle location tenantId mismatch.');
    }
    const vehRes = validateStrictId(raw.vehicleRefId, 'location.vehicleRefId');
    if (!vehRes.valid) {
      return fail(
        CustodyErrorCode.VehicleIdentityConfusion,
        'Vehicle location requires a valid vehicleRefId.',
      );
    }
    const codeRes = validateCode(raw.vehicleCode, 'location.vehicleCode');
    if (!codeRes.valid) return fail(CustodyErrorCode.VehicleIdentityConfusion, codeRes.message);
    return {
      valid: true,
      value: Object.freeze({
        kind: 'vehicle',
        tenantId: tenantRes.value as TenantId,
        vehicleRefId: asVehicleRefId(vehRes.value),
        vehicleCode: codeRes.value,
      }),
    };
  }

  if (kind === 'receiving_inspection') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'warehouse', 'bayCode']),
      'location(receiving_inspection)',
    );
    if (unknownErr) return unknownErr;
    const whRes = validateWarehouseAttributionRef(raw.warehouse);
    if (!whRes.valid) {
      return fail(CustodyErrorCode.InvalidLocation, `location.warehouse: ${whRes.message}`);
    }
    if (expectedTenantId && whRes.value.tenantId !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'receiving_inspection tenantId mismatch.');
    }
    let bayCode: string | null = null;
    if (raw.bayCode !== null) {
      const bayRes = validateCode(raw.bayCode, 'location.bayCode');
      if (!bayRes.valid) return bayRes;
      bayCode = bayRes.value;
    }
    return {
      valid: true,
      value: Object.freeze({ kind: 'receiving_inspection', warehouse: whRes.value, bayCode }),
    };
  }

  if (kind === 'quarantine') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'warehouse', 'zoneCode']),
      'location(quarantine)',
    );
    if (unknownErr) return unknownErr;
    const whRes = validateWarehouseAttributionRef(raw.warehouse);
    if (!whRes.valid) {
      return fail(CustodyErrorCode.InvalidLocation, `location.warehouse: ${whRes.message}`);
    }
    if (expectedTenantId && whRes.value.tenantId !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'quarantine location tenantId mismatch.');
    }
    let zoneCode: string | null = null;
    if (raw.zoneCode !== null) {
      const zoneRes = validateCode(raw.zoneCode, 'location.zoneCode');
      if (!zoneRes.valid) return zoneRes;
      zoneCode = zoneRes.value;
    }
    return {
      valid: true,
      value: Object.freeze({ kind: 'quarantine', warehouse: whRes.value, zoneCode }),
    };
  }

  return fail(
    CustodyErrorCode.InvalidLocation,
    `Unsupported physical location kind "${String(kind)}".`,
  );
}

export function validateResponsibleCustodian(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyValidationResult<ResponsibleCustodian> {
  if (!isPlainObject(raw)) {
    return fail(CustodyErrorCode.InvalidCustodian, 'Responsible custodian must be a plain object.');
  }
  const kind = raw.kind;

  // Vehicles are physical locations/references, NEVER responsible custodians.
  if (kind === 'vehicle' || 'vehicleRefId' in raw || 'vehicleCode' in raw) {
    return fail(
      CustodyErrorCode.VehicleIdentityConfusion,
      'A vehicle cannot be represented as a responsible custodian; use location(vehicle) and separate vehicleRef.',
    );
  }

  if (kind === 'human_actor') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'tenantId', 'custodianRefId', 'actorId', 'displayName']),
      'custodian(human_actor)',
    );
    if (unknownErr) return unknownErr;
    const tenantRes = validateStrictId(raw.tenantId, 'custodian.tenantId');
    if (!tenantRes.valid) return tenantRes;
    if (expectedTenantId && tenantRes.value !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'Custodian tenantId mismatch.');
    }
    const refRes = validateStrictId(raw.custodianRefId, 'custodian.custodianRefId');
    if (!refRes.valid) return fail(CustodyErrorCode.InvalidCustodian, refRes.message);
    const actorRes = validateStrictId(raw.actorId, 'custodian.actorId');
    if (!actorRes.valid) return fail(CustodyErrorCode.InvalidCustodian, actorRes.message);
    const nameRes = validateText(raw.displayName, 'custodian.displayName', MAX_NAME_LENGTH);
    if (!nameRes.valid) return fail(CustodyErrorCode.InvalidCustodian, nameRes.message);
    return {
      valid: true,
      value: Object.freeze({
        kind: 'human_actor',
        tenantId: tenantRes.value as TenantId,
        custodianRefId: asCustodianRefId(refRes.value),
        actorId: actorRes.value as ActorId,
        displayName: nameRes.value,
      }),
    };
  }

  if (kind === 'assigned_driver') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set([
        'kind',
        'tenantId',
        'custodianRefId',
        'actorId',
        'displayName',
        'driverAssignmentRef',
      ]),
      'custodian(assigned_driver)',
    );
    if (unknownErr) return unknownErr;
    const tenantRes = validateStrictId(raw.tenantId, 'custodian.tenantId');
    if (!tenantRes.valid) return tenantRes;
    if (expectedTenantId && tenantRes.value !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'Assigned driver tenantId mismatch.');
    }
    const refRes = validateStrictId(raw.custodianRefId, 'custodian.custodianRefId');
    if (!refRes.valid) return fail(CustodyErrorCode.InvalidCustodian, refRes.message);
    const actorRes = validateStrictId(raw.actorId, 'custodian.actorId');
    if (!actorRes.valid) return fail(CustodyErrorCode.InvalidCustodian, actorRes.message);
    const nameRes = validateText(raw.displayName, 'custodian.displayName', MAX_NAME_LENGTH);
    if (!nameRes.valid) return fail(CustodyErrorCode.InvalidCustodian, nameRes.message);
    const assignRes = validateStrictId(raw.driverAssignmentRef, 'custodian.driverAssignmentRef');
    if (!assignRes.valid) return fail(CustodyErrorCode.InvalidCustodian, assignRes.message);
    return {
      valid: true,
      value: Object.freeze({
        kind: 'assigned_driver',
        tenantId: tenantRes.value as TenantId,
        custodianRefId: asCustodianRefId(refRes.value),
        actorId: actorRes.value as ActorId,
        displayName: nameRes.value,
        driverAssignmentRef: assignRes.value,
      }),
    };
  }

  if (kind === 'authorized_operational_custodian') {
    const unknownErr = assertAllowedKeys(
      raw,
      new Set(['kind', 'tenantId', 'custodianRefId', 'actorId', 'displayName', 'authorityRef']),
      'custodian(authorized_operational_custodian)',
    );
    if (unknownErr) return unknownErr;
    const tenantRes = validateStrictId(raw.tenantId, 'custodian.tenantId');
    if (!tenantRes.valid) return tenantRes;
    if (expectedTenantId && tenantRes.value !== expectedTenantId) {
      return fail(CustodyErrorCode.TenantMismatch, 'Operational custodian tenantId mismatch.');
    }
    const refRes = validateStrictId(raw.custodianRefId, 'custodian.custodianRefId');
    if (!refRes.valid) return fail(CustodyErrorCode.InvalidCustodian, refRes.message);
    const actorRes = validateStrictId(raw.actorId, 'custodian.actorId');
    if (!actorRes.valid) return fail(CustodyErrorCode.InvalidCustodian, actorRes.message);
    const nameRes = validateText(raw.displayName, 'custodian.displayName', MAX_NAME_LENGTH);
    if (!nameRes.valid) return fail(CustodyErrorCode.InvalidCustodian, nameRes.message);
    const authRes = validateStrictId(raw.authorityRef, 'custodian.authorityRef');
    if (!authRes.valid) return fail(CustodyErrorCode.InvalidCustodian, authRes.message);
    return {
      valid: true,
      value: Object.freeze({
        kind: 'authorized_operational_custodian',
        tenantId: tenantRes.value as TenantId,
        custodianRefId: asCustodianRefId(refRes.value),
        actorId: actorRes.value as ActorId,
        displayName: nameRes.value,
        authorityRef: authRes.value,
      }),
    };
  }

  return fail(
    CustodyErrorCode.InvalidCustodian,
    `Unsupported responsible custodian kind "${String(kind)}".`,
  );
}

export function validateCustodyPositionRef(
  raw: unknown,
): CustodyValidationResult<CustodyPositionRef> {
  if (!isPlainObject(raw)) {
    return fail(CustodyErrorCode.BatchIdentityMismatch, 'Custody position must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_POSITION_KEYS, 'CustodyPositionRef');
  if (unknownErr) return unknownErr;

  const lineRes = validateStrictId(raw.transferLineId, 'position.transferLineId');
  if (!lineRes.valid) return lineRes;
  const allocRes = validateStrictId(raw.allocationId, 'position.allocationId');
  if (!allocRes.valid) return allocRes;
  const prodRes = validateStrictId(raw.productId, 'position.productId');
  if (!prodRes.valid) return prodRes;
  const unitRes = validateStrictId(raw.baseUnitId, 'position.baseUnitId');
  if (!unitRes.valid) return unitRes;

  if (raw.trackingMode === 'batch_tracked') {
    const batchRes = validateStrictId(raw.batchId, 'position.batchId');
    if (!batchRes.valid) {
      return fail(
        CustodyErrorCode.BatchIdentityMismatch,
        'batch_tracked custody position requires an explicit valid batchId.',
      );
    }
    let expiryDate: string | null = null;
    if (raw.expiryDate !== null) {
      const expRes = validateIsoDateOnly(raw.expiryDate, 'position.expiryDate');
      if (!expRes.valid) {
        return fail(CustodyErrorCode.ExpiryReferenceMismatch, expRes.message);
      }
      expiryDate = expRes.value;
    }
    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'batch_tracked',
        transferLineId: asTransferLineId(lineRes.value),
        allocationId: asTransferAllocationId(allocRes.value),
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: batchRes.value as BatchId,
        expiryDate,
      }),
    };
  }

  if (raw.trackingMode === 'non_batch') {
    if (raw.batchId !== null || raw.expiryDate !== null) {
      return fail(
        CustodyErrorCode.BatchIdentityMismatch,
        'non_batch custody position requires batchId: null and expiryDate: null.',
      );
    }
    return {
      valid: true,
      value: Object.freeze({
        trackingMode: 'non_batch',
        transferLineId: asTransferLineId(lineRes.value),
        allocationId: asTransferAllocationId(allocRes.value),
        productId: prodRes.value as ProductId,
        baseUnitId: unitRes.value as UnitId,
        batchId: null,
        expiryDate: null,
      }),
    };
  }

  return fail(
    CustodyErrorCode.BatchIdentityMismatch,
    'position.trackingMode must be "batch_tracked" or "non_batch".',
  );
}

export function validateCustodyEvidenceRef(
  raw: unknown,
): CustodyValidationResult<CustodyEvidenceRef> {
  if (!isPlainObject(raw)) {
    return fail(CustodyErrorCode.MissingEvidence, 'Evidence reference must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_EVIDENCE_KEYS, 'CustodyEvidenceRef');
  if (unknownErr) return unknownErr;

  const idRes = validateStrictId(raw.evidenceId, 'evidence.evidenceId');
  if (!idRes.valid) return fail(CustodyErrorCode.MissingEvidence, idRes.message);
  if (typeof raw.evidenceType !== 'string' || !VALID_EVIDENCE_TYPES.has(raw.evidenceType)) {
    return fail(
      CustodyErrorCode.MissingEvidence,
      `Unsupported custody evidenceType "${String(raw.evidenceType)}".`,
    );
  }
  const codeRes = validateCode(raw.referenceCode, 'evidence.referenceCode');
  if (!codeRes.valid) return fail(CustodyErrorCode.MissingEvidence, codeRes.message);
  const byRes = validateStrictId(raw.verifiedBy, 'evidence.verifiedBy');
  if (!byRes.valid) return fail(CustodyErrorCode.MissingEvidence, byRes.message);
  const atRes = validateTimestamp(raw.verifiedAt, 'evidence.verifiedAt');
  if (!atRes.valid) return fail(CustodyErrorCode.MissingEvidence, atRes.message);

  return {
    valid: true,
    value: Object.freeze({
      evidenceId: asCustodyEvidenceId(idRes.value),
      evidenceType: raw.evidenceType as CustodyEvidenceType,
      referenceCode: codeRes.value,
      verifiedBy: byRes.value as ActorId,
      verifiedAt: atRes.value,
    }),
  };
}

function validateEvidenceRefArray(
  raw: unknown,
  requiredTypes: readonly CustodyEvidenceType[],
): CustodyValidationResult<readonly CustodyEvidenceRef[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return fail(
      CustodyErrorCode.MissingEvidence,
      'Custody transition requires at least one valid evidence reference.',
    );
  }
  const seenIds = new Set<string>();
  const presentTypes = new Set<CustodyEvidenceType>();
  const out: CustodyEvidenceRef[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const res = validateCustodyEvidenceRef(raw[i]);
    if (!res.valid) return res;
    if (seenIds.has(res.value.evidenceId)) {
      return fail(
        CustodyErrorCode.DuplicateEvent,
        `Duplicate evidenceId "${res.value.evidenceId}" in evidenceRefs.`,
      );
    }
    seenIds.add(res.value.evidenceId);
    presentTypes.add(res.value.evidenceType);
    out.push(res.value);
  }

  for (const required of requiredTypes) {
    if (!presentTypes.has(required)) {
      return fail(
        CustodyErrorCode.MissingEvidence,
        `Missing required custody evidence type "${required}".`,
        { requiredEvidenceType: required },
      );
    }
  }

  return { valid: true, value: Object.freeze(out) };
}

function validateVehicleCustodianSeparation(
  location: CustodyPhysicalLocation,
  custodian: ResponsibleCustodian,
  vehicleRef: VehicleCustodyReference | null,
  requiresVehicleRef: boolean,
): CustodyDomainFailure | null {
  if (location.kind === 'vehicle' || requiresVehicleRef) {
    if (!vehicleRef) {
      return fail(
        CustodyErrorCode.VehicleIdentityConfusion,
        'Vehicle-based custody requires a valid separate vehicleRef.',
      );
    }
    if (location.kind === 'vehicle') {
      if (
        vehicleRef.vehicleRefId !== location.vehicleRefId ||
        vehicleRef.vehicleCode !== location.vehicleCode
      ) {
        return fail(
          CustodyErrorCode.VehicleIdentityConfusion,
          'vehicleRef does not match the vehicle physical location identity.',
        );
      }
    }
  }

  if (vehicleRef) {
    if (
      (vehicleRef.vehicleRefId as string) === (custodian.custodianRefId as string) ||
      (vehicleRef.vehicleRefId as string) === (custodian.actorId as string)
    ) {
      return fail(
        CustodyErrorCode.VehicleIdentityConfusion,
        'Vehicle identity must remain distinct from the responsible custodian identity.',
      );
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// G. Pure Deterministic Custody Lifecycle Transition Validator
// ---------------------------------------------------------------------------

/**
 * Validate and apply a proposed custody transition onto an optional prior
 * `CustodyChainSnapshot` (or `null` when staging at origin).
 *
 * Pure function:
 * - Never mutates input chain, records, or transition proposal.
 * - Never persists records or executes inventory posting.
 * - Never rewrites historical custody events.
 * - Enforces manifest finalization ≠ physical handover, vehicle ≠ driver,
 *   expectedPriorSequence match, duplicate rejection, and required evidence.
 */
export function validateCustodyTransition(
  currentChain: CustodyChainSnapshot | null,
  rawInput: ProposedCustodyTransitionInput,
): CustodyTransitionResult {
  if (!isPlainObject(rawInput)) {
    return rejectCustody(
      CustodyErrorCode.ValidationError,
      'Proposed custody transition input must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(
    rawInput as unknown as Record<string, unknown>,
    ALLOWED_TRANSITION_INPUT_KEYS,
    'ProposedCustodyTransitionInput',
  );
  if (unknownErr) return rejectCustody(unknownErr.code, unknownErr.message, unknownErr.details);

  if (rawInput.supersedesRecordId !== null) {
    return rejectCustody(
      CustodyErrorCode.HistoricalRewriteBlocked,
      'Historical custody records cannot be rewritten or superseded (supersedesRecordId must be null).',
    );
  }

  if (typeof rawInput.eventType !== 'string' || !VALID_EVENT_TYPES.has(rawInput.eventType)) {
    return rejectCustody(
      CustodyErrorCode.InvalidTransition,
      `Unsupported custody eventType "${String(rawInput.eventType)}".`,
    );
  }
  const rule = CUSTODY_TRANSITION_MATRIX[rawInput.eventType as CustodyEventType];

  const recIdRes = validateStrictId(rawInput.custodyRecordId, 'custodyRecordId');
  if (!recIdRes.valid) return rejectCustody(recIdRes.code, recIdRes.message, recIdRes.details);
  const chainIdRes = validateStrictId(rawInput.chainId, 'chainId');
  if (!chainIdRes.valid) return rejectCustody(chainIdRes.code, chainIdRes.message, chainIdRes.details);
  const tenantIdRes = validateStrictId(rawInput.tenantId, 'tenantId');
  if (!tenantIdRes.valid) return rejectCustody(tenantIdRes.code, tenantIdRes.message, tenantIdRes.details);
  const transferIdRes = validateStrictId(rawInput.transferId, 'transferId');
  if (!transferIdRes.valid) return rejectCustody(transferIdRes.code, transferIdRes.message, transferIdRes.details);
  const actorIdRes = validateStrictId(rawInput.actorId, 'actorId');
  if (!actorIdRes.valid) return rejectCustody(actorIdRes.code, actorIdRes.message, actorIdRes.details);
  const occurredAtRes = validateTimestamp(rawInput.occurredAt, 'occurredAt');
  if (!occurredAtRes.valid) return rejectCustody(occurredAtRes.code, occurredAtRes.message, occurredAtRes.details);
  const recordedAtRes = validateTimestamp(rawInput.recordedAt, 'recordedAt');
  if (!recordedAtRes.valid) return rejectCustody(recordedAtRes.code, recordedAtRes.message, recordedAtRes.details);

  if (Date.parse(recordedAtRes.value) < Date.parse(occurredAtRes.value)) {
    return rejectCustody(
      CustodyErrorCode.ValidationError,
      'recordedAt cannot precede occurredAt.',
    );
  }

  if (
    typeof rawInput.expectedPriorSequence !== 'number' ||
    !Number.isSafeInteger(rawInput.expectedPriorSequence) ||
    rawInput.expectedPriorSequence < 0
  ) {
    return rejectCustody(
      CustodyErrorCode.StaleRevision,
      'expectedPriorSequence must be a non-negative safe integer.',
    );
  }

  const posRes = validateCustodyPositionRef(rawInput.position);
  if (!posRes.valid) return rejectCustody(posRes.code, posRes.message, posRes.details);

  const qtyRes = validatePositiveScaledQty(rawInput.quantity, 'quantity');
  if (!qtyRes.valid) return rejectCustody(qtyRes.code, qtyRes.message, qtyRes.details);

  const tenantId = tenantIdRes.value as TenantId;
  const locRes = validateCustodyPhysicalLocation(rawInput.nextLocation, tenantId);
  if (!locRes.valid) return rejectCustody(locRes.code, locRes.message, locRes.details);

  const custRes = validateResponsibleCustodian(rawInput.nextCustodian, tenantId);
  if (!custRes.valid) return rejectCustody(custRes.code, custRes.message, custRes.details);

  let vehicleRef: VehicleCustodyReference | null = null;
  if (rawInput.vehicleRef !== null) {
    const vehRes = validateVehicleCustodyReference(rawInput.vehicleRef, tenantId);
    if (!vehRes.valid) return rejectCustody(vehRes.code, vehRes.message, vehRes.details);
    vehicleRef = vehRes.value;
  }

  const sepErr = validateVehicleCustodianSeparation(
    locRes.value,
    custRes.value,
    vehicleRef,
    rule.requiresVehicleRef,
  );
  if (sepErr) return rejectCustody(sepErr.code, sepErr.message, sepErr.details);

  let manifestId: DispatchManifestId | null = null;
  if (rawInput.manifestId !== null) {
    const manRes = validateStrictId(rawInput.manifestId, 'manifestId');
    if (!manRes.valid) return rejectCustody(CustodyErrorCode.ManifestMismatch, manRes.message);
    manifestId = asDispatchManifestId(manRes.value);
  }

  if (rule.requiresManifestId && manifestId === null) {
    return rejectCustody(
      CustodyErrorCode.ManifestMismatch,
      `Event "${rule.eventType}" requires a non-null manifestId.`,
    );
  }
  if (locRes.value.kind === 'in_transit' && locRes.value.manifestId !== manifestId) {
    return rejectCustody(
      CustodyErrorCode.ManifestMismatch,
      'in_transit location manifestId must match custody event manifestId.',
    );
  }

  if (locRes.value.kind !== rule.requiredLocationKind) {
    return rejectCustody(
      CustodyErrorCode.InvalidLocation,
      `Event "${rule.eventType}" requires physical location kind "${rule.requiredLocationKind}", got "${locRes.value.kind}".`,
    );
  }

  if (rawInput.transferStatus !== undefined) {
    if (!rule.allowedTransferStatuses.includes(rawInput.transferStatus)) {
      const code =
        rawInput.transferStatus === TransferLifecycleStatus.Dispatched &&
        rule.eventType === CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER
          ? CustodyErrorCode.HandoverRequired
          : CustodyErrorCode.TransferConsistencyViolation;
      return rejectCustody(
        code,
        `Custody event "${rule.eventType}" is incompatible with transfer status "${rawInput.transferStatus}".`,
      );
    }
  }

  const evRes = validateEvidenceRefArray(rawInput.evidenceRefs, rule.requiredEvidenceTypes);
  if (!evRes.valid) return rejectCustody(evRes.code, evRes.message, evRes.details);

  // Chain continuity, sequence, duplicate, and transition checks.
  if (currentChain === null) {
    if (rule.eventType !== CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED) {
      return rejectCustody(
        rule.eventType === CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER
          ? CustodyErrorCode.HandoverRequired
          : CustodyErrorCode.InvalidTransition,
        `Initial custody event must be "${CUSTODY_EVENT_TYPES.WAREHOUSE_STAGED}", got "${rule.eventType}".`,
      );
    }
    if (rawInput.expectedPriorSequence !== 0) {
      return rejectCustody(
        CustodyErrorCode.StaleRevision,
        `Initial custody event requires expectedPriorSequence 0, got ${rawInput.expectedPriorSequence}.`,
      );
    }
  } else {
    if (currentChain.chainId !== chainIdRes.value) {
      return rejectCustody(CustodyErrorCode.ValidationError, 'chainId does not match current chain.');
    }
    if (currentChain.tenantId !== tenantId) {
      return rejectCustody(CustodyErrorCode.TenantMismatch, 'Custody chain tenantId mismatch.');
    }
    if (currentChain.transferId !== transferIdRes.value) {
      return rejectCustody(
        CustodyErrorCode.ValidationError,
        'transferId does not match current custody chain.',
      );
    }
    if (!positionsEqual(currentChain.position, posRes.value)) {
      return rejectCustody(
        CustodyErrorCode.BatchIdentityMismatch,
        'Custody event position/batch/expiry does not match current custody chain.',
      );
    }
    if (currentChain.quantity !== serializeScaledQuantity(qtyRes.value)) {
      return rejectCustody(
        CustodyErrorCode.ConservationViolation,
        'Custody handover event quantity must match the chain allocated quantity exactly.',
      );
    }
    if (currentChain.manifestId !== null && manifestId !== currentChain.manifestId) {
      return rejectCustody(
        CustodyErrorCode.ManifestMismatch,
        `manifestId "${String(manifestId)}" does not match chain manifestId "${currentChain.manifestId}".`,
      );
    }
    if (currentChain.records.some((r) => r.custodyRecordId === recIdRes.value)) {
      return rejectCustody(
        CustodyErrorCode.DuplicateEvent,
        `Duplicate custodyRecordId "${recIdRes.value}" already exists in custody chain.`,
      );
    }
    if (rawInput.expectedPriorSequence !== currentChain.currentSequence) {
      return rejectCustody(
        CustodyErrorCode.StaleRevision,
        `Stale expectedPriorSequence ${rawInput.expectedPriorSequence}; current sequence is ${currentChain.currentSequence}.`,
      );
    }
    if (
      currentChain.currentStage === CustodyStage.ManifestFinalized &&
      rule.eventType === CUSTODY_EVENT_TYPES.DESTINATION_RECEIVING_HANDOVER
    ) {
      return rejectCustody(
        CustodyErrorCode.HandoverRequired,
        'Dispatch manifest finalization alone does not prove physical handover; record carrier or vehicle handover first.',
      );
    }
    if (!rule.allowedFromStages.includes(currentChain.currentStage)) {
      return rejectCustody(
        CustodyErrorCode.InvalidTransition,
        `Custody event "${rule.eventType}" is not allowed from stage "${currentChain.currentStage}".`,
      );
    }
  }

  const nextSequence = (currentChain?.currentSequence ?? 0) + 1;
  const physicalHandoverProven =
    (currentChain?.physicalHandoverProven ?? false) || rule.provesPhysicalHandover;

  const record: CustodyRecord = Object.freeze({
    custodyRecordId: asCustodyRecordId(recIdRes.value),
    chainId: asCustodyChainId(chainIdRes.value),
    tenantId,
    transferId: asTransferId(transferIdRes.value),
    manifestId,
    position: posRes.value,
    quantity: serializeScaledQuantity(qtyRes.value),
    previousLocation: currentChain?.currentLocation ?? null,
    nextLocation: locRes.value,
    previousCustodian: currentChain?.currentCustodian ?? null,
    nextCustodian: custRes.value,
    vehicleRef,
    eventType: rule.eventType,
    custodyStage: rule.resultingStage,
    physicalHandoverProven,
    actorId: actorIdRes.value as ActorId,
    evidenceRefs: evRes.value,
    occurredAt: occurredAtRes.value,
    recordedAt: recordedAtRes.value,
    sequence: nextSequence,
    expectedPriorSequence: rawInput.expectedPriorSequence,
    supersedesRecordId: null,
    isPersisted: false,
    isCryptographicallyImmutable: false,
    isInventoryPosted: false,
  });

  const nextRecords = Object.freeze([...(currentChain?.records ?? []), record]);
  const nextChain: CustodyChainSnapshot = Object.freeze({
    chainId: record.chainId,
    tenantId,
    transferId: record.transferId,
    manifestId,
    position: posRes.value,
    quantity: record.quantity,
    currentStage: rule.resultingStage,
    currentSequence: nextSequence,
    currentLocation: locRes.value,
    currentCustodian: custRes.value,
    currentVehicleRef: vehicleRef,
    physicalHandoverProven,
    records: nextRecords,
    isPersisted: false,
    isCryptographicallyImmutable: false,
    isInventoryPosted: false,
  });

  return Object.freeze({
    ok: true,
    chain: nextChain,
    record,
    physicalHandoverProven,
    isPersisted: false,
    isCryptographicallyImmutable: false,
    isInventoryPosted: false,
  });
}

/**
 * Pure check ensuring no two simultaneous custodians claim exclusive custody
 * of the same physical quantity on a dispatched transfer allocation.
 */
export function validateNoExclusiveCustodyConflict(
  claims: readonly ExclusiveCustodyClaim[],
  dispatchedQtyByAllocation: ReadonlyMap<string, ScaledQuantity>,
): CustodyValidationResult<true> {
  const seenClaimIds = new Set<string>();
  const totalsByAlloc = new Map<string, ScaledQuantity>();
  const exclusiveByAlloc = new Map<string, ExclusiveCustodyClaim[]>();

  for (const claim of claims) {
    if (seenClaimIds.has(claim.claimId)) {
      return fail(
        CustodyErrorCode.DuplicateEvent,
        `Duplicate exclusive custody claimId "${claim.claimId}".`,
      );
    }
    seenClaimIds.add(claim.claimId);

    const locRes = validateCustodyPhysicalLocation(claim.location, claim.tenantId);
    if (!locRes.valid) return locRes;
    const custRes = validateResponsibleCustodian(claim.custodian, claim.tenantId);
    if (!custRes.valid) return custRes;
    const sepErr = validateVehicleCustodianSeparation(
      locRes.value,
      custRes.value,
      claim.vehicleRef,
      locRes.value.kind === 'vehicle',
    );
    if (sepErr) return sepErr;

    const qtyRes = validatePositiveScaledQty(claim.claimedQty, 'claim.claimedQty');
    if (!qtyRes.valid) return qtyRes;

    const key = buildCustodyAllocationKey(claim.position);
    const list = exclusiveByAlloc.get(key) ?? [];
    for (const existing of list) {
      if (
        existing.custodyRecordId === claim.custodyRecordId &&
        (!custodiansEqual(existing.custodian, claim.custodian) ||
          !locationsEqual(existing.location, claim.location))
      ) {
        return fail(
          CustodyErrorCode.ExclusiveClaimConflict,
          `Two custodians simultaneously claim exclusive custody record "${claim.custodyRecordId}".`,
        );
      }
    }
    list.push(claim);
    exclusiveByAlloc.set(key, list);

    const prev = totalsByAlloc.get(key) ?? asScaledQuantity(0n);
    const nextRes = checkedAddQty(prev, qtyRes.value, `exclusiveClaims(${key})`);
    if (!nextRes.valid) return nextRes;
    totalsByAlloc.set(key, nextRes.value);

    const dispatched = dispatchedQtyByAllocation.get(key);
    if (dispatched !== undefined && nextRes.value > dispatched) {
      return fail(
        CustodyErrorCode.ExclusiveClaimConflict,
        `Simultaneous exclusive custody claims exceed dispatched quantity for allocation ${key}.`,
        {
          claimedQty: serializeScaledQuantity(nextRes.value),
          dispatchedQty: serializeScaledQuantity(dispatched),
        },
      );
    }

    if (list.length > 1) {
      const distinctCustodians = new Set(list.map((c) => `${c.custodian.kind}:${c.custodian.custodianRefId}`));
      if (distinctCustodians.size > 1 && dispatched !== undefined && nextRes.value > dispatched) {
        return fail(
          CustodyErrorCode.ExclusiveClaimConflict,
          'Multiple custodians hold conflicting exclusive claims on the same physical quantity.',
        );
      }
      if (distinctCustodians.size > 1 && dispatched === undefined) {
        return fail(
          CustodyErrorCode.ExclusiveClaimConflict,
          'Multiple distinct custodians claim exclusive custody of the same allocation without dispatched quantity proof.',
        );
      }
    }
  }

  return { valid: true, value: true };
}

// ---------------------------------------------------------------------------
// H. Discrepancy & Quantity Conservation Model (7 Exclusive Buckets)
// ---------------------------------------------------------------------------

export function validateReceivingDiscrepancyRecord(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyValidationResult<ReceivingDiscrepancyRecord> {
  if (!isPlainObject(raw)) {
    return fail(CustodyErrorCode.DiscrepancyInvalid, 'Discrepancy record must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_DISCREPANCY_KEYS, 'ReceivingDiscrepancyRecord');
  if (unknownErr) return unknownErr;

  const discIdRes = validateStrictId(raw.discrepancyId, 'discrepancy.discrepancyId');
  if (!discIdRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, discIdRes.message);
  const tenantRes = validateStrictId(raw.tenantId, 'discrepancy.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (expectedTenantId && tenantRes.value !== expectedTenantId) {
    return fail(CustodyErrorCode.TenantMismatch, 'Discrepancy tenantId mismatch.');
  }
  const trfRes = validateStrictId(raw.transferId, 'discrepancy.transferId');
  if (!trfRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, trfRes.message);
  const manRes = validateStrictId(raw.manifestId, 'discrepancy.manifestId');
  if (!manRes.valid) return fail(CustodyErrorCode.ManifestMismatch, manRes.message);
  const posRes = validateCustodyPositionRef(raw.position);
  if (!posRes.valid) return posRes;

  if (typeof raw.discrepancyType !== 'string' || !VALID_DISCREPANCY_TYPES.has(raw.discrepancyType)) {
    return fail(
      CustodyErrorCode.DiscrepancyInvalid,
      `Unsupported discrepancyType "${String(raw.discrepancyType)}".`,
    );
  }
  if (typeof raw.status !== 'string' || !VALID_DISCREPANCY_STATUSES.has(raw.status)) {
    return fail(
      CustodyErrorCode.DiscrepancyInvalid,
      `Unsupported discrepancy status "${String(raw.status)}".`,
    );
  }
  const qtyRes = validateNonNegativeScaledQty(raw.affectedQty, 'discrepancy.affectedQty');
  if (!qtyRes.valid) return qtyRes;
  const evRes = validateCustodyEvidenceRef(raw.evidenceRef);
  if (!evRes.valid) return evRes;
  const reasonRes = validateText(raw.reason, 'discrepancy.reason', MAX_TEXT_LENGTH);
  if (!reasonRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, reasonRes.message);
  const byRes = validateStrictId(raw.recordedBy, 'discrepancy.recordedBy');
  if (!byRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, byRes.message);
  const atRes = validateTimestamp(raw.recordedAt, 'discrepancy.recordedAt');
  if (!atRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, atRes.message);

  let resolutionRef: string | null = null;
  if (raw.resolutionRef !== null) {
    const resRefRes = validateStrictId(raw.resolutionRef, 'discrepancy.resolutionRef');
    if (!resRefRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, resRefRes.message);
    resolutionRef = resRefRes.value;
  }
  if (raw.status === 'resolved' && resolutionRef === null) {
    return fail(
      CustodyErrorCode.DiscrepancyInvalid,
      'Resolved discrepancy requires a non-null resolutionRef.',
    );
  }

  return {
    valid: true,
    value: Object.freeze({
      discrepancyId: asTransferDiscrepancyId(discIdRes.value),
      tenantId: tenantRes.value as TenantId,
      transferId: asTransferId(trfRes.value),
      manifestId: asDispatchManifestId(manRes.value),
      position: posRes.value,
      discrepancyType: raw.discrepancyType as ReceivingDiscrepancyType,
      status: raw.status as ReceivingDiscrepancyStatus,
      affectedQty: serializeScaledQuantity(qtyRes.value),
      evidenceRef: evRes.value,
      reason: reasonRes.value,
      recordedBy: byRes.value as ActorId,
      recordedAt: atRes.value,
      resolutionRef,
    }),
  };
}

export function validateExcessReceiptDiscrepancy(
  raw: unknown,
  expectedTenantId?: TenantId,
): CustodyValidationResult<ExcessReceiptDiscrepancy> {
  if (!isPlainObject(raw)) {
    return fail(
      CustodyErrorCode.ExcessSeparationViolation,
      'ExcessReceiptDiscrepancy must be a plain object.',
    );
  }
  const unknownErr = assertAllowedKeys(raw, ALLOWED_EXCESS_KEYS, 'ExcessReceiptDiscrepancy');
  if (unknownErr) return unknownErr;

  if (
    raw.includedInDispatchedQty !== false ||
    raw.includedInAvailableStock !== false ||
    raw.requiresSeparateWorkflow !== true
  ) {
    return fail(
      CustodyErrorCode.ExcessSeparationViolation,
      'Excess receiving must remain outside dispatched quantity and available stock, requiring a separate workflow.',
    );
  }

  const exIdRes = validateStrictId(raw.excessReceiptId, 'excess.excessReceiptId');
  if (!exIdRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, exIdRes.message);
  const discIdRes = validateStrictId(raw.discrepancyId, 'excess.discrepancyId');
  if (!discIdRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, discIdRes.message);
  const tenantRes = validateStrictId(raw.tenantId, 'excess.tenantId');
  if (!tenantRes.valid) return tenantRes;
  if (expectedTenantId && tenantRes.value !== expectedTenantId) {
    return fail(CustodyErrorCode.TenantMismatch, 'Excess discrepancy tenantId mismatch.');
  }
  const trfRes = validateStrictId(raw.transferId, 'excess.transferId');
  if (!trfRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, trfRes.message);
  const manRes = validateStrictId(raw.manifestId, 'excess.manifestId');
  if (!manRes.valid) return fail(CustodyErrorCode.ManifestMismatch, manRes.message);
  const posRes = validateCustodyPositionRef(raw.position);
  if (!posRes.valid) return posRes;
  const qtyRes = validatePositiveScaledQty(raw.excessQty, 'excess.excessQty');
  if (!qtyRes.valid) return qtyRes;
  const evRes = validateCustodyEvidenceRef(raw.evidenceRef);
  if (!evRes.valid) return evRes;
  if (evRes.value.evidenceType !== 'excess_report') {
    return fail(
      CustodyErrorCode.MissingEvidence,
      'Excess receiving requires evidenceType "excess_report".',
    );
  }
  const byRes = validateStrictId(raw.recordedBy, 'excess.recordedBy');
  if (!byRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, byRes.message);
  const atRes = validateTimestamp(raw.recordedAt, 'excess.recordedAt');
  if (!atRes.valid) return fail(CustodyErrorCode.DiscrepancyInvalid, atRes.message);

  return {
    valid: true,
    value: Object.freeze({
      excessReceiptId: asExcessReceiptId(exIdRes.value),
      discrepancyId: asTransferDiscrepancyId(discIdRes.value),
      tenantId: tenantRes.value as TenantId,
      transferId: asTransferId(trfRes.value),
      manifestId: asDispatchManifestId(manRes.value),
      position: posRes.value,
      excessQty: serializeScaledQuantity(qtyRes.value),
      includedInDispatchedQty: false,
      includedInAvailableStock: false,
      requiresSeparateWorkflow: true,
      evidenceRef: evRes.value,
      recordedBy: byRes.value as ActorId,
      recordedAt: atRes.value,
    }),
  };
}

function parseAndSumBuckets(
  rawBuckets: unknown,
): CustodyValidationResult<{
  readonly parsed: Readonly<Record<DispositionBucketKey, ScaledQuantity>>;
  readonly total: ScaledQuantity;
  readonly nonSellableReceivedQty: ScaledQuantity;
  readonly acceptedQty: ScaledQuantity;
}> {
  if (!isPlainObject(rawBuckets)) {
    return fail(CustodyErrorCode.ConservationViolation, 'buckets must be a plain object.');
  }
  const unknownErr = assertAllowedKeys(rawBuckets, ALLOWED_BUCKETS_KEYS, 'DispositionBuckets');
  if (unknownErr) return unknownErr;

  const parsed = {} as Record<DispositionBucketKey, ScaledQuantity>;
  let total = asScaledQuantity(0n);

  for (const key of DISPOSITION_BUCKET_KEYS) {
    const qtyRes = validateNonNegativeScaledQty(rawBuckets[key], `buckets.${key}`);
    if (!qtyRes.valid) return qtyRes;
    parsed[key] = qtyRes.value;
    const sumRes = checkedAddQty(total, qtyRes.value, `sum(buckets.${key})`);
    if (!sumRes.valid) return sumRes;
    total = sumRes.value;
  }

  const ns1 = checkedAddQty(
    parsed.received_pending_inspection,
    parsed.quarantined,
    'nonSellableReceivedQty',
  );
  if (!ns1.valid) return ns1;
  const ns2 = checkedAddQty(ns1.value, parsed.rejected_pending_return, 'nonSellableReceivedQty');
  if (!ns2.valid) return ns2;

  return {
    valid: true,
    value: {
      parsed,
      total,
      nonSellableReceivedQty: ns2.value,
      acceptedQty: parsed.accepted,
    },
  };
}

function freezeBuckets(
  parsed: Readonly<Record<DispositionBucketKey, ScaledQuantity>>,
): DispositionBuckets {
  return Object.freeze({
    in_transit_unreceived: serializeScaledQuantity(parsed.in_transit_unreceived),
    received_pending_inspection: serializeScaledQuantity(parsed.received_pending_inspection),
    accepted: serializeScaledQuantity(parsed.accepted),
    quarantined: serializeScaledQuantity(parsed.quarantined),
    rejected_pending_return: serializeScaledQuantity(parsed.rejected_pending_return),
    returned_verified_origin: serializeScaledQuantity(parsed.returned_verified_origin),
    confirmed_loss: serializeScaledQuantity(parsed.confirmed_loss),
  });
}

/**
 * Initialize a conserved disposition snapshot for a freshly dispatched
 * transfer allocation: 100% starts in `in_transit_unreceived`.
 */
export function createInitialAllocationDisposition(input: {
  readonly tenantId: TenantId;
  readonly transferId: TransferId;
  readonly manifestId: DispatchManifestId;
  readonly position: CustodyPositionRef;
  readonly dispatchedQty: string;
  readonly evidenceRef: CustodyEvidenceRef;
  readonly actorId: ActorId;
  readonly occurredAt: string;
}): CustodyValidationResult<AllocationDispositionSnapshot> {
  const tenantRes = validateStrictId(input.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;
  const trfRes = validateStrictId(input.transferId, 'transferId');
  if (!trfRes.valid) return trfRes;
  const manRes = validateStrictId(input.manifestId, 'manifestId');
  if (!manRes.valid) return fail(CustodyErrorCode.ManifestMismatch, manRes.message);
  const posRes = validateCustodyPositionRef(input.position);
  if (!posRes.valid) return posRes;
  const qtyRes = validatePositiveScaledQty(input.dispatchedQty, 'dispatchedQty');
  if (!qtyRes.valid) return qtyRes;
  const evRes = validateCustodyEvidenceRef(input.evidenceRef);
  if (!evRes.valid) return evRes;
  const actorRes = validateStrictId(input.actorId, 'actorId');
  if (!actorRes.valid) return actorRes;
  const atRes = validateTimestamp(input.occurredAt, 'occurredAt');
  if (!atRes.valid) return atRes;

  const dispatchedStr = serializeScaledQuantity(qtyRes.value);
  const buckets: DispositionBuckets = Object.freeze({
    in_transit_unreceived: dispatchedStr,
    received_pending_inspection: '0',
    accepted: '0',
    quarantined: '0',
    rejected_pending_return: '0',
    returned_verified_origin: '0',
    confirmed_loss: '0',
  });

  const historyEntry: AllocationDispositionHistoryEntry = Object.freeze({
    revision: 1,
    commandType: 'INITIALIZE',
    fromBucket: null,
    toBucket: 'in_transit_unreceived',
    quantity: dispatchedStr,
    evidenceRef: evRes.value,
    lossApprovalPolicyRef: null,
    actorId: actorRes.value as ActorId,
    occurredAt: atRes.value,
  });

  return {
    valid: true,
    value: Object.freeze({
      tenantId: tenantRes.value as TenantId,
      transferId: asTransferId(trfRes.value),
      manifestId: asDispatchManifestId(manRes.value),
      position: posRes.value,
      dispatchedQty: dispatchedStr,
      revision: 1,
      buckets,
      nonSellableReceivedQty: '0',
      acceptedPendingAvailabilityQty: '0',
      sellableQtyEstablished: false,
      excessDiscrepancies: Object.freeze([]),
      discrepancies: Object.freeze([]),
      history: Object.freeze([historyEntry]),
    }),
  };
}

/**
 * Strictly validate an `AllocationDispositionSnapshot` including exact BigInt
 * conservation equation, non-sellable invariants, and excess separation.
 */
export function validateAllocationDispositionSnapshot(
  raw: AllocationDispositionSnapshot,
): CustodyValidationResult<AllocationDispositionSnapshot> {
  if (!isPlainObject(raw)) {
    return fail(
      CustodyErrorCode.ConservationViolation,
      'AllocationDispositionSnapshot must be a plain object.',
    );
  }
  if (raw.sellableQtyEstablished !== false) {
    return fail(
      CustodyErrorCode.SellableAvailabilityViolation,
      'Disposition snapshot must have sellableQtyEstablished: false (P3.6 availability remains authoritative).',
    );
  }

  const tenantRes = validateStrictId(raw.tenantId, 'tenantId');
  if (!tenantRes.valid) return tenantRes;
  const tenantId = tenantRes.value as TenantId;
  const trfRes = validateStrictId(raw.transferId, 'transferId');
  if (!trfRes.valid) return trfRes;
  const manRes = validateStrictId(raw.manifestId, 'manifestId');
  if (!manRes.valid) return fail(CustodyErrorCode.ManifestMismatch, manRes.message);
  const posRes = validateCustodyPositionRef(raw.position);
  if (!posRes.valid) return posRes;
  const dispatchedRes = validatePositiveScaledQty(raw.dispatchedQty, 'dispatchedQty');
  if (!dispatchedRes.valid) return dispatchedRes;

  if (typeof raw.revision !== 'number' || !Number.isSafeInteger(raw.revision) || raw.revision < 1) {
    return fail(CustodyErrorCode.StaleRevision, 'revision must be a positive safe integer (>= 1).');
  }

  const bucketRes = parseAndSumBuckets(raw.buckets);
  if (!bucketRes.valid) return bucketRes;

  // Core mathematical invariant: Dispatched Qty === Sum(all 7 mutually exclusive buckets).
  if (bucketRes.value.total !== dispatchedRes.value) {
    return fail(
      CustodyErrorCode.ConservationViolation,
      'Quantity conservation violated: sum of all disposition buckets does not equal dispatchedQty.',
      {
        dispatchedQty: serializeScaledQuantity(dispatchedRes.value),
        bucketSum: serializeScaledQuantity(bucketRes.value.total),
      },
    );
  }

  const expectedNonSellable = serializeScaledQuantity(bucketRes.value.nonSellableReceivedQty);
  if (raw.nonSellableReceivedQty !== expectedNonSellable) {
    return fail(
      CustodyErrorCode.SellableAvailabilityViolation,
      'nonSellableReceivedQty must equal received_pending_inspection + quarantined + rejected_pending_return.',
    );
  }
  const expectedAccepted = serializeScaledQuantity(bucketRes.value.acceptedQty);
  if (raw.acceptedPendingAvailabilityQty !== expectedAccepted) {
    return fail(
      CustodyErrorCode.SellableAvailabilityViolation,
      'acceptedPendingAvailabilityQty must equal buckets.accepted.',
    );
  }

  for (const ex of raw.excessDiscrepancies) {
    const exRes = validateExcessReceiptDiscrepancy(ex, tenantId);
    if (!exRes.valid) return exRes;
    if (!positionsEqual(exRes.value.position, posRes.value)) {
      return fail(
        CustodyErrorCode.BatchIdentityMismatch,
        'Excess receiving discrepancy position/batch does not match allocation position.',
      );
    }
    if (exRes.value.manifestId !== manRes.value || exRes.value.transferId !== trfRes.value) {
      return fail(
        CustodyErrorCode.ManifestMismatch,
        'Excess receiving discrepancy transfer/manifest does not match allocation.',
      );
    }
  }

  for (const d of raw.discrepancies) {
    const dRes = validateReceivingDiscrepancyRecord(d, tenantId);
    if (!dRes.valid) return dRes;
    if (!positionsEqual(dRes.value.position, posRes.value)) {
      return fail(
        CustodyErrorCode.BatchIdentityMismatch,
        'Discrepancy record position/batch does not match allocation position.',
      );
    }
  }

  // Enforce evidence requirements for returned_verified_origin and confirmed_loss.
  if (bucketRes.value.parsed.returned_verified_origin > 0n) {
    const hasVerifiedReturn = raw.history.some(
      (h) =>
        h.toBucket === 'returned_verified_origin' &&
        h.evidenceRef.evidenceType === 'return_verification',
    );
    if (!hasVerifiedReturn) {
      return fail(
        CustodyErrorCode.UnverifiedReturnBlocked,
        'returned_verified_origin > 0 requires explicit return_verification evidence.',
      );
    }
  }
  if (bucketRes.value.parsed.confirmed_loss > 0n) {
    const hasApprovedLoss = raw.history.some(
      (h) =>
        h.toBucket === 'confirmed_loss' &&
        h.evidenceRef.evidenceType === 'loss_approval' &&
        h.lossApprovalPolicyRef !== null &&
        h.lossApprovalPolicyRef.trim().length > 0,
    );
    if (!hasApprovedLoss) {
      return fail(
        CustodyErrorCode.UnapprovedLossBlocked,
        'confirmed_loss > 0 requires explicit loss_approval evidence and approved lossApprovalPolicyRef.',
      );
    }
  }

  return { valid: true, value: raw };
}

/**
 * Pure double-counting & mutual-exclusivity validator over tagged physical slices.
 * Rejects any `sliceId` assigned to more than one bucket (or duplicated in the same bucket).
 */
export function validateDispositionUnitAssignments(
  expectedPosition: CustodyPositionRef,
  dispatchedQty: string,
  slices: readonly TaggedDispositionSlice[],
): CustodyValidationResult<DispositionBuckets> {
  const posRes = validateCustodyPositionRef(expectedPosition);
  if (!posRes.valid) return posRes;
  const dispRes = validatePositiveScaledQty(dispatchedQty, 'dispatchedQty');
  if (!dispRes.valid) return dispRes;

  const seenSliceIds = new Map<string, DispositionBucketKey>();
  const totals: Record<DispositionBucketKey, ScaledQuantity> = {
    in_transit_unreceived: asScaledQuantity(0n),
    received_pending_inspection: asScaledQuantity(0n),
    accepted: asScaledQuantity(0n),
    quarantined: asScaledQuantity(0n),
    rejected_pending_return: asScaledQuantity(0n),
    returned_verified_origin: asScaledQuantity(0n),
    confirmed_loss: asScaledQuantity(0n),
  };

  let grandTotal = asScaledQuantity(0n);

  for (let i = 0; i < slices.length; i += 1) {
    const s = slices[i];
    const idRes = validateStrictId(s.sliceId, `slices[${i}].sliceId`);
    if (!idRes.valid) return idRes;

    const existingBucket = seenSliceIds.get(idRes.value);
    if (existingBucket !== undefined) {
      return fail(
        CustodyErrorCode.DoubleCountingDetected,
        `Physical slice "${idRes.value}" appears in multiple entries ("${existingBucket}" and "${s.bucket}").`,
        { sliceId: idRes.value, existingBucket, duplicateBucket: s.bucket },
      );
    }
    if (!VALID_BUCKET_KEYS.has(s.bucket)) {
      return fail(
        CustodyErrorCode.ConservationViolation,
        `Invalid disposition bucket "${String(s.bucket)}".`,
      );
    }
    const sPosRes = validateCustodyPositionRef(s.position);
    if (!sPosRes.valid) return sPosRes;
    if (!positionsEqual(sPosRes.value, posRes.value)) {
      return fail(
        CustodyErrorCode.BatchIdentityMismatch,
        `Slice "${idRes.value}" position/batch does not match expected allocation position.`,
      );
    }
    const qRes = validatePositiveScaledQty(s.quantity, `slices[${i}].quantity`);
    if (!qRes.valid) return qRes;

    seenSliceIds.set(idRes.value, s.bucket);
    const bSum = checkedAddQty(totals[s.bucket], qRes.value, `totals.${s.bucket}`);
    if (!bSum.valid) return bSum;
    totals[s.bucket] = bSum.value;

    const gSum = checkedAddQty(grandTotal, qRes.value, 'grandTotal');
    if (!gSum.valid) return gSum;
    grandTotal = gSum.value;
  }

  if (grandTotal !== dispRes.value) {
    return fail(
      CustodyErrorCode.ConservationViolation,
      'Tagged disposition slices do not conserve dispatched quantity.',
      {
        dispatchedQty: serializeScaledQuantity(dispRes.value),
        sliceSum: serializeScaledQuantity(grandTotal),
      },
    );
  }

  return { valid: true, value: freezeBuckets(totals) };
}

/**
 * Apply a pure, revision-aware disposition move or separate excess-receipt record.
 * Never mutates inputs; guarantees exact BigInt conservation before & after.
 */
export function applyDispositionCommand(
  snapshot: AllocationDispositionSnapshot,
  command: DispositionCommand,
): DispositionTransitionResult {
  const snapRes = validateAllocationDispositionSnapshot(snapshot);
  if (!snapRes.valid) return rejectDisposition(snapRes.code, snapRes.message, snapRes.details);

  if (!isPlainObject(command)) {
    return rejectDisposition(CustodyErrorCode.ValidationError, 'Disposition command must be a plain object.');
  }

  const allowedKeys =
    command.type === 'MOVE_DISPOSITION'
      ? ALLOWED_MOVE_CMD_KEYS
      : command.type === 'RECORD_EXCESS_RECEIPT'
        ? ALLOWED_EXCESS_CMD_KEYS
        : null;
  if (!allowedKeys) {
    return rejectDisposition(
      CustodyErrorCode.ValidationError,
      `Unsupported disposition command type "${String((command as { type?: unknown }).type)}".`,
    );
  }
  const unknownErr = assertAllowedKeys(
    command as unknown as Record<string, unknown>,
    allowedKeys,
    `DispositionCommand(${command.type})`,
  );
  if (unknownErr) return rejectDisposition(unknownErr.code, unknownErr.message, unknownErr.details);

  if (command.expectedRevision !== snapshot.revision) {
    return rejectDisposition(
      CustodyErrorCode.StaleRevision,
      `Stale expectedRevision ${command.expectedRevision}; current disposition revision is ${snapshot.revision}.`,
    );
  }
  const actorRes = validateStrictId(command.actorId, 'actorId');
  if (!actorRes.valid) return rejectDisposition(actorRes.code, actorRes.message, actorRes.details);
  const atRes = validateTimestamp(command.occurredAt, 'occurredAt');
  if (!atRes.valid) return rejectDisposition(atRes.code, atRes.message, atRes.details);

  if (command.type === 'RECORD_EXCESS_RECEIPT') {
    const exRes = validateExcessReceiptDiscrepancy(command.excess, snapshot.tenantId);
    if (!exRes.valid) return rejectDisposition(exRes.code, exRes.message, exRes.details);
    if (!positionsEqual(exRes.value.position, snapshot.position)) {
      return rejectDisposition(
        CustodyErrorCode.BatchIdentityMismatch,
        'Excess receipt position/batch does not match allocation snapshot.',
      );
    }
    if (
      exRes.value.transferId !== snapshot.transferId ||
      exRes.value.manifestId !== snapshot.manifestId
    ) {
      return rejectDisposition(
        CustodyErrorCode.ManifestMismatch,
        'Excess receipt transfer/manifest does not match allocation snapshot.',
      );
    }
    if (
      snapshot.excessDiscrepancies.some(
        (e) => e.excessReceiptId === exRes.value.excessReceiptId,
      )
    ) {
      return rejectDisposition(
        CustodyErrorCode.DuplicateEvent,
        `Duplicate excessReceiptId "${exRes.value.excessReceiptId}".`,
      );
    }

    const nextRevision = snapshot.revision + 1;
    const nextSnapshot: AllocationDispositionSnapshot = Object.freeze({
      ...snapshot,
      revision: nextRevision,
      excessDiscrepancies: Object.freeze([...snapshot.excessDiscrepancies, exRes.value]),
      history: Object.freeze([
        ...snapshot.history,
        Object.freeze({
          revision: nextRevision,
          commandType: 'RECORD_EXCESS',
          fromBucket: null,
          toBucket: null,
          quantity: exRes.value.excessQty,
          evidenceRef: exRes.value.evidenceRef,
          lossApprovalPolicyRef: null,
          actorId: actorRes.value as ActorId,
          occurredAt: atRes.value,
        }),
      ]),
    });

    return Object.freeze({
      ok: true,
      snapshot: nextSnapshot,
      sellableQtyEstablished: false,
      isInventoryPosted: false,
    });
  }

  // MOVE_DISPOSITION
  if (!VALID_BUCKET_KEYS.has(command.fromBucket) || !VALID_BUCKET_KEYS.has(command.toBucket)) {
    return rejectDisposition(
      CustodyErrorCode.ConservationViolation,
      'Invalid source or target disposition bucket.',
    );
  }
  if (command.fromBucket === command.toBucket) {
    return rejectDisposition(
      CustodyErrorCode.InvalidTransition,
      'fromBucket and toBucket must be distinct.',
    );
  }
  if (!ALLOWED_DISPOSITION_MOVES[command.fromBucket].has(command.toBucket)) {
    return rejectDisposition(
      CustodyErrorCode.InvalidTransition,
      `Disposition move "${command.fromBucket}" -> "${command.toBucket}" is not allowed.`,
    );
  }

  const moveQtyRes = validatePositiveScaledQty(command.quantity, 'quantity');
  if (!moveQtyRes.valid) return rejectDisposition(moveQtyRes.code, moveQtyRes.message, moveQtyRes.details);

  const evRes = validateCustodyEvidenceRef(command.evidenceRef);
  if (!evRes.valid) return rejectDisposition(evRes.code, evRes.message, evRes.details);

  // Explicit evidence gates for verified return & confirmed loss.
  if (
    command.toBucket === 'returned_verified_origin' &&
    evRes.value.evidenceType !== 'return_verification'
  ) {
    return rejectDisposition(
      CustodyErrorCode.UnverifiedReturnBlocked,
      'Moving quantity to returned_verified_origin requires evidenceType "return_verification".',
    );
  }

  let lossPolicyRef: string | null = null;
  if (command.toBucket === 'confirmed_loss') {
    if (evRes.value.evidenceType !== 'loss_approval') {
      return rejectDisposition(
        CustodyErrorCode.UnapprovedLossBlocked,
        'Moving quantity to confirmed_loss requires evidenceType "loss_approval" (unexplained missing stays in_transit_unreceived).',
      );
    }
    if (typeof command.lossApprovalPolicyRef !== 'string') {
      return rejectDisposition(
        CustodyErrorCode.UnapprovedLossBlocked,
        'Moving quantity to confirmed_loss requires an explicit approved lossApprovalPolicyRef.',
      );
    }
    const polRes = validateStrictId(command.lossApprovalPolicyRef, 'lossApprovalPolicyRef');
    if (!polRes.valid) {
      return rejectDisposition(CustodyErrorCode.UnapprovedLossBlocked, polRes.message);
    }
    lossPolicyRef = polRes.value;
  }

  if (
    command.fromBucket === 'in_transit_unreceived' &&
    (command.toBucket === 'received_pending_inspection' ||
      command.toBucket === 'accepted' ||
      command.toBucket === 'quarantined' ||
      command.toBucket === 'rejected_pending_return') &&
    evRes.value.evidenceType !== 'receiving_grn'
  ) {
    return rejectDisposition(
      CustodyErrorCode.MissingEvidence,
      'Receiving from in_transit_unreceived requires evidenceType "receiving_grn".',
    );
  }

  if (
    command.fromBucket === 'received_pending_inspection' &&
    (command.toBucket === 'accepted' ||
      command.toBucket === 'quarantined' ||
      command.toBucket === 'rejected_pending_return') &&
    evRes.value.evidenceType !== 'inspection_report'
  ) {
    return rejectDisposition(
      CustodyErrorCode.MissingEvidence,
      'Moving quantity out of received_pending_inspection requires evidenceType "inspection_report".',
    );
  }

  if (
    command.fromBucket === 'quarantined' &&
    (command.toBucket === 'accepted' || command.toBucket === 'rejected_pending_return') &&
    evRes.value.evidenceType !== 'quarantine_notice'
  ) {
    return rejectDisposition(
      CustodyErrorCode.MissingEvidence,
      'Moving quantity out of quarantined requires evidenceType "quarantine_notice".',
    );
  }

  const parsedRes = parseAndSumBuckets(snapshot.buckets);
  if (!parsedRes.valid) return rejectDisposition(parsedRes.code, parsedRes.message, parsedRes.details);

  const nextParsed = { ...parsedRes.value.parsed };
  if (moveQtyRes.value > nextParsed[command.fromBucket]) {
    return rejectDisposition(
      CustodyErrorCode.ConservationViolation,
      `Insufficient quantity in "${command.fromBucket}" to move ${serializeScaledQuantity(moveQtyRes.value)}.`,
    );
  }

  nextParsed[command.fromBucket] = subtractQuantity(nextParsed[command.fromBucket], moveQtyRes.value);
  const addTarget = checkedAddQty(
    nextParsed[command.toBucket],
    moveQtyRes.value,
    `buckets.${command.toBucket}`,
  );
  if (!addTarget.valid) return rejectDisposition(addTarget.code, addTarget.message, addTarget.details);
  nextParsed[command.toBucket] = addTarget.value;

  let nextDiscrepancies = snapshot.discrepancies;
  if (command.discrepancy !== undefined) {
    const discRes = validateReceivingDiscrepancyRecord(command.discrepancy, snapshot.tenantId);
    if (!discRes.valid) return rejectDisposition(discRes.code, discRes.message, discRes.details);
    if (!positionsEqual(discRes.value.position, snapshot.position)) {
      return rejectDisposition(
        CustodyErrorCode.BatchIdentityMismatch,
        'Attached discrepancy position/batch does not match allocation position.',
      );
    }
    nextDiscrepancies = Object.freeze([...snapshot.discrepancies, discRes.value]);
  }

  const nextBuckets = freezeBuckets(nextParsed);
  const ns1 = addQuantity(nextParsed.received_pending_inspection, nextParsed.quarantined);
  const ns2 = addQuantity(ns1, nextParsed.rejected_pending_return);
  const nextRevision = snapshot.revision + 1;

  const nextSnapshot: AllocationDispositionSnapshot = Object.freeze({
    ...snapshot,
    revision: nextRevision,
    buckets: nextBuckets,
    nonSellableReceivedQty: serializeScaledQuantity(ns2),
    acceptedPendingAvailabilityQty: serializeScaledQuantity(nextParsed.accepted),
    sellableQtyEstablished: false,
    discrepancies: nextDiscrepancies,
    history: Object.freeze([
      ...snapshot.history,
      Object.freeze({
        revision: nextRevision,
        commandType: 'MOVE_DISPOSITION',
        fromBucket: command.fromBucket,
        toBucket: command.toBucket,
        quantity: serializeScaledQuantity(moveQtyRes.value),
        evidenceRef: evRes.value,
        lossApprovalPolicyRef: lossPolicyRef,
        actorId: actorRes.value as ActorId,
        occurredAt: atRes.value,
      }),
    ]),
  });

  // Defensive post-condition invariant verification.
  const verifyRes = validateAllocationDispositionSnapshot(nextSnapshot);
  if (!verifyRes.valid) {
    return rejectDisposition(verifyRes.code, verifyRes.message, verifyRes.details);
  }

  return Object.freeze({
    ok: true,
    snapshot: nextSnapshot,
    sellableQtyEstablished: false,
    isInventoryPosted: false,
  });
}

/**
 * Conserve quantities independently across multiple allocation snapshots while
 * preventing cross-batch reconciliation or expiry reference drift.
 */
export function validateBatchConservationAcrossSnapshots(
  snapshots: readonly AllocationDispositionSnapshot[],
): CustodyValidationResult<{
  readonly allocationCount: number;
  readonly totalsByBatchKey: Readonly<Record<string, string>>;
}> {
  const seenAllocKeys = new Set<string>();
  const expiryByBatch = new Map<string, string | null>();
  const totalsByBatch = new Map<string, ScaledQuantity>();

  for (const snap of snapshots) {
    const res = validateAllocationDispositionSnapshot(snap);
    if (!res.valid) return res;

    const allocKey = buildCustodyAllocationKey(snap.position);
    if (seenAllocKeys.has(allocKey)) {
      return fail(
        CustodyErrorCode.DoubleCountingDetected,
        `Duplicate disposition snapshot for allocation ${allocKey}.`,
      );
    }
    seenAllocKeys.add(allocKey);

    const dispQty = parseInventoryScaledQuantity(snap.dispatchedQty, { allowNegative: false });
    if (!dispQty.valid) return fail(CustodyErrorCode.QuantityInvalid, dispQty.message);

    if (snap.position.trackingMode === 'batch_tracked') {
      const batchScopeKey = JSON.stringify([
        snap.tenantId,
        snap.position.productId,
        snap.position.batchId,
      ]);
      if (expiryByBatch.has(batchScopeKey)) {
        const prevExp = expiryByBatch.get(batchScopeKey);
        if (prevExp !== snap.position.expiryDate) {
          return fail(
            CustodyErrorCode.ExpiryReferenceMismatch,
            `Conflicting expiryDate references for batch "${snap.position.batchId}" (${String(prevExp)} vs ${String(snap.position.expiryDate)}).`,
          );
        }
      } else {
        expiryByBatch.set(batchScopeKey, snap.position.expiryDate);
      }

      const prevTotal = totalsByBatch.get(batchScopeKey) ?? asScaledQuantity(0n);
      const nextTotal = checkedAddQty(prevTotal, dispQty.value, batchScopeKey);
      if (!nextTotal.valid) return nextTotal;
      totalsByBatch.set(batchScopeKey, nextTotal.value);
    } else {
      const nonBatchKey = JSON.stringify([snap.tenantId, snap.position.productId, 'non_batch']);
      const prevTotal = totalsByBatch.get(nonBatchKey) ?? asScaledQuantity(0n);
      const nextTotal = checkedAddQty(prevTotal, dispQty.value, nonBatchKey);
      if (!nextTotal.valid) return nextTotal;
      totalsByBatch.set(nonBatchKey, nextTotal.value);
    }
  }

  const outTotals: Record<string, string> = {};
  for (const [key, val] of totalsByBatch.entries()) {
    outTotals[key] = serializeScaledQuantity(val);
  }

  return {
    valid: true,
    value: Object.freeze({
      allocationCount: snapshots.length,
      totalsByBatchKey: Object.freeze(outTotals),
    }),
  };
}

// ---------------------------------------------------------------------------
// I. Transfer-to-Custody Consistency Validator (Explicit Contradictions)
// ---------------------------------------------------------------------------

/**
 * Pure cross-model validator comparing a P3.7.2-A `TransferAggregate` against
 * custody chains, quantity disposition snapshots, and active exclusive custody
 * claims. Never silently auto-corrects discrepancies.
 */
export function validateTransferCustodyConsistency(
  input: TransferCustodyConsistencyInput,
): TransferCustodyConsistencyResult {
  const violations: TransferCustodyConsistencyViolation[] = [];
  const push = (
    code: CustodyErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ): void => {
    violations.push(Object.freeze({ code, message, ...(details ? { details } : {}) }));
  };

  const { transfer, custodyChains, dispositions, activeExclusiveClaims = [] } = input;
  const tenantId = transfer.identity.tenantId;
  const transferId = transfer.identity.transferId;
  const status = transfer.status;
  const dispatch = transfer.evidence.dispatch;
  const dispatchedManifestId = dispatch?.manifestId ?? null;

  // Validate all custody chains structurally and tenant/transfer/manifest coherence.
  const chainsByDispatchedPos = new Map<string, CustodyChainSnapshot[]>();
  let anyPhysicalHandoverProven = false;

  for (const chain of custodyChains) {
    if (chain.tenantId !== tenantId) {
      push(CustodyErrorCode.TenantMismatch, `Custody chain "${chain.chainId}" tenantId mismatch.`);
    }
    if (chain.transferId !== transferId) {
      push(
        CustodyErrorCode.TransferConsistencyViolation,
        `Custody chain "${chain.chainId}" transferId does not match transfer "${transferId}".`,
      );
    }
    if (dispatchedManifestId !== null && chain.manifestId !== null && chain.manifestId !== dispatchedManifestId) {
      push(
        CustodyErrorCode.ManifestMismatch,
        `Custody chain "${chain.chainId}" manifestId "${chain.manifestId}" does not match dispatched manifestId "${dispatchedManifestId}".`,
      );
    }
    if (chain.physicalHandoverProven) {
      anyPhysicalHandoverProven = true;
    }

    for (const rec of chain.records) {
      if (getLocationTenantId(rec.nextLocation) !== tenantId) {
        push(
          CustodyErrorCode.TenantMismatch,
          `Custody record "${rec.custodyRecordId}" location tenantId mismatch.`,
        );
      }
      const sepErr = validateVehicleCustodianSeparation(
        rec.nextLocation,
        rec.nextCustodian,
        rec.vehicleRef,
        rec.nextLocation.kind === 'vehicle',
      );
      if (sepErr) {
        push(sepErr.code, `Custody record "${rec.custodyRecordId}": ${sepErr.message}`);
      }
      if (
        (status === TransferLifecycleStatus.Rejected || status === TransferLifecycleStatus.Cancelled) &&
        rec.custodyStage !== CustodyStage.StagedAtOrigin
      ) {
        push(
          CustodyErrorCode.TransferConsistencyViolation,
          `Terminal "${status}" transfer cannot carry post-staging custody record "${rec.custodyRecordId}" (${rec.custodyStage}).`,
        );
      }
      if (isPreDispatchTransferStatus(status) && rec.physicalHandoverProven) {
        push(
          CustodyErrorCode.TransferConsistencyViolation,
          `Pre-dispatch transfer "${status}" cannot contain evidenced physical handover record "${rec.custodyRecordId}".`,
        );
      }
    }

    const posKey = buildDispatchedPositionKey(
      chain.position.transferLineId,
      chain.position.trackingMode,
      chain.position.batchId,
    );
    const list = chainsByDispatchedPos.get(posKey) ?? [];
    list.push(chain);
    chainsByDispatchedPos.set(posKey, list);
  }

  // Validate disposition snapshots & batch-level conservation.
  const batchCheck = validateBatchConservationAcrossSnapshots(dispositions);
  if (!batchCheck.valid) {
    push(batchCheck.code, batchCheck.message, batchCheck.details);
  }

  const dispatchedQtyByAlloc = new Map<string, ScaledQuantity>();
  const dispByPosKey = new Map<string, AllocationDispositionSnapshot[]>();

  for (const d of dispositions) {
    if (d.tenantId !== tenantId) {
      push(CustodyErrorCode.TenantMismatch, 'Disposition snapshot tenantId mismatch.');
    }
    if (d.transferId !== transferId) {
      push(
        CustodyErrorCode.TransferConsistencyViolation,
        'Disposition snapshot transferId does not match transfer.',
      );
    }
    if (dispatchedManifestId !== null && d.manifestId !== dispatchedManifestId) {
      push(
        CustodyErrorCode.ManifestMismatch,
        `Disposition manifestId "${d.manifestId}" does not match dispatched manifestId "${dispatchedManifestId}".`,
      );
    }
    if (isPreDispatchTransferStatus(status)) {
      push(
        CustodyErrorCode.TransferConsistencyViolation,
        `Pre-dispatch transfer "${status}" cannot carry dispatched disposition snapshots.`,
      );
    }
    const dq = parseInventoryScaledQuantity(d.dispatchedQty, { allowNegative: false });
    if (dq.valid) {
      dispatchedQtyByAlloc.set(buildCustodyAllocationKey(d.position), dq.value);
    }

    const posKey = buildDispatchedPositionKey(
      d.position.transferLineId,
      d.position.trackingMode,
      d.position.batchId,
    );
    const list = dispByPosKey.get(posKey) ?? [];
    list.push(d);
    dispByPosKey.set(posKey, list);

    // Verify verified return has matching VERIFIED_RETURN_TO_ORIGIN custody evidence.
    const retQty = parseInventoryScaledQuantity(d.buckets.returned_verified_origin, {
      allowNegative: false,
    });
    if (retQty.valid && retQty.value > 0n) {
      const matchingChains = chainsByDispatchedPos.get(posKey) ?? [];
      const hasOriginReturnRecord = matchingChains.some((c) =>
        c.records.some(
          (r) =>
            r.eventType === CUSTODY_EVENT_TYPES.VERIFIED_RETURN_TO_ORIGIN &&
            r.nextLocation.kind === 'origin_warehouse' &&
            r.evidenceRefs.some((e) => e.evidenceType === 'return_verification'),
        ),
      );
      if (!hasOriginReturnRecord) {
        push(
          CustodyErrorCode.UnverifiedReturnBlocked,
          `Position ${posKey} has returned_verified_origin > 0 without a VERIFIED_RETURN_TO_ORIGIN custody record.`,
        );
      }
    }

    // Check transfer RECEIVED status cannot hide unresolved quantities or discrepancies.
    if (status === TransferLifecycleStatus.Received) {
      const inTransit = parseInventoryScaledQuantity(d.buckets.in_transit_unreceived, {
        allowNegative: false,
      });
      const pendingInsp = parseInventoryScaledQuantity(d.buckets.received_pending_inspection, {
        allowNegative: false,
      });
      const pendingRet = parseInventoryScaledQuantity(d.buckets.rejected_pending_return, {
        allowNegative: false,
      });
      if (
        (inTransit.valid && inTransit.value > 0n) ||
        (pendingInsp.valid && pendingInsp.value > 0n) ||
        (pendingRet.valid && pendingRet.value > 0n)
      ) {
        push(
          CustodyErrorCode.TransferConsistencyViolation,
          `Transfer marked RECEIVED while position ${posKey} still has unresolved quantity (in_transit_unreceived, received_pending_inspection, or rejected_pending_return > 0).`,
        );
      }
      const openDiscs = d.discrepancies.filter((disc) => disc.status !== 'resolved');
      if (openDiscs.length > 0) {
        push(
          CustodyErrorCode.TransferConsistencyViolation,
          `Transfer marked RECEIVED while ${openDiscs.length} discrepancy record(s) remain unresolved on position ${posKey}.`,
        );
      }
    }
  }

  // Post-handover transfer states require evidenced physical handover.
  if (
    status === TransferLifecycleStatus.InTransit ||
    status === TransferLifecycleStatus.PartiallyReceived ||
    status === TransferLifecycleStatus.Received
  ) {
    if (!transfer.evidence.custodyHandover) {
      push(
        CustodyErrorCode.HandoverRequired,
        `Transfer in status "${status}" lacks P3.7.2-A custodyHandover evidence.`,
      );
    }
    if (!anyPhysicalHandoverProven) {
      push(
        CustodyErrorCode.HandoverRequired,
        `Transfer in status "${status}" lacks an evidenced physical handover custody record.`,
      );
    }
  }

  // Check every dispatched transfer line matches a conserved disposition snapshot by exact batch identity.
  if (dispatch) {
    for (const dLine of dispatch.dispatchedLines) {
      const posKey = buildDispatchedPositionKey(dLine.lineId, dLine.trackingMode, dLine.batchId);
      const matchingDisps = dispByPosKey.get(posKey) ?? [];
      if (matchingDisps.length === 0) {
        push(
          CustodyErrorCode.ConservationViolation,
          `Dispatched position ${posKey} has no matching disposition snapshot.`,
        );
        continue;
      }
      let sumDispatched = asScaledQuantity(0n);
      for (const md of matchingDisps) {
        if (md.position.productId !== dLine.productId) {
          push(
            CustodyErrorCode.BatchIdentityMismatch,
            `Disposition productId "${md.position.productId}" mismatches dispatched productId "${dLine.productId}".`,
          );
        }
        const q = parseInventoryScaledQuantity(md.dispatchedQty, { allowNegative: false });
        if (q.valid) {
          sumDispatched = addQuantity(sumDispatched, q.value);
        }
      }
      const lineQty = parseInventoryScaledQuantity(dLine.dispatchedQty, { allowNegative: false });
      if (lineQty.valid && sumDispatched !== lineQty.value) {
        push(
          CustodyErrorCode.ConservationViolation,
          `Dispatched quantity mismatch for position ${posKey}: transfer dispatched ${serializeScaledQuantity(lineQty.value)}, dispositions sum to ${serializeScaledQuantity(sumDispatched)}.`,
        );
      }
    }
  }

  // Check simultaneous exclusive custody claims.
  if (activeExclusiveClaims.length > 0) {
    const claimRes = validateNoExclusiveCustodyConflict(activeExclusiveClaims, dispatchedQtyByAlloc);
    if (!claimRes.valid) {
      push(claimRes.code, claimRes.message, claimRes.details);
    }
  }

  if (violations.length > 0) {
    return Object.freeze({
      ok: false,
      violations: Object.freeze(violations),
      sellableAvailabilityEstablished: false,
      isInventoryPosted: false,
    });
  }

  return Object.freeze({
    ok: true,
    checkedAllocations: dispositions.length,
    conservationVerified: true,
    physicalHandoverProven: anyPhysicalHandoverProven,
    sellableAvailabilityEstablished: false,
    isInventoryPosted: false,
  });
}
