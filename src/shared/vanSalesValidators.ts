/**
 * P9.02 — Deterministic, Pure Van Sales Domain Validators & Lifecycle Guards.
 *
 * Framework-independent, DB-agnostic, isomorphic, fail-closed validators implementing
 * P9.01 domain invariants (`P9-INV-01` through `P9-INV-12`) over
 * `src/shared/vanSalesContracts.ts`:
 * - Hostile-input protection (prototype pollution keys, accessors, symbols,
 *   circular refs, depth/node caps, forbidden bypass flags).
 * - Strict tenant isolation across root records and every nested line/reference.
 * - Exact `BigInt` scaled quantity (`QUANTITY_SCALE = 1000`) & minor currency
 *   (`PaisaAmount`, `PKR` only) validation — rejects floats, `number` inputs,
 *   negatives where prohibited, malformed strings, and precision overflow.
 * - Reuses P3.7.2-B `validateVehicleCustodyReference` and `validateResponsibleCustodian`
 *   so vehicles can never masquerade as responsible custodians.
 * - Complete closed-set lifecycle transition guard for all 15 `VanLifecycleDomain`s
 *   with terminal-state locks, optimistic version monotonicity, `NO_AI`, and SoD.
 * - Exact P9.01 stock and cash reconciliation equations with explicit `'incomplete'`
 *   semantics (never coerces missing counts to `0n`), non-cash segregation, and
 *   `P8.19-F04` sign-inversion adapter (`adaptP814VarianceToP9`).
 * - Explicit fail-closed adapter-availability guard (`AdapterUnavailable`).
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, or `new Function`.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { MAX_COST_PAISA, SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import {
  validateResponsibleCustodian,
  validateVehicleCustodyReference,
} from './custodyContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import type { ScaledQuantity } from './quantity.ts';
import { ActorKind, type ActorId, type TenantId } from './security.ts';
import {
  MAX_VAN_LOAD_LINES,
  MAX_VAN_RETURN_LINES,
  MAX_VAN_ROUTE_STOPS,
  MAX_VAN_SALE_LINES,
  MAX_VAN_STOCK_LINES,
  MAX_VAN_TEXT_LENGTH,
  VAN_SALES_CONTRACT_VERSION,
  VanSalesErrorCode,
  type AdapterAvailabilityState,
  type CustomerVisit,
  type CustomerVisitStatus,
  type LocationEvidenceTag,
  type ReconciliationClassification,
  type SalesTerritory,
  type VanAnalyticsFreshness,
  type VanCashReconciliation,
  type VanCashReconciliationStatus,
  type VanCollectionEvidence,
  type VanCollectionStatus,
  type VanCrewAssignment,
  type VanCrewAssignmentStatus,
  type VanCrewRole,
  type VanDeliveryLink,
  type VanDeliveryLinkStatus,
  type VanExpenseCategory,
  type VanExpenseClaim,
  type VanExpenseStatus,
  type VanLifecycleDomain,
  type VanLoadOrder,
  type VanLoadOrderStatus,
  type VanReturnRequest,
  type VanReturnRequestStatus,
  type VanRouteStatus,
  type VanRouteTemplate,
  type VanSaleMode,
  type VanSaleRequest,
  type VanSaleRequestStatus,
  type VanSalesAnalyticsSnapshotRef,
  type VanStockConditionBucket,
  type VanStockReconciliation,
  type VanStockReconciliationStatus,
  type VanStockSnapshot,
  type VanStockSnapshotPhase,
  type VanStockVerificationStatus,
  type VanTrip,
  type VanTripSettlement,
  type VanTripSettlementStatus,
  type VanTripStatus,
  type VanVehicleProfile,
  type VanVehicleStatus,
  type VehicleReadinessCheck,
  type VehicleReadinessStatus,
} from './vanSalesContracts.ts';

// ---------------------------------------------------------------------------
// Public Validation Result & Context Contracts
// ---------------------------------------------------------------------------

export interface VanSalesValidationFinding {
  readonly code: VanSalesErrorCode;
  readonly path: string;
  readonly message: string;
}

export type VanSalesValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanSalesValidationFinding[] };

export type VanSalesAdapterName =
  | 'identity'
  | 'persistence'
  | 'receiptPosting'
  | 'objectStorage'
  | 'offlineQueue'
  | 'telematicsGps';

export interface VanSalesPolicyFlags {
  /** P9-OD-01: allow credit van sales only when explicitly ratified true. */
  readonly allowCreditVanSales?: boolean;
  /** P9-OD-02: allow multiple concurrent salesmen per vehicle only when ratified true. */
  readonly allowMultipleSalesmenPerVehicle?: boolean;
  /** P9-OD-03: allow overlapping/multiple active trips per vehicle only when ratified true. */
  readonly allowMultipleTripsPerVehiclePerDay?: boolean;
  /** P9-OD-06: maximum cash-deductible expense in paisa when approved by policy. */
  readonly maxExpenseAmountPaisa?: PaisaAmount | null;
  /** P9-OD-08: allow credit override approval workflow when ratified true. */
  readonly allowCreditOverride?: boolean;
  /** P9-OD-10: allow offline van sale requests to be queued for P6 validation. */
  readonly allowOfflineSalesQueuing?: boolean;
  /** Explicit flag preserving P7 posting restriction (`WAREHOUSE_POSTING_DISABLED`). */
  readonly warehousePostingDisabled?: boolean;
}

export interface VanSalesValidationContext {
  readonly expectedTenantId: TenantId;
  readonly currentAsOfDateIso?: string;
  readonly currentAsOfUtc?: string;
  readonly priorOperationIds?: ReadonlySet<string>;
  readonly priorReceiptDigests?: ReadonlySet<string>;
  /**
   * Key format: `${productId}|${unitId}|${batchId ?? ''}`
   * Value: independently verified sellable `ScaledQuantity`.
   */
  readonly availableSellableStockByKey?: ReadonlyMap<string, ScaledQuantity>;
  readonly existingAssignments?: readonly VanCrewAssignment[];
  readonly existingActiveTrips?: readonly VanTrip[];
  readonly adapterAvailability?: Partial<Record<VanSalesAdapterName, AdapterAvailabilityState>>;
  readonly policyFlags?: VanSalesPolicyFlags;
}

// ---------------------------------------------------------------------------
// Constants & Closed Status Sets
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STRICT_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;
const MAX_BIGINT_TEXT_LEN = 32;

const FORBIDDEN_BYPASS_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'autowriteoffvariance',
  'treatdeclarationasreceipt',
  'skipreconciliation',
  'forceclose',
  'forcessettlement',
]);

const SENSITIVE_CREDENTIAL_TOKENS: ReadonlySet<string> = new Set([
  'pin',
  'cvv',
  'cvc',
  'otp',
  'password',
  'passcode',
  'cardnumber',
  'pan',
  'bankaccount',
  'iban',
  'secret',
  'privatekey',
]);

function isSensitiveCredentialKey(key: string): boolean {
  const lowered = key.toLowerCase();
  if (SENSITIVE_CREDENTIAL_TOKENS.has(lowered)) return true;
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .toLowerCase();
  const tokens = spaced.split('_');
  for (const tok of tokens) {
    if (SENSITIVE_CREDENTIAL_TOKENS.has(tok)) return true;
  }
  if (
    lowered.includes('cardnumber') ||
    lowered.includes('bankaccount') ||
    lowered.includes('privatekey')
  ) {
    return true;
  }
  return false;
}

const SENSITIVE_VALUE_RE =
  /(?:\b(?:pin|cvv|cvc|otp|password)\s*[:=]\s*\S+|\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b)/i;

const VEHICLE_STATUSES: ReadonlySet<VanVehicleStatus> = new Set([
  'draft', 'active', 'maintenance', 'retired',
]);
const READINESS_STATUSES: ReadonlySet<VehicleReadinessStatus> = new Set([
  'pending', 'passed', 'failed_blocked', 'expired',
]);
const CREW_ROLES: ReadonlySet<VanCrewRole> = new Set(['driver', 'salesman', 'helper']);
const CREW_ASSIGNMENT_STATUSES: ReadonlySet<VanCrewAssignmentStatus> = new Set([
  'proposed', 'active', 'completed', 'superseded', 'revoked',
]);
const ROUTE_STATUSES: ReadonlySet<VanRouteStatus> = new Set([
  'draft', 'active', 'superseded', 'archived',
]);
const TRIP_STATUSES: ReadonlySet<VanTripStatus> = new Set([
  'draft', 'planned', 'assigned', 'loading', 'stock_verified', 'dispatched',
  'in_progress', 'returning', 'reconciling', 'settled_closed', 'cancelled_pre_dispatch',
]);
const VISIT_STATUSES: ReadonlySet<CustomerVisitStatus> = new Set([
  'planned', 'arrived', 'completed_sale', 'completed_delivery',
  'completed_collection', 'completed_no_sale', 'skipped', 'cancelled',
]);
const LOAD_ORDER_STATUSES: ReadonlySet<VanLoadOrderStatus> = new Set([
  'draft', 'requested_from_warehouse', 'staged_by_p7', 'counting',
  'handed_over', 'partial_exception', 'cancelled_pre_handover',
]);
const SNAPSHOT_PHASES: ReadonlySet<VanStockSnapshotPhase> = new Set([
  'opening', 'mid_trip', 'closing',
]);
const STOCK_VERIFICATION_STATUSES: ReadonlySet<VanStockVerificationStatus> = new Set([
  'draft', 'counted_by_crew', 'independently_verified',
  'discrepancy_flagged', 'unverified_unavailable',
]);
const CONDITION_BUCKETS: ReadonlySet<VanStockConditionBucket> = new Set([
  'sellable', 'customer_returned_uninspected', 'damaged', 'expired', 'quarantine',
]);
const NON_SELLABLE_RETURN_BUCKETS: ReadonlySet<VanStockConditionBucket> = new Set([
  'customer_returned_uninspected', 'damaged', 'expired', 'quarantine',
]);
const SALE_MODES: ReadonlySet<VanSaleMode> = new Set(['cash', 'credit']);
const SALE_REQUEST_STATUSES: ReadonlySet<VanSaleRequestStatus> = new Set([
  'draft', 'offline_queued_unvalidated', 'pending_p6_validation',
  'validated_pending_posting', 'rejected_by_p6', 'accepted_by_p6',
  'cancelled_pre_submission',
]);
const DELIVERY_LINK_STATUSES: ReadonlySet<VanDeliveryLinkStatus> = new Set([
  'linked', 'pending_pod', 'verified_by_p8', 'exception_open',
]);
const COLLECTION_STATUSES: ReadonlySet<VanCollectionStatus> = new Set([
  'declared', 'pending_verification', 'verified', 'discrepancy', 'rejected',
]);
const PAYMENT_METHODS: ReadonlySet<string> = new Set([
  'cash', 'bank_transfer', 'cheque', 'mobile_wallet', 'credit_account', 'card',
]);
const RETURN_REQUEST_STATUSES: ReadonlySet<VanReturnRequestStatus> = new Set([
  'requested', 'collected_on_van_uninspected', 'declared_for_unload',
  'handed_over_to_p7_uninspected', 'pending_disposition', 'rejected_at_field',
]);
const EXPENSE_CATEGORIES: ReadonlySet<VanExpenseCategory> = new Set([
  'fuel', 'toll', 'parking', 'repair_minor', 'allowance', 'other',
]);
const EXPENSE_STATUSES: ReadonlySet<VanExpenseStatus> = new Set([
  'draft', 'submitted', 'pending_approval', 'approved_for_settlement', 'rejected', 'disputed',
]);
const STOCK_RECON_STATUSES: ReadonlySet<VanStockReconciliationStatus> = new Set([
  'incomplete', 'unresolved_discrepancies', 'balanced',
]);
const CASH_RECON_STATUSES: ReadonlySet<VanCashReconciliationStatus> = new Set([
  'incomplete', 'pending_cashier_count', 'unresolved_variance',
  'balanced_pending_p6_posting', 'escalated',
]);
const SETTLEMENT_STATUSES: ReadonlySet<VanTripSettlementStatus> = new Set([
  'draft', 'pending_review', 'approved_pending_external_postings',
  'variance_escalated', 'closed_reconciled', 'closed_with_approved_escalation',
]);
const ANALYTICS_FRESHNESS_VALUES: ReadonlySet<VanAnalyticsFreshness> = new Set([
  'fresh', 'stale', 'partial', 'conflicting', 'unavailable',
]);
const LOCATION_EVIDENCE_TAGS: ReadonlySet<LocationEvidenceTag> = new Set([
  'unavailable', 'unverified_client_evidence',
]);
const RECON_CLASSIFICATIONS: ReadonlySet<ReconciliationClassification> = new Set([
  'balanced_evidence', 'incomplete', 'shortage_unresolved', 'overage_unresolved',
  'disputed_pending_review', 'balanced_pending_external_posting',
]);
const NON_AI_ACTOR_KINDS: ReadonlySet<ActorKind> = new Set([
  ActorKind.HumanUser,
  ActorKind.ServiceAccount,
]);
const ACTIVE_TRIP_CONFLICT_STATUSES: ReadonlySet<VanTripStatus> = new Set([
  'loading', 'stock_verified', 'dispatched', 'in_progress', 'returning',
]);

// ---------------------------------------------------------------------------
// Closed-Set Lifecycle Transition Tables (All 15 Lifecycles)
// ---------------------------------------------------------------------------

const TRANSITION_TABLES: Readonly<
  Record<VanLifecycleDomain, Readonly<Record<string, readonly string[]>>>
