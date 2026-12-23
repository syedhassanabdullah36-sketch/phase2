/**
 * P3.7.9 — Vehicle Stock, Returns & Offline Handover Management.
 *
 * ARCHITECTURAL BOUNDARIES (STRICT):
 * - Pure, deterministic, NON-MUTATING coordination layer composing canonical
 *   DISTROVA authorities WITHOUT creating a second vehicle registry, second
 *   custody state machine, second sales-order authority, or second inventory
 *   ledger:
 *   - P3.7.2-B (`custodyContracts.ts`): `CustodyStage`, `VehicleCustodyReference`,
 *     `ResponsibleCustodian`, `validateVehicleCustodyReference`,
 *     `validateResponsibleCustodian`
 *   - P3.7.2-C2 (`vanLoadPlanningContracts.ts`): `OfflinePlanningContext`,
 *     `validateOfflinePlanningContext`, `VAN_LOAD_PERMISSIONS`,
 *     `UNRESOLVED_VAN_LOAD_POLICY_DECISIONS`
 *   - P3.7.3-A (`locationContracts.ts`): `LocationType`, `VehicleLocationNode`,
 *     `validateLocationNode`
 *   - P3.7.3-B (`custodyAssignmentContracts.ts`):
 *     `UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS`
 *   - P3.7.3-E (`reconciliationDiagnosticContracts.ts`):
 *     `UNRESOLVED_RECONCILIATION_POLICY_DECISIONS`
 *   - P3.7.3-F (`securityTenantIsolationContracts.ts`):
 *     `evaluateP373TenantAndAccessScope`, `SecurityIsolationErrorCode`,
 *     `WarehouseAccessGrant` (`MW-GAP-10` fail-closed)
 *   - P3.4 (`batchInventory.ts`): `deriveExpiryClassification`,
 *     `validateBatchIdentifierStrict`, `validateIsoDateOnly`
 *   - Foundation (`constants.ts`, `quantity.ts`, `inventory.ts`): exact BigInt
 *     scaled arithmetic (`QUANTITY_SCALE = 1000`)
 *   - P3.7.6 (`transferExecutionCustody.ts`): open blockers & non-claims
 *   - P3.7.7 (`transferReceivingInspection.ts`): `ReceivingDiscrepancyCategory`
 * - ZERO inventory posting, ZERO reservation mutation, ZERO physical stock
 *   creation, ZERO sales/invoice/payment posting, ZERO durable offline sync or
 *   in-memory idempotency simulation.
 * - P3.7.5 blockers remain strictly OPEN and ENFORCED
 *   (`WAREHOUSE_POSTING_DISABLED`, Blocker A, Blocker B, `HIGH-01`, `MW-GAP-10`).
 * - Determinism: zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`.
 */

import { createHash } from 'node:crypto';
import {
  BatchErrorCode,
  deriveExpiryClassification,
  ExpiryBoundaryPolicy,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
  type BatchId,
} from '../../../../src/shared/batchInventory.ts';
import type { ProductId } from '../../../../src/shared/catalogue.ts';
import { QUANTITY_SCALE } from '../../../../src/shared/constants.ts';
import {
  UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS,
  type CustodyAssignmentId,
} from '../../../../src/shared/custodyAssignmentContracts.ts';
import {
  CustodyStage,
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
  type ResponsibleCustodian,
  type VehicleCustodyReference,
  type VehicleRefId,
} from '../../../../src/shared/custodyContracts.ts';
import {
  MAX_INVENTORY_SCALED_QUANTITY,
  parseInventoryScaledQuantity,
} from '../../../../src/shared/inventory.ts';
import type { OrderReferenceId } from '../../../../src/shared/inventoryReservation.ts';
import {
  LocationType,
  UNRESOLVED_LOCATION_POLICY_DECISIONS,
  validateLocationNode,
  type VehicleLocationNode,
} from '../../../../src/shared/locationContracts.ts';
import {
  addQuantity,
  asScaledQuantity,
  serializeScaledQuantity,
  subtractQuantity,
  type ScaledQuantity,
} from '../../../../src/shared/quantity.ts';
import { UNRESOLVED_RECONCILIATION_POLICY_DECISIONS } from '../../../../src/shared/reconciliationDiagnosticContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../../../src/shared/security.ts';
import {
  evaluateP373TenantAndAccessScope,
  SecurityIsolationErrorCode,
  type WarehouseAccessGrant,
} from '../../../../src/shared/securityTenantIsolationContracts.ts';
import {
  UNRESOLVED_VAN_LOAD_POLICY_DECISIONS,
  validateOfflinePlanningContext,
  VAN_LOAD_PERMISSIONS,
  type DeliveryRefId,
  type OfflinePlanningContext,
  type OrderLineRefId,
  type VanLoadPlanId,
  type VehicleOperationalStatus,
} from '../../../../src/shared/vanLoadPlanningContracts.ts';
import type { WarehouseId } from '../../../../src/shared/warehouse.ts';
import {
  OPEN_TRANSFER_EXECUTION_BLOCKERS,
  TRANSFER_EXECUTION_NON_CLAIMS,
  type TransferExecutionNonClaims,
} from './transferExecutionCustody.ts';
import type { ReceivingDiscrepancyCategory } from './transferReceivingInspection.ts';

// ---------------------------------------------------------------------------
// Non-Claims, Open Blockers & Unresolved Policy Register
// ---------------------------------------------------------------------------

export interface VehicleStockNonClaims extends TransferExecutionNonClaims {
  readonly isAdvisoryCoordination: true;
  readonly isIndependentVehicleLedger: false;
  readonly createsPhysicalVehicleStock: false;
  readonly establishesAuthoritativeCustodyPersistence: false;
  readonly mutatesInventory: false;
  readonly mutatesReservations: false;
  readonly postsSalesOrDeliveryLedger: false;
  readonly autoMakesReturnsAvailable: false;
  readonly enforcesDurableOfflineSync: false;
  readonly enforcesDurableIdempotency: false;
  readonly requiresHumanReview: true;
  readonly quantityScale: typeof QUANTITY_SCALE;
}

export const VEHICLE_STOCK_NON_CLAIMS: VehicleStockNonClaims = Object.freeze({
  ...TRANSFER_EXECUTION_NON_CLAIMS,
  isAdvisoryCoordination: true,
  isIndependentVehicleLedger: false,
  createsPhysicalVehicleStock: false,
  establishesAuthoritativeCustodyPersistence: false,
  mutatesInventory: false,
  mutatesReservations: false,
  postsSalesOrDeliveryLedger: false,
  autoMakesReturnsAvailable: false,
  enforcesDurableOfflineSync: false,
  enforcesDurableIdempotency: false,
  requiresHumanReview: true,
  quantityScale: QUANTITY_SCALE,
});

export const OPEN_VEHICLE_STOCK_BLOCKERS = OPEN_TRANSFER_EXECUTION_BLOCKERS;

export const UNRESOLVED_VEHICLE_STOCK_POLICY_DECISIONS = Object.freeze({
  vanLoad: UNRESOLVED_VAN_LOAD_POLICY_DECISIONS,
  location: UNRESOLVED_LOCATION_POLICY_DECISIONS,
  custodyAssignment: UNRESOLVED_CUSTODY_ASSIGNMENT_POLICY_DECISIONS,
  reconciliation: UNRESOLVED_RECONCILIATION_POLICY_DECISIONS,
});

// ---------------------------------------------------------------------------
// Execution Action Guard & Structured Diagnostic Model
// ---------------------------------------------------------------------------

export type VehicleStockExecutionAction =
  | 'coordinate_advisory'
  | 'accept_physical_handover'
  | 'change_driver_custody'
  | 'confirm_delivery'
  | 'accept_customer_return'
  | 'release_quarantine'
  | 'close_custody_reconciliation'
  | 'post_inventory';

const MUTATING_ACTIONS: ReadonlySet<VehicleStockExecutionAction> = new Set([
  'accept_physical_handover',
  'change_driver_custody',
  'confirm_delivery',
  'accept_customer_return',
  'release_quarantine',
  'close_custody_reconciliation',
  'post_inventory',
]);

export enum VehicleStockDiagnosticCode {
  // 18 required P3.7.9 classifications
  MissingVehicleStock = 'VSR_MISSING_VEHICLE_STOCK',
  UnaccountedQuantity = 'VSR_UNACCOUNTED_QUANTITY',
  DriverCustodyMismatch = 'VSR_DRIVER_CUSTODY_MISMATCH',
  UnauthorizedVehicle = 'VSR_UNAUTHORIZED_VEHICLE',
  WrongWarehouse = 'VSR_WRONG_WAREHOUSE',
  DuplicateHandover = 'VSR_DUPLICATE_HANDOVER',
  DuplicateDelivery = 'VSR_DUPLICATE_DELIVERY',
  DuplicateReturn = 'VSR_DUPLICATE_RETURN',
  BatchMismatch = 'VSR_BATCH_MISMATCH',
  QuantityOverrun = 'VSR_QUANTITY_OVERRUN',
  DamagedStock = 'VSR_DAMAGED_STOCK',
  ExpiredStock = 'VSR_EXPIRED_STOCK',
  QuarantineRequired = 'VSR_QUARANTINE_REQUIRED',
  InvalidCustodyTransition = 'VSR_INVALID_CUSTODY_TRANSITION',
  StaleOfflineOperation = 'VSR_STALE_OFFLINE_OPERATION',
  ConflictingOnlineState = 'VSR_CONFLICTING_ONLINE_STATE',
  MissingInspectionEvidence = 'VSR_MISSING_INSPECTION_EVIDENCE',
  UnresolvedReceivingDiscrepancy = 'VSR_UNRESOLVED_RECEIVING_DISCREPANCY',
  // Additional security, integrity, conservation & governance codes
  TenantMismatch = 'VSR_TENANT_MISMATCH',
  Unauthorized = 'VSR_UNAUTHORIZED',
  AiMutationDenied = 'VSR_AI_MUTATION_DENIED',
  WarehouseAccessUnavailable = 'VSR_WAREHOUSE_ACCESS_UNAVAILABLE',
  DuplicateIdentity = 'VSR_DUPLICATE_IDENTITY',
  DuplicateActiveCustody = 'VSR_DUPLICATE_ACTIVE_CUSTODY',
  StaleCustodyReference = 'VSR_STALE_CUSTODY_REFERENCE',
  StaleAvailabilitySnapshot = 'VSR_STALE_AVAILABILITY_SNAPSHOT',
  ReservationProtectedStock = 'VSR_RESERVATION_PROTECTED_STOCK',
  DuplicateUnloadClaim = 'VSR_DUPLICATE_UNLOAD_CLAIM',
  UnauthorizedQuarantineRelease = 'VSR_UNAUTHORIZED_QUARANTINE_RELEASE',
  QuantityInvalid = 'VSR_QUANTITY_INVALID',
  ConservationViolation = 'VSR_CONSERVATION_VIOLATION',
  CrossTenantOfflineReference = 'VSR_CROSS_TENANT_OFFLINE_REFERENCE',
  DuplicateOfflineOperation = 'VSR_DUPLICATE_OFFLINE_OPERATION',
  UnresolvedPolicyDependency = 'VSR_UNRESOLVED_POLICY_DEPENDENCY',
  WarehousePostingBlocked = 'VSR_WAREHOUSE_POSTING_BLOCKED',
  ExcessStock = 'VSR_EXCESS_STOCK',
  ProductMismatch = 'VSR_PRODUCT_MISMATCH',
  FefoEligibilityViolation = 'VSR_FEFO_ELIGIBILITY_VIOLATION',
}

export type VehicleStockDiagnosticSeverity = 'critical' | 'error' | 'warning' | 'info';