> = Object.freeze({
  vehicle_readiness: {
    pending: ['passed', 'failed_blocked', 'expired'],
    passed: ['expired'],
    failed_blocked: [],
    expired: [],
  },
  crew_assignment: {
    proposed: ['active', 'revoked', 'superseded'],
    active: ['completed', 'superseded', 'revoked'],
    completed: [],
    superseded: [],
    revoked: [],
  },
  route: {
    draft: ['active', 'archived'],
    active: ['superseded', 'archived'],
    superseded: [],
    archived: [],
  },
  trip: {
    draft: ['planned', 'cancelled_pre_dispatch'],
    planned: ['assigned', 'cancelled_pre_dispatch'],
    assigned: ['loading', 'cancelled_pre_dispatch'],
    loading: ['stock_verified', 'cancelled_pre_dispatch'],
    stock_verified: ['dispatched', 'cancelled_pre_dispatch'],
    dispatched: ['in_progress'],
    in_progress: ['returning'],
    returning: ['reconciling'],
    reconciling: ['settled_closed'],
    settled_closed: [],
    cancelled_pre_dispatch: [],
  },
  load_order: {
    draft: ['requested_from_warehouse', 'cancelled_pre_handover'],
    requested_from_warehouse: ['staged_by_p7', 'cancelled_pre_handover'],
    staged_by_p7: ['counting', 'cancelled_pre_handover'],
    counting: ['handed_over', 'partial_exception', 'cancelled_pre_handover'],
    partial_exception: ['counting', 'handed_over'],
    handed_over: [],
    cancelled_pre_handover: [],
  },
  stock_verification: {
    draft: ['counted_by_crew', 'unverified_unavailable'],
    counted_by_crew: ['independently_verified', 'discrepancy_flagged', 'unverified_unavailable'],
    discrepancy_flagged: ['independently_verified', 'unverified_unavailable'],
    independently_verified: [],
    unverified_unavailable: [],
  },
  customer_visit: {
    planned: ['arrived', 'skipped', 'cancelled'],
    arrived: [
      'completed_sale',
      'completed_delivery',
      'completed_collection',
      'completed_no_sale',
      'skipped',
      'cancelled',
    ],
    completed_sale: [],
    completed_delivery: [],
    completed_collection: [],
    completed_no_sale: [],
    skipped: [],
    cancelled: [],
  },
  van_sale: {
    draft: ['offline_queued_unvalidated', 'pending_p6_validation', 'cancelled_pre_submission'],
    offline_queued_unvalidated: ['pending_p6_validation', 'cancelled_pre_submission'],
    pending_p6_validation: ['validated_pending_posting', 'rejected_by_p6'],
    validated_pending_posting: ['accepted_by_p6', 'rejected_by_p6'],
    rejected_by_p6: [],
    accepted_by_p6: [],
    cancelled_pre_submission: [],
  },
  delivery_link: {
    linked: ['pending_pod', 'exception_open'],
    pending_pod: ['verified_by_p8', 'exception_open'],
    exception_open: ['pending_pod', 'verified_by_p8'],
    verified_by_p8: [],
  },
  collection: {
    declared: ['pending_verification', 'rejected'],
    pending_verification: ['verified', 'discrepancy', 'rejected'],
    discrepancy: ['verified', 'rejected'],
    verified: [],
    rejected: [],
  },
  customer_return: {
    requested: ['collected_on_van_uninspected', 'rejected_at_field'],
    collected_on_van_uninspected: ['declared_for_unload'],
    declared_for_unload: ['handed_over_to_p7_uninspected'],
    handed_over_to_p7_uninspected: ['pending_disposition'],
    pending_disposition: [],
    rejected_at_field: [],
  },
  vehicle_expense: {
    draft: ['submitted'],
    submitted: ['pending_approval', 'rejected', 'disputed'],
    pending_approval: ['approved_for_settlement', 'rejected', 'disputed'],
    disputed: ['pending_approval', 'approved_for_settlement', 'rejected'],
    approved_for_settlement: [],
    rejected: [],
  },
  stock_reconciliation: {
    incomplete: ['unresolved_discrepancies', 'balanced'],
    unresolved_discrepancies: ['balanced'],
    balanced: [],
  },
  cash_reconciliation: {
    incomplete: ['pending_cashier_count'],
    pending_cashier_count: ['unresolved_variance', 'balanced_pending_p6_posting', 'escalated'],
    unresolved_variance: ['escalated', 'balanced_pending_p6_posting'],
    escalated: [],
    balanced_pending_p6_posting: [],
  },
  trip_settlement: {
    draft: ['pending_review'],
    pending_review: ['approved_pending_external_postings', 'variance_escalated'],
    variance_escalated: ['closed_with_approved_escalation', 'pending_review'],
    approved_pending_external_postings: ['closed_reconciled'],
    closed_reconciled: [],
    closed_with_approved_escalation: [],
  },
});

// ---------------------------------------------------------------------------
// Internal Finding & Hostile-Input Helpers
// ---------------------------------------------------------------------------

function addFinding(
  findings: VanSalesValidationFinding[],
  code: VanSalesErrorCode,
  path: string,
  message: string,
): void {
  findings.push({ code, path, message });
}

function finalize<T>(value: T, findings: VanSalesValidationFinding[]): VanSalesValidationResult<T> {
  if (findings.length === 0) {
    return { ok: true, value, findings: Object.freeze([]) };
  }
  return { ok: false, findings: Object.freeze(findings) };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanSalesValidationFinding[],
  opts?: { readonly rejectSensitiveKeys?: boolean },
): boolean {
  const seen = new WeakSet<object>();
  let visited = 0;

  const walk = (value: unknown, path: string, depth: number): boolean => {
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'symbol' || typeof value === 'function') {
        addFinding(
          findings,
          VanSalesErrorCode.HostileInput,
          path,
          `Unsupported ${typeof value} value rejected.`,
        );
        return false;
      }
      return true;
    }

    visited += 1;
    if (visited > MAX_SCAN_NODES) {
      addFinding(findings, VanSalesErrorCode.HostileInput, path, 'Input exceeds max node limit.');
      return false;
    }
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanSalesErrorCode.HostileInput, path, 'Input exceeds max nesting depth.');
      return false;
    }
    if (seen.has(value)) {
      addFinding(findings, VanSalesErrorCode.HostileInput, path, 'Circular object reference rejected.');
      return false;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (!walk(value[i], `${path}[${i}]`, depth + 1)) return false;
      }
      return true;
    }

    if (!isPlainRecord(value)) {
      addFinding(
        findings,
        VanSalesErrorCode.HostileInput,
        path,
        'Non-plain object prototype rejected.',
      );
      return false;
    }

    const keys = Reflect.ownKeys(value);
    for (const key of keys) {
      if (typeof key === 'symbol') {
        addFinding(findings, VanSalesErrorCode.HostileInput, path, 'Symbol property key rejected.');
        return false;
      }
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(
          findings,
          VanSalesErrorCode.HostileInput,
          `${path}.${key}`,
          `Forbidden prototype pollution key "${key}" rejected.`,
        );
        return false;
      }
      const lower = key.toLowerCase();
      if (FORBIDDEN_BYPASS_KEYS.has(lower)) {
        addFinding(
          findings,
          VanSalesErrorCode.AuthorityBoundaryViolation,
          `${path}.${key}`,
          `Forbidden authority-bypass key "${key}" rejected.`,
        );
        return false;
      }
      if (opts?.rejectSensitiveKeys && isSensitiveCredentialKey(key)) {
        addFinding(
          findings,
          VanSalesErrorCode.SensitiveCredentialForbidden,
          `${path}.${key}`,
          `Sensitive credential field "${key}" must not appear in van-sales records.`,
        );
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (desc && (desc.get !== undefined || desc.set !== undefined)) {
        addFinding(
          findings,
          VanSalesErrorCode.HostileInput,
          `${path}.${key}`,
          `Accessor property "${key}" rejected.`,
        );
        return false;
      }
      if (!walk(value[key], `${path}.${key}`, depth + 1)) return false;
    }
    return true;
  };

  return walk(root, rootPath, 0);
}

// ---------------------------------------------------------------------------
// Primitive Field Validators
// ---------------------------------------------------------------------------

function checkContractVersion(
  record: Record<string, unknown>,
  path: string,
  findings: VanSalesValidationFinding[],
): void {
  if (record.contractVersion !== VAN_SALES_CONTRACT_VERSION) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      `${path}.contractVersion`,
      `Expected contractVersion "${VAN_SALES_CONTRACT_VERSION}".`,
    );
  }
}

function checkStrictId(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value ||
    CONTROL_CHAR_RE.test(value) ||
    !STRICT_ID_RE.test(value)
  ) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidIdentifier,
      path,
      'Identifier must be a strict non-empty opaque ASCII token (1..128 chars).',
    );
    return null;
  }
  return value;
}

function checkTenantId(
  value: unknown,
  expectedTenantId: TenantId,
  path: string,
  findings: VanSalesValidationFinding[],
): void {
  const id = checkStrictId(value, path, findings, false);
  if (id !== null && id !== expectedTenantId) {
    addFinding(
      findings,
      VanSalesErrorCode.CrossTenantReference,
      path,
      `Tenant mismatch: expected "${expectedTenantId}".`,
    );
  }
}

function checkText(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  opts?: { readonly nullable?: boolean; readonly minLen?: number; readonly maxLen?: number },
): string | null {
  if (value === null && opts?.nullable) return null;
  const minLen = opts?.minLen ?? 1;
  const maxLen = opts?.maxLen ?? MAX_VAN_TEXT_LENGTH;
  if (
    typeof value !== 'string' ||
    value.trim().length < minLen ||
    value.length > maxLen ||
    CONTROL_CHAR_RE.test(value)
  ) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      path,
      `Text must be ${minLen}..${maxLen} printable characters.`,
    );
    return null;
  }
  return value;
}

function checkNoSensitiveValue(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
): void {
  if (typeof value === 'string' && SENSITIVE_VALUE_RE.test(value)) {
    addFinding(
      findings,
      VanSalesErrorCode.SensitiveCredentialForbidden,
      path,
      'Value appears to contain sensitive payment or authentication credentials.',
    );
  }
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

export function isValidIsoDateOnly(value: unknown): value is string {
  if (typeof value !== 'string' || !STRICT_ISO_DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

export function isValidIsoUtcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !STRICT_ISO_UTC_RE.test(value)) return false;
  if (!isValidIsoDateOnly(value.slice(0, 10))) return false;
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

function checkIsoDate(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoDateOnly(value)) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidDate,
      path,
      'Expected strict calendar date YYYY-MM-DD.',
    );
    return null;
  }
  return value;
}

function checkIsoUtc(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (!isValidIsoUtcTimestamp(value)) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidTimestamp,
      path,
      'Expected strict UTC ISO-8601 timestamp ending in Z.',
    );
    return null;
  }
  return value;
}

function checkSha256(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  nullable = false,
): string | null {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || !SHA256_HEX_RE.test(value)) {
    addFinding(
      findings,
      VanSalesErrorCode.MissingEvidence,
      path,
      'Expected lowercase 64-character SHA-256 hex digest.',
    );
    return null;
  }
  return value;
}

function checkNonNegativeBigIntQty(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  opts?: { readonly nullable?: boolean; readonly strictlyPositive?: boolean },
): bigint | null {
  if (value === null && opts?.nullable) return null;
  if (typeof value !== 'bigint') {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'ScaledQuantity must be an exact BigInt (floats, numbers, and strings rejected).',
    );
    return null;
  }
  if (value < 0n) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'ScaledQuantity cannot be negative.',
    );
    return null;
  }
  if (opts?.strictlyPositive && value === 0n) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'ScaledQuantity must be strictly greater than zero.',
    );
    return null;
  }
  if (value > MAX_INVENTORY_SCALED_QUANTITY || value.toString().length > MAX_BIGINT_TEXT_LEN) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'ScaledQuantity exceeds MAX_INVENTORY_SCALED_QUANTITY.',
    );
    return null;
  }
  return value;
}

function checkSignedBigIntQty(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  nullable = false,
): bigint | null {
  if (value === null && nullable) return null;
  if (typeof value !== 'bigint') {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'Quantity delta must be an exact BigInt.',
    );
    return null;
  }
  const absVal = value < 0n ? -value : value;
  if (absVal > MAX_INVENTORY_SCALED_QUANTITY) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidQuantity,
      path,
      'Quantity delta magnitude exceeds MAX_INVENTORY_SCALED_QUANTITY.',
    );
    return null;
  }
  return value;
}

function checkPaisa(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  opts?: { readonly nullable?: boolean; readonly strictlyPositive?: boolean; readonly allowNegative?: boolean },
): bigint | null {
  if (value === null && opts?.nullable) return null;
  if (typeof value !== 'bigint') {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidMoney,
      path,
      'PaisaAmount must be an exact BigInt minor unit (floats, numbers, and strings rejected).',
    );
    return null;
  }
  if (!opts?.allowNegative && value < 0n) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidMoney,
      path,
      'PaisaAmount cannot be negative.',
    );
    return null;
  }
  if (opts?.strictlyPositive && value <= 0n) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidMoney,
      path,
      'PaisaAmount must be strictly greater than zero.',
    );
    return null;
  }
  const absVal = value < 0n ? -value : value;
  if (absVal > MAX_COST_PAISA) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidMoney,
      path,
      'PaisaAmount exceeds MAX_COST_PAISA.',
    );
    return null;
  }
  return value;
}

function checkCurrency(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
): void {
  if (value !== SUPPORTED_COST_CURRENCY) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidCurrency,
      path,
      `Unsupported currency; expected "${SUPPORTED_COST_CURRENCY}".`,
    );
  }
}

function checkPositiveInt(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
  minVal = 1,
): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minVal) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidVersion,
      path,
      `Expected safe integer >= ${minVal}.`,
    );
    return null;
  }
  return value;
}

function checkNonAiActorKind(
  value: unknown,
  path: string,
  findings: VanSalesValidationFinding[],
): void {
  if (value === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanSalesErrorCode.AiActorForbidden,
      path,
      'AI agents are strictly forbidden from holding operational authority (NO_AI).',
    );
    return;
  }
  if (typeof value !== 'string' || !NON_AI_ACTOR_KINDS.has(value as ActorKind)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, path, 'Invalid ActorKind.');
  }
}

function checkBooleanLiteral(
  value: unknown,
  expected: boolean,
  path: string,
  findings: VanSalesValidationFinding[],
  code: VanSalesErrorCode,
  message: string,
): void {
  if (value !== expected) {
    addFinding(findings, code, path, message);
  }
}

function checkOperationId(
  value: unknown,
  path: string,
  ctx: VanSalesValidationContext,
  findings: VanSalesValidationFinding[],
): string | null {
  const id = checkStrictId(value, path, findings, false);
  if (id !== null && ctx.priorOperationIds?.has(id)) {
    addFinding(
      findings,
      VanSalesErrorCode.DuplicateOperationId,
      path,
      `Duplicate operationId "${id}" rejected.`,
    );
  }
  return id;
}

function checkEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  path: string,
  findings: VanSalesValidationFinding[],
  code: VanSalesErrorCode = VanSalesErrorCode.InvalidStatus,
  label = 'value',
): value is T {
  if (typeof value !== 'string' || !allowed.has(value as T)) {
    addFinding(findings, code, path, `Invalid ${label}.`);
    return false;
  }
  return true;
}

// Canonical UTC timestamp ordering (strict ISO-8601 UTC strings compare identically by length/value
// only when normalized to nanosecond padding; parse numeric components for exactness).
function compareIsoUtc(a: string, b: string): number {
  const baseA = a.slice(0, 19);
  const baseB = b.slice(0, 19);
  if (baseA < baseB) return -1;
  if (baseA > baseB) return 1;
  const fracA = a.length > 20 ? a.slice(20, -1).padEnd(9, '0') : '000000000';
  const fracB = b.length > 20 ? b.slice(20, -1).padEnd(9, '0') : '000000000';
  if (fracA < fracB) return -1;
  if (fracA > fracB) return 1;
  return 0;
}

function makeStockKey(productId: string, unitId: string, batchId: string | null): string {
  return `${productId}|${unitId}|${batchId ?? ''}`;
}

// ---------------------------------------------------------------------------
// Cross-Cutting Guards: Adapter Availability, P8.19-F04 Sign Adapter & Transitions
// ---------------------------------------------------------------------------

/**
 * Fails closed when a required external adapter (identity, persistence,
 * receiptPosting, objectStorage, offlineQueue, telematicsGps) is unavailable
 * or unverified.
 */
export function assertAdapterAvailable(
  adapter: VanSalesAdapterName,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanSalesAdapterName> {
  const state: AdapterAvailabilityState = ctx.adapterAvailability?.[adapter] ?? 'unavailable';
  if (state !== 'available') {
    return {
      ok: false,
      findings: Object.freeze([
        {
          code: VanSalesErrorCode.AdapterUnavailable,
          path: `adapterAvailability.${adapter}`,
          message: `Required adapter "${adapter}" is "${state}"; operation fails closed.`,
        },
      ]),
    };
  }
  return { ok: true, value: adapter, findings: Object.freeze([]) };
}

/**
 * P8.19-F04 Cash Variance Sign Adapter.
 *
 * P8.14 computes `verified - declared` (positive = surplus, negative = shortage).
 * P8.15 / P8.17 / P9.01 compute `declared - verified` (positive = shortage, negative = surplus).
 * Normalizes `-0n` to `0n`.
 */
export function adaptP814VarianceToP9(p814VerifiedMinusDeclared: bigint): bigint {
  if (typeof p814VerifiedMinusDeclared !== 'bigint') {
    throw new TypeError('adaptP814VarianceToP9 requires an exact BigInt input.');
  }
  const inverted = -p814VerifiedMinusDeclared;
  return inverted === 0n ? 0n : inverted;
}

export interface VanSalesTransitionRequest {
  readonly domain: VanLifecycleDomain;
  readonly fromStatus: string;
  readonly toStatus: string;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly priorActorId?: ActorId | null;
  readonly requiresSod?: boolean;
  readonly currentVersion: number;
  readonly nextVersion: number;
}

export function validateVanSalesTransition(
  req: VanSalesTransitionRequest,
): VanSalesValidationResult<VanSalesTransitionRequest> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(req, 'transition', findings)) {
    return finalize(req, findings);
  }
  checkNonAiActorKind(req.actorKind, 'transition.actorKind', findings);
  const actorId = checkStrictId(req.actorId, 'transition.actorId', findings);
  const curVer = checkPositiveInt(req.currentVersion, 'transition.currentVersion', findings, 1);
  const nextVer = checkPositiveInt(req.nextVersion, 'transition.nextVersion', findings, 2);
  if (curVer !== null && nextVer !== null && nextVer !== curVer + 1) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidVersion,
      'transition.nextVersion',
      `Version must increment by exactly 1 (${curVer} -> ${curVer + 1}).`,
    );
  }

  const table = TRANSITION_TABLES[req.domain];
  if (!table) {
    addFinding(findings, VanSalesErrorCode.InvalidStatus, 'transition.domain', 'Unknown lifecycle domain.');
    return finalize(req, findings);
  }
  if (!Object.prototype.hasOwnProperty.call(table, req.fromStatus)) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidStatus,
      'transition.fromStatus',
      `Unknown status "${req.fromStatus}" for domain "${req.domain}".`,
    );
    return finalize(req, findings);
  }
  const allowedTargets = table[req.fromStatus];
  if (allowedTargets.length === 0) {
    addFinding(
      findings,
      VanSalesErrorCode.TerminalStateLocked,
      'transition.fromStatus',
      `Status "${req.fromStatus}" in "${req.domain}" is terminal and cannot transition.`,
    );
    return finalize(req, findings);
  }
  if (!allowedTargets.includes(req.toStatus)) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidTransition,
      'transition.toStatus',
      `Transition "${req.fromStatus}" -> "${req.toStatus}" is not permitted in "${req.domain}".`,
    );
  }
  if (req.requiresSod && req.priorActorId != null && actorId !== null && req.priorActorId === actorId) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'transition.actorId',
      'Segregation of duties violation: same actor cannot perform consecutive guarded step.',
    );
  }

  return finalize(req, findings);
}

// ---------------------------------------------------------------------------
// 1. Vehicle Registry Validator (Context 1: p9.fleet)
// ---------------------------------------------------------------------------

export function validateVanVehicleProfile(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanVehicleProfile> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'vehicle', findings)) return finalize(raw as VanVehicleProfile, findings);
  const v = raw as Record<string, unknown>;
  checkContractVersion(v, 'vehicle', findings);
  checkTenantId(v.tenantId, ctx.expectedTenantId, 'vehicle.tenantId', findings);

  const vRefRes = validateVehicleCustodyReference(v.vehicleRef, ctx.expectedTenantId);
  if (!vRefRes.valid) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidIdentifier,
      'vehicle.vehicleRef',
      vRefRes.message,
    );
  }

  checkText(v.registrationNumber, 'vehicle.registrationNumber', findings, { maxLen: 64 });
  checkText(v.vehicleClass, 'vehicle.vehicleClass', findings, { maxLen: 64 });
  checkStrictId(v.homeWarehouseId, 'vehicle.homeWarehouseId', findings);
  checkEnumValue(v.status, VEHICLE_STATUSES, 'vehicle.status', findings, VanSalesErrorCode.InvalidStatus, 'vehicle status');
  checkStrictId(v.activeReadinessCheckId, 'vehicle.activeReadinessCheckId', findings, true);
  checkPositiveInt(v.version, 'vehicle.version', findings, 1);
  checkBooleanLiteral(
    v.isLiveVehicleRegistryBacked,
    false,
    'vehicle.isLiveVehicleRegistryBacked',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Live vehicle registry is not implemented; flag must remain false.',
  );

  if (!isPlainRecord(v.capacitySpec)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'vehicle.capacitySpec', 'capacitySpec must be a plain object.');
  } else {
    checkTenantId(v.capacitySpec.tenantId, ctx.expectedTenantId, 'vehicle.capacitySpec.tenantId', findings);
    checkStrictId(v.capacitySpec.capacitySpecId, 'vehicle.capacitySpec.capacitySpecId', findings);
    const capVehicleId = checkStrictId(v.capacitySpec.vehicleRefId, 'vehicle.capacitySpec.vehicleRefId', findings);
    if (vRefRes.valid && capVehicleId !== null && capVehicleId !== vRefRes.value.vehicleRefId) {
      addFinding(
        findings,
        VanSalesErrorCode.InvalidIdentifier,
        'vehicle.capacitySpec.vehicleRefId',
        'capacitySpec.vehicleRefId must match vehicleRef.vehicleRefId.',
      );
    }
  }

  return finalize(raw as VanVehicleProfile, findings);
}

// ---------------------------------------------------------------------------
// 2 & 3. Vehicle & Crew Assignment Validators (Context 2: p9.assignment)
// ---------------------------------------------------------------------------

export function validateVanCrewAssignment(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanCrewAssignment> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'assignment', findings)) return finalize(raw as VanCrewAssignment, findings);
  const a = raw as Record<string, unknown>;
  checkContractVersion(a, 'assignment', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'assignment.tenantId', findings);
  checkStrictId(a.assignmentId, 'assignment.assignmentId', findings);
  checkStrictId(a.linkedDriverAssignmentRefId, 'assignment.linkedDriverAssignmentRefId', findings, true);
  const vehicleRefId = checkStrictId(a.vehicleRefId, 'assignment.vehicleRefId', findings);
  checkStrictId(a.vanTripId, 'assignment.vanTripId', findings, true);
  checkEnumValue(a.crewRole, CREW_ROLES, 'assignment.crewRole', findings, VanSalesErrorCode.InvalidStatus, 'crewRole');
  if (typeof a.isPrimaryCustodian !== 'boolean') {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'assignment.isPrimaryCustodian', 'Expected boolean.');
  }
  const actorId = checkStrictId(a.actorId, 'assignment.actorId', findings);
  checkNonAiActorKind(a.actorKind, 'assignment.actorKind', findings);

  // Vehicle !== Custodian (reuse P3.7.2-B validator)
  const custodianRes = validateResponsibleCustodian(a.custodianRef, ctx.expectedTenantId);
  if (!custodianRes.valid) {
    addFinding(
      findings,
      VanSalesErrorCode.VehicleAsCustodianForbidden,
      'assignment.custodianRef',
      custodianRes.message,
    );
  }
  if (vehicleRefId !== null && actorId !== null && vehicleRefId === actorId) {
    addFinding(
      findings,
      VanSalesErrorCode.VehicleAsCustodianForbidden,
      'assignment.actorId',
      'Vehicle identifier cannot serve as custodian actorId.',
    );
  }

  checkText(a.externalHrRef, 'assignment.externalHrRef', findings, { nullable: true, maxLen: 128 });
  const validFrom = checkIsoUtc(a.validFromUtc, 'assignment.validFromUtc', findings);
  const validUntil = checkIsoUtc(a.validUntilUtc, 'assignment.validUntilUtc', findings);
  if (validFrom !== null && validUntil !== null && compareIsoUtc(validFrom, validUntil) >= 0) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidTimestamp,
      'assignment.validUntilUtc',
      'validUntilUtc must be strictly after validFromUtc.',
    );
  }

  const statusOk = checkEnumValue(
    a.status,
    CREW_ASSIGNMENT_STATUSES,
    'assignment.status',
    findings,
    VanSalesErrorCode.InvalidStatus,
    'assignment status',
  );
  const assignedBy = checkStrictId(a.assignedByActorId, 'assignment.assignedByActorId', findings);
  const approvedBy = checkStrictId(a.approvedByActorId, 'assignment.approvedByActorId', findings, true);
  if (statusOk && a.status === 'active' && approvedBy === null) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'assignment.approvedByActorId',
      'Active crew assignment requires an approver.',
    );
  }
  if (assignedBy !== null && approvedBy !== null && assignedBy === approvedBy) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'assignment.approvedByActorId',
      'Proposer/assigner cannot self-approve a crew assignment.',
    );
  }
  if (actorId !== null && approvedBy !== null && actorId === approvedBy) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'assignment.approvedByActorId',
      'Assigned crew member cannot self-approve their own assignment.',
    );
  }

  checkStrictId(a.supersedesAssignmentId, 'assignment.supersedesAssignmentId', findings, true);
  checkPositiveInt(a.version, 'assignment.version', findings, 1);
  checkBooleanLiteral(
    a.hasCanonicalP5EmployeeId,
    false,
    'assignment.hasCanonicalP5EmployeeId',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'P5 canonical EmployeeId does not exist; flag must remain false.',
  );
  checkBooleanLiteral(
    a.isLiveHrVerified,
    false,
    'assignment.isLiveHrVerified',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Live HR directory is unavailable; flag must remain false.',
  );

  // Conflict check against existing assignments if provided
  if (findings.length === 0 && ctx.existingAssignments && ctx.existingAssignments.length > 0) {
    const conflictRes = validateNoConflictingVehicleAssignments(
      [...ctx.existingAssignments, raw as VanCrewAssignment],
      ctx,
    );
    if (!conflictRes.ok) {
      findings.push(...conflictRes.findings);
    }
  }

  return finalize(raw as VanCrewAssignment, findings);
}

export function validateNoConflictingVehicleAssignments(
  assignments: readonly VanCrewAssignment[],
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<readonly VanCrewAssignment[]> {
  const findings: VanSalesValidationFinding[] = [];
  const seenIds = new Set<string>();
  const active = assignments.filter((a) => a.status === 'active');

  for (let i = 0; i < assignments.length; i += 1) {
    const a = assignments[i];
    if (a.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanSalesErrorCode.CrossTenantReference, `assignments[${i}].tenantId`, 'Tenant mismatch.');
    }
    if (seenIds.has(a.assignmentId)) {
      addFinding(
        findings,
        VanSalesErrorCode.DuplicateIdentifier,
        `assignments[${i}].assignmentId`,
        `Duplicate assignmentId "${a.assignmentId}".`,
      );
    }
    seenIds.add(a.assignmentId);
  }

  const allowMultiSalesmen = ctx.policyFlags?.allowMultipleSalesmenPerVehicle === true;
  for (let i = 0; i < active.length; i += 1) {
    for (let j = i + 1; j < active.length; j += 1) {
      const a = active[i];
      const b = active[j];
      const overlaps =
        compareIsoUtc(a.validFromUtc, b.validUntilUtc) < 0 &&
        compareIsoUtc(b.validFromUtc, a.validUntilUtc) < 0;
      if (!overlaps) continue;

      if (a.vehicleRefId === b.vehicleRefId && a.isPrimaryCustodian && b.isPrimaryCustodian) {
        addFinding(
          findings,
          VanSalesErrorCode.AssignmentConflict,
          `assignments[${b.assignmentId}]`,
          'Overlapping primary custodian assignment for the same vehicle.',
        );
      }
      if (a.vehicleRefId === b.vehicleRefId && a.actorId === b.actorId && a.crewRole === b.crewRole) {
        addFinding(
          findings,
          VanSalesErrorCode.AssignmentConflict,
          `assignments[${b.assignmentId}]`,
          'Duplicate overlapping crew assignment for same vehicle, actor, and role.',
        );
      }
      if (
        a.vehicleRefId === b.vehicleRefId &&
        a.crewRole === 'salesman' &&
        b.crewRole === 'salesman' &&
        a.actorId !== b.actorId &&
        !allowMultiSalesmen
      ) {
        addFinding(
          findings,
          VanSalesErrorCode.PolicyUnresolved,
          `assignments[${b.assignmentId}]`,
          'Multiple concurrent salesmen per vehicle blocked pending P9-OD-02 ratification.',
        );
      }
      if (
        a.actorId === b.actorId &&
        a.vehicleRefId !== b.vehicleRefId &&
        a.crewRole === 'driver' &&
        b.crewRole === 'driver'
      ) {
        addFinding(
          findings,
          VanSalesErrorCode.AssignmentConflict,
          `assignments[${b.assignmentId}]`,
          'Same driver cannot be actively assigned to two different vehicles in overlapping windows.',
        );
      }
    }
  }

  return finalize(assignments, findings);
}

// ---------------------------------------------------------------------------
// 4. Route & Territory Validators (Context 3: p9.route)
// ---------------------------------------------------------------------------

export function validateSalesTerritory(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<SalesTerritory> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'territory', findings)) return finalize(raw as SalesTerritory, findings);
  const t = raw as Record<string, unknown>;
  checkContractVersion(t, 'territory', findings);
  checkTenantId(t.tenantId, ctx.expectedTenantId, 'territory.tenantId', findings);
  checkStrictId(t.territoryId, 'territory.territoryId', findings);
  checkText(t.territoryCode, 'territory.territoryCode', findings, { maxLen: 64 });
  checkText(t.labelEn, 'territory.labelEn', findings, { maxLen: 128 });
  checkText(t.labelUr, 'territory.labelUr', findings, { nullable: true, maxLen: 128 });
  checkStrictId(t.warehouseId, 'territory.warehouseId', findings);
  checkEnumValue(t.status, ROUTE_STATUSES, 'territory.status', findings, VanSalesErrorCode.InvalidStatus, 'territory status');
  checkPositiveInt(t.version, 'territory.version', findings, 1);
  return finalize(raw as SalesTerritory, findings);
}