export interface VehicleStockDiagnostic {
  readonly code: VehicleStockDiagnosticCode;
  readonly severity: VehicleStockDiagnosticSeverity;
  readonly blocking: boolean;
  readonly operationRef: string | null;
  readonly productId: ProductId | null;
  readonly batchId: BatchId | null;
  readonly expectedQty: string | null;
  readonly observedQty: string | null;
  readonly differenceQty: string | null;
  readonly evidenceRefs: readonly string[];
  readonly explanation: string;
  readonly resolutionRequirement: string;
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Exact BigInt, Deterministic Ordering, Deep Freeze)
// ---------------------------------------------------------------------------

const ZERO: ScaledQuantity = asScaledQuantity(0n);

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return `${value.toString()}n`;
  if (Array.isArray(value)) return value.map((item) => canonicalizeValue(item));
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort(compareText)) {
      if (obj[key] !== undefined) {
        sorted[key] = canonicalizeValue(obj[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function computeVehicleStockFingerprint(payload: unknown): string {
  const canonical = JSON.stringify(canonicalizeValue(payload));
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child);
    }
  }
  return value;
}

function parseNonNegativeQty(raw: string): ScaledQuantity | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw !== raw.trim()) return null;
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) return null;
  const parsed = parseInventoryScaledQuantity(raw);
  if (!parsed.valid) return null;
  if (parsed.value < ZERO || parsed.value > MAX_INVENTORY_SCALED_QUANTITY) return null;
  return parsed.value;
}

function parsePositiveQty(raw: string): ScaledQuantity | null {
  const q = parseNonNegativeQty(raw);
  if (q === null || q <= ZERO) return null;
  return q;
}

function diffAbsOrSigned(expected: ScaledQuantity, observed: ScaledQuantity): string {
  const diff = (observed as unknown as bigint) - (expected as unknown as bigint);
  return diff.toString(10);
}

function makeDiag(params: {
  readonly code: VehicleStockDiagnosticCode;
  readonly severity: VehicleStockDiagnosticSeverity;
  readonly blocking: boolean;
  readonly operationRef?: string | null;
  readonly productId?: ProductId | null;
  readonly batchId?: BatchId | null;
  readonly expectedQty?: string | null;
  readonly observedQty?: string | null;
  readonly differenceQty?: string | null;
  readonly evidenceRefs?: readonly string[];
  readonly explanation: string;
  readonly resolutionRequirement: string;
}): VehicleStockDiagnostic {
  return Object.freeze({
    code: params.code,
    severity: params.severity,
    blocking: params.blocking,
    operationRef: params.operationRef ?? null,
    productId: params.productId ?? null,
    batchId: params.batchId ?? null,
    expectedQty: params.expectedQty ?? null,
    observedQty: params.observedQty ?? null,
    differenceQty: params.differenceQty ?? null,
    evidenceRefs: Object.freeze([...(params.evidenceRefs ?? [])].sort(compareText)),
    explanation: params.explanation,
    resolutionRequirement: params.resolutionRequirement,
  });
}

function sortDiagnostics(diags: readonly VehicleStockDiagnostic[]): readonly VehicleStockDiagnostic[] {
  return Object.freeze(
    [...diags].sort((a, b) => {
      const c1 = compareText(a.code, b.code);
      if (c1 !== 0) return c1;
      const c2 = compareText(a.operationRef ?? '', b.operationRef ?? '');
      if (c2 !== 0) return c2;
      const c3 = compareText(a.productId ?? '', b.productId ?? '');
      if (c3 !== 0) return c3;
      return compareText(a.batchId ?? '', b.batchId ?? '');
    }),
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value === value.trim();
}

function evaluateAuth(params: {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly requiredPermission?: PermissionCode;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly warehouseIds?: readonly WarehouseId[];
  readonly action?: VehicleStockExecutionAction;
  readonly operationRef?: string | null;
}): VehicleStockDiagnostic[] {
  const diags: VehicleStockDiagnostic[] = [];
  const action = params.action ?? 'coordinate_advisory';

  // Hard AI mutation prohibition (Section 12)
  if (params.principal.actorKind === ActorKind.AiAgent && MUTATING_ACTIONS.has(action)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.AiMutationDenied,
        severity: 'critical',
        blocking: true,
        operationRef: params.operationRef,
        explanation: `AI actor "${params.principal.actorId}" is permanently denied from mutating action "${action}".`,
        resolutionRequirement: 'Submit as an advisory proposal for review by an authorized human actor.',
      }),
    );
    return diags;
  }

  // Hard posting / mutation blocker (Section 13 — P3.7.5 blockers open)
  if (MUTATING_ACTIONS.has(action)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.WarehousePostingBlocked,
        severity: 'critical',
        blocking: true,
        operationRef: params.operationRef,
        explanation: `Action "${action}" is blocked while WAREHOUSE_POSTING_DISABLED, Blocker A, Blocker B, and HIGH-01 remain active.`,
        resolutionRequirement: 'Use non-mutating advisory coordination until P3.7.5 blockers are formally resolved.',
      }),
    );
    return diags;
  }

  // Cross-tenant principal / context check
  if (
    (params.principal.tenantId as string) !== (params.targetTenantId as string) ||
    (params.tenantContext.tenantId as string) !== (params.targetTenantId as string)
  ) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.TenantMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: params.operationRef,
        explanation: 'Principal or tenant context does not match the target tenant scope.',
        resolutionRequirement: 'Verify tenant identity before retrying.',
      }),
    );
    return diags;
  }

  const evalRes = evaluateP373TenantAndAccessScope({
    principal: params.principal,
    tenantContext: params.tenantContext,
    targetTenantId: params.targetTenantId,
    requiredPermission: params.requiredPermission ?? VAN_LOAD_PERMISSIONS.EVALUATE_VAN_LOAD_PLAN,
    isStateMutating: false,
    warehouseAccessGrant: params.warehouseAccessGrant ?? null,
    allowLegacyUnassignedAccess: false,
  });

  if (!evalRes.allowed) {
    const isMwGap10 = evalRes.issues.some(
      (issue) => issue.code === SecurityIsolationErrorCode.WarehouseAccessUnavailable,
    );
    const isTenantErr = evalRes.issues.some(
      (issue) => issue.code === SecurityIsolationErrorCode.CrossTenantDenied,
    );
    diags.push(
      makeDiag({
        code: isMwGap10
          ? VehicleStockDiagnosticCode.WarehouseAccessUnavailable
          : isTenantErr
            ? VehicleStockDiagnosticCode.TenantMismatch
            : VehicleStockDiagnosticCode.Unauthorized,
        severity: 'critical',
        blocking: true,
        operationRef: params.operationRef,
        explanation: evalRes.issues.map((i) => i.message).join('; ') || 'Access denied by P3.7.3 security authority.',
        resolutionRequirement: isMwGap10
          ? 'Provide an explicit server-verified warehouse access allowlist (MW-GAP-10).'
          : 'Grant the required tenant-scoped permission before retrying.',
      }),
    );
    return diags;
  }

  if (params.warehouseIds && params.warehouseIds.length > 0) {
    const allowedSet = new Set(evalRes.authorizedWarehouseIds.map(String));
    for (const whId of params.warehouseIds) {
      if (!allowedSet.has(String(whId))) {
        diags.push(
          makeDiag({
            code: VehicleStockDiagnosticCode.WrongWarehouse,
            severity: 'critical',
            blocking: true,
            operationRef: params.operationRef,
            explanation: `Warehouse "${whId}" is outside the principal's explicit access allowlist.`,
            resolutionRequirement: 'Confirm authorized warehouse scope for this operation.',
          }),
        );
      }
    }
  }

  return diags;
}

// ---------------------------------------------------------------------------
// 3. Vehicle Stock Identity Model (Reuses P3.7.3 Location & P3.7.2 Custody)
// ---------------------------------------------------------------------------

export type VehicleStockOperationalStatus =
  | 'prepared'
  | 'assigned'
  | 'acknowledged'
  | 'active_custody'
  | 'partially_returned'
  | 'return_pending_inspection'
  | 'reconciled'
  | 'closed'
  | 'rejected'
  | 'cancelled';

/** Maps coordination workflow states cleanly onto canonical P3.7.2 `CustodyStage`. */
export const VEHICLE_CUSTODY_STAGE_MAPPING: Readonly<Record<VehicleStockOperationalStatus, CustodyStage>> =
  Object.freeze({
    prepared: CustodyStage.StagedAtOrigin,
    assigned: CustodyStage.ManifestFinalized,
    acknowledged: CustodyStage.InVehicleCustody,
    active_custody: CustodyStage.InVehicleCustody,
    partially_returned: CustodyStage.InVehicleCustody,
    return_pending_inspection: CustodyStage.AtDestinationReceiving,
    reconciled: CustodyStage.InInspection,
    closed: CustodyStage.ReturnedToOrigin,
    rejected: CustodyStage.InQuarantine,
    cancelled: CustodyStage.StagedAtOrigin,
  });

export interface VehicleStockIdentityInput {
  readonly identityId: string;
  readonly tenantId: TenantId;
  readonly vehicleLocation: VehicleLocationNode;
  readonly vehicleRef: VehicleCustodyReference;
  readonly vehicleOperationalStatus: VehicleOperationalStatus;
  readonly sourceWarehouseId: WarehouseId;
  readonly driverCustodian: ResponsibleCustodian;
  readonly driverAuthorizedForVehicle: boolean;
  readonly handoverRefId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly batchProductId: ProductId;
  readonly quantity: string;
  readonly custodyAssignmentId: CustodyAssignmentId;
  readonly operationalStatus: VehicleStockOperationalStatus;
  readonly evidenceRef: string;
  readonly snapshotRevision: string;
  readonly expectedCurrentSnapshotRevision: string;
  readonly isActiveSession: boolean;
}

export interface VehicleStockIdentityValidationRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly records: readonly VehicleStockIdentityInput[];
  readonly existingActiveSessionsByVehicle?: Readonly<Record<string, string>>;
}

export interface VehicleStockIdentityValidationResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly validatedIdentityKeys: readonly string[];
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

function buildVehicleStockIdentityKey(r: VehicleStockIdentityInput): string {
  return `${r.tenantId}|${r.vehicleRef.vehicleRefId}|${r.handoverRefId}|${r.productId}|${r.batchId}`;
}