export function validateVanRouteTemplate(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanRouteTemplate> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'route', findings)) return finalize(raw as VanRouteTemplate, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'route', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'route.tenantId', findings);
  checkStrictId(r.routeVersionId, 'route.routeVersionId', findings);
  checkStrictId(r.deliveryRouteId, 'route.deliveryRouteId', findings);
  checkStrictId(r.territoryId, 'route.territoryId', findings);
  checkText(r.routeCode, 'route.routeCode', findings, { maxLen: 64 });
  checkPositiveInt(r.versionNumber, 'route.versionNumber', findings, 1);
  checkEnumValue(r.status, ROUTE_STATUSES, 'route.status', findings, VanSalesErrorCode.InvalidStatus, 'route status');
  checkStrictId(r.supersedesRouteVersionId, 'route.supersedesRouteVersionId', findings, true);

  if (!Array.isArray(r.stops) || r.stops.length > MAX_VAN_ROUTE_STOPS) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'route.stops',
      `stops must be an array with at most ${MAX_VAN_ROUTE_STOPS} entries.`,
    );
    return finalize(raw as VanRouteTemplate, findings);
  }
  const seenStopIds = new Set<string>();
  const seenSeq = new Set<number>();
  for (let i = 0; i < r.stops.length; i += 1) {
    const s = r.stops[i] as Record<string, unknown>;
    const p = `route.stops[${i}]`;
    checkTenantId(s.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    const sid = checkStrictId(s.stopTemplateId, `${p}.stopTemplateId`, findings);
    if (sid !== null) {
      if (seenStopIds.has(sid)) {
        addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `${p}.stopTemplateId`, `Duplicate stopTemplateId "${sid}".`);
      }
      seenStopIds.add(sid);
    }
    const seq = checkPositiveInt(s.sequenceNumber, `${p}.sequenceNumber`, findings, 1);
    if (seq !== null) {
      if (seenSeq.has(seq)) {
        addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `${p}.sequenceNumber`, `Duplicate stop sequenceNumber ${seq}.`);
      }
      seenSeq.add(seq);
    }
    checkStrictId(s.partyId, `${p}.partyId`, findings);
    checkStrictId(s.customerId, `${p}.customerId`, findings);
    checkStrictId(s.outletId, `${p}.outletId`, findings);
    checkText(s.visitPurposeHint, `${p}.visitPurposeHint`, findings, { nullable: true, maxLen: 128 });
  }
  return finalize(raw as VanRouteTemplate, findings);
}

// ---------------------------------------------------------------------------
// 5. Trip Lifecycle Validators (Context 4: p9.trip)
// ---------------------------------------------------------------------------

export function validateVanTrip(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanTrip> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'trip', findings)) return finalize(raw as VanTrip, findings);
  const t = raw as Record<string, unknown>;
  checkContractVersion(t, 'trip', findings);
  checkTenantId(t.tenantId, ctx.expectedTenantId, 'trip.tenantId', findings);
  checkStrictId(t.vanTripId, 'trip.vanTripId', findings);
  checkStrictId(t.warehouseId, 'trip.warehouseId', findings);
  checkStrictId(t.vehicleRefId, 'trip.vehicleRefId', findings);
  checkStrictId(t.routeVersionId, 'trip.routeVersionId', findings, true);
  checkStrictId(t.primaryAssignmentId, 'trip.primaryAssignmentId', findings, true);
  checkStrictId(t.linkedDeliveryTripId, 'trip.linkedDeliveryTripId', findings, true);
  checkIsoDate(t.plannedDateIso, 'trip.plannedDateIso', findings);
  const winStart = checkIsoUtc(t.windowStartUtc, 'trip.windowStartUtc', findings);
  const winEnd = checkIsoUtc(t.windowEndUtc, 'trip.windowEndUtc', findings);
  if (winStart !== null && winEnd !== null && compareIsoUtc(winStart, winEnd) >= 0) {
    addFinding(findings, VanSalesErrorCode.InvalidTimestamp, 'trip.windowEndUtc', 'windowEndUtc must be after windowStartUtc.');
  }
  const statusOk = checkEnumValue(t.status, TRIP_STATUSES, 'trip.status', findings, VanSalesErrorCode.InvalidStatus, 'trip status');
  checkPositiveInt(t.version, 'trip.version', findings, 1);
  checkStrictId(t.createdByActorId, 'trip.createdByActorId', findings);
  checkStrictId(t.closedByActorId, 'trip.closedByActorId', findings, true);
  checkIsoUtc(t.dispatchedAtUtc, 'trip.dispatchedAtUtc', findings, true);
  checkIsoUtc(t.closedAtUtc, 'trip.closedAtUtc', findings, true);
  checkBooleanLiteral(
    t.stockStatusImplied,
    false,
    'trip.stockStatusImplied',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanTrip cannot imply authoritative stock status.',
  );

  if (statusOk) {
    const status = t.status as VanTripStatus;
    if (status === 'dispatched' || status === 'in_progress' || status === 'returning' || status === 'reconciling' || status === 'settled_closed') {
      if (t.readinessCheckPassed !== true) {
        addFinding(findings, VanSalesErrorCode.ReadinessBlocked, 'trip.readinessCheckPassed', 'Dispatched/active trip requires readinessCheckPassed === true.');
      }
      if (t.openingStockVerified !== true) {
        addFinding(findings, VanSalesErrorCode.MissingStockVerification, 'trip.openingStockVerified', 'Dispatched/active trip requires openingStockVerified === true.');
      }
      if (t.primaryAssignmentId === null) {
        addFinding(findings, VanSalesErrorCode.AssignmentConflict, 'trip.primaryAssignmentId', 'Dispatched/active trip requires a primary crew assignment.');
      }
      if (t.dispatchedAtUtc === null) {
        addFinding(findings, VanSalesErrorCode.InvalidTimestamp, 'trip.dispatchedAtUtc', 'Dispatched/active trip requires dispatchedAtUtc.');
      }
    }
    if (status === 'settled_closed') {
      if (t.closingStockVerified !== true) {
        addFinding(findings, VanSalesErrorCode.MissingStockVerification, 'trip.closingStockVerified', 'settled_closed trip requires closingStockVerified === true.');
      }
      if (t.settlementClosed !== true || t.closedByActorId === null || t.closedAtUtc === null) {
        addFinding(findings, VanSalesErrorCode.UnresolvedVarianceBlocksSettlement, 'trip.settlementClosed', 'settled_closed trip requires closed settlement metadata.');
      }
    }
  }

  if (findings.length === 0 && ctx.existingActiveTrips && ctx.existingActiveTrips.length > 0) {
    const conflictRes = validateNoConflictingActiveTrips(
      [...ctx.existingActiveTrips, raw as VanTrip],
      ctx,
    );
    if (!conflictRes.ok) findings.push(...conflictRes.findings);
  }

  return finalize(raw as VanTrip, findings);
}

export function validateNoConflictingActiveTrips(
  trips: readonly VanTrip[],
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<readonly VanTrip[]> {
  const findings: VanSalesValidationFinding[] = [];
  const seenIds = new Set<string>();
  const allowMultiTripsPerDay = ctx.policyFlags?.allowMultipleTripsPerVehiclePerDay === true;
  const activeTrips = trips.filter((t) => ACTIVE_TRIP_CONFLICT_STATUSES.has(t.status));

  for (let i = 0; i < trips.length; i += 1) {
    const t = trips[i];
    if (t.tenantId !== ctx.expectedTenantId) {
      addFinding(findings, VanSalesErrorCode.CrossTenantReference, `trips[${i}].tenantId`, 'Tenant mismatch.');
    }
    if (seenIds.has(t.vanTripId)) {
      addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `trips[${i}].vanTripId`, `Duplicate vanTripId "${t.vanTripId}".`);
    }
    seenIds.add(t.vanTripId);
  }

  for (let i = 0; i < activeTrips.length; i += 1) {
    for (let j = i + 1; j < activeTrips.length; j += 1) {
      const a = activeTrips[i];
      const b = activeTrips[j];
      if (a.vehicleRefId !== b.vehicleRefId) continue;

      const windowsOverlap =
        compareIsoUtc(a.windowStartUtc, b.windowEndUtc) < 0 &&
        compareIsoUtc(b.windowStartUtc, a.windowEndUtc) < 0;
      if (windowsOverlap) {
        addFinding(
          findings,
          VanSalesErrorCode.ActiveTripConflict,
          `trips[${b.vanTripId}]`,
          `Vehicle "${b.vehicleRefId}" has overlapping active trip "${a.vanTripId}".`,
        );
      } else if (a.plannedDateIso === b.plannedDateIso && !allowMultiTripsPerDay) {
        addFinding(
          findings,
          VanSalesErrorCode.PolicyUnresolved,
          `trips[${b.vanTripId}]`,
          'Multiple active trips per vehicle per day blocked pending P9-OD-03 ratification.',
        );
      }
    }
  }

  return finalize(trips, findings);
}

// ---------------------------------------------------------------------------
// 6. Vehicle Readiness Check Validator (Context 1: p9.fleet)
// ---------------------------------------------------------------------------

export function validateVehicleReadinessCheck(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VehicleReadinessCheck> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'readiness', findings)) return finalize(raw as VehicleReadinessCheck, findings);
  const c = raw as Record<string, unknown>;
  checkContractVersion(c, 'readiness', findings);
  checkTenantId(c.tenantId, ctx.expectedTenantId, 'readiness.tenantId', findings);
  checkStrictId(c.readinessCheckId, 'readiness.readinessCheckId', findings);
  checkStrictId(c.vehicleRefId, 'readiness.vehicleRefId', findings);
  const inspector = checkStrictId(c.inspectorActorId, 'readiness.inspectorActorId', findings);
  checkNonAiActorKind(c.inspectorActorKind, 'readiness.inspectorActorKind', findings);
  const overrideApprover = checkStrictId(c.overrideApproverActorId, 'readiness.overrideApproverActorId', findings, true);
  if (inspector !== null && overrideApprover !== null && inspector === overrideApprover) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'readiness.overrideApproverActorId',
      'Inspector cannot approve an override on their own readiness check.',
    );
  }
  checkText(c.checklistVersion, 'readiness.checklistVersion', findings, { maxLen: 64 });
  const statusOk = checkEnumValue(
    c.status,
    READINESS_STATUSES,
    'readiness.status',
    findings,
    VanSalesErrorCode.InvalidStatus,
    'readiness status',
  );
  if (c.odometerKmInt !== null) {
    if (typeof c.odometerKmInt !== 'number' || !Number.isSafeInteger(c.odometerKmInt) || c.odometerKmInt < 0) {
      addFinding(findings, VanSalesErrorCode.MalformedInput, 'readiness.odometerKmInt', 'Odometer reading must be a non-negative integer or null.');
    }
  }
  checkText(c.evidenceRef, 'readiness.evidenceRef', findings, { nullable: true, maxLen: 256 });
  const checkedAt = checkIsoUtc(c.checkedAtUtc, 'readiness.checkedAtUtc', findings);
  const expiresAt = checkIsoUtc(c.expiresAtUtc, 'readiness.expiresAtUtc', findings);
  if (checkedAt !== null && expiresAt !== null && compareIsoUtc(checkedAt, expiresAt) >= 0) {
    addFinding(findings, VanSalesErrorCode.InvalidTimestamp, 'readiness.expiresAtUtc', 'expiresAtUtc must be after checkedAtUtc.');
  }
  if (statusOk && c.status === 'passed' && expiresAt !== null && ctx.currentAsOfUtc) {
    if (compareIsoUtc(ctx.currentAsOfUtc, expiresAt) >= 0) {
      addFinding(findings, VanSalesErrorCode.ReadinessBlocked, 'readiness.expiresAtUtc', 'Readiness check is expired relative to currentAsOfUtc.');
    }
  }
  return finalize(raw as VehicleReadinessCheck, findings);
}

// ---------------------------------------------------------------------------
// 7. Warehouse Loading Request Validator (Context 5: p9.loading)
// ---------------------------------------------------------------------------