export function validateVehicleStockIdentities(
  request: VehicleStockIdentityValidationRequest,
): VehicleStockIdentityValidationResult {
  const diags: VehicleStockDiagnostic[] = [];
  const whIds = [...new Set(request.records.map((r) => r.sourceWarehouseId))];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      warehouseIds: whIds,
      operationRef: 'vehicle_stock_identity_validation',
    }),
  );

  const seenKeys = new Set<string>();
  const seenIdentityIds = new Set<string>();
  const activeHandoverByVehicle = new Map<string, string>();
  if (request.existingActiveSessionsByVehicle) {
    for (const [vehId, hoId] of Object.entries(request.existingActiveSessionsByVehicle)) {
      activeHandoverByVehicle.set(vehId, hoId);
    }
  }

  const validatedIdentityKeys: string[] = [];

  for (const rec of request.records) {
    const opRef = rec.identityId;

    // 1. Strict tenant checks across record, vehicle, location & custodian
    if ((rec.tenantId as string) !== (request.targetTenantId as string)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.TenantMismatch,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Vehicle stock identity "${opRef}" belongs to tenant "${rec.tenantId}" instead of "${request.targetTenantId}".`,
          resolutionRequirement: 'Ensure all vehicle stock identities share the target tenant.',
        }),
      );
      continue;
    }

    const vRefRes = validateVehicleCustodyReference(rec.vehicleRef, request.targetTenantId);
    if (!vRefRes.valid) {
      diags.push(
        makeDiag({
          code:
            vRefRes.code === 'CUSTODY_TENANT_MISMATCH'
              ? VehicleStockDiagnosticCode.TenantMismatch
              : VehicleStockDiagnosticCode.UnauthorizedVehicle,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: vRefRes.message,
          resolutionRequirement: 'Provide a valid same-tenant VehicleCustodyReference.',
        }),
      );
      continue;
    }

    const locRes = validateLocationNode(rec.vehicleLocation, request.targetTenantId);
    if (!locRes.valid || locRes.value.locationType !== LocationType.Vehicle) {
      diags.push(
        makeDiag({
          code:
            !locRes.valid && String(locRes.code).includes('TENANT')
              ? VehicleStockDiagnosticCode.TenantMismatch
              : VehicleStockDiagnosticCode.UnauthorizedVehicle,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: locRes.valid
            ? `Location node "${rec.vehicleLocation.locationId}" must have type VEHICLE.`
            : locRes.message,
          resolutionRequirement: 'Represent the vehicle as a same-tenant P3.7.3 VehicleLocationNode.',
        }),
      );
      continue;
    }

    if ((locRes.value.vehicleRefId as string) !== (rec.vehicleRef.vehicleRefId as string)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.UnauthorizedVehicle,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: 'VehicleLocationNode.vehicleRefId does not match VehicleCustodyReference.vehicleRefId.',
          resolutionRequirement: 'Align vehicle location node with the vehicle custody reference.',
        }),
      );
      continue;
    }

    if (rec.vehicleOperationalStatus !== 'active') {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.UnauthorizedVehicle,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Vehicle "${rec.vehicleRef.vehicleRefId}" operational status "${rec.vehicleOperationalStatus}" is ineligible.`,
          resolutionRequirement: 'Select an active, verified vehicle.',
        }),
      );
    }

    const custRes = validateResponsibleCustodian(rec.driverCustodian, request.targetTenantId);
    if (!custRes.valid) {
      diags.push(
        makeDiag({
          code:
            custRes.code === 'CUSTODY_TENANT_MISMATCH'
              ? VehicleStockDiagnosticCode.TenantMismatch
              : VehicleStockDiagnosticCode.DriverCustodyMismatch,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: custRes.message,
          resolutionRequirement: 'Assign a valid same-tenant human/driver ResponsibleCustodian.',
        }),
      );
      continue;
    }

    if (!rec.driverAuthorizedForVehicle) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DriverCustodyMismatch,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Driver "${rec.driverCustodian.custodianRefId}" is not explicitly authorized for vehicle "${rec.vehicleRef.vehicleRefId}".`,
          resolutionRequirement: 'Obtain explicit driver assignment authorization.',
        }),
      );
    }

    // 2. Active custody session conflict check
    if (rec.isActiveSession) {
      const existingHo = activeHandoverByVehicle.get(rec.vehicleRef.vehicleRefId as string);
      if (existingHo !== undefined && existingHo !== rec.handoverRefId) {
        diags.push(
          makeDiag({
            code: VehicleStockDiagnosticCode.DuplicateActiveCustody,
            severity: 'critical',
            blocking: true,
            operationRef: opRef,
            productId: rec.productId,
            batchId: rec.batchId,
            evidenceRefs: [rec.evidenceRef],
            explanation: `Vehicle "${rec.vehicleRef.vehicleRefId}" already has active custody session "${existingHo}" contradicting "${rec.handoverRefId}".`,
            resolutionRequirement: 'Close or reconcile the prior active custody session before starting another.',
          }),
        );
      } else {
        activeHandoverByVehicle.set(rec.vehicleRef.vehicleRefId as string, rec.handoverRefId);
      }
    }

    // 3. Batch & product consistency
    const batchCheck = validateBatchIdentifierStrict(rec.batchId, 'batchId');
    if (!batchCheck.valid || (rec.batchProductId as string) !== (rec.productId as string)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.BatchMismatch,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: !batchCheck.valid
            ? batchCheck.message
            : `Batch "${rec.batchId}" belongs to product "${rec.batchProductId}", not "${rec.productId}".`,
          resolutionRequirement: 'Verify product and batch identity alignment.',
        }),
      );
    }

    // 4. Quantity validity
    const qty = parsePositiveQty(rec.quantity);
    if (qty === null) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          observedQty: rec.quantity,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Quantity "${rec.quantity}" must be a strictly positive scaled integer string (QUANTITY_SCALE = ${QUANTITY_SCALE}).`,
          resolutionRequirement: 'Provide a valid positive scaled integer quantity.',
        }),
      );
    }

    // 5. Stale snapshot / custody revision check
    if (rec.snapshotRevision !== rec.expectedCurrentSnapshotRevision) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.StaleCustodyReference,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Custody snapshot revision "${rec.snapshotRevision}" is stale relative to expected "${rec.expectedCurrentSnapshotRevision}".`,
          resolutionRequirement: 'Refresh custody identity from the current authoritative snapshot.',
        }),
      );
    }

    // 6. Duplicate identity rejection
    const key = buildVehicleStockIdentityKey(rec);
    if (seenIdentityIds.has(rec.identityId) || seenKeys.has(key)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DuplicateIdentity,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: rec.productId,
          batchId: rec.batchId,
          evidenceRefs: [rec.evidenceRef],
          explanation: `Duplicate vehicle stock identity "${rec.identityId}" / key "${key}".`,
          resolutionRequirement: 'Deduplicate vehicle stock identity records before evaluation.',
        }),
      );
    } else {
      seenIdentityIds.add(rec.identityId);
      seenKeys.add(key);
      validatedIdentityKeys.push(key);
    }
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  const sortedKeys = Object.freeze([...validatedIdentityKeys].sort(compareText));
  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    validatedIdentityKeys: sortedKeys,
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({ ok, sortedKeys, sortedDiags }),
  });
}

// ---------------------------------------------------------------------------
// 5. Vehicle Custody Lifecycle Transitions (Maps to P3.7.2 CustodyStage)
// ---------------------------------------------------------------------------

export const VEHICLE_CUSTODY_ALLOWED_TRANSITIONS: Readonly<
  Record<VehicleStockOperationalStatus, readonly VehicleStockOperationalStatus[]>
> = Object.freeze({
  prepared: Object.freeze(['assigned', 'rejected', 'cancelled'] as const),
  assigned: Object.freeze(['acknowledged', 'rejected', 'cancelled'] as const),
  acknowledged: Object.freeze(['active_custody', 'rejected'] as const),
  active_custody: Object.freeze(['partially_returned', 'return_pending_inspection', 'rejected'] as const),
  partially_returned: Object.freeze(['partially_returned', 'return_pending_inspection', 'reconciled'] as const),
  return_pending_inspection: Object.freeze(['reconciled', 'rejected'] as const),
  reconciled: Object.freeze(['closed', 'rejected'] as const),
  closed: Object.freeze([] as const),
  rejected: Object.freeze([] as const),
  cancelled: Object.freeze([] as const),
});

export interface VehicleCustodyHistoryEntry {
  readonly sequence: number;
  readonly status: VehicleStockOperationalStatus;
  readonly custodyStage: CustodyStage;
  readonly custodianRefId: string;
  readonly vehicleRefId: VehicleRefId;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId | null;
  readonly evidenceRef: string;
  readonly occurredAt: string;
}

export interface VehicleCustodyTransitionRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly action?: VehicleStockExecutionAction;
  readonly handoverRefId: string;
  readonly currentStatus: VehicleStockOperationalStatus;
  readonly targetStatus: VehicleStockOperationalStatus;
  readonly currentCustodian: ResponsibleCustodian;
  readonly nextCustodian: ResponsibleCustodian;
  readonly driverReassignmentAuthorized: boolean;
  readonly sourceWarehouseId: WarehouseId;
  readonly destinationWarehouseId: WarehouseId | null;
  readonly vehicleRef: VehicleCustodyReference;
  readonly hasConflictingActiveAssignment: boolean;
  readonly closureEvidenceRef: string | null;
  readonly cancellationPolicyPermitted: boolean;
  readonly priorHistory: readonly VehicleCustodyHistoryEntry[];
  readonly evidenceRef: string;
  readonly occurredAt: string;
}

export interface VehicleCustodyTransitionResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly fromStatus: VehicleStockOperationalStatus;
  readonly toStatus: VehicleStockOperationalStatus | null;
  readonly mappedCustodyStage: CustodyStage | null;
  readonly nextHistory: readonly VehicleCustodyHistoryEntry[];
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function evaluateVehicleCustodyTransition(
  request: VehicleCustodyTransitionRequest,
): VehicleCustodyTransitionResult {
  const diags: VehicleStockDiagnostic[] = [];
  const whIds = [
    request.sourceWarehouseId,
    ...(request.destinationWarehouseId ? [request.destinationWarehouseId] : []),
  ];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      warehouseIds: whIds,
      action: request.action ?? 'coordinate_advisory',
      operationRef: request.handoverRefId,
    }),
  );

  // Validate vehicle and custodian separation & tenant
  const vRes = validateVehicleCustodyReference(request.vehicleRef, request.targetTenantId);
  if (!vRes.valid) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.UnauthorizedVehicle,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: vRes.message,
        resolutionRequirement: 'Supply a valid same-tenant VehicleCustodyReference.',
      }),
    );
  }
  const c1 = validateResponsibleCustodian(request.currentCustodian, request.targetTenantId);
  const c2 = validateResponsibleCustodian(request.nextCustodian, request.targetTenantId);
  if (!c1.valid || !c2.valid) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DriverCustodyMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: !c1.valid ? c1.message : (!c2.valid ? c2.message : 'Invalid custodian.'),
        resolutionRequirement: 'Ensure both current and next custodians are valid same-tenant custodians.',
      }),
    );
  }

  // Prevent silent driver reassignment
  if (
    (request.currentCustodian.custodianRefId as string) !==
      (request.nextCustodian.custodianRefId as string) &&
    !request.driverReassignmentAuthorized
  ) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DriverCustodyMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: 'Driver/custodian reassignment attempted without explicit authorization.',
        resolutionRequirement: 'Authorize driver reassignment with documented handover evidence.',
      }),
    );
  }

  // Conflicting simultaneous active assignment
  if (request.hasConflictingActiveAssignment) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DuplicateActiveCustody,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: `Vehicle "${request.vehicleRef.vehicleRefId}" has a conflicting active custody assignment.`,
        resolutionRequirement: 'Resolve the conflicting assignment before advancing custody.',
      }),
    );
  }

  // Legal transition check
  const allowed = VEHICLE_CUSTODY_ALLOWED_TRANSITIONS[request.currentStatus] ?? [];
  if (!allowed.includes(request.targetStatus)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.InvalidCustodyTransition,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: `Transition "${request.currentStatus}" -> "${request.targetStatus}" is not permitted.`,
        resolutionRequirement: `Allowed transitions from "${request.currentStatus}": ${allowed.join(', ') || 'none (terminal)'}.`,
      }),
    );
  }

  // Cancellation policy gate
  if (request.targetStatus === 'cancelled' && !request.cancellationPolicyPermitted) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.UnresolvedPolicyDependency,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: 'Cancellation requested without policy permission.',
        resolutionRequirement: 'Confirm cancellation is permitted by owner policy before cancelling.',
      }),
    );
  }

  // Closure evidence gate
  if (request.targetStatus === 'closed' && !isNonEmptyString(request.closureEvidenceRef)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.MissingInspectionEvidence,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        evidenceRefs: [request.evidenceRef],
        explanation: 'Final custody closure requires explicit reconciliation/closure evidence.',
        resolutionRequirement: 'Attach verified closure evidence reference before closing custody.',
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  const nextSeq =
    request.priorHistory.length > 0
      ? request.priorHistory[request.priorHistory.length - 1].sequence + 1
      : 1;
  const mappedStage = ok ? VEHICLE_CUSTODY_STAGE_MAPPING[request.targetStatus] : null;
  const nextHistory: readonly VehicleCustodyHistoryEntry[] = ok
    ? Object.freeze([
        ...request.priorHistory.map((h) => Object.freeze({ ...h })),
        Object.freeze({
          sequence: nextSeq,
          status: request.targetStatus,
          custodyStage: VEHICLE_CUSTODY_STAGE_MAPPING[request.targetStatus],
          custodianRefId: request.nextCustodian.custodianRefId as string,
          vehicleRefId: request.vehicleRef.vehicleRefId,
          sourceWarehouseId: request.sourceWarehouseId,
          destinationWarehouseId: request.destinationWarehouseId,
          evidenceRef: request.closureEvidenceRef ?? request.evidenceRef,
          occurredAt: request.occurredAt,
        }),
      ])
    : Object.freeze(request.priorHistory.map((h) => Object.freeze({ ...h })));

  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    fromStatus: request.currentStatus,
    toStatus: ok ? request.targetStatus : null,
    mappedCustodyStage: mappedStage,
    nextHistory,
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      ok,
      from: request.currentStatus,
      to: ok ? request.targetStatus : null,
      nextHistory,
      sortedDiags,
    }),
  });
}

// ---------------------------------------------------------------------------
// 4. Warehouse-to-Vehicle Handover Coordination (Non-Mutating)
// ---------------------------------------------------------------------------

export interface HandoverLineInput {
  readonly lineId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly expectedBatchProductId: ProductId;
  readonly proposedQty: string;
  readonly availableBasis: 'already_reservation_netted' | 'gross_physical_minus_reserved';
  readonly physicalOrNetAvailableQty: string;
  readonly activeReservedQty: string;
  readonly expiryDate: string | null;
  readonly batchDisposition: 'eligible' | 'quarantined' | 'rejected';
  readonly sourceEvidenceRef: string;
  readonly stockSnapshotRevision: string;
}

export interface WarehouseToVehicleHandoverRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly action?: VehicleStockExecutionAction;
  readonly handoverRefId: string;
  readonly linkedPlanOrTransferId: VanLoadPlanId | string;
  readonly expectedSourceWarehouseId: WarehouseId;
  readonly actualSourceWarehouseId: WarehouseId;
  readonly expectedVehicleRefId: VehicleRefId;
  readonly vehicleRef: VehicleCustodyReference;
  readonly vehicleOperationalStatus: VehicleOperationalStatus;
  readonly expectedDriverCustodianId: string;
  readonly driverCustodian: ResponsibleCustodian;
  readonly driverAuthorizedForVehicle: boolean;
  readonly currentAvailabilitySnapshotRevision: string;
  readonly businessDate: string;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays?: number | null;
  readonly handoverInspectionEvidenceRef: string | null;
  readonly driverAcknowledgementRef: string | null;
  readonly existingHandoverRefIds: readonly string[];
  readonly lines: readonly HandoverLineInput[];
}

export interface WarehouseToVehicleHandoverResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly lifecycleOutcome:
    | 'prepared_pending_inspection'
    | 'acknowledged_advisory_proposal'
    | 'rejected';
  readonly verifiedLineCount: number;
  readonly totalProposedQty: string;
  readonly totalReservedProtectedQty: string;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function evaluateWarehouseToVehicleHandover(
  request: WarehouseToVehicleHandoverRequest,
): WarehouseToVehicleHandoverResult {
  const diags: VehicleStockDiagnostic[] = [];
  const whIds = [request.expectedSourceWarehouseId, request.actualSourceWarehouseId];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      warehouseIds: [...new Set(whIds)],
      action: request.action ?? 'coordinate_advisory',
      operationRef: request.handoverRefId,
    }),
  );

  // Duplicate handover check
  if (request.existingHandoverRefIds.includes(request.handoverRefId)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DuplicateHandover,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: `Duplicate handover reference "${request.handoverRefId}" has already been recorded.`,
        resolutionRequirement: 'Do not re-submit an existing handover claim.',
      }),
    );
  }

  // Linked plan/transfer reference
  if (!isNonEmptyString(request.linkedPlanOrTransferId)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.MissingInspectionEvidence,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: 'Handover must link to an existing authorized transfer or van-load plan reference.',
        resolutionRequirement: 'Provide the originating plan or transfer reference.',
      }),
    );
  }

  // Source warehouse verification
  if ((request.expectedSourceWarehouseId as string) !== (request.actualSourceWarehouseId as string)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.WrongWarehouse,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: `Source warehouse "${request.actualSourceWarehouseId}" does not match expected "${request.expectedSourceWarehouseId}".`,
        resolutionRequirement: 'Align handover source warehouse with the originating plan/transfer.',
      }),
    );
  }

  // Vehicle verification
  const vRes = validateVehicleCustodyReference(request.vehicleRef, request.targetTenantId);
  if (
    !vRes.valid ||
    (request.vehicleRef.vehicleRefId as string) !== (request.expectedVehicleRefId as string) ||
    request.vehicleOperationalStatus !== 'active'
  ) {
    diags.push(
      makeDiag({
        code:
          !vRes.valid && vRes.code === 'CUSTODY_TENANT_MISMATCH'
            ? VehicleStockDiagnosticCode.TenantMismatch
            : VehicleStockDiagnosticCode.UnauthorizedVehicle,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: !vRes.valid
          ? vRes.message
          : (request.vehicleRef.vehicleRefId as string) !== (request.expectedVehicleRefId as string)
            ? `Vehicle "${request.vehicleRef.vehicleRefId}" does not match expected "${request.expectedVehicleRefId}".`
            : `Vehicle status "${request.vehicleOperationalStatus}" is not eligible for handover.`,
        resolutionRequirement: 'Verify same-tenant active vehicle matches the expected vehicle.',
      }),
    );
  }

  // Driver verification
  const dRes = validateResponsibleCustodian(request.driverCustodian, request.targetTenantId);
  if (
    !dRes.valid ||
    !request.driverAuthorizedForVehicle ||
    (request.driverCustodian.custodianRefId as string) !== request.expectedDriverCustodianId
  ) {
    diags.push(
      makeDiag({
        code:
          !dRes.valid && dRes.code === 'CUSTODY_TENANT_MISMATCH'
            ? VehicleStockDiagnosticCode.TenantMismatch
            : VehicleStockDiagnosticCode.DriverCustodyMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: !dRes.valid
          ? dRes.message
          : (request.driverCustodian.custodianRefId as string) !== request.expectedDriverCustodianId
            ? `Driver "${request.driverCustodian.custodianRefId}" does not match expected "${request.expectedDriverCustodianId}".`
            : 'Driver is not explicitly authorized for this vehicle.',
        resolutionRequirement: 'Verify authorized same-tenant driver matches the handover assignment.',
      }),
    );
  }

  // Business date check
  const bdRes = validateIsoDateOnly(request.businessDate, 'businessDate');
  if (!bdRes.valid) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.FefoEligibilityViolation,
        severity: 'error',
        blocking: true,
        operationRef: request.handoverRefId,
        explanation: bdRes.message,
        resolutionRequirement: 'Supply a valid YYYY-MM-DD businessDate for expiry validation.',
      }),
    );
  }

  let totalProposed = ZERO;
  let totalReservedProtected = ZERO;
  let verifiedLineCount = 0;

  for (const line of request.lines) {
    const proposed = parsePositiveQty(line.proposedQty);
    const physOrNet = parseNonNegativeQty(line.physicalOrNetAvailableQty);
    const reserved = parseNonNegativeQty(line.activeReservedQty);

    if (proposed === null || physOrNet === null || reserved === null) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          evidenceRefs: [line.sourceEvidenceRef],
          explanation: 'Handover line quantities must be valid scaled integer strings.',
          resolutionRequirement: 'Fix invalid quantity formatting before handover evaluation.',
        }),
      );
      continue;
    }

    // Batch identity & product consistency
    const bCheck = validateBatchIdentifierStrict(line.batchId, 'batchId');
    if (!bCheck.valid || (line.productId as string) !== (line.expectedBatchProductId as string)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.BatchMismatch,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          evidenceRefs: [line.sourceEvidenceRef],
          explanation: !bCheck.valid
            ? bCheck.message
            : `Batch "${line.batchId}" belongs to product "${line.expectedBatchProductId}", not "${line.productId}".`,
          resolutionRequirement: 'Correct batch/product assignment before handover.',
        }),
      );
      continue;
    }

    // Stale stock snapshot check
    if (line.stockSnapshotRevision !== request.currentAvailabilitySnapshotRevision) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.StaleAvailabilitySnapshot,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          evidenceRefs: [line.sourceEvidenceRef],
          explanation: `Stock snapshot revision "${line.stockSnapshotRevision}" does not match current "${request.currentAvailabilitySnapshotRevision}".`,
          resolutionRequirement: 'Refresh availability evidence and re-evaluate handover.',
        }),
      );
    }

    // Batch disposition check
    if (line.batchDisposition === 'quarantined' || line.batchDisposition === 'rejected') {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuarantineRequired,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          evidenceRefs: [line.sourceEvidenceRef],
          explanation: `Batch "${line.batchId}" has ineligible disposition "${line.batchDisposition}".`,
          resolutionRequirement: 'Replace with an eligible batch.',
        }),
      );
    }

    // P3.4 expiry check (never invents nearExpiryThresholdDays; PolicyNotConfigured means unexpired pending near-expiry policy)
    if (bdRes.valid && line.expiryDate !== null) {
      const exp = deriveExpiryClassification({
        expiryDate: line.expiryDate,
        businessDate: request.businessDate,
        boundaryPolicy: request.expiryBoundaryPolicy,
        nearExpiryThresholdDays: request.nearExpiryThresholdDays ?? null,
      });
      if (exp.valid && exp.value.isExpired) {
        diags.push(
          makeDiag({
            code: VehicleStockDiagnosticCode.ExpiredStock,
            severity: 'error',
            blocking: true,
            operationRef: line.lineId,
            productId: line.productId,
            batchId: line.batchId,
            evidenceRefs: [line.sourceEvidenceRef],
            explanation: `Batch "${line.batchId}" expired on "${line.expiryDate}" relative to "${request.businessDate}".`,
            resolutionRequirement: 'Exclude expired stock from vehicle handover.',
          }),
        );
      } else if (!exp.valid && exp.code !== BatchErrorCode.PolicyNotConfigured) {
        diags.push(
          makeDiag({
            code: VehicleStockDiagnosticCode.FefoEligibilityViolation,
            severity: 'error',
            blocking: true,
            operationRef: line.lineId,
            productId: line.productId,
            batchId: line.batchId,
            evidenceRefs: [line.sourceEvidenceRef],
            explanation: exp.message,
            resolutionRequirement: 'Fix invalid expiry evidence before vehicle handover.',
          }),
        );
      }
    }

    // Single-pass reservation protection (no double deduction)
    let availableToLoad: ScaledQuantity;
    if (line.availableBasis === 'already_reservation_netted') {
      availableToLoad = physOrNet;
    } else {
      const net = subtractQuantity(physOrNet, reserved);
      availableToLoad = net < ZERO ? ZERO : net;
    }
    totalReservedProtected = addQuantity(totalReservedProtected, reserved);

    if (proposed > availableToLoad) {
      const code =
        reserved > ZERO &&
        line.availableBasis === 'gross_physical_minus_reserved' &&
        proposed <= physOrNet
          ? VehicleStockDiagnosticCode.ReservationProtectedStock
          : VehicleStockDiagnosticCode.QuantityOverrun;
      diags.push(
        makeDiag({
          code,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.batchId,
          expectedQty: serializeScaledQuantity(availableToLoad),
          observedQty: serializeScaledQuantity(proposed),
          differenceQty: diffAbsOrSigned(availableToLoad, proposed),
          evidenceRefs: [line.sourceEvidenceRef],
          explanation:
            code === VehicleStockDiagnosticCode.ReservationProtectedStock
              ? `Proposed handover quantity (${serializeScaledQuantity(proposed)}) intrudes on reservation-protected stock (reserved=${serializeScaledQuantity(reserved)}, free=${serializeScaledQuantity(availableToLoad)}).`
              : `Proposed handover quantity (${serializeScaledQuantity(proposed)}) exceeds eligible available stock (${serializeScaledQuantity(availableToLoad)}).`,
          resolutionRequirement: 'Reduce handover quantity to or below reservation-safe available stock.',
        }),
      );
    }

    totalProposed = addQuantity(totalProposed, proposed);
    verifiedLineCount += 1;
  }

  const sortedDiags = sortDiagnostics(diags);
  const hasBlocking = sortedDiags.some((d) => d.blocking);
  const lifecycleOutcome: WarehouseToVehicleHandoverResult['lifecycleOutcome'] = hasBlocking
    ? 'rejected'
    : isNonEmptyString(request.handoverInspectionEvidenceRef) &&
        isNonEmptyString(request.driverAcknowledgementRef)
      ? 'acknowledged_advisory_proposal'
      : 'prepared_pending_inspection';

  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok: !hasBlocking,
    lifecycleOutcome,
    verifiedLineCount,
    totalProposedQty: serializeScaledQuantity(totalProposed),
    totalReservedProtectedQty: serializeScaledQuantity(totalReservedProtected),
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      handoverRefId: request.handoverRefId,
      lifecycleOutcome,
      verifiedLineCount,
      totalProposedQty: serializeScaledQuantity(totalProposed),
      sortedDiags,
    }),
  });
}

// ---------------------------------------------------------------------------
// 6. Delivery-Related Vehicle Stock Tracking (Non-Mutating)
// ---------------------------------------------------------------------------

export type DeliveryOutcomeKind =
  | 'confirmed_full'
  | 'confirmed_partial'
  | 'cancelled'
  | 'failed';

export interface DeliveryOutcomeInput {
  readonly deliveryRefId: DeliveryRefId;
  readonly tenantId: TenantId;
  readonly customerTenantId: TenantId;
  readonly customerId: string;
  readonly orderId: OrderReferenceId;
  readonly orderLineId: OrderLineRefId;
  readonly loadPlanRefId: VanLoadPlanId | string;
  readonly vehicleRefId: VehicleRefId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly plannedQty: string;
  readonly confirmedDeliveredQty: string;
  readonly outcomeKind: DeliveryOutcomeKind;
  readonly exceptionRef: string | null;
  readonly evidenceRef: string;
}

export interface DeliveryCoordinationRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly action?: VehicleStockExecutionAction;
  readonly vehicleRefId: VehicleRefId;
  readonly vehicleStockByBatch: Readonly<Record<string, string>>; // key: `${productId}|${batchId}`
  readonly existingDeliveryRefIds: readonly string[];
  readonly outcomes: readonly DeliveryOutcomeInput[];
}

export interface DeliveryOutcomeSummary {
  readonly deliveryRefId: DeliveryRefId;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly plannedQty: string;
  readonly confirmedDeliveredQty: string;
  readonly undeliveredQty: string;
  readonly outcomeKind: DeliveryOutcomeKind;
  readonly isPostedDeliveryMovement: false;
  readonly closingStockInferredFromOrderStatus: false;
}

export interface DeliveryCoordinationResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly summaries: readonly DeliveryOutcomeSummary[];
  readonly totalConfirmedDeliveredQty: string;
  readonly totalUndeliveredQty: string;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function evaluateDeliveryOutcomes(
  request: DeliveryCoordinationRequest,
): DeliveryCoordinationResult {
  const diags: VehicleStockDiagnostic[] = [];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      action: request.action ?? 'coordinate_advisory',
      operationRef: `delivery_coordination:${request.vehicleRefId}`,
    }),
  );

  const seenDeliveryIds = new Set<string>(request.existingDeliveryRefIds);
  const cumulativeByBatch = new Map<string, ScaledQuantity>();
  const summaries: DeliveryOutcomeSummary[] = [];
  let totalConfirmed = ZERO;
  let totalUndelivered = ZERO;

  for (const out of request.outcomes) {
    const opRef = out.deliveryRefId as string;

    if (
      (out.tenantId as string) !== (request.targetTenantId as string) ||
      (out.customerTenantId as string) !== (request.targetTenantId as string)
    ) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.TenantMismatch,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          evidenceRefs: [out.evidenceRef],
          explanation: `Delivery "${opRef}" has tenant/customer tenant mismatch against "${request.targetTenantId}".`,
          resolutionRequirement: 'Ensure delivery and customer belong to the target tenant.',
        }),
      );
      continue;
    }

    if ((out.vehicleRefId as string) !== (request.vehicleRefId as string)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.UnauthorizedVehicle,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          evidenceRefs: [out.evidenceRef],
          explanation: `Delivery "${opRef}" references vehicle "${out.vehicleRefId}" instead of "${request.vehicleRefId}".`,
          resolutionRequirement: 'Match delivery record to the active vehicle custody reference.',
        }),
      );
      continue;
    }

    if (seenDeliveryIds.has(opRef)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DuplicateDelivery,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          evidenceRefs: [out.evidenceRef],
          explanation: `Duplicate delivery claim "${opRef}" detected.`,
          resolutionRequirement: 'Remove duplicate delivery reference before coordination.',
        }),
      );
      continue;
    }
    seenDeliveryIds.add(opRef);

    const planned = parseNonNegativeQty(out.plannedQty);
    const confirmed = parseNonNegativeQty(out.confirmedDeliveredQty);
    if (planned === null || confirmed === null) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          evidenceRefs: [out.evidenceRef],
          explanation: 'Delivery quantities must be non-negative scaled integer strings.',
          resolutionRequirement: 'Correct planned/confirmed delivery quantities.',
        }),
      );
      continue;
    }

    // Cancelled / failed deliveries must not claim confirmed delivered stock
    if (
      (out.outcomeKind === 'cancelled' || out.outcomeKind === 'failed') &&
      confirmed > ZERO
    ) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.ConflictingOnlineState,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          expectedQty: '0',
          observedQty: serializeScaledQuantity(confirmed),
          differenceQty: serializeScaledQuantity(confirmed),
          evidenceRefs: [out.evidenceRef],
          explanation: `Delivery outcome "${out.outcomeKind}" cannot report positive confirmedDeliveredQty (${serializeScaledQuantity(confirmed)}).`,
          resolutionRequirement: 'Record confirmedDeliveredQty as 0 for cancelled or failed deliveries.',
        }),
      );
      continue;
    }

    if (confirmed > planned) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityOverrun,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          expectedQty: serializeScaledQuantity(planned),
          observedQty: serializeScaledQuantity(confirmed),
          differenceQty: diffAbsOrSigned(planned, confirmed),
          evidenceRefs: [out.evidenceRef],
          explanation: `Confirmed delivery (${serializeScaledQuantity(confirmed)}) exceeds planned quantity (${serializeScaledQuantity(planned)}).`,
          resolutionRequirement: 'Reconcile delivery variance against original load plan.',
        }),
      );
    }

    // Cumulative vehicle stock check across multiple deliveries (prevents double allocation)
    const batchKey = `${out.productId}|${out.batchId}`;
    const rawStock = request.vehicleStockByBatch[batchKey];
    const available = rawStock !== undefined ? parseNonNegativeQty(rawStock) : null;
    if (available === null) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.MissingVehicleStock,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          evidenceRefs: [out.evidenceRef],
          explanation: `No authoritative vehicle stock evidence found for batch "${out.batchId}" of product "${out.productId}".`,
          resolutionRequirement: 'Verify handover stock evidence before recording delivery outcomes.',
        }),
      );
      continue;
    }

    const nextCum = addQuantity(cumulativeByBatch.get(batchKey) ?? ZERO, confirmed);
    cumulativeByBatch.set(batchKey, nextCum);
    if (nextCum > available) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityOverrun,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: out.productId,
          batchId: out.batchId,
          expectedQty: serializeScaledQuantity(available),
          observedQty: serializeScaledQuantity(nextCum),
          differenceQty: diffAbsOrSigned(available, nextCum),
          evidenceRefs: [out.evidenceRef],
          explanation: `Cumulative delivered quantity (${serializeScaledQuantity(nextCum)}) exceeds vehicle stock evidence (${serializeScaledQuantity(available)}) for batch "${out.batchId}".`,
          resolutionRequirement: 'Prevent double-allocation or overrun beyond handed-over vehicle batch stock.',
        }),
      );
    }

    const undelivered = planned > confirmed ? subtractQuantity(planned, confirmed) : ZERO;
    totalConfirmed = addQuantity(totalConfirmed, confirmed);
    totalUndelivered = addQuantity(totalUndelivered, undelivered);

    summaries.push(
      Object.freeze({
        deliveryRefId: out.deliveryRefId,
        productId: out.productId,
        batchId: out.batchId,
        plannedQty: serializeScaledQuantity(planned),
        confirmedDeliveredQty: serializeScaledQuantity(confirmed),
        undeliveredQty: serializeScaledQuantity(undelivered),
        outcomeKind: out.outcomeKind,
        isPostedDeliveryMovement: false,
        closingStockInferredFromOrderStatus: false,
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  const sortedSummaries = Object.freeze(
    [...summaries].sort((a, b) => compareText(a.deliveryRefId as string, b.deliveryRefId as string)),
  );
  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    summaries: sortedSummaries,
    totalConfirmedDeliveredQty: serializeScaledQuantity(totalConfirmed),
    totalUndeliveredQty: serializeScaledQuantity(totalUndelivered),
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      ok,
      sortedSummaries,
      totalConfirmed: serializeScaledQuantity(totalConfirmed),
      sortedDiags,
    }),
  });
}

// ---------------------------------------------------------------------------
// 7. Customer Returns Management (Non-Mutating — Never Auto-Available)
// ---------------------------------------------------------------------------

export type CustomerReturnCondition =
  | 'unopened_saleable'
  | 'damaged'
  | 'expired'
  | 'near_expiry'
  | 'wrong_product'
  | 'wrong_batch'
  | 'quality_concern'
  | 'quarantine_required'
  | 'inspection_pending'
  | 'unknown_or_disputed';

export type CustomerReturnDisposition =
  | 'pending_inspection'
  | 'proposed_acceptance'
  | 'quarantine'
  | 'rejection'
  | 'proposed_warehouse_return'
  | 'requires_further_investigation';

export interface CustomerReturnInput {
  readonly returnId: string;
  readonly tenantId: TenantId;
  readonly customerTenantId: TenantId;
  readonly originalDeliveryRefId: DeliveryRefId;
  readonly originalOrderId: OrderReferenceId;
  readonly vehicleRefId: VehicleRefId;
  readonly deliveredProductId: ProductId;
  readonly deliveredBatchId: BatchId;
  readonly deliveredQtyEvidence: string;
  readonly returnedProductId: ProductId;
  readonly returnedBatchId: BatchId;
  readonly returnedQty: string;
  readonly returnReason: string;
  readonly condition: CustomerReturnCondition;
  readonly expiryDate: string | null;
  readonly businessDate: string;
  readonly expiryBoundaryPolicy: ExpiryBoundaryPolicy;
  readonly nearExpiryThresholdDays?: number | null;
  readonly inspectionOutcome: 'pending' | 'inspected_ok' | 'inspected_failed' | 'disputed';
  readonly evidenceRef: string;
}

export interface CustomerReturnCoordinationRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly action?: VehicleStockExecutionAction;
  readonly existingReturnIds: readonly string[];
  readonly returns: readonly CustomerReturnInput[];
}

export interface CustomerReturnDecision {
  readonly returnId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly returnedQty: string;
  readonly condition: CustomerReturnCondition;
  readonly proposedDisposition: CustomerReturnDisposition;
  readonly resolutionStatus: 'pending_human_review' | 'quarantined_unavailable' | 'rejected_unavailable';
  readonly availableForPlanning: false;
  readonly requiresAuthorizedQuarantineRelease: boolean;
}

export interface CustomerReturnCoordinationResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly decisions: readonly CustomerReturnDecision[];
  readonly totalReturnedQty: string;
  readonly totalQuarantinedQty: string;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function evaluateCustomerReturns(
  request: CustomerReturnCoordinationRequest,
): CustomerReturnCoordinationResult {
  const diags: VehicleStockDiagnostic[] = [];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      action: request.action ?? 'coordinate_advisory',
      operationRef: 'customer_returns_coordination',
    }),
  );

  const seenReturnIds = new Set<string>(request.existingReturnIds);
  const cumulativeByDelivery = new Map<string, ScaledQuantity>();
  const decisions: CustomerReturnDecision[] = [];
  let totalReturned = ZERO;
  let totalQuarantined = ZERO;

  for (const ret of request.returns) {
    const opRef = ret.returnId;

    if (
      (ret.tenantId as string) !== (request.targetTenantId as string) ||
      (ret.customerTenantId as string) !== (request.targetTenantId as string)
    ) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.TenantMismatch,
          severity: 'critical',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          evidenceRefs: [ret.evidenceRef],
          explanation: `Customer return "${opRef}" has tenant mismatch against "${request.targetTenantId}".`,
          resolutionRequirement: 'Ensure return and customer match the target tenant.',
        }),
      );
      continue;
    }

    if (seenReturnIds.has(opRef)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DuplicateReturn,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          evidenceRefs: [ret.evidenceRef],
          explanation: `Duplicate customer return claim "${opRef}" rejected.`,
          resolutionRequirement: 'Deduplicate return claim references.',
        }),
      );
      continue;
    }
    seenReturnIds.add(opRef);

    const deliveredQty = parseNonNegativeQty(ret.deliveredQtyEvidence);
    const returnedQty = parsePositiveQty(ret.returnedQty);
    if (deliveredQty === null || returnedQty === null) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          evidenceRefs: [ret.evidenceRef],
          explanation: 'Return quantities must be valid scaled integer strings.',
          resolutionRequirement: 'Correct delivered/returned quantities.',
        }),
      );
      continue;
    }

    // Wrong product / wrong batch
    const isWrongProduct = (ret.returnedProductId as string) !== (ret.deliveredProductId as string);
    const isWrongBatch = (ret.returnedBatchId as string) !== (ret.deliveredBatchId as string);
    if (isWrongProduct) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.ProductMismatch,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          evidenceRefs: [ret.evidenceRef],
          explanation: `Returned product "${ret.returnedProductId}" does not match delivered "${ret.deliveredProductId}".`,
          resolutionRequirement: 'Segregate mismatched product for investigation and quarantine.',
        }),
      );
    }
    if (isWrongBatch) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.BatchMismatch,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          evidenceRefs: [ret.evidenceRef],
          explanation: `Returned batch "${ret.returnedBatchId}" does not match original delivered batch "${ret.deliveredBatchId}".`,
          resolutionRequirement: 'Preserve original batch identity; route mismatched batch to investigation/quarantine.',
        }),
      );
    }

    // Cumulative return qty vs delivery evidence
    const delKey = `${ret.originalDeliveryRefId}|${ret.deliveredProductId}|${ret.deliveredBatchId}`;
    const nextCum = addQuantity(cumulativeByDelivery.get(delKey) ?? ZERO, returnedQty);
    cumulativeByDelivery.set(delKey, nextCum);
    if (nextCum > deliveredQty) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityOverrun,
          severity: 'error',
          blocking: true,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          expectedQty: serializeScaledQuantity(deliveredQty),
          observedQty: serializeScaledQuantity(nextCum),
          differenceQty: diffAbsOrSigned(deliveredQty, nextCum),
          evidenceRefs: [ret.evidenceRef],
          explanation: `Cumulative returned quantity (${serializeScaledQuantity(nextCum)}) exceeds delivery evidence (${serializeScaledQuantity(deliveredQty)}).`,
          resolutionRequirement: 'Investigate excess return quantity before disposition.',
        }),
      );
    }

    // P3.4 expiry check
    let isExpiredByAuthority = ret.condition === 'expired';
    if (ret.expiryDate !== null) {
      const expRes = deriveExpiryClassification({
        expiryDate: ret.expiryDate,
        businessDate: ret.businessDate,
        boundaryPolicy: ret.expiryBoundaryPolicy,
        nearExpiryThresholdDays: ret.nearExpiryThresholdDays ?? null,
      });
      if (expRes.valid && expRes.value.isExpired) {
        isExpiredByAuthority = true;
      }
    }

    // Explicit disposition mapping (NEVER auto-available)
    let proposedDisposition: CustomerReturnDisposition;
    let resolutionStatus: CustomerReturnDecision['resolutionStatus'];
    let requiresAuthorizedQuarantineRelease = false;

    if (isExpiredByAuthority) {
      proposedDisposition = 'rejection';
      resolutionStatus = 'rejected_unavailable';
      requiresAuthorizedQuarantineRelease = true;
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.ExpiredStock,
          severity: 'error',
          blocking: false,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          observedQty: serializeScaledQuantity(returnedQty),
          evidenceRefs: [ret.evidenceRef],
          explanation: `Returned batch "${ret.returnedBatchId}" is expired and excluded from availability.`,
          resolutionRequirement: 'Hold as rejected/unavailable pending authorized disposal or return policy.',
        }),
      );
    } else if (
      ret.condition === 'damaged' ||
      ret.condition === 'quality_concern' ||
      ret.condition === 'quarantine_required' ||
      isWrongBatch ||
      isWrongProduct
    ) {
      proposedDisposition = 'quarantine';
      resolutionStatus = 'quarantined_unavailable';
      requiresAuthorizedQuarantineRelease = true;
      totalQuarantined = addQuantity(totalQuarantined, returnedQty);
      diags.push(
        makeDiag({
          code:
            ret.condition === 'damaged'
              ? VehicleStockDiagnosticCode.DamagedStock
              : VehicleStockDiagnosticCode.QuarantineRequired,
          severity: 'warning',
          blocking: false,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          observedQty: serializeScaledQuantity(returnedQty),
          evidenceRefs: [ret.evidenceRef],
          explanation: `Returned stock in condition "${ret.condition}" is quarantined and remains strictly unavailable.`,
          resolutionRequirement: 'Requires authorized inspection and explicit quarantine release before any reuse.',
        }),
      );
    } else if (
      ret.condition === 'unknown_or_disputed' ||
      ret.inspectionOutcome === 'disputed'
    ) {
      proposedDisposition = 'requires_further_investigation';
      resolutionStatus = 'quarantined_unavailable';
      requiresAuthorizedQuarantineRelease = true;
      totalQuarantined = addQuantity(totalQuarantined, returnedQty);
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.MissingInspectionEvidence,
          severity: 'warning',
          blocking: false,
          operationRef: opRef,
          productId: ret.returnedProductId,
          batchId: ret.returnedBatchId,
          observedQty: serializeScaledQuantity(returnedQty),
          evidenceRefs: [ret.evidenceRef],
          explanation: `Returned stock has condition "${ret.condition}" / inspection "${ret.inspectionOutcome}"; cannot propose acceptance.`,
          resolutionRequirement: 'Complete formal inspection before proposing disposition.',
        }),
      );
    } else if (
      ret.condition === 'inspection_pending' ||
      ret.condition === 'near_expiry' ||
      ret.inspectionOutcome === 'pending'
    ) {
      proposedDisposition = 'pending_inspection';
      resolutionStatus = 'pending_human_review';
      requiresAuthorizedQuarantineRelease = true;
    } else if (ret.condition === 'unopened_saleable' && ret.inspectionOutcome === 'inspected_ok') {
      proposedDisposition = 'proposed_warehouse_return';
      resolutionStatus = 'pending_human_review';
    } else {
      proposedDisposition = 'rejection';
      resolutionStatus = 'rejected_unavailable';
      requiresAuthorizedQuarantineRelease = true;
    }

    totalReturned = addQuantity(totalReturned, returnedQty);
    decisions.push(
      Object.freeze({
        returnId: ret.returnId,
        productId: ret.returnedProductId,
        batchId: ret.returnedBatchId,
        returnedQty: serializeScaledQuantity(returnedQty),
        condition: ret.condition,
        proposedDisposition,
        resolutionStatus,
        availableForPlanning: false,
        requiresAuthorizedQuarantineRelease,
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  const sortedDecisions = Object.freeze(
    [...decisions].sort((a, b) => compareText(a.returnId, b.returnId)),
  );
  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    decisions: sortedDecisions,
    totalReturnedQty: serializeScaledQuantity(totalReturned),
    totalQuarantinedQty: serializeScaledQuantity(totalQuarantined),
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      ok,
      sortedDecisions,
      totalReturned: serializeScaledQuantity(totalReturned),
      sortedDiags,
    }),
  });
}

export interface QuarantineReleaseRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly returnId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly authorizedQualityApprover: boolean;
  readonly inspectionEvidenceRef: string | null;
}

export interface QuarantineReleaseResult extends VehicleStockNonClaims {
  readonly allowed: boolean;
  readonly stockBecomesAvailable: false;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
}

/**
 * Quarantine release gate: ALWAYS fails closed for AI actors, unauthorized
 * users, missing inspection evidence, and never makes stock automatically
 * available while P3.7.5 blockers remain open.
 */
export function evaluateQuarantineReleaseProposal(
  request: QuarantineReleaseRequest,
): QuarantineReleaseResult {
  const diags: VehicleStockDiagnostic[] = [];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      action: 'release_quarantine',
      operationRef: request.returnId,
    }),
  );

  if (!request.authorizedQualityApprover || !isNonEmptyString(request.inspectionEvidenceRef)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.UnauthorizedQuarantineRelease,
        severity: 'critical',
        blocking: true,
        operationRef: request.returnId,
        productId: request.productId,
        batchId: request.batchId,
        explanation: !request.authorizedQualityApprover
          ? 'Caller is not authorized to release quarantined stock.'
          : 'Quarantine release proposal requires explicit inspection evidence.',
        resolutionRequirement: 'Obtain authorized quality inspection sign-off before proposing release.',
      }),
    );
  }

  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    allowed: false,
    stockBecomesAvailable: false,
    diagnostics: sortDiagnostics(diags),
  });
}

// ---------------------------------------------------------------------------
// 8. Undelivered Stock Return & Vehicle Unloading Coordination
// ---------------------------------------------------------------------------

export interface VehicleUnloadLineInput {
  readonly lineId: string;
  readonly productId: ProductId;
  readonly expectedBatchId: BatchId;
  readonly observedBatchId: BatchId;
  readonly expectedRemainingQty: string;
  readonly physicallyReturnedGoodQty: string;
  readonly physicallyReturnedDamagedQty: string;
  readonly physicallyReturnedQuarantinedQty: string;
  readonly physicallyReturnedRejectedQty: string;
  readonly unresolvedCustomerReturnQty: string;
  readonly inspectionEvidenceRef: string | null;
}

export interface VehicleUnloadReturnRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly unloadRefId: string;
  readonly handoverRefId: string;
  readonly expectedDestinationWarehouseId: WarehouseId;
  readonly actualDestinationWarehouseId: WarehouseId;
  readonly expectedCustodianId: string;
  readonly actualCustodian: ResponsibleCustodian;
  readonly vehicleRef: VehicleCustodyReference;
  readonly existingUnloadRefIds: readonly string[];
  readonly lines: readonly VehicleUnloadLineInput[];
}

export interface VehicleUnloadLineSummary {
  readonly lineId: string;
  readonly productId: ProductId;
  readonly expectedBatchId: BatchId;
  readonly observedBatchId: BatchId;
  readonly expectedRemainingQty: string;
  readonly totalObservedReturnedQty: string;
  readonly missingQty: string;
  readonly excessQty: string;
  readonly discrepancyCategories: readonly ReceivingDiscrepancyCategory[];
  readonly isWarehouseInventoryPosted: false;
  readonly makesReturnedStockAvailable: false;
}

export interface VehicleUnloadReturnResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly lineSummaries: readonly VehicleUnloadLineSummary[];
  readonly totalExpectedQty: string;
  readonly totalObservedReturnedQty: string;
  readonly totalMissingQty: string;
  readonly totalExcessQty: string;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function evaluateVehicleUnloadReturn(
  request: VehicleUnloadReturnRequest,
): VehicleUnloadReturnResult {
  const diags: VehicleStockDiagnostic[] = [];
  const whIds = [...new Set([request.expectedDestinationWarehouseId, request.actualDestinationWarehouseId])];
  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      warehouseIds: whIds,
      operationRef: request.unloadRefId,
    }),
  );

  if (request.existingUnloadRefIds.includes(request.unloadRefId)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DuplicateUnloadClaim,
        severity: 'error',
        blocking: true,
        operationRef: request.unloadRefId,
        explanation: `Duplicate vehicle unload claim "${request.unloadRefId}" rejected.`,
        resolutionRequirement: 'Do not submit duplicate unloading acknowledgements.',
      }),
    );
  }

  if (
    (request.expectedDestinationWarehouseId as string) !==
    (request.actualDestinationWarehouseId as string)
  ) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.WrongWarehouse,
        severity: 'critical',
        blocking: true,
        operationRef: request.unloadRefId,
        explanation: `Unload destination warehouse "${request.actualDestinationWarehouseId}" does not match expected "${request.expectedDestinationWarehouseId}".`,
        resolutionRequirement: 'Route unloading to the authorized destination warehouse.',
      }),
    );
  }

  const vRes = validateVehicleCustodyReference(request.vehicleRef, request.targetTenantId);
  if (!vRes.valid) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.UnauthorizedVehicle,
        severity: 'critical',
        blocking: true,
        operationRef: request.unloadRefId,
        explanation: vRes.message,
        resolutionRequirement: 'Provide a valid same-tenant VehicleCustodyReference.',
      }),
    );
  }

  const cRes = validateResponsibleCustodian(request.actualCustodian, request.targetTenantId);
  if (!cRes.valid || (request.actualCustodian.custodianRefId as string) !== request.expectedCustodianId) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DriverCustodyMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: request.unloadRefId,
        explanation: !cRes.valid
          ? cRes.message
          : `Unloading custodian "${request.actualCustodian.custodianRefId}" does not match expected "${request.expectedCustodianId}".`,
        resolutionRequirement: 'Confirm authorized custody ownership before unloading.',
      }),
    );
  }

  let totalExpected = ZERO;
  let totalObserved = ZERO;
  let totalMissing = ZERO;
  let totalExcess = ZERO;
  const lineSummaries: VehicleUnloadLineSummary[] = [];

  for (const line of request.lines) {
    const expected = parseNonNegativeQty(line.expectedRemainingQty);
    const good = parseNonNegativeQty(line.physicallyReturnedGoodQty);
    const dmg = parseNonNegativeQty(line.physicallyReturnedDamagedQty);
    const quar = parseNonNegativeQty(line.physicallyReturnedQuarantinedQty);
    const rej = parseNonNegativeQty(line.physicallyReturnedRejectedQty);
    const unresRet = parseNonNegativeQty(line.unresolvedCustomerReturnQty);

    if (
      expected === null ||
      good === null ||
      dmg === null ||
      quar === null ||
      rej === null ||
      unresRet === null
    ) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          explanation: 'Unload line quantities must be valid non-negative scaled integer strings.',
          resolutionRequirement: 'Correct unload line quantities.',
        }),
      );
      continue;
    }

    const categories: ReceivingDiscrepancyCategory[] = [];
    const observed = addQuantity(addQuantity(good, dmg), addQuantity(quar, rej));
    const missing = expected > observed ? subtractQuantity(expected, observed) : ZERO;
    const excess = observed > expected ? subtractQuantity(observed, expected) : ZERO;

    if ((line.expectedBatchId as string) !== (line.observedBatchId as string)) {
      categories.push('wrong_batch_or_product_identity');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.BatchMismatch,
          severity: 'error',
          blocking: true,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          explanation: `Observed batch "${line.observedBatchId}" does not match expected handover batch "${line.expectedBatchId}".`,
          resolutionRequirement: 'Quarantine mismatched batch pending identity reconciliation.',
        }),
      );
    }

    if (missing > ZERO) {
      categories.push('shortage');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.MissingVehicleStock,
          severity: 'error',
          blocking: false,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          expectedQty: serializeScaledQuantity(expected),
          observedQty: serializeScaledQuantity(observed),
          differenceQty: diffAbsOrSigned(expected, observed),
          explanation: `Missing stock discrepancy of ${serializeScaledQuantity(missing)} during vehicle unloading.`,
          resolutionRequirement: 'Open discrepancy investigation; do not auto-close custody.',
        }),
      );
    }

    if (excess > ZERO) {
      categories.push('excess');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.ExcessStock,
          severity: 'warning',
          blocking: false,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          expectedQty: serializeScaledQuantity(expected),
          observedQty: serializeScaledQuantity(observed),
          differenceQty: diffAbsOrSigned(expected, observed),
          explanation: `Excess stock discrepancy of ${serializeScaledQuantity(excess)} observed during unloading.`,
          resolutionRequirement: 'Isolate excess quantity for verification; never silently add to inventory.',
        }),
      );
    }

    if (dmg > ZERO) {
      categories.push('damaged_stock');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DamagedStock,
          severity: 'warning',
          blocking: false,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          observedQty: serializeScaledQuantity(dmg),
          explanation: `Damaged unloading quantity (${serializeScaledQuantity(dmg)}) recorded.`,
          resolutionRequirement: 'Segregate damaged stock in quarantine pending authorized disposition.',
        }),
      );
    }

    if (unresRet > ZERO) {
      categories.push('unresolved_inspection');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.UnresolvedReceivingDiscrepancy,
          severity: 'warning',
          blocking: false,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          observedQty: serializeScaledQuantity(unresRet),
          explanation: `Unresolved customer-return quantity (${serializeScaledQuantity(unresRet)}) remains pending inspection.`,
          resolutionRequirement: 'Inspect and resolve customer return quantities prior to closure.',
        }),
      );
    }

    if (!isNonEmptyString(line.inspectionEvidenceRef)) {
      categories.push('unresolved_inspection');
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.MissingInspectionEvidence,
          severity: 'warning',
          blocking: false,
          operationRef: line.lineId,
          productId: line.productId,
          batchId: line.observedBatchId,
          explanation: 'Unload line lacks formal receiving inspection evidence reference.',
          resolutionRequirement: 'Attach inspection evidence before marking return reconciled.',
        }),
      );
    }

    totalExpected = addQuantity(totalExpected, expected);
    totalObserved = addQuantity(totalObserved, observed);
    totalMissing = addQuantity(totalMissing, missing);
    totalExcess = addQuantity(totalExcess, excess);

    lineSummaries.push(
      Object.freeze({
        lineId: line.lineId,
        productId: line.productId,
        expectedBatchId: line.expectedBatchId,
        observedBatchId: line.observedBatchId,
        expectedRemainingQty: serializeScaledQuantity(expected),
        totalObservedReturnedQty: serializeScaledQuantity(observed),
        missingQty: serializeScaledQuantity(missing),
        excessQty: serializeScaledQuantity(excess),
        discrepancyCategories: Object.freeze([...new Set(categories)].sort(compareText)),
        isWarehouseInventoryPosted: false,
        makesReturnedStockAvailable: false,
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  const sortedSummaries = Object.freeze(
    [...lineSummaries].sort((a, b) => compareText(a.lineId, b.lineId)),
  );
  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    lineSummaries: sortedSummaries,
    totalExpectedQty: serializeScaledQuantity(totalExpected),
    totalObservedReturnedQty: serializeScaledQuantity(totalObserved),
    totalMissingQty: serializeScaledQuantity(totalMissing),
    totalExcessQty: serializeScaledQuantity(totalExcess),
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      unloadRefId: request.unloadRefId,
      ok,
      sortedSummaries,
      sortedDiags,
    }),
  });
}

// ---------------------------------------------------------------------------
// 9. Exact BigInt Quantity Conservation & Reconciliation
// ---------------------------------------------------------------------------

export interface BatchConservationInput {
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly originalHandoverQty: string;
  readonly deliveryConfirmedQty: string;
  readonly customerReturnedQty: string;
  readonly remainingVehicleUnreturnedQty: string;
  readonly undeliveredReturnedGoodQty: string;
  readonly damagedQty: string;
  readonly quarantinedQty: string;
  readonly rejectedQty: string;
  readonly unresolvedDiscrepancyQty: string;
  readonly excessObservedQty: string;
}

export interface BatchConservationResult {
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly conserved: boolean;
  readonly doubleCountingDetected: boolean;
  readonly originalHandoverQty: string;
  readonly netDeliveredQty: string;
  readonly totalWarehouseReturnedDisjointQty: string;
  readonly remainingVehicleUnreturnedQty: string;
  readonly unresolvedDiscrepancyQty: string;
  readonly excessObservedQty: string;
  readonly leftHandSideQty: string;
  readonly rightHandSideQty: string;
  readonly varianceQty: string;
}

export interface VehicleStockReconciliationReport extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly allConserved: boolean;
  readonly batchResults: readonly BatchConservationResult[];
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

/**
 * Disjoint BigInt conservation proof (no double counting):
 *   netDelivered = deliveryConfirmed - customerReturned   (requires customerReturned <= deliveryConfirmed)
 *   totalReturnedDisjoint = undeliveredReturnedGood + damaged + quarantined + rejected
 *   LHS = originalHandover + excessObserved
 *   RHS = netDelivered + totalReturnedDisjoint + remainingVehicleUnreturned + unresolvedDiscrepancy
 *
 * A returned unit is NEVER counted simultaneously as netDelivered, remaining on
 * vehicle, and warehouse-returned.
 */
export function reconcileVehicleStockLifecycle(
  items: readonly BatchConservationInput[],
): VehicleStockReconciliationReport {
  const diags: VehicleStockDiagnostic[] = [];
  const batchResults: BatchConservationResult[] = [];
  const seenBatchKeys = new Set<string>();

  for (const item of items) {
    const key = `${item.productId}|${item.batchId}`;
    if (seenBatchKeys.has(key)) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.DuplicateIdentity,
          severity: 'critical',
          blocking: true,
          productId: item.productId,
          batchId: item.batchId,
          explanation: `Duplicate conservation entry for (${item.productId}, ${item.batchId}) would double-count stock.`,
          resolutionRequirement: 'Aggregate each (productId, batchId) into a single reconciliation row.',
        }),
      );
      continue;
    }
    seenBatchKeys.add(key);

    const handover = parseNonNegativeQty(item.originalHandoverQty);
    const delivered = parseNonNegativeQty(item.deliveryConfirmedQty);
    const custRet = parseNonNegativeQty(item.customerReturnedQty);
    const remVehicle = parseNonNegativeQty(item.remainingVehicleUnreturnedQty);
    const undelRetGood = parseNonNegativeQty(item.undeliveredReturnedGoodQty);
    const damaged = parseNonNegativeQty(item.damagedQty);
    const quarantined = parseNonNegativeQty(item.quarantinedQty);
    const rejected = parseNonNegativeQty(item.rejectedQty);
    const unresolved = parseNonNegativeQty(item.unresolvedDiscrepancyQty);
    const excess = parseNonNegativeQty(item.excessObservedQty);

    if (
      handover === null ||
      delivered === null ||
      custRet === null ||
      remVehicle === null ||
      undelRetGood === null ||
      damaged === null ||
      quarantined === null ||
      rejected === null ||
      unresolved === null ||
      excess === null
    ) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityInvalid,
          severity: 'critical',
          blocking: true,
          productId: item.productId,
          batchId: item.batchId,
          explanation: 'Conservation input contains an invalid or negative scaled quantity.',
          resolutionRequirement: 'Supply non-negative base-10 scaled integer strings.',
        }),
      );
      continue;
    }

    if (custRet > delivered) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.QuantityOverrun,
          severity: 'critical',
          blocking: true,
          productId: item.productId,
          batchId: item.batchId,
          expectedQty: serializeScaledQuantity(delivered),
          observedQty: serializeScaledQuantity(custRet),
          differenceQty: diffAbsOrSigned(delivered, custRet),
          explanation: `Customer return (${serializeScaledQuantity(custRet)}) exceeds delivered quantity (${serializeScaledQuantity(delivered)}).`,
          resolutionRequirement: 'Reconcile customer return claim against verified delivery evidence.',
        }),
      );
    }

    const netDelivered = delivered >= custRet ? subtractQuantity(delivered, custRet) : ZERO;
    const totalReturnedDisjoint = addQuantity(
      addQuantity(undelRetGood, damaged),
      addQuantity(quarantined, rejected),
    );
    const lhs = addQuantity(handover, excess);
    const rhs = addQuantity(
      addQuantity(netDelivered, totalReturnedDisjoint),
      addQuantity(remVehicle, unresolved),
    );
    const conserved = custRet <= delivered && lhs === rhs;
    const varianceQty = diffAbsOrSigned(lhs, rhs);

    if (!conserved) {
      diags.push(
        makeDiag({
          code: VehicleStockDiagnosticCode.UnaccountedQuantity,
          severity: 'critical',
          blocking: true,
          productId: item.productId,
          batchId: item.batchId,
          expectedQty: serializeScaledQuantity(lhs),
          observedQty: serializeScaledQuantity(rhs),
          differenceQty: varianceQty,
          explanation: `Quantity conservation mismatch for batch "${item.batchId}": LHS=${serializeScaledQuantity(lhs)} vs RHS=${serializeScaledQuantity(rhs)} (variance=${varianceQty}).`,
          resolutionRequirement: 'Account for missing, excess, or double-counted quantities before reconciliation.',
        }),
      );
    }

    batchResults.push(
      Object.freeze({
        productId: item.productId,
        batchId: item.batchId,
        conserved,
        doubleCountingDetected: !conserved && rhs > lhs,
        originalHandoverQty: serializeScaledQuantity(handover),
        netDeliveredQty: serializeScaledQuantity(netDelivered),
        totalWarehouseReturnedDisjointQty: serializeScaledQuantity(totalReturnedDisjoint),
        remainingVehicleUnreturnedQty: serializeScaledQuantity(remVehicle),
        unresolvedDiscrepancyQty: serializeScaledQuantity(unresolved),
        excessObservedQty: serializeScaledQuantity(excess),
        leftHandSideQty: serializeScaledQuantity(lhs),
        rightHandSideQty: serializeScaledQuantity(rhs),
        varianceQty,
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const sortedResults = Object.freeze(
    [...batchResults].sort((a, b) => {
      const c = compareText(a.productId as string, b.productId as string);
      return c !== 0 ? c : compareText(a.batchId as string, b.batchId as string);
    }),
  );
  const allConserved = sortedResults.every((r) => r.conserved) && !sortedDiags.some((d) => d.blocking);

  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok: allConserved,
    allConserved,
    batchResults: sortedResults,
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({ allConserved, sortedResults, sortedDiags }),
  });
}

// ---------------------------------------------------------------------------
// 10. Offline Provisional Operations & Online Revalidation
// ---------------------------------------------------------------------------

export type OfflineOperationKind =
  | 'handover'
  | 'driver_acknowledgement'
  | 'delivery_outcome'
  | 'customer_return'
  | 'vehicle_unload';

export type OfflineRevalidationOutcome =
  | 'revalidated_provisional_advisory'
  | 'stale_requires_replan'
  | 'duplicate_rejected'
  | 'conflict_requires_review'
  | 'denied';

export interface OfflineVehicleOperationInput {
  readonly operationId: string;
  readonly kind: OfflineOperationKind;
  readonly tenantId: TenantId;
  readonly warehouseId: WarehouseId;
  readonly vehicleRefId: VehicleRefId;
  readonly driverCustodianId: string;
  readonly productId: ProductId;
  readonly batchId: BatchId;
  readonly quantity: string;
  readonly localSnapshotRevision: string;
  readonly offlineContext: OfflinePlanningContext;
}

export interface OfflineRevalidationRequest {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly warehouseAccessGrant: WarehouseAccessGrant | null | undefined;
  readonly operation: OfflineVehicleOperationInput;
  readonly currentAuthorizedVehicleRefId: VehicleRefId;
  readonly currentAuthorizedDriverCustodianId: string;
  readonly currentAuthoritativeWarehouseId: WarehouseId;
  readonly currentBatchProductMatch: boolean;
  readonly currentOnlineSnapshotRevision: string;
  readonly knownOnlineOperationIds: readonly string[];
  readonly conflictingOnlineClaimRefs: readonly string[];
}

export interface OfflineRevalidationResult extends VehicleStockNonClaims {
  readonly ok: boolean;
  readonly isProvisionalOffline: true;
  readonly overwritesAuthoritativeOnlineState: false;
  readonly outcome: OfflineRevalidationOutcome;
  readonly diagnostics: readonly VehicleStockDiagnostic[];
  readonly fingerprint: string;
}

export function revalidateOfflineVehicleOperation(
  request: OfflineRevalidationRequest,
): OfflineRevalidationResult {
  const diags: VehicleStockDiagnostic[] = [];
  const op = request.operation;

  diags.push(
    ...evaluateAuth({
      principal: request.principal,
      tenantContext: request.tenantContext,
      targetTenantId: request.targetTenantId,
      warehouseAccessGrant: request.warehouseAccessGrant,
      warehouseIds: [op.warehouseId],
      operationRef: op.operationId,
    }),
  );

  // Strict offline context check using P3.7.2-C2 authority
  const offRes = validateOfflinePlanningContext(op.offlineContext);
  if (!offRes.valid) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.ConflictingOnlineState,
        severity: 'error',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: offRes.message,
        resolutionRequirement: 'Provide a valid P3.7.2-C2 OfflinePlanningContext with idempotencyEnforced=false.',
      }),
    );
  }

  // 1. Cross-tenant offline reference check
  if ((op.tenantId as string) !== (request.targetTenantId as string)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.CrossTenantOfflineReference,
        severity: 'critical',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: `Offline operation "${op.operationId}" references tenant "${op.tenantId}" instead of "${request.targetTenantId}".`,
        resolutionRequirement: 'Reject cross-tenant offline operation permanently.',
      }),
    );
  }

  // 2. Vehicle & driver authorization check
  if (
    (op.vehicleRefId as string) !== (request.currentAuthorizedVehicleRefId as string) ||
    op.driverCustodianId !== request.currentAuthorizedDriverCustodianId
  ) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DriverCustodyMismatch,
        severity: 'critical',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: 'Offline vehicle or driver custody no longer matches current online authorization.',
        resolutionRequirement: 'Revalidate driver/vehicle assignment online before proceeding.',
      }),
    );
  }

  // 3. Warehouse & batch validation
  if ((op.warehouseId as string) !== (request.currentAuthoritativeWarehouseId as string)) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.WrongWarehouse,
        severity: 'error',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: `Offline warehouse "${op.warehouseId}" conflicts with authoritative "${request.currentAuthoritativeWarehouseId}".`,
        resolutionRequirement: 'Reconcile warehouse binding online.',
      }),
    );
  }
  if (!request.currentBatchProductMatch) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.BatchMismatch,
        severity: 'error',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: `Offline batch "${op.batchId}" does not match authoritative product "${op.productId}".`,
        resolutionRequirement: 'Verify product/batch identity online.',
      }),
    );
  }

  // 4. Duplicate offline operation check (caller-supplied evidence — NOT an in-memory map)
  const isDuplicate = request.knownOnlineOperationIds.includes(op.operationId);
  if (isDuplicate) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.DuplicateOfflineOperation,
        severity: 'error',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: `Offline operation "${op.operationId}" duplicates an already known operation ID.`,
        resolutionRequirement: 'Discard duplicate submission without re-applying state.',
      }),
    );
  }

  // 5. Stale snapshot version detection
  const isStale = op.localSnapshotRevision !== request.currentOnlineSnapshotRevision;
  if (isStale) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.StaleOfflineOperation,
        severity: 'error',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        explanation: `Offline snapshot "${op.localSnapshotRevision}" is stale relative to online "${request.currentOnlineSnapshotRevision}".`,
        resolutionRequirement: 'Replan or revalidate against the current authoritative online snapshot.',
      }),
    );
  }

  // 6. Conflicting online claim detection
  const hasConflict =
    request.conflictingOnlineClaimRefs.length > 0 || op.offlineContext.conflictRefs.length > 0;
  if (hasConflict) {
    diags.push(
      makeDiag({
        code: VehicleStockDiagnosticCode.ConflictingOnlineState,
        severity: 'critical',
        blocking: true,
        operationRef: op.operationId,
        productId: op.productId,
        batchId: op.batchId,
        evidenceRefs: [
          ...request.conflictingOnlineClaimRefs,
          ...op.offlineContext.conflictRefs,
        ],
        explanation: 'Offline provisional operation conflicts with authoritative online claims.',
        resolutionRequirement: 'Perform human reconciliation; never silently overwrite online state.',
      }),
    );
  }

  const sortedDiags = sortDiagnostics(diags);
  const ok = !sortedDiags.some((d) => d.blocking);
  let outcome: OfflineRevalidationOutcome;
  if (ok) {
    outcome = 'revalidated_provisional_advisory';
  } else if (
    sortedDiags.some(
      (d) =>
        d.code === VehicleStockDiagnosticCode.CrossTenantOfflineReference ||
        d.code === VehicleStockDiagnosticCode.TenantMismatch ||
        d.code === VehicleStockDiagnosticCode.Unauthorized ||
        d.code === VehicleStockDiagnosticCode.WarehouseAccessUnavailable ||
        d.code === VehicleStockDiagnosticCode.DriverCustodyMismatch,
    )
  ) {
    outcome = 'denied';
  } else if (isDuplicate) {
    outcome = 'duplicate_rejected';
  } else if (hasConflict) {
    outcome = 'conflict_requires_review';
  } else if (isStale) {
    outcome = 'stale_requires_replan';
  } else {
    outcome = 'denied';
  }

  return deepFreeze({
    ...VEHICLE_STOCK_NON_CLAIMS,
    ok,
    isProvisionalOffline: true,
    overwritesAuthoritativeOnlineState: false,
    outcome,
    diagnostics: sortedDiags,
    fingerprint: computeVehicleStockFingerprint({
      operationId: op.operationId,
      outcome,
      sortedDiags,
    }),
  });
}