export function validateVanLoadOrder(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanLoadOrder> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'loadOrder', findings)) return finalize(raw as VanLoadOrder, findings);
  const o = raw as Record<string, unknown>;
  checkContractVersion(o, 'loadOrder', findings);
  checkTenantId(o.tenantId, ctx.expectedTenantId, 'loadOrder.tenantId', findings);
  checkStrictId(o.loadOrderId, 'loadOrder.loadOrderId', findings);
  checkOperationId(o.operationId, 'loadOrder.operationId', ctx, findings);
  checkStrictId(o.vanTripId, 'loadOrder.vanTripId', findings);
  checkStrictId(o.warehouseId, 'loadOrder.warehouseId', findings);
  checkStrictId(o.vanLoadPlanId, 'loadOrder.vanLoadPlanId', findings, true);
  checkStrictId(o.manifestId, 'loadOrder.manifestId', findings, true);
  checkStrictId(o.handoverRefId, 'loadOrder.handoverRefId', findings, true);
  checkStrictId(o.packStagingId, 'loadOrder.packStagingId', findings, true);
  checkStrictId(o.packageId, 'loadOrder.packageId', findings, true);
  checkStrictId(o.handlingUnitId, 'loadOrder.handlingUnitId', findings, true);
  checkStrictId(o.reservationId, 'loadOrder.reservationId', findings, true);
  const statusOk = checkEnumValue(o.status, LOAD_ORDER_STATUSES, 'loadOrder.status', findings, VanSalesErrorCode.InvalidStatus, 'loadOrder status');

  const issuer = checkStrictId(o.issuerActorId, 'loadOrder.issuerActorId', findings);
  const receiver = checkStrictId(o.receiverActorId, 'loadOrder.receiverActorId', findings);
  if (issuer !== null && receiver !== null && issuer === receiver) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'loadOrder.receiverActorId',
      'Warehouse issuer and van crew receiver cannot be the same actor.',
    );
  }
  checkPositiveInt(o.version, 'loadOrder.version', findings, 1);
  checkIsoUtc(o.handedOverAtUtc, 'loadOrder.handedOverAtUtc', findings, true);

  checkBooleanLiteral(
    o.impliesStockIssued,
    false,
    'loadOrder.impliesStockIssued',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanLoadOrder cannot imply stock issuance.',
  );
  checkBooleanLiteral(
    o.enablesWarehousePosting,
    false,
    'loadOrder.enablesWarehousePosting',
    findings,
    VanSalesErrorCode.PostingFlagViolation,
    'WAREHOUSE_POSTING_DISABLED: enablesWarehousePosting must remain false.',
  );
  if (ctx.policyFlags?.warehousePostingDisabled === false) {
    addFinding(
      findings,
      VanSalesErrorCode.PostingFlagViolation,
      'policyFlags.warehousePostingDisabled',
      'WAREHOUSE_POSTING_DISABLED cannot be overridden in P9.02.',
    );
  }

  if (statusOk && o.status === 'handed_over') {
    if (o.handedOverAtUtc === null) {
      addFinding(findings, VanSalesErrorCode.InvalidTimestamp, 'loadOrder.handedOverAtUtc', 'handed_over load order requires handedOverAtUtc.');
    }
    if (o.handoverRefId === null && o.manifestId === null) {
      addFinding(findings, VanSalesErrorCode.MissingEvidence, 'loadOrder.handoverRefId', 'handed_over load order requires handoverRefId or manifestId.');
    }
  }

  if (!Array.isArray(o.lines) || o.lines.length === 0 || o.lines.length > MAX_VAN_LOAD_LINES) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'loadOrder.lines',
      `lines must be a non-empty array with at most ${MAX_VAN_LOAD_LINES} entries.`,
    );
    return finalize(raw as VanLoadOrder, findings);
  }

  const seenLineIds = new Set<string>();
  for (let i = 0; i < o.lines.length; i += 1) {
    const l = o.lines[i] as Record<string, unknown>;
    const p = `loadOrder.lines[${i}]`;
    checkTenantId(l.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    const lid = checkStrictId(l.loadLineId, `${p}.loadLineId`, findings);
    if (lid !== null) {
      if (seenLineIds.has(lid)) {
        addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `${p}.loadLineId`, `Duplicate loadLineId "${lid}".`);
      }
      seenLineIds.add(lid);
    }
    checkStrictId(l.productId, `${p}.productId`, findings);
    checkStrictId(l.unitId, `${p}.unitId`, findings);
    const batchId = checkStrictId(l.batchId, `${p}.batchId`, findings, true);
    const expiry = checkIsoDate(l.expiryDateIso, `${p}.expiryDateIso`, findings, true);
    if (expiry !== null && batchId === null) {
      addFinding(findings, VanSalesErrorCode.BatchExpiryInvalid, `${p}.batchId`, 'expiryDateIso requires a non-null batchId.');
    }
    const reqQty = checkNonNegativeBigIntQty(l.requestedQty, `${p}.requestedQty`, findings, { strictlyPositive: true });
    const loadedQty = checkNonNegativeBigIntQty(l.loadedQty, `${p}.loadedQty`, findings);
    if (reqQty !== null && loadedQty !== null && loadedQty > reqQty) {
      addFinding(findings, VanSalesErrorCode.StockExceeded, `${p}.loadedQty`, 'loadedQty cannot exceed requestedQty.');
    }
    checkStrictId(l.ledgerMovementRefId, `${p}.ledgerMovementRefId`, findings, true);
  }

  return finalize(raw as VanLoadOrder, findings);
}

// ---------------------------------------------------------------------------
// 8. Van Stock Verification Validator (Context 6: p9.van_stock)
// ---------------------------------------------------------------------------

export function validateVanStockSnapshot(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanStockSnapshot> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'stockSnapshot', findings)) return finalize(raw as VanStockSnapshot, findings);
  const s = raw as Record<string, unknown>;
  checkContractVersion(s, 'stockSnapshot', findings);
  checkTenantId(s.tenantId, ctx.expectedTenantId, 'stockSnapshot.tenantId', findings);
  checkStrictId(s.snapshotId, 'stockSnapshot.snapshotId', findings);
  checkStrictId(s.vanTripId, 'stockSnapshot.vanTripId', findings);
  checkEnumValue(s.snapshotPhase, SNAPSHOT_PHASES, 'stockSnapshot.snapshotPhase', findings, VanSalesErrorCode.InvalidStatus, 'snapshotPhase');
  const statusOk = checkEnumValue(
    s.status,
    STOCK_VERIFICATION_STATUSES,
    'stockSnapshot.status',
    findings,
    VanSalesErrorCode.InvalidStatus,
    'stock verification status',
  );
  const countedBy = checkStrictId(s.countedByActorId, 'stockSnapshot.countedByActorId', findings);
  const verifier = checkStrictId(s.verifierActorId, 'stockSnapshot.verifierActorId', findings, true);
  if (countedBy !== null && verifier !== null && countedBy === verifier) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'stockSnapshot.verifierActorId', 'Counter cannot independently verify their own stock snapshot.');
  }
  if (statusOk && s.status === 'independently_verified' && verifier === null) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'stockSnapshot.verifierActorId', 'independently_verified snapshot requires verifierActorId.');
  }
  checkEnumValue(s.sourceFreshness, ANALYTICS_FRESHNESS_VALUES, 'stockSnapshot.sourceFreshness', findings, VanSalesErrorCode.InvalidStatus, 'sourceFreshness');
  checkIsoUtc(s.capturedAtUtc, 'stockSnapshot.capturedAtUtc', findings);
  checkBooleanLiteral(
    s.isAuthoritativeStockLedger,
    false,
    'stockSnapshot.isAuthoritativeStockLedger',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanStockSnapshot is operational evidence, never the authoritative stock ledger.',
  );

  if (!Array.isArray(s.lines) || s.lines.length > MAX_VAN_STOCK_LINES) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'stockSnapshot.lines',
      `lines must be an array with at most ${MAX_VAN_STOCK_LINES} entries.`,
    );
    return finalize(raw as VanStockSnapshot, findings);
  }
  const seenLineIds = new Set<string>();
  const seenBucketKeys = new Set<string>();
  for (let i = 0; i < s.lines.length; i += 1) {
    const l = s.lines[i] as Record<string, unknown>;
    const p = `stockSnapshot.lines[${i}]`;
    checkTenantId(l.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    const lid = checkStrictId(l.countLineId, `${p}.countLineId`, findings);
    if (lid !== null) {
      if (seenLineIds.has(lid)) {
        addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `${p}.countLineId`, `Duplicate countLineId "${lid}".`);
      }
      seenLineIds.add(lid);
    }
    const productId = checkStrictId(l.productId, `${p}.productId`, findings);
    const unitId = checkStrictId(l.unitId, `${p}.unitId`, findings);
    const batchId = checkStrictId(l.batchId, `${p}.batchId`, findings, true);
    const expiry = checkIsoDate(l.expiryDateIso, `${p}.expiryDateIso`, findings, true);
    if (expiry !== null && batchId === null) {
      addFinding(findings, VanSalesErrorCode.BatchExpiryInvalid, `${p}.batchId`, 'expiryDateIso requires a non-null batchId.');
    }
    const bucketOk = checkEnumValue(
      l.conditionBucket,
      CONDITION_BUCKETS,
      `${p}.conditionBucket`,
      findings,
      VanSalesErrorCode.ConditionBucketViolation,
      'conditionBucket',
    );
    if (productId !== null && unitId !== null && bucketOk) {
      const bKey = `${productId}|${unitId}|${batchId ?? ''}|${l.conditionBucket}`;
      if (seenBucketKeys.has(bKey)) {
        addFinding(
          findings,
          VanSalesErrorCode.DuplicateIdentifier,
          p,
          'Duplicate (product, unit, batch, conditionBucket) line in snapshot.',
        );
      }
      seenBucketKeys.add(bKey);
    }
    const expQty = checkNonNegativeBigIntQty(l.expectedQty, `${p}.expectedQty`, findings, { nullable: true });
    const cntQty = checkNonNegativeBigIntQty(l.countedQty, `${p}.countedQty`, findings, { nullable: true });

    if (!Array.isArray(l.sourceRefs)) {
      addFinding(findings, VanSalesErrorCode.UntracedStockDelta, `${p}.sourceRefs`, 'sourceRefs must be an array.');
    } else {
      for (let r = 0; r < l.sourceRefs.length; r += 1) {
        checkStrictId(l.sourceRefs[r], `${p}.sourceRefs[${r}]`, findings);
      }
      if (expQty !== null && expQty > 0n && l.sourceRefs.length === 0) {
        addFinding(findings, VanSalesErrorCode.UntracedStockDelta, `${p}.sourceRefs`, 'Non-zero expectedQty requires traceable sourceRefs.');
      }
      if (cntQty !== null && cntQty > 0n && l.sourceRefs.length === 0 && expQty !== cntQty) {
        addFinding(findings, VanSalesErrorCode.UntracedStockDelta, `${p}.sourceRefs`, 'Untraced countedQty delta requires sourceRefs.');
      }
    }
    if (statusOk && s.status === 'independently_verified' && cntQty === null) {
      addFinding(findings, VanSalesErrorCode.MissingStockVerification, `${p}.countedQty`, 'independently_verified snapshot cannot have null countedQty.');
    }
  }
  return finalize(raw as VanStockSnapshot, findings);
}

// ---------------------------------------------------------------------------
// 9. Customer Visit Validator (Context 4: p9.trip)
// ---------------------------------------------------------------------------

export function validateCustomerVisit(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<CustomerVisit> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'visit', findings)) return finalize(raw as CustomerVisit, findings);
  const v = raw as Record<string, unknown>;
  checkContractVersion(v, 'visit', findings);
  checkTenantId(v.tenantId, ctx.expectedTenantId, 'visit.tenantId', findings);
  checkStrictId(v.customerVisitId, 'visit.customerVisitId', findings);
  checkOperationId(v.operationId, 'visit.operationId', ctx, findings);
  checkStrictId(v.vanTripId, 'visit.vanTripId', findings);
  checkPositiveInt(v.sequenceNumber, 'visit.sequenceNumber', findings, 1);
  checkStrictId(v.partyId, 'visit.partyId', findings);
  checkStrictId(v.customerId, 'visit.customerId', findings);
  checkStrictId(v.outletId, 'visit.outletId', findings);
  if (typeof v.isPlanned !== 'boolean') {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'visit.isPlanned', 'Expected boolean.');
  }
  const statusOk = checkEnumValue(v.status, VISIT_STATUSES, 'visit.status', findings, VanSalesErrorCode.InvalidStatus, 'visit status');
  const arrived = checkIsoUtc(v.arrivedAtUtc, 'visit.arrivedAtUtc', findings, true);
  const departed = checkIsoUtc(v.departedAtUtc, 'visit.departedAtUtc', findings, true);
  if (arrived !== null && departed !== null && compareIsoUtc(arrived, departed) > 0) {
    addFinding(findings, VanSalesErrorCode.InvalidTimestamp, 'visit.departedAtUtc', 'departedAtUtc cannot precede arrivedAtUtc.');
  }
  checkEnumValue(v.locationEvidenceTag, LOCATION_EVIDENCE_TAGS, 'visit.locationEvidenceTag', findings, VanSalesErrorCode.InvalidStatus, 'locationEvidenceTag');
  const skipReason = checkText(v.skipReasonCode, 'visit.skipReasonCode', findings, { nullable: true, maxLen: 64 });
  if (statusOk && v.status === 'skipped' && skipReason === null) {
    addFinding(findings, VanSalesErrorCode.MissingEvidence, 'visit.skipReasonCode', 'Skipped visit requires skipReasonCode.');
  }
  checkPositiveInt(v.version, 'visit.version', findings, 1);
  return finalize(raw as CustomerVisit, findings);
}

// ---------------------------------------------------------------------------
// 10. Van Sales Operation Validator (Context 7: p9.sales)
// ---------------------------------------------------------------------------

export function validateVanSaleRequest(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanSaleRequest> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'sale', findings)) return finalize(raw as VanSaleRequest, findings);
  const s = raw as Record<string, unknown>;
  checkContractVersion(s, 'sale', findings);
  checkTenantId(s.tenantId, ctx.expectedTenantId, 'sale.tenantId', findings);
  checkStrictId(s.vanSaleRequestId, 'sale.vanSaleRequestId', findings);
  checkOperationId(s.operationId, 'sale.operationId', ctx, findings);
  const offlineOpId = checkStrictId(s.offlineOperationId, 'sale.offlineOperationId', findings, true);
  checkStrictId(s.vanTripId, 'sale.vanTripId', findings);
  checkStrictId(s.customerVisitId, 'sale.customerVisitId', findings);
  checkStrictId(s.partyId, 'sale.partyId', findings);
  checkStrictId(s.customerId, 'sale.customerId', findings);
  checkStrictId(s.outletId, 'sale.outletId', findings);

  const modeOk = checkEnumValue(s.saleMode, SALE_MODES, 'sale.saleMode', findings, VanSalesErrorCode.InvalidStatus, 'saleMode');
  if (modeOk && s.saleMode === 'credit' && ctx.policyFlags?.allowCreditVanSales !== true) {
    addFinding(
      findings,
      VanSalesErrorCode.PolicyUnresolved,
      'sale.saleMode',
      'Credit van sales blocked pending P9-OD-01 ratification.',
    );
  }
  checkCurrency(s.currency, 'sale.currency', findings);
  const requestedTotal = checkPaisa(s.requestedTotalPaisa, 'sale.requestedTotalPaisa', findings, { strictlyPositive: true });
  const salesman = checkStrictId(s.salesmanActorId, 'sale.salesmanActorId', findings);
  const creditApprover = checkStrictId(s.creditOverrideApproverActorId, 'sale.creditOverrideApproverActorId', findings, true);
  if (creditApprover !== null) {
    if (salesman !== null && salesman === creditApprover) {
      addFinding(findings, VanSalesErrorCode.SodViolation, 'sale.creditOverrideApproverActorId', 'Salesman cannot self-approve a credit override.');
    }
    if (ctx.policyFlags?.allowCreditOverride !== true) {
      addFinding(findings, VanSalesErrorCode.PolicyUnresolved, 'sale.creditOverrideApproverActorId', 'Credit override workflow blocked pending P9-OD-08 ratification.');
    }
  }
  checkStrictId(s.linkedSalesOrderId, 'sale.linkedSalesOrderId', findings, true);
  checkStrictId(s.linkedInvoiceId, 'sale.linkedInvoiceId', findings, true);

  const statusOk = checkEnumValue(s.status, SALE_REQUEST_STATUSES, 'sale.status', findings, VanSalesErrorCode.InvalidStatus, 'sale status');
  checkPositiveInt(s.version, 'sale.version', findings, 1);
  if (typeof s.isP6Validated !== 'boolean') {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'sale.isP6Validated', 'Expected boolean.');
  }
  checkBooleanLiteral(
    s.isInvoiceFinalized,
    false,
    'sale.isInvoiceFinalized',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'P9 VanSaleRequest cannot finalize a P6 invoice.',
  );
  if (s.partyOnHold === true && statusOk && s.status !== 'draft' && s.status !== 'cancelled_pre_submission' && s.status !== 'rejected_by_p6') {
    addFinding(
      findings,
      VanSalesErrorCode.AuthorityBoundaryViolation,
      'sale.partyOnHold',
      'Cannot submit or accept a van sale request for a party currently on hold.',
    );
  }
  if (statusOk && s.status === 'offline_queued_unvalidated') {
    if (ctx.policyFlags?.allowOfflineSalesQueuing !== true) {
      addFinding(
        findings,
        VanSalesErrorCode.PolicyUnresolved,
        'sale.status',
        'Offline van sales queuing blocked pending P9-OD-10 ratification.',
      );
    }
    if (s.isP6Validated === true) {
      addFinding(
        findings,
        VanSalesErrorCode.OfflineAuthorityViolation,
        'sale.isP6Validated',
        'Offline queued sale cannot claim P6 validation.',
      );
    }
    if (offlineOpId === null) {
      addFinding(
        findings,
        VanSalesErrorCode.MissingEvidence,
        'sale.offlineOperationId',
        'Offline queued sale requires offlineOperationId.',
      );
    }
  }
  if (statusOk && s.status === 'accepted_by_p6' && (s.isP6Validated !== true || s.linkedSalesOrderId === null)) {
    addFinding(
      findings,
      VanSalesErrorCode.AuthorityBoundaryViolation,
      'sale.status',
      'accepted_by_p6 requires isP6Validated === true and linkedSalesOrderId.',
    );
  }

  if (!Array.isArray(s.lines) || s.lines.length === 0 || s.lines.length > MAX_VAN_SALE_LINES) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'sale.lines',
      `lines must be a non-empty array with at most ${MAX_VAN_SALE_LINES} entries.`,
    );
    return finalize(raw as VanSaleRequest, findings);
  }

  const seenLineIds = new Set<string>();
  const requestedByKey = new Map<string, bigint>();
  let computedLineTotal = 0n;
  for (let i = 0; i < s.lines.length; i += 1) {
    const l = s.lines[i] as Record<string, unknown>;
    const p = `sale.lines[${i}]`;
    checkTenantId(l.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    const lid = checkStrictId(l.saleLineId, `${p}.saleLineId`, findings);
    if (lid !== null) {
      if (seenLineIds.has(lid)) {
        addFinding(findings, VanSalesErrorCode.DuplicateIdentifier, `${p}.saleLineId`, `Duplicate saleLineId "${lid}".`);
      }
      seenLineIds.add(lid);
    }
    const productId = checkStrictId(l.productId, `${p}.productId`, findings);
    const unitId = checkStrictId(l.unitId, `${p}.unitId`, findings);
    const batchId = checkStrictId(l.batchId, `${p}.batchId`, findings, true);
    const expiry = checkIsoDate(l.expiryDateIso, `${p}.expiryDateIso`, findings, true);
    if (expiry !== null && batchId === null) {
      addFinding(findings, VanSalesErrorCode.BatchExpiryInvalid, `${p}.batchId`, 'expiryDateIso requires a non-null batchId.');
    }
    if (expiry !== null && ctx.currentAsOfDateIso && isValidIsoDateOnly(ctx.currentAsOfDateIso)) {
      if (expiry < ctx.currentAsOfDateIso) {
        addFinding(
          findings,
          VanSalesErrorCode.ExpiredOrNonSellableSaleBlocked,
          `${p}.expiryDateIso`,
          `Expired batch (expiry ${expiry} < asOf ${ctx.currentAsOfDateIso}) cannot be sold.`,
        );
      }
    }
    const bucketOk = checkEnumValue(
      l.conditionBucket,
      CONDITION_BUCKETS,
      `${p}.conditionBucket`,
      findings,
      VanSalesErrorCode.ConditionBucketViolation,
      'conditionBucket',
    );
    if (bucketOk && l.conditionBucket !== 'sellable') {
      addFinding(
        findings,
        VanSalesErrorCode.ExpiredOrNonSellableSaleBlocked,
        `${p}.conditionBucket`,
        `Cannot sell stock from non-sellable bucket "${l.conditionBucket}".`,
      );
    }
    const qty = checkNonNegativeBigIntQty(l.quantity, `${p}.quantity`, findings, { strictlyPositive: true });
    const unitPrice = checkPaisa(l.quotedUnitPricePaisa, `${p}.quotedUnitPricePaisa`, findings);
    if (qty !== null && unitPrice !== null) {
      // Quoted unit price is per whole unit (QUANTITY_SCALE = 1000). Guard against non-integral scaled totals.
      const scaledNumerator = qty * unitPrice;
      if (scaledNumerator % 1000n !== 0n) {
        addFinding(
          findings,
          VanSalesErrorCode.InvalidMoney,
          `${p}.quotedUnitPricePaisa`,
          'Line total is fractional paisa at QUANTITY_SCALE=1000.',
        );
      } else {
        computedLineTotal += scaledNumerator / 1000n;
      }
    }
    if (qty !== null && productId !== null && unitId !== null) {
      const k = makeStockKey(productId, unitId, batchId);
      const nextSum = (requestedByKey.get(k) ?? 0n) + qty;
      requestedByKey.set(k, nextSum);
    }
  }

  if (requestedTotal !== null && computedLineTotal !== requestedTotal) {
    addFinding(
      findings,
      VanSalesErrorCode.InvalidMoney,
      'sale.requestedTotalPaisa',
      `requestedTotalPaisa (${requestedTotal}) does not equal exact line sum (${computedLineTotal}).`,
    );
  }

  if (ctx.availableSellableStockByKey) {
    for (const [k, reqQty] of requestedByKey.entries()) {
      const avail = ctx.availableSellableStockByKey.get(k) ?? 0n;
      if (reqQty > avail) {
        addFinding(
          findings,
          VanSalesErrorCode.StockExceeded,
          'sale.lines',
          `Requested qty (${reqQty}) exceeds verified sellable stock (${avail}) for key "${k}".`,
        );
      }
    }
  }

  return finalize(raw as VanSaleRequest, findings);
}

// ---------------------------------------------------------------------------
// 11. Delivery Confirmation Link Validator (Context 8: p9.delivery)
// ---------------------------------------------------------------------------

export function validateVanDeliveryLink(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanDeliveryLink> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'deliveryLink', findings)) return finalize(raw as VanDeliveryLink, findings);
  const d = raw as Record<string, unknown>;
  checkContractVersion(d, 'deliveryLink', findings);
  checkTenantId(d.tenantId, ctx.expectedTenantId, 'deliveryLink.tenantId', findings);
  checkStrictId(d.deliveryLinkId, 'deliveryLink.deliveryLinkId', findings);
  checkOperationId(d.operationId, 'deliveryLink.operationId', ctx, findings);
  checkStrictId(d.vanTripId, 'deliveryLink.vanTripId', findings);
  checkStrictId(d.customerVisitId, 'deliveryLink.customerVisitId', findings);
  checkStrictId(d.vanSaleRequestId, 'deliveryLink.vanSaleRequestId', findings, true);
  checkStrictId(d.deliveryTripId, 'deliveryLink.deliveryTripId', findings);
  checkStrictId(d.deliveryTripStopId, 'deliveryLink.deliveryTripStopId', findings);
  checkStrictId(d.deliveryAttemptId, 'deliveryLink.deliveryAttemptId', findings, true);
  checkStrictId(d.podRecordId, 'deliveryLink.podRecordId', findings, true);
  checkStrictId(d.podVerificationId, 'deliveryLink.podVerificationId', findings, true);

  const expectedQty = checkNonNegativeBigIntQty(d.expectedQty, 'deliveryLink.expectedQty', findings);
  const deliveredQty = checkNonNegativeBigIntQty(d.deliveredQty, 'deliveryLink.deliveredQty', findings);
  const nonDeliveredQty = checkNonNegativeBigIntQty(d.nonDeliveredQty, 'deliveryLink.nonDeliveredQty', findings);
  if (
    expectedQty !== null &&
    deliveredQty !== null &&
    nonDeliveredQty !== null &&
    deliveredQty + nonDeliveredQty !== expectedQty
  ) {
    addFinding(
      findings,
      VanSalesErrorCode.DeliveryQuantityMismatch,
      'deliveryLink.deliveredQty',
      `deliveredQty (${deliveredQty}) + nonDeliveredQty (${nonDeliveredQty}) !== expectedQty (${expectedQty}).`,
    );
  }

  const capturedBy = checkStrictId(d.podCapturedByActorId, 'deliveryLink.podCapturedByActorId', findings, true);
  const verifier = checkStrictId(d.podVerifierActorId, 'deliveryLink.podVerifierActorId', findings, true);
  if (capturedBy !== null && verifier !== null && capturedBy === verifier) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'deliveryLink.podVerifierActorId',
      'POD capturer cannot independently verify their own POD record.',
    );
  }
  const statusOk = checkEnumValue(d.status, DELIVERY_LINK_STATUSES, 'deliveryLink.status', findings, VanSalesErrorCode.InvalidStatus, 'deliveryLink status');
  if (statusOk && d.status === 'verified_by_p8') {
    if (d.podRecordId === null || d.podVerificationId === null || verifier === null) {
      addFinding(
        findings,
        VanSalesErrorCode.MissingEvidence,
        'deliveryLink.podVerificationId',
        'verified_by_p8 requires podRecordId, podVerificationId, and podVerifierActorId.',
      );
    }
  }
  checkBooleanLiteral(
    d.stockStatusImplied,
    false,
    'deliveryLink.stockStatusImplied',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanDeliveryLink cannot imply stock status.',
  );
  checkBooleanLiteral(
    d.liveObjectStorageVerified,
    false,
    'deliveryLink.liveObjectStorageVerified',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Live object storage is not implemented; flag must remain false.',
  );

  return finalize(raw as VanDeliveryLink, findings);
}

// ---------------------------------------------------------------------------
// 12. Collection Declaration Validator (Context 9: p9.collection)
// ---------------------------------------------------------------------------

export function validateVanCollectionEvidence(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanCollectionEvidence> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'collection', findings, { rejectSensitiveKeys: true })) {
    return finalize(raw as VanCollectionEvidence, findings);
  }
  const c = raw as Record<string, unknown>;
  checkContractVersion(c, 'collection', findings);
  checkTenantId(c.tenantId, ctx.expectedTenantId, 'collection.tenantId', findings);
  checkOperationId(c.operationId, 'collection.operationId', ctx, findings);
  checkStrictId(c.vanTripId, 'collection.vanTripId', findings);
  checkStrictId(c.customerVisitId, 'collection.customerVisitId', findings);
  checkStrictId(c.expectedCollectionId, 'collection.expectedCollectionId', findings);
  checkStrictId(c.declarationId, 'collection.declarationId', findings);
  checkStrictId(c.settlementId, 'collection.settlementId', findings, true);
  checkStrictId(c.linkedSalesOrderId, 'collection.linkedSalesOrderId', findings, true);
  checkStrictId(c.linkedInvoiceId, 'collection.linkedInvoiceId', findings, true);
  checkEnumValue(c.paymentMethod, PAYMENT_METHODS, 'collection.paymentMethod', findings, VanSalesErrorCode.InvalidStatus, 'paymentMethod');
  checkCurrency(c.currency, 'collection.currency', findings);

  checkPaisa(c.expectedAmountPaisa, 'collection.expectedAmountPaisa', findings);
  checkPaisa(c.declaredAmountPaisa, 'collection.declaredAmountPaisa', findings);
  checkPaisa(c.handedOverAmountPaisa, 'collection.handedOverAmountPaisa', findings, { nullable: true });
  const verifiedAmt = checkPaisa(c.verifiedAmountPaisa, 'collection.verifiedAmountPaisa', findings, { nullable: true });
  checkPaisa(c.acceptedByP6AmountPaisa, 'collection.acceptedByP6AmountPaisa', findings, { nullable: true });

  // No P6 posting service exists yet: postedAmountPaisa MUST remain null.
  if (c.postedAmountPaisa !== null) {
    addFinding(
      findings,
      VanSalesErrorCode.CashReceiptAuthorityViolation,
      'collection.postedAmountPaisa',
      'postedAmountPaisa must remain null while P6 payment receipt posting service is unavailable.',
    );
  }
  if (c.linkedPaymentReceiptRefId !== null) {
    checkStrictId(c.linkedPaymentReceiptRefId, 'collection.linkedPaymentReceiptRefId', findings);
  }

  const collector = checkStrictId(c.collectorActorId, 'collection.collectorActorId', findings);
  const verifier = checkStrictId(c.verifierActorId, 'collection.verifierActorId', findings, true);
  if (collector !== null && verifier !== null && collector === verifier) {
    addFinding(
      findings,
      VanSalesErrorCode.SodViolation,
      'collection.verifierActorId',
      'Collector cannot independently verify their own collection declaration.',
    );
  }

  const instrumentRef = checkText(c.instrumentRef, 'collection.instrumentRef', findings, { nullable: true, maxLen: 128 });
  const evidenceRef = checkText(c.evidenceRef, 'collection.evidenceRef', findings, { nullable: true, maxLen: 256 });
  checkNoSensitiveValue(instrumentRef, 'collection.instrumentRef', findings);
  checkNoSensitiveValue(evidenceRef, 'collection.evidenceRef', findings);

  const statusOk = checkEnumValue(c.status, COLLECTION_STATUSES, 'collection.status', findings, VanSalesErrorCode.InvalidStatus, 'collection status');
  if (statusOk && c.status === 'verified' && (verifiedAmt === null || verifier === null)) {
    addFinding(
      findings,
      VanSalesErrorCode.MissingEvidence,
      'collection.verifiedAmountPaisa',
      'verified collection requires verifiedAmountPaisa and independent verifierActorId.',
    );
  }
  checkIsoUtc(c.declaredAtUtc, 'collection.declaredAtUtc', findings);

  checkBooleanLiteral(
    c.isAuthoritativeReceipt,
    false,
    'collection.isAuthoritativeReceipt',
    findings,
    VanSalesErrorCode.CashReceiptAuthorityViolation,
    'Collection declaration is never an authoritative P6 receipt.',
  );
  checkBooleanLiteral(
    c.postsCustomerLedger,
    false,
    'collection.postsCustomerLedger',
    findings,
    VanSalesErrorCode.CashReceiptAuthorityViolation,
    'P9 collection evidence never posts directly to the customer ledger/khata.',
  );
  checkBooleanLiteral(
    c.isClearedFunds,
    false,
    'collection.isClearedFunds',
    findings,
    VanSalesErrorCode.CashReceiptAuthorityViolation,
    'Declared/unposted collection evidence cannot be marked as cleared funds.',
  );

  return finalize(raw as VanCollectionEvidence, findings);
}

// ---------------------------------------------------------------------------
// 13. Customer Return Request Validator (Context 10: p9.returns)
// ---------------------------------------------------------------------------

export function validateVanReturnRequest(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanReturnRequest> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'returnRequest', findings)) return finalize(raw as VanReturnRequest, findings);
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'returnRequest', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'returnRequest.tenantId', findings);
  checkStrictId(r.returnRequestId, 'returnRequest.returnRequestId', findings);
  checkOperationId(r.operationId, 'returnRequest.operationId', ctx, findings);
  checkStrictId(r.vanTripId, 'returnRequest.vanTripId', findings);
  checkStrictId(r.customerVisitId, 'returnRequest.customerVisitId', findings);
  checkStrictId(r.customerId, 'returnRequest.customerId', findings);
  checkStrictId(r.outletId, 'returnRequest.outletId', findings);

  const reason = checkText(r.returnReason, 'returnRequest.returnReason', findings, { minLen: 3, maxLen: 256 });
  if (reason === null) {
    addFinding(findings, VanSalesErrorCode.MissingEvidence, 'returnRequest.returnReason', 'Return request requires a valid returnReason.');
  }
  const evidenceRef = checkText(r.evidenceRef, 'returnRequest.evidenceRef', findings, { nullable: true, maxLen: 256 });
  checkStrictId(r.driverReturnDeclarationId, 'returnRequest.driverReturnDeclarationId', findings, true);
  checkStrictId(r.warehouseReturnHandoverId, 'returnRequest.warehouseReturnHandoverId', findings, true);
  checkStrictId(r.p7ReturnSessionId, 'returnRequest.p7ReturnSessionId', findings, true);
  checkStrictId(r.p6SalesReturnId, 'returnRequest.p6SalesReturnId', findings, true);
  checkStrictId(r.p6CreditNoteId, 'returnRequest.p6CreditNoteId', findings, true);

  const capturedBy = checkStrictId(r.capturedByActorId, 'returnRequest.capturedByActorId', findings);
  const receiver = checkStrictId(r.warehouseReceiverActorId, 'returnRequest.warehouseReceiverActorId', findings, true);
  if (capturedBy !== null && receiver !== null && capturedBy === receiver) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'returnRequest.warehouseReceiverActorId', 'Return capturer cannot receive their own warehouse return handover.');
  }
  const statusOk = checkEnumValue(r.status, RETURN_REQUEST_STATUSES, 'returnRequest.status', findings, VanSalesErrorCode.InvalidStatus, 'return status');
  if (statusOk && (r.status === 'collected_on_van_uninspected' || r.status === 'declared_for_unload' || r.status === 'handed_over_to_p7_uninspected' || r.status === 'pending_disposition')) {
    if (evidenceRef === null) {
      addFinding(findings, VanSalesErrorCode.MissingEvidence, 'returnRequest.evidenceRef', 'Collected/handed-over return requires evidenceRef.');
    }
  }
  if (statusOk && (r.status === 'handed_over_to_p7_uninspected' || r.status === 'pending_disposition') && receiver === null) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'returnRequest.warehouseReceiverActorId', 'Warehouse handover requires warehouseReceiverActorId.');
  }
  checkPositiveInt(r.version, 'returnRequest.version', findings, 1);

  checkBooleanLiteral(
    r.isWarehouseVerified,
    false,
    'returnRequest.isWarehouseVerified',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'P9 return request cannot claim warehouse verification (P7 authority).',
  );
  checkBooleanLiteral(
    r.isCommercialReturn,
    false,
    'returnRequest.isCommercialReturn',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'P9 return request cannot claim commercial return acceptance (P6 authority).',
  );
  checkBooleanLiteral(
    r.makesStockPickable,
    false,
    'returnRequest.makesStockPickable',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'P9 return request can never make stock pickable.',
  );

  if (!Array.isArray(r.lines) || r.lines.length === 0 || r.lines.length > MAX_VAN_RETURN_LINES) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'returnRequest.lines',
      `lines must be a non-empty array with at most ${MAX_VAN_RETURN_LINES} entries.`,
    );
    return finalize(raw as VanReturnRequest, findings);
  }
  for (let i = 0; i < r.lines.length; i += 1) {
    const l = r.lines[i] as Record<string, unknown>;
    const p = `returnRequest.lines[${i}]`;
    checkTenantId(l.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    checkStrictId(l.productId, `${p}.productId`, findings);
    checkStrictId(l.unitId, `${p}.unitId`, findings);
    const batchId = checkStrictId(l.batchId, `${p}.batchId`, findings, true);
    const expiry = checkIsoDate(l.expiryDateIso, `${p}.expiryDateIso`, findings, true);
    if (expiry !== null && batchId === null) {
      addFinding(findings, VanSalesErrorCode.BatchExpiryInvalid, `${p}.batchId`, 'expiryDateIso requires a non-null batchId.');
    }
    const bucketOk = checkEnumValue(
      l.conditionBucket,
      CONDITION_BUCKETS,
      `${p}.conditionBucket`,
      findings,
      VanSalesErrorCode.ConditionBucketViolation,
      'conditionBucket',
    );
    if (bucketOk && !NON_SELLABLE_RETURN_BUCKETS.has(l.conditionBucket as VanStockConditionBucket)) {
      addFinding(
        findings,
        VanSalesErrorCode.ConditionBucketViolation,
        `${p}.conditionBucket`,
        'Customer return lines must never enter the "sellable" bucket before P7 inspection.',
      );
    }
    checkNonNegativeBigIntQty(l.requestedQty, `${p}.requestedQty`, findings, { strictlyPositive: true });
  }

  return finalize(raw as VanReturnRequest, findings);
}

// ---------------------------------------------------------------------------
// 14. Vehicle Expense Declaration Validator (Context 11: p9.expense)
// ---------------------------------------------------------------------------

export function validateVanExpenseClaim(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanExpenseClaim> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'expense', findings, { rejectSensitiveKeys: true })) {
    return finalize(raw as VanExpenseClaim, findings);
  }
  const e = raw as Record<string, unknown>;
  checkContractVersion(e, 'expense', findings);
  checkTenantId(e.tenantId, ctx.expectedTenantId, 'expense.tenantId', findings);
  checkStrictId(e.expenseId, 'expense.expenseId', findings);
  checkStrictId(e.evidenceId, 'expense.evidenceId', findings, true);
  checkOperationId(e.operationId, 'expense.operationId', ctx, findings);
  checkStrictId(e.vanTripId, 'expense.vanTripId', findings);
  checkStrictId(e.vehicleRefId, 'expense.vehicleRefId', findings);
  const submitter = checkStrictId(e.submitterActorId, 'expense.submitterActorId', findings);
  const approver = checkStrictId(e.approverActorId, 'expense.approverActorId', findings, true);
  if (submitter !== null && approver !== null && submitter === approver) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'expense.approverActorId', 'Expense submitter cannot self-approve their own claim.');
  }
  checkEnumValue(e.category, EXPENSE_CATEGORIES, 'expense.category', findings, VanSalesErrorCode.InvalidStatus, 'expense category');
  checkCurrency(e.currency, 'expense.currency', findings);
  const amt = checkPaisa(e.amountPaisa, 'expense.amountPaisa', findings, { strictlyPositive: true });
  if (amt !== null && ctx.policyFlags?.maxExpenseAmountPaisa != null && amt > ctx.policyFlags.maxExpenseAmountPaisa) {
    addFinding(
      findings,
      VanSalesErrorCode.PolicyUnresolved,
      'expense.amountPaisa',
      'Expense amount exceeds configured P9-OD-06 approval limit.',
    );
  }
  checkText(e.receiptRef, 'expense.receiptRef', findings, { nullable: true, maxLen: 256 });
  const digest = checkSha256(e.receiptDigestSha256, 'expense.receiptDigestSha256', findings, true);
  if (digest !== null && ctx.priorReceiptDigests?.has(digest)) {
    addFinding(
      findings,
      VanSalesErrorCode.DuplicateIdentifier,
      'expense.receiptDigestSha256',
      'Duplicate expense receipt digest rejected.',
    );
  }
  if (e.deductFromCashRequested === true && e.policyAllowsCashNetting !== true) {
    addFinding(
      findings,
      VanSalesErrorCode.PolicyUnresolved,
      'expense.deductFromCashRequested',
      'Cash netting of vehicle expenses blocked pending P9-OD-06 ratification.',
    );
  }
  const statusOk = checkEnumValue(e.status, EXPENSE_STATUSES, 'expense.status', findings, VanSalesErrorCode.InvalidStatus, 'expense status');
  if (statusOk && e.status === 'approved_for_settlement' && (approver === null || digest === null)) {
    addFinding(
      findings,
      VanSalesErrorCode.MissingEvidence,
      'expense.receiptDigestSha256',
      'approved_for_settlement requires independent approverActorId and receiptDigestSha256.',
    );
  }
  checkIsoUtc(e.submittedAtUtc, 'expense.submittedAtUtc', findings);
  checkPositiveInt(e.version, 'expense.version', findings, 1);
  checkBooleanLiteral(
    e.postsApOrGl,
    false,
    'expense.postsApOrGl',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanExpenseClaim cannot post directly to AP or GL.',
  );
  return finalize(raw as VanExpenseClaim, findings);
}

// ---------------------------------------------------------------------------
// 15. Stock & Cash Reconciliation Validators (Contexts 12 & 13)
// ---------------------------------------------------------------------------

export function validateVanStockReconciliation(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanStockReconciliation> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'stockRecon', findings)) {
    return finalize(raw as VanStockReconciliation, findings);
  }
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'stockRecon', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'stockRecon.tenantId', findings);
  checkStrictId(r.reconciliationId, 'stockRecon.reconciliationId', findings);
  checkStrictId(r.vanTripId, 'stockRecon.vanTripId', findings);
  checkPositiveInt(r.runNumber, 'stockRecon.runNumber', findings, 1);
  const statusOk = checkEnumValue(r.status, STOCK_RECON_STATUSES, 'stockRecon.status', findings, VanSalesErrorCode.InvalidStatus, 'stock reconciliation status');
  checkEnumValue(r.classification, RECON_CLASSIFICATIONS, 'stockRecon.classification', findings, VanSalesErrorCode.InvalidStatus, 'classification');
  const reviewer = checkStrictId(r.reviewerActorId, 'stockRecon.reviewerActorId', findings, true);
  if (!Array.isArray(r.crewActorIds)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'stockRecon.crewActorIds', 'crewActorIds must be an array.');
  } else {
    for (let i = 0; i < r.crewActorIds.length; i += 1) {
      const cid = checkStrictId(r.crewActorIds[i], `stockRecon.crewActorIds[${i}]`, findings);
      if (cid !== null && reviewer !== null && cid === reviewer) {
        addFinding(findings, VanSalesErrorCode.SodViolation, 'stockRecon.reviewerActorId', 'Trip crew member cannot review their own stock reconciliation.');
      }
    }
  }
  const openExceptions = checkPositiveInt(r.openExceptionCount, 'stockRecon.openExceptionCount', findings, 0);
  checkIsoUtc(r.evaluatedAtUtc, 'stockRecon.evaluatedAtUtc', findings);
  checkBooleanLiteral(
    r.derivesAuthoritativeStockBalances,
    false,
    'stockRecon.derivesAuthoritativeStockBalances',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanStockReconciliation never derives authoritative stock balances.',
  );

  if (!Array.isArray(r.lines) || r.lines.length === 0 || r.lines.length > MAX_VAN_STOCK_LINES) {
    addFinding(
      findings,
      VanSalesErrorCode.MalformedInput,
      'stockRecon.lines',
      `lines must be a non-empty array with at most ${MAX_VAN_STOCK_LINES} entries.`,
    );
    return finalize(raw as VanStockReconciliation, findings);
  }

  let anyIncomplete = false;
  let anyVariance = false;
  for (let i = 0; i < r.lines.length; i += 1) {
    const l = r.lines[i] as Record<string, unknown>;
    const p = `stockRecon.lines[${i}]`;
    checkTenantId(l.tenantId, ctx.expectedTenantId, `${p}.tenantId`, findings);
    checkStrictId(l.productId, `${p}.productId`, findings);
    checkStrictId(l.unitId, `${p}.unitId`, findings);
    checkStrictId(l.batchId, `${p}.batchId`, findings, true);
    checkEnumValue(l.conditionBucket, CONDITION_BUCKETS, `${p}.conditionBucket`, findings, VanSalesErrorCode.ConditionBucketViolation, 'conditionBucket');

    const opening = checkNonNegativeBigIntQty(l.openingVerifiedQty, `${p}.openingVerifiedQty`, findings, { nullable: true });
    const loaded = checkNonNegativeBigIntQty(l.loadedHandedOverQty, `${p}.loadedHandedOverQty`, findings);
    const supp = checkNonNegativeBigIntQty(l.supplementalLoadedQty, `${p}.supplementalLoadedQty`, findings);
    const retCollected = checkNonNegativeBigIntQty(l.customerReturnsCollectedQty, `${p}.customerReturnsCollectedQty`, findings);
    const delivered = checkNonNegativeBigIntQty(l.deliveredConfirmedQty, `${p}.deliveredConfirmedQty`, findings);
    const closingCount = checkNonNegativeBigIntQty(l.closingPhysicalCountQty, `${p}.closingPhysicalCountQty`, findings, { nullable: true });
    const whReturn = checkNonNegativeBigIntQty(l.warehouseReturnReceivedQty, `${p}.warehouseReturnReceivedQty`, findings, { nullable: true });
    const expectedOnVan = checkSignedBigIntQty(l.expectedOnVanQty, `${p}.expectedOnVanQty`, findings, true);
    const accountedClosing = checkNonNegativeBigIntQty(l.accountedClosingQty, `${p}.accountedClosingQty`, findings, { nullable: true });
    const variance = checkSignedBigIntQty(l.stockVarianceQty, `${p}.stockVarianceQty`, findings, true);

    if (opening === null || closingCount === null || whReturn === null) {
      anyIncomplete = true;
      if (expectedOnVan !== null || accountedClosing !== null || variance !== null) {
        if (opening === null && expectedOnVan !== null) {
          addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, `${p}.expectedOnVanQty`, 'Missing openingVerifiedQty must leave expectedOnVanQty null (never coerce to 0n).');
        }
        if ((closingCount === null || whReturn === null) && accountedClosing !== null) {
          addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, `${p}.accountedClosingQty`, 'Missing closing/warehouse counts must leave accountedClosingQty null.');
        }
        if (variance !== null) {
          addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, `${p}.stockVarianceQty`, 'Missing count inputs must leave stockVarianceQty null.');
        }
      }
    } else if (loaded !== null && supp !== null && retCollected !== null && delivered !== null) {
      const calcExpected = opening + loaded + supp + retCollected - delivered;
      const calcAccounted = closingCount + whReturn;
      const calcVariance = calcExpected - calcAccounted;
      if (expectedOnVan !== calcExpected) {
        addFinding(
          findings,
          VanSalesErrorCode.InvalidQuantity,
          `${p}.expectedOnVanQty`,
          `expectedOnVanQty (${String(expectedOnVan)}) !== ${calcExpected}.`,
        );
      }
      if (accountedClosing !== calcAccounted) {
        addFinding(
          findings,
          VanSalesErrorCode.InvalidQuantity,
          `${p}.accountedClosingQty`,
          `accountedClosingQty (${String(accountedClosing)}) !== ${calcAccounted}.`,
        );
      }
      if (variance !== calcVariance) {
        addFinding(
          findings,
          VanSalesErrorCode.VarianceSignViolation,
          `${p}.stockVarianceQty`,
          `stockVarianceQty (${String(variance)}) !== expected - accounted (${calcVariance}).`,
        );
      }
      if (calcVariance !== 0n) anyVariance = true;
    }
  }

  if (statusOk) {
    if (anyIncomplete && r.status !== 'incomplete') {
      addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, 'stockRecon.status', 'Missing count inputs require status "incomplete".');
    }
    if (r.status === 'balanced') {
      if (anyIncomplete || anyVariance || (openExceptions !== null && openExceptions > 0)) {
        addFinding(findings, VanSalesErrorCode.UnresolvedVarianceBlocksSettlement, 'stockRecon.status', 'Cannot mark stock reconciliation "balanced" with incomplete inputs, non-zero variance, or open exceptions.');
      }
    }
    if (r.status === 'unresolved_discrepancies' && !anyVariance && (openExceptions === null || openExceptions === 0)) {
      addFinding(findings, VanSalesErrorCode.InvalidStatus, 'stockRecon.status', 'unresolved_discrepancies requires at least one non-zero variance or open exception.');
    }
  }

  return finalize(raw as VanStockReconciliation, findings);
}

export function validateVanCashReconciliation(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanCashReconciliation> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'cashRecon', findings)) {
    return finalize(raw as VanCashReconciliation, findings);
  }
  const r = raw as Record<string, unknown>;
  checkContractVersion(r, 'cashRecon', findings);
  checkTenantId(r.tenantId, ctx.expectedTenantId, 'cashRecon.tenantId', findings);
  checkStrictId(r.reconciliationId, 'cashRecon.reconciliationId', findings);
  checkStrictId(r.vanTripId, 'cashRecon.vanTripId', findings);
  checkPositiveInt(r.runNumber, 'cashRecon.runNumber', findings, 1);
  checkCurrency(r.currency, 'cashRecon.currency', findings);

  const expVanSales = checkPaisa(r.expectedCashVanSalesPaisa, 'cashRecon.expectedCashVanSalesPaisa', findings);
  const expCod = checkPaisa(r.expectedCodDeliveriesPaisa, 'cashRecon.expectedCodDeliveriesPaisa', findings);
  const expPrior = checkPaisa(r.expectedPriorInvoiceCashPaisa, 'cashRecon.expectedPriorInvoiceCashPaisa', findings);
  const totalExpected = checkPaisa(r.totalExpectedCashPaisa, 'cashRecon.totalExpectedCashPaisa', findings);
  if (expVanSales !== null && expCod !== null && expPrior !== null && totalExpected !== null) {
    const sum = expVanSales + expCod + expPrior;
    if (totalExpected !== sum) {
      addFinding(findings, VanSalesErrorCode.InvalidMoney, 'cashRecon.totalExpectedCashPaisa', `totalExpectedCashPaisa (${totalExpected}) !== component sum (${sum}).`);
    }
  }

  const declared = checkPaisa(r.declaredCashPaisa, 'cashRecon.declaredCashPaisa', findings, { nullable: true });
  const verified = checkPaisa(r.verifiedCashPaisa, 'cashRecon.verifiedCashPaisa', findings, { nullable: true });
  const expenseDed = checkPaisa(r.approvedCashExpenseDeductionPaisa, 'cashRecon.approvedCashExpenseDeductionPaisa', findings);
  const declVsCount = checkPaisa(r.declarationVsCountVariancePaisa, 'cashRecon.declarationVsCountVariancePaisa', findings, { nullable: true, allowNegative: true });
  const expVsDeposit = checkPaisa(r.expectedVsDepositVariancePaisa, 'cashRecon.expectedVsDepositVariancePaisa', findings, { nullable: true, allowNegative: true });
  checkPaisa(r.nonCashDeclaredPaisa, 'cashRecon.nonCashDeclaredPaisa', findings);
  checkBooleanLiteral(
    r.nonCashIsClearedFunds,
    false,
    'cashRecon.nonCashIsClearedFunds',
    findings,
    VanSalesErrorCode.CashReceiptAuthorityViolation,
    'Non-cash declarations must remain segregated and never treated as cleared funds.',
  );
  if (r.postedAmountPaisa !== null) {
    addFinding(
      findings,
      VanSalesErrorCode.CashReceiptAuthorityViolation,
      'cashRecon.postedAmountPaisa',
      'postedAmountPaisa must remain null while P6 payment receipt posting service is unavailable.',
    );
  }

  const cashier = checkStrictId(r.cashierActorId, 'cashRecon.cashierActorId', findings, true);
  if (!Array.isArray(r.crewActorIds)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'cashRecon.crewActorIds', 'crewActorIds must be an array.');
  } else {
    for (let i = 0; i < r.crewActorIds.length; i += 1) {
      const cid = checkStrictId(r.crewActorIds[i], `cashRecon.crewActorIds[${i}]`, findings);
      if (cid !== null && cashier !== null && cid === cashier) {
        addFinding(findings, VanSalesErrorCode.SodViolation, 'cashRecon.cashierActorId', 'Trip crew member cannot act as cashier verifying their own cash.');
      }
    }
  }
  checkIsoUtc(r.evaluatedAtUtc, 'cashRecon.evaluatedAtUtc', findings);
  checkBooleanLiteral(
    r.derivesAuthoritativeArBalances,
    false,
    'cashRecon.derivesAuthoritativeArBalances',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'VanCashReconciliation never derives authoritative AR/khata balances.',
  );

  const statusOk = checkEnumValue(r.status, CASH_RECON_STATUSES, 'cashRecon.status', findings, VanSalesErrorCode.InvalidStatus, 'cash reconciliation status');
  checkEnumValue(r.classification, RECON_CLASSIFICATIONS, 'cashRecon.classification', findings, VanSalesErrorCode.InvalidStatus, 'classification');

  const isIncomplete = declared === null || verified === null;
  let hasVariance = false;
  if (isIncomplete) {
    if (declVsCount !== null) {
      addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, 'cashRecon.declarationVsCountVariancePaisa', 'Missing declared or verified cash must leave declarationVsCountVariancePaisa null.');
    }
    if (expVsDeposit !== null) {
      addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, 'cashRecon.expectedVsDepositVariancePaisa', 'Missing declared or verified cash must leave expectedVsDepositVariancePaisa null.');
    }
  } else if (totalExpected !== null && expenseDed !== null) {
    // P9.01 / P8.15 / P8.17 convention: positive = shortage, negative = surplus.
    const calcDeclVsCount = declared - verified;
    const calcExpVsDeposit = totalExpected - (verified + expenseDed);
    if (declVsCount !== calcDeclVsCount) {
      addFinding(
        findings,
        VanSalesErrorCode.VarianceSignViolation,
        'cashRecon.declarationVsCountVariancePaisa',
        `Expected declared - verified (${calcDeclVsCount}), got ${String(declVsCount)}.`,
      );
    }
    if (expVsDeposit !== calcExpVsDeposit) {
      addFinding(
        findings,
        VanSalesErrorCode.VarianceSignViolation,
        'cashRecon.expectedVsDepositVariancePaisa',
        `Expected totalExpected - (verified + approvedCashExpenseDeduction) (${calcExpVsDeposit}), got ${String(expVsDeposit)}.`,
      );
    }
    hasVariance = calcDeclVsCount !== 0n || calcExpVsDeposit !== 0n;
  }

  if (statusOk) {
    if (isIncomplete && r.status !== 'incomplete' && r.status !== 'pending_cashier_count') {
      addFinding(findings, VanSalesErrorCode.ReconciliationIncomplete, 'cashRecon.status', 'Missing cash counts require status "incomplete" or "pending_cashier_count".');
    }
    if (r.status === 'balanced_pending_p6_posting') {
      if (isIncomplete || hasVariance || cashier === null) {
        addFinding(
          findings,
          VanSalesErrorCode.UnresolvedVarianceBlocksSettlement,
          'cashRecon.status',
          'balanced_pending_p6_posting requires complete counts, zero variance, and independent cashierActorId.',
        );
      }
    }
  }

  return finalize(raw as VanCashReconciliation, findings);
}

// ---------------------------------------------------------------------------
// 16. Trip Settlement Validator (Context 14: p9.settlement)
// ---------------------------------------------------------------------------

export function validateVanTripSettlement(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanTripSettlement> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'settlement', findings)) {
    return finalize(raw as VanTripSettlement, findings);
  }
  const s = raw as Record<string, unknown>;
  checkContractVersion(s, 'settlement', findings);
  checkTenantId(s.tenantId, ctx.expectedTenantId, 'settlement.tenantId', findings);
  checkStrictId(s.settlementId, 'settlement.settlementId', findings);
  checkStrictId(s.vanTripId, 'settlement.vanTripId', findings);
  checkStrictId(s.stockReconciliationId, 'settlement.stockReconciliationId', findings);
  checkStrictId(s.cashReconciliationId, 'settlement.cashReconciliationId', findings);
  checkStrictId(s.linkedDriverSettlementId, 'settlement.linkedDriverSettlementId', findings, true);

  const preparedBy = checkStrictId(s.preparedByActorId, 'settlement.preparedByActorId', findings);
  const approvedBy = checkStrictId(s.approvedByActorId, 'settlement.approvedByActorId', findings, true);
  const cashier = checkStrictId(s.cashierActorId, 'settlement.cashierActorId', findings, true);
  if (preparedBy !== null && approvedBy !== null && preparedBy === approvedBy) {
    addFinding(findings, VanSalesErrorCode.SodViolation, 'settlement.approvedByActorId', 'Settlement preparer cannot self-approve settlement.');
  }
  if (!Array.isArray(s.crewActorIds)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'settlement.crewActorIds', 'crewActorIds must be an array.');
  } else {
    for (let i = 0; i < s.crewActorIds.length; i += 1) {
      const cid = checkStrictId(s.crewActorIds[i], `settlement.crewActorIds[${i}]`, findings);
      if (cid !== null && approvedBy !== null && cid === approvedBy) {
        addFinding(findings, VanSalesErrorCode.SodViolation, 'settlement.approvedByActorId', 'Trip crew member cannot approve their own settlement.');
      }
      if (cid !== null && cashier !== null && cid === cashier) {
        addFinding(findings, VanSalesErrorCode.SodViolation, 'settlement.cashierActorId', 'Trip crew member cannot act as cashier for their own settlement.');
      }
    }
  }

  const statusOk = checkEnumValue(s.status, SETTLEMENT_STATUSES, 'settlement.status', findings, VanSalesErrorCode.InvalidStatus, 'settlement status');
  const escalationReason = checkText(s.varianceEscalationReason, 'settlement.varianceEscalationReason', findings, { nullable: true, minLen: 5, maxLen: 256 });
  const closedAt = checkIsoUtc(s.closedAtUtc, 'settlement.closedAtUtc', findings, true);
  checkPositiveInt(s.version, 'settlement.version', findings, 1);

  checkBooleanLiteral(
    s.externalPostingsConfirmed,
    false,
    'settlement.externalPostingsConfirmed',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'External P3/P6/P7 postings are not confirmed in P9.02; flag must remain false.',
  );
  checkBooleanLiteral(
    s.erasesUnresolvedVariance,
    false,
    'settlement.erasesUnresolvedVariance',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Settlement can never erase unresolved variances.',
  );

  let allGatesPass = false;
  if (!isPlainRecord(s.checklist)) {
    addFinding(findings, VanSalesErrorCode.MalformedInput, 'settlement.checklist', 'checklist must be a plain object.');
  } else {
    const cl = s.checklist;
    const openExc = checkPositiveInt(cl.openExceptionCount, 'settlement.checklist.openExceptionCount', findings, 0);
    allGatesPass =
      cl.readinessVerified === true &&
      cl.openingStockVerified === true &&
      cl.closingStockVerified === true &&
      cl.returnHandoverVerified === true &&
      cl.stockReconciliationBalanced === true &&
      cl.cashReconciliationBalanced === true &&
      cl.hasAmbiguousHandover === false &&
      openExc === 0;
  }

  if (statusOk) {
    if (s.status === 'closed_reconciled') {
      if (!allGatesPass || s.hasUnresolvedVariances === true) {
        addFinding(
          findings,
          VanSalesErrorCode.UnresolvedVarianceBlocksSettlement,
          'settlement.status',
          'closed_reconciled requires all checklist gates passing and zero unresolved variances.',
        );
      }
      if (approvedBy === null || closedAt === null) {
        addFinding(
          findings,
          VanSalesErrorCode.SodViolation,
          'settlement.approvedByActorId',
          'closed_reconciled requires independent approvedByActorId and closedAtUtc.',
        );
      }
    }
    if (s.status === 'closed_with_approved_escalation') {
      if (approvedBy === null || closedAt === null || escalationReason === null || s.hasUnresolvedVariances !== true) {
        addFinding(
          findings,
          VanSalesErrorCode.UnresolvedVarianceBlocksSettlement,
          'settlement.status',
          'closed_with_approved_escalation requires hasUnresolvedVariances === true, varianceEscalationReason, independent approvedByActorId, and closedAtUtc.',
        );
      }
    }
  }

  return finalize(raw as VanTripSettlement, findings);
}

// ---------------------------------------------------------------------------
// Analytics Read-Model Envelope Validator (Context 15: advisory_only)
// ---------------------------------------------------------------------------

export function validateVanSalesAnalyticsSnapshotRef(
  raw: unknown,
  ctx: VanSalesValidationContext,
): VanSalesValidationResult<VanSalesAnalyticsSnapshotRef> {
  const findings: VanSalesValidationFinding[] = [];
  if (!scanHostileInput(raw, 'analytics', findings)) {
    return finalize(raw as VanSalesAnalyticsSnapshotRef, findings);
  }
  const a = raw as Record<string, unknown>;
  checkContractVersion(a, 'analytics', findings);
  checkTenantId(a.tenantId, ctx.expectedTenantId, 'analytics.tenantId', findings);
  checkIsoUtc(a.asOfUtc, 'analytics.asOfUtc', findings);
  checkEnumValue(a.freshness, ANALYTICS_FRESHNESS_VALUES, 'analytics.freshness', findings, VanSalesErrorCode.InvalidStatus, 'freshness');
  if (a.aiAuthorityLevel !== 'advisory_only') {
    addFinding(findings, VanSalesErrorCode.AiActorForbidden, 'analytics.aiAuthorityLevel', 'Analytics read-model must remain advisory_only.');
  }
  checkBooleanLiteral(
    a.canMutateOperationalState,
    false,
    'analytics.canMutateOperationalState',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Analytics snapshot cannot mutate operational state.',
  );
  checkBooleanLiteral(
    a.liveTelematicsAvailable,
    false,
    'analytics.liveTelematicsAvailable',
    findings,
    VanSalesErrorCode.AuthorityBoundaryViolation,
    'Live telematics GPS provider is unavailable; flag must remain false.',
  );
  return finalize(raw as VanSalesAnalyticsSnapshotRef, findings);
}
