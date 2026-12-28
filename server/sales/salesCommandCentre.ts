/**
 * DISTROVA — P6.17: Distributor Sales Command Centre Read-Model Engine.
 *
 * Module Version: `p6.17.v1`
 *
 * STRICT READ-ONLY & AUTHORITY BOUNDARIES:
 * - Pure deterministic read-model aggregation for daily distributor visibility.
 * - ZERO mutations to orders, inventory, reservations, credit, AR ledger,
 *   invoices, tax, credit notes, or payments.
 * - Missing or unavailable source datasets NEVER render as zero — they emit
 *   explicit `UNAVAILABLE` states with `null` metric values.
 * - P3.3 StockLedger remains the sole stock authority; available stock is
 *   NEVER derived from sales dashboard projections.
 * - Authoritative receivables come from AR ledger evidence only; balances are
 *   NEVER computed from dashboard aggregates.
 * - Exact `BigInt` paisa (PKR) and `QUANTITY_SCALE = 1000` arithmetic only.
 * - Strips/excludes sensitive customer PII fields from all projected outputs.
 * - Reuses P6.02 lifecycle sets, P6.08 `verifyPricingSnapshot`, and P6.09
 *   `verifyCreditExposureSnapshot`.
 */

import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_SCALE,
} from '../../src/shared/constants.ts';
import { SUPPORTED_COST_CURRENCY } from '../../src/shared/costEvidenceContracts.ts';
import {
  verifyCreditExposureSnapshot,
  type ImmutableCreditExposureSnapshot,
} from '../../src/shared/salesCreditEngine.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_PROVISIONAL_PERMISSIONS,
  type InvoiceStatus,
  type P6OwnerDecisionId,
  type SalesOrderStatus,
} from '../../src/shared/salesOrderContracts.ts';
import {
  verifyPricingSnapshot,
  type ImmutablePricingCalculationSnapshot,
} from '../../src/shared/salesPricingEngine.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';

export const SALES_COMMAND_CENTRE_VERSION = 'p6.17.v1' as const;
export const SALES_COMMAND_CENTRE_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const SALES_COMMAND_CENTRE_QUANTITY_SCALE = QUANTITY_SCALE;
export const MAX_REPORTING_WINDOW_DAYS = 92;
export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
const MAX_SOURCE_RECORDS = 5_000;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const SALES_ORDER_STATUS_MAP: Readonly<Record<SalesOrderStatus, true>> = {
  draft: true,
  booked: true,
  pending_approval: true,
  confirmed: true,
  partially_fulfilled: true,
  fulfilled: true,
  cancelled: true,
};
const INVOICE_STATUS_MAP: Readonly<Record<InvoiceStatus, true>> = {
  draft: true,
  pending_finalization: true,
  finalized: true,
  partially_paid: true,
  paid: true,
  credited: true,
  voided: true,
};
const VALID_ORDER_STATUSES: ReadonlySet<string> = new Set<string>(Object.keys(SALES_ORDER_STATUS_MAP));
const VALID_INVOICE_STATUSES: ReadonlySet<string> = new Set<string>(Object.keys(INVOICE_STATUS_MAP));

export type SourceAvailability = 'available' | 'unavailable';
export type DataFreshness = 'fresh' | 'stale' | 'unavailable';
export type DataCompleteness = 'complete' | 'partial' | 'empty' | 'unavailable';
export type ExceptionSeverity = 'critical' | 'high' | 'medium' | 'low';

export type CommandCentreExceptionCode =
  | 'SOURCE_UNAVAILABLE'
  | 'DATA_STALE'
  | 'DATA_INCOMPLETE'
  | 'UNKNOWN_LIFECYCLE_STATUS'
  | 'ORDER_TOTAL_INCONSISTENCY'
  | 'PRICING_SNAPSHOT_MISSING'
  | 'PRICING_SNAPSHOT_INVALID'
  | 'CREDIT_EVIDENCE_MISSING'
  | 'CREDIT_EVIDENCE_INVALID'
  | 'CREDIT_EVIDENCE_STALE'
  | 'CUSTOMER_RESTRICTED_OR_HELD'
  | 'LEDGER_PROJECTION_MISMATCH'
  | 'FULFILMENT_DISCREPANCY'
  | 'INVOICE_GOVERNANCE_HOLD'
  | 'OFFLINE_SYNC_CONFLICT';

export interface CommandCentreException {
  readonly exceptionId: string;
  readonly severity: ExceptionSeverity;
  readonly affectedEntityType:
    | 'source'
    | 'sales_order'
    | 'customer_credit'
    | 'fulfilment'
    | 'invoice'
    | 'offline_sync';
  readonly affectedEntityId: string;
  readonly reasonCode: CommandCentreExceptionCode;
  readonly source: string;
  readonly summary: string;
  readonly recommendedAction: string;
}

export interface SourceEnvelope<TRecord> {
  readonly sourceName: string;
  readonly availability: SourceAvailability;
  readonly asOfIso: string | null;
  readonly completeness: 'complete' | 'partial';
  readonly records: readonly TRecord[];
}

export interface CommandCentreOrderLineInput {
  readonly lineId: string;
  readonly productId: string;
  readonly orderedQtyScaled: bigint;
  readonly fulfilledQtyScaled: bigint;
  readonly backorderedQtyScaled: bigint;
  readonly cancelledQtyScaled: bigint;
  readonly returnedQtyScaled: bigint;
  readonly lineNetPaisa: bigint;
}

export interface CommandCentreOrderInput {
  readonly salesOrderId: string;
  readonly tenantId: TenantId;
  readonly customerId: string;
  readonly customerRelationshipId: string;
  readonly warehouseId: string;
  readonly status: string;
  readonly reportedNetTotalPaisa: bigint;
  readonly orderDateIso: string;
  readonly isDelayedOrBlocked: boolean;
  readonly pendingDeliveryHandover: boolean;
  readonly pricingSnapshot: ImmutablePricingCalculationSnapshot | null;
  readonly lines: readonly CommandCentreOrderLineInput[];
  /** Optional raw fields (stripped before projection — never leaked). */
  readonly customerEmail?: string;
  readonly customerPhone?: string;
  readonly customerCnic?: string;
}

export interface CommandCentreCreditInput {
  readonly customerId: string;
  readonly customerRelationshipId: string;
  readonly tenantId: TenantId;
  readonly customerRestrictedOrHeld: boolean;
  readonly authoritativeLedgerBalancePaisa: bigint | null;
  readonly dashboardProjectionHintPaisa: bigint | null;
  readonly creditSnapshot: ImmutableCreditExposureSnapshot | null;
  readonly evidenceAsOfIso: string | null;
}

export interface CommandCentreWarehouseInput {
  readonly warehouseId: string;
  readonly tenantId: TenantId;
  readonly reservationPendingQtyScaled: bigint | null;
  readonly stockLedgerAsOfIso: string | null;
  /** Read-only P3.3 StockLedger snapshot value ONLY (never derived from sales). */
  readonly stockLedgerAvailableQtyScaled: bigint | null;
  readonly isStockLedgerAvailable: boolean;
}

export interface CommandCentreInvoiceInput {
  readonly invoiceId: string;
  readonly tenantId: TenantId;
  readonly salesOrderId: string;
  readonly status: string;
  readonly netBeforeTaxPaisa: bigint;
  readonly taxPolicyHold: boolean;
  readonly numberingPolicyHold: boolean;
}

export interface CommandCentreSyncConflictInput {
  readonly commandId: string;
  readonly tenantId: TenantId;
  readonly salesOrderId: string;
  readonly outcome: string;
  readonly reasonCode: string;
  readonly serverReceivedAtIso: string;
}

export interface ReportingWindowInput {
  readonly fromIso: string;
  readonly toIso: string;
  readonly asOfIso: string;
  readonly maxDataAgeSeconds: number;
}

export interface PaginationInput {
  readonly page: number;
  readonly pageSize: number;
}

export interface SalesCommandCentreInput {
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly reportingWindow: ReportingWindowInput;
  readonly pagination?: PaginationInput;
  readonly ordersSource: SourceEnvelope<CommandCentreOrderInput> | null;
  readonly creditSource: SourceEnvelope<CommandCentreCreditInput> | null;
  readonly warehousesSource: SourceEnvelope<CommandCentreWarehouseInput> | null;
  readonly invoicesSource: SourceEnvelope<CommandCentreInvoiceInput> | null;
  readonly syncConflictsSource: SourceEnvelope<CommandCentreSyncConflictInput> | null;
}

export interface SalesCommandCentreError {
  readonly code:
    | 'UNVERIFIED_TENANT_CONTEXT'
    | 'TENANT_MISMATCH'
    | 'AI_ACTOR_FORBIDDEN'
    | 'PERMISSION_DENIED'
    | 'INVALID_REPORTING_WINDOW'
    | 'INVALID_PAGINATION'
    | 'CROSS_TENANT_RECORD_DETECTED'
    | 'UNSAFE_INPUT';
  readonly message: string;
}

export interface SectionProvenance {
  readonly sourceName: string;
  readonly availability: 'AVAILABLE' | 'UNAVAILABLE';
  readonly freshness: DataFreshness;
  readonly completeness: DataCompleteness;
  readonly asOfIso: string | null;
}

export interface ProjectedOrderSummary {
  readonly salesOrderId: string;
  readonly customerId: string;
  readonly customerRelationshipId: string;
  readonly warehouseId: string;
  readonly status: string;
  readonly isValidP6Status: boolean;
  readonly netTotalPaisa: string;
  readonly orderedQtyScaled: string;
  readonly fulfilledQtyScaled: string;
  readonly backorderedQtyScaled: string;
  readonly cancelledQtyScaled: string;
  readonly returnedQtyScaled: string;
  readonly needsAttention: boolean;
  readonly pendingDeliveryHandover: boolean;
}

export interface ProjectedCustomerCreditSummary {
  readonly customerId: string;
  readonly customerRelationshipId: string;
  readonly customerRestrictedOrHeld: boolean;
  readonly authoritativeLedgerBalancePaisa: string | null;
  readonly creditLimitPaisa: string | null;
  readonly creditOutcome: string | null;
  readonly balanceAuthority: 'ar_ledger_only';
}

export interface ProjectedWarehouseSummary {
  readonly warehouseId: string;
  readonly reservationPendingQtyScaled: string | null;
  readonly stockLedgerAvailableQtyScaled: string | null;
  readonly stockLedgerAsOfIso: string | null;
  readonly stockAvailabilityAuthority: 'P3.3_STOCK_LEDGER';
  readonly availabilityStatus: 'AVAILABLE' | 'UNAVAILABLE';
}

export interface PaginatedSlice<T> {
  readonly items: readonly T[];
  readonly totalItems: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface SalesCommandCentreReadModel {
  readonly version: typeof SALES_COMMAND_CENTRE_VERSION;
  readonly integrityAlgorithm: typeof SALES_COMMAND_CENTRE_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly domainId: DomainId.CoreDistribution;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly currency: typeof SUPPORTED_COST_CURRENCY;
  readonly quantityScale: typeof SALES_COMMAND_CENTRE_QUANTITY_SCALE;
  readonly tenantId: TenantId;
  readonly reportingWindow: ReportingWindowInput;
  readonly isReadOnly: true;
  readonly mutationsPerformed: false;
  readonly liveDatabaseBacked: false;
  readonly realPostgresVerified: false;
  readonly stockDerivedFromSalesProjection: false;
  readonly balancesDerivedFromDashboardAggregates: false;
  readonly sensitivePiiExposed: false;
  readonly openPolicyGates: readonly P6OwnerDecisionId[];
  readonly provenance: {
    readonly orders: SectionProvenance;
    readonly credit: SectionProvenance;
    readonly warehouses: SectionProvenance;
    readonly invoices: SectionProvenance;
    readonly syncConflicts: SectionProvenance;
  };
  readonly salesOverview: {
    readonly availability: 'AVAILABLE' | 'UNAVAILABLE';
    readonly totalSalesNetPaisa: string | null;
    readonly orderCount: number | null;
    readonly confirmedOrderCount: number | null;
    readonly pendingOrderCount: number | null;
    readonly cancelledOrderCount: number | null;
    readonly orderedQtyScaled: string | null;
    readonly fulfilledQtyScaled: string | null;
    readonly partiallyFulfilledOrderCount: number | null;
    readonly backorderedQtyScaled: string | null;
    readonly cancelledQtyScaled: string | null;
    readonly returnedQtyScaled: string | null;
    readonly orderStatusDistribution: Readonly<Record<string, number>> | null;
    readonly invoiceStatusDistribution: Readonly<Record<string, number>> | null;
  };
  readonly orderOperations: {
    readonly awaitingConfirmationCount: number | null;
    readonly awaitingFulfilmentCount: number | null;
    readonly partiallyFulfilledCount: number | null;
    readonly backorderOrderCount: number | null;
    readonly delayedOrBlockedCount: number | null;
    readonly pendingDeliveryHandoverCount: number | null;
    readonly attentionRequiredCount: number | null;
    readonly orders: PaginatedSlice<ProjectedOrderSummary> | null;
  };
  readonly customerCredit: {
    readonly restrictedOrHeldCount: number | null;
    readonly totalAuthoritativeReceivablesPaisa: string | null;
    readonly customersWithIncompleteEvidence: number | null;
    readonly customers: PaginatedSlice<ProjectedCustomerCreditSummary> | null;
  };
  readonly fulfilmentAndInventory: {
    readonly totalPendingReservationQtyScaled: string | null;
    readonly warehouses: PaginatedSlice<ProjectedWarehouseSummary> | null;
  };
  readonly exceptions: PaginatedSlice<CommandCentreException>;
}

export type BuildCommandCentreResult =
  | { readonly ok: true; readonly readModel: SalesCommandCentreReadModel }
  | { readonly ok: false; readonly error: SalesCommandCentreError };

// ---------------------------------------------------------------------------
// Internal pure helpers
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function parseIsoUtcSeconds(iso: string | null | undefined): bigint | null {
  if (typeof iso !== 'string' || !STRICT_ISO_UTC_PATTERN.test(iso)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!m) return null;
  const y = Number.parseInt(m[1], 10);
  const mo = Number.parseInt(m[2], 10);
  const d = Number.parseInt(m[3], 10);
  const h = Number.parseInt(m[4], 10);
  const mi = Number.parseInt(m[5], 10);
  const s = Number.parseInt(m[6], 10);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d < 1 || d > dim) return null;
  const prevY = BigInt(y - 1);
  const offs = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days =
    prevY * 365n +
    prevY / 4n -
    prevY / 100n +
    prevY / 400n +
    BigInt(offs[mo - 1] + (mo > 2 && isLeap ? 1 : 0) + (d - 1));
  return days * 86400n + BigInt(h) * 3600n + BigInt(mi) * 60n + BigInt(s);
}

function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'bigint') return `{"$bigint":${JSON.stringify(value.toString())}}`;
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(utf16Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

function computeDigest(payload: unknown): string {
  const text = canonicalStringify(payload);
  const MASK = 0xffffffffffffffffn;
  const PRIME = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const c = BigInt(text.charCodeAt(i));
    h1 = ((h1 ^ c) * PRIME) & MASK;
    h2 = ((h2 ^ (c ^ BigInt((i + 1) & 0xff))) * PRIME) & MASK;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function checkNoForbiddenKeys(obj: unknown, seen = new WeakSet<object>()): boolean {
  if (obj === null || typeof obj !== 'object') return true;
  if (seen.has(obj)) return false;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    if (typeof key === 'string' && FORBIDDEN_KEYS.has(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc || desc.get || desc.set) return false;
    if (!checkNoForbiddenKeys(desc.value, seen)) return false;
  }
  return true;
}

function paginate<T>(items: readonly T[], pagination: PaginationInput): PaginatedSlice<T> {
  const totalItems = items.length;
  const totalPages = totalItems === 0 ? 1 : Math.ceil(totalItems / pagination.pageSize);
  const safePage = Math.min(Math.max(1, pagination.page), totalPages);
  const start = (safePage - 1) * pagination.pageSize;
  return {
    items: items.slice(start, start + pagination.pageSize),
    totalItems,
    page: safePage,
    pageSize: pagination.pageSize,
    totalPages,
  };
}

function severityRank(sev: ExceptionSeverity): number {
  return sev === 'critical' ? 0 : sev === 'high' ? 1 : sev === 'medium' ? 2 : 3;
}

function evaluateFreshness(
  asOfIso: string | null,
  sourceAsOfIso: string | null,
  maxAgeSeconds: number,
  availability: SourceAvailability,
): DataFreshness {
  if (availability !== 'available') return 'unavailable';
  const refSec = parseIsoUtcSeconds(asOfIso);
  const srcSec = parseIsoUtcSeconds(sourceAsOfIso);
  if (refSec === null || srcSec === null) return 'stale';
  if (srcSec > refSec) return 'stale';
  return refSec - srcSec > BigInt(maxAgeSeconds) ? 'stale' : 'fresh';
}

function makeException(
  severity: ExceptionSeverity,
  affectedEntityType: CommandCentreException['affectedEntityType'],
  affectedEntityId: string,
  reasonCode: CommandCentreExceptionCode,
  source: string,
  summary: string,
  recommendedAction: string,
): CommandCentreException {
  return Object.freeze({
    exceptionId: `exc:${reasonCode}:${affectedEntityType}:${affectedEntityId}`,
    severity,
    affectedEntityType,
    affectedEntityId,
    reasonCode,
    source,
    summary,
    recommendedAction,
  });
}

function collectOpenPolicyGates(): readonly P6OwnerDecisionId[] {
  const gates: P6OwnerDecisionId[] = [];
  for (const id of Object.keys(P6_OWNER_DECISION_REGISTER) as P6OwnerDecisionId[]) {
    if (P6_OWNER_DECISION_REGISTER[id]?.status === 'UNRESOLVED_POLICY_REQUIRED') {
      gates.push(id);
    }
  }
  return Object.freeze(gates.sort(utf16Compare));
}

// ---------------------------------------------------------------------------
// Public Pure Read-Model Builder
// ---------------------------------------------------------------------------

export function buildSalesCommandCentreReadModel(
  input: SalesCommandCentreInput,
): BuildCommandCentreResult {
  if (!checkNoForbiddenKeys(input)) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'UNSAFE_INPUT',
        message: 'Input rejected due to unsafe object structure, accessor, or circular reference.',
      },
    });
  }

  // 1. Server-verified tenant context & RBAC (fail closed)
  if (
    !input.tenantContext ||
    input.tenantContext.source !== 'auth_token' ||
    input.tenantContext.isolationMode !== 'strict_row_scoped'
  ) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'UNVERIFIED_TENANT_CONTEXT',
        message: 'Authenticated auth_token TenantContext with strict_row_scoped isolation is required.',
      },
    });
  }

  if (
    input.tenantContext.tenantId !== input.targetTenantId ||
    input.principal?.tenantId !== input.targetTenantId
  ) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'TENANT_MISMATCH',
        message: 'Target tenant does not match authenticated principal and TenantContext.',
      },
    });
  }

  if (input.principal?.actorKind === ActorKind.AiAgent) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'AI_ACTOR_FORBIDDEN',
        message: 'AI actors hold NONE authority on CoreDistribution and cannot read sales command centre data (NO_AI).',
      },
    });
  }

  const guard = evaluateGovernanceGuard({
    principal: input.principal,
    targetTenantId: input.targetTenantId,
    requiredPermission: SALES_PROVISIONAL_PERMISSIONS.ORDER_READ,
    isStateMutating: false,
  });
  if (!guard.allowed) {
    return deepFreeze({
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: guard.reason },
    });
  }

  // 2. Bounded reporting window
  const rw = input.reportingWindow;
  const fromSec = parseIsoUtcSeconds(rw?.fromIso);
  const toSec = parseIsoUtcSeconds(rw?.toIso);
  const asOfSec = parseIsoUtcSeconds(rw?.asOfIso);
  if (
    fromSec === null ||
    toSec === null ||
    asOfSec === null ||
    fromSec > toSec ||
    !Number.isSafeInteger(rw.maxDataAgeSeconds) ||
    rw.maxDataAgeSeconds < 0
  ) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'INVALID_REPORTING_WINDOW',
        message: 'Reporting window requires valid UTC ISO timestamps (from <= to) and non-negative maxDataAgeSeconds.',
      },
    });
  }
  const maxWindowSec = BigInt(MAX_REPORTING_WINDOW_DAYS) * 86400n;
  if (toSec - fromSec > maxWindowSec) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'INVALID_REPORTING_WINDOW',
        message: `Reporting window exceeds maximum ${MAX_REPORTING_WINDOW_DAYS} days.`,
      },
    });
  }

  // 3. Bounded pagination
  const pagination: PaginationInput = input.pagination ?? {
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
  };
  if (
    !Number.isSafeInteger(pagination.page) ||
    pagination.page < 1 ||
    !Number.isSafeInteger(pagination.pageSize) ||
    pagination.pageSize < 1 ||
    pagination.pageSize > MAX_PAGE_SIZE
  ) {
    return deepFreeze({
      ok: false,
      error: {
        code: 'INVALID_PAGINATION',
        message: `Pagination requires page >= 1 and 1 <= pageSize <= ${MAX_PAGE_SIZE}.`,
      },
    });
  }

  // 4. Cross-tenant & bound enforcement across all supplied sources
  const checkTenant = (
    src: SourceEnvelope<{ readonly tenantId: TenantId }> | null,
    label: string,
  ): SalesCommandCentreError | null => {
    if (!src || src.availability !== 'available') return null;
    if (src.records.length > MAX_SOURCE_RECORDS) {
      return {
        code: 'INVALID_PAGINATION',
        message: `${label} exceeds maximum bounded record limit (${MAX_SOURCE_RECORDS}).`,
      };
    }
    for (const r of src.records) {
      if (r.tenantId !== input.targetTenantId) {
        return {
          code: 'CROSS_TENANT_RECORD_DETECTED',
          message: `Cross-tenant record detected in ${label}.`,
        };
      }
    }
    return null;
  };

  for (const [src, label] of [
    [input.ordersSource, 'ordersSource'],
    [input.creditSource, 'creditSource'],
    [input.warehousesSource, 'warehousesSource'],
    [input.invoicesSource, 'invoicesSource'],
    [input.syncConflictsSource, 'syncConflictsSource'],
  ] as const) {
    const err = checkTenant(src, label);
    if (err) return deepFreeze({ ok: false, error: err });
  }

  const exceptions: CommandCentreException[] = [];

  const buildProvenance = (
    src: SourceEnvelope<unknown> | null,
    fallbackName: string,
  ): SectionProvenance => {
    if (!src || src.availability !== 'available') {
      exceptions.push(
        makeException(
          'medium',
          'source',
          fallbackName,
          'SOURCE_UNAVAILABLE',
          src?.sourceName ?? fallbackName,
          `${fallbackName} source is unavailable; metrics are reported as UNAVAILABLE (never zero).`,
          'Verify authoritative persistence availability before relying on this section.',
        ),
      );
      return {
        sourceName: src?.sourceName ?? fallbackName,
        availability: 'UNAVAILABLE',
        freshness: 'unavailable',
        completeness: 'unavailable',
        asOfIso: src?.asOfIso ?? null,
      };
    }
    const freshness = evaluateFreshness(rw.asOfIso, src.asOfIso, rw.maxDataAgeSeconds, src.availability);
    if (freshness === 'stale') {
      exceptions.push(
        makeException(
          'high',
          'source',
          src.sourceName,
          'DATA_STALE',
          src.sourceName,
          `${src.sourceName} data timestamp is older than allowed freshness window (${rw.maxDataAgeSeconds}s).`,
          'Refresh source snapshot from authoritative storage before operational action.',
        ),
      );
    }
    const completeness: DataCompleteness =
      src.completeness === 'partial'
        ? 'partial'
        : src.records.length === 0
          ? 'empty'
          : 'complete';
    if (completeness === 'partial') {
      exceptions.push(
        makeException(
          'medium',
          'source',
          src.sourceName,
          'DATA_INCOMPLETE',
          src.sourceName,
          `${src.sourceName} snapshot is marked partial; aggregates may be incomplete.`,
          'Re-run complete snapshot extraction within bounded window.',
        ),
      );
    }
    return {
      sourceName: src.sourceName,
      availability: 'AVAILABLE',
      freshness,
      completeness,
      asOfIso: src.asOfIso,
    };
  };

  const ordersProv = buildProvenance(input.ordersSource, 'orders');
  const creditProv = buildProvenance(input.creditSource, 'credit');
  const warehousesProv = buildProvenance(input.warehousesSource, 'warehouses');
  const invoicesProv = buildProvenance(input.invoicesSource, 'invoices');
  const syncProv = buildProvenance(input.syncConflictsSource, 'offline_sync');

  // 5. Orders & Sales Overview (never fabricate zero when unavailable)
  const orderDist: Record<string, number> = {};
  let totalSalesNetPaisa = 0n;
  let totalOrderedQty = 0n;
  let totalFulfilledQty = 0n;
  let totalBackorderedQty = 0n;
  let totalCancelledQty = 0n;
  let totalReturnedQty = 0n;
  let confirmedOrderCount = 0;
  let pendingOrderCount = 0;
  let cancelledOrderCount = 0;
  let partiallyFulfilledCount = 0;
  let awaitingConfirmationCount = 0;
  let awaitingFulfilmentCount = 0;
  let backorderOrderCount = 0;
  let delayedOrBlockedCount = 0;
  let pendingDeliveryHandoverCount = 0;
  let attentionRequiredCount = 0;
  const projectedOrders: ProjectedOrderSummary[] = [];

  if (input.ordersSource && input.ordersSource.availability === 'available') {
    const windowOrders = input.ordersSource.records.filter((o) => {
      const oSec = parseIsoUtcSeconds(o.orderDateIso);
      return oSec !== null && oSec >= fromSec && oSec <= toSec;
    });

    for (const order of windowOrders) {
      orderDist[order.status] = (orderDist[order.status] ?? 0) + 1;
      const isValidStatus = VALID_ORDER_STATUSES.has(order.status);
      let needsAttention = order.isDelayedOrBlocked || order.pendingDeliveryHandover;

      if (!isValidStatus) {
        needsAttention = true;
        exceptions.push(
          makeException(
            'high',
            'sales_order',
            order.salesOrderId,
            'UNKNOWN_LIFECYCLE_STATUS',
            input.ordersSource.sourceName,
            `Order ${order.salesOrderId} has unrecognized status "${order.status}".`,
            'Review order lifecycle record; do not normalize silently.',
          ),
        );
      } else {
        const st = order.status as SalesOrderStatus;
        if (st === 'confirmed' || st === 'partially_fulfilled' || st === 'fulfilled') {
          confirmedOrderCount += 1;
        }
        if (st === 'draft' || st === 'booked' || st === 'pending_approval') {
          pendingOrderCount += 1;
          awaitingConfirmationCount += 1;
        }
        if (st === 'confirmed') awaitingFulfilmentCount += 1;
        if (st === 'partially_fulfilled') {
          partiallyFulfilledCount += 1;
          awaitingFulfilmentCount += 1;
        }
        if (st === 'cancelled') cancelledOrderCount += 1;
      }

      if (order.isDelayedOrBlocked) delayedOrBlockedCount += 1;
      if (order.pendingDeliveryHandover) pendingDeliveryHandoverCount += 1;

      let lineNetSum = 0n;
      let ordQty = 0n;
      let fulQty = 0n;
      let backQty = 0n;
      let cancQty = 0n;
      let retQty = 0n;
      let orderHasBackorder = false;

      for (const line of order.lines) {
        lineNetSum += line.lineNetPaisa;
        ordQty += line.orderedQtyScaled;
        fulQty += line.fulfilledQtyScaled;
        backQty += line.backorderedQtyScaled;
        cancQty += line.cancelledQtyScaled;
        retQty += line.returnedQtyScaled;
        if (line.backorderedQtyScaled > 0n) orderHasBackorder = true;
        if (
          line.orderedQtyScaled < 0n ||
          line.fulfilledQtyScaled < 0n ||
          line.backorderedQtyScaled < 0n ||
          line.cancelledQtyScaled < 0n ||
          line.returnedQtyScaled < 0n ||
          line.fulfilledQtyScaled + line.backorderedQtyScaled + line.cancelledQtyScaled >
            line.orderedQtyScaled ||
          line.returnedQtyScaled > line.fulfilledQtyScaled
        ) {
          needsAttention = true;
          exceptions.push(
            makeException(
              'critical',
              'fulfilment',
              `${order.salesOrderId}:${line.lineId}`,
              'FULFILMENT_DISCREPANCY',
              input.ordersSource.sourceName,
              `Line ${line.lineId} violates quantity conservation (ordered=${line.orderedQtyScaled.toString()}, fulfilled=${line.fulfilledQtyScaled.toString()}, backordered=${line.backorderedQtyScaled.toString()}, cancelled=${line.cancelledQtyScaled.toString()}, returned=${line.returnedQtyScaled.toString()}).`,
              'Reconcile fulfilment, backorder, and return quantities against P3.3 ledger.',
            ),
          );
        }
      }

      if (orderHasBackorder) backorderOrderCount += 1;

      if (lineNetSum !== order.reportedNetTotalPaisa) {
        needsAttention = true;
        exceptions.push(
          makeException(
            'critical',
            'sales_order',
            order.salesOrderId,
            'ORDER_TOTAL_INCONSISTENCY',
            input.ordersSource.sourceName,
            `Order net total (${order.reportedNetTotalPaisa.toString()} paisa) does not match line sum (${lineNetSum.toString()} paisa).`,
            'Block billing and reconcile order pricing lines manually.',
          ),
        );
      }

      if (!order.pricingSnapshot) {
        needsAttention = true;
        exceptions.push(
          makeException(
            'high',
            'sales_order',
            order.salesOrderId,
            'PRICING_SNAPSHOT_MISSING',
            input.ordersSource.sourceName,
            `Order ${order.salesOrderId} is missing an immutable P6.08 pricing snapshot.`,
            'Attach verified pricing snapshot before order confirmation or invoicing.',
          ),
        );
      } else {
        const pv = verifyPricingSnapshot(order.pricingSnapshot);
        if (!pv.valid || order.pricingSnapshot.inputs.tenantId !== input.targetTenantId) {
          needsAttention = true;
          exceptions.push(
            makeException(
              'critical',
              'sales_order',
              order.salesOrderId,
              'PRICING_SNAPSHOT_INVALID',
              'p6.08.pricing',
              `Order ${order.salesOrderId} pricing snapshot failed integrity or tenant verification.`,
              'Hold order and investigate snapshot tampering.',
            ),
          );
        }
      }

      if (needsAttention) attentionRequiredCount += 1;

      totalSalesNetPaisa += order.reportedNetTotalPaisa;
      totalOrderedQty += ordQty;
      totalFulfilledQty += fulQty;
      totalBackorderedQty += backQty;
      totalCancelledQty += cancQty;
      totalReturnedQty += retQty;

      // Sensitive PII fields (customerEmail, customerPhone, customerCnic) intentionally excluded
      projectedOrders.push({
        salesOrderId: order.salesOrderId,
        customerId: order.customerId,
        customerRelationshipId: order.customerRelationshipId,
        warehouseId: order.warehouseId,
        status: order.status,
        isValidP6Status: isValidStatus,
        netTotalPaisa: order.reportedNetTotalPaisa.toString(),
        orderedQtyScaled: ordQty.toString(),
        fulfilledQtyScaled: fulQty.toString(),
        backorderedQtyScaled: backQty.toString(),
        cancelledQtyScaled: cancQty.toString(),
        returnedQtyScaled: retQty.toString(),
        needsAttention,
        pendingDeliveryHandover: order.pendingDeliveryHandover,
      });
    }
    projectedOrders.sort((a, b) => utf16Compare(a.salesOrderId, b.salesOrderId));
  }

  // 6. Invoice Status Distribution & Governance Holds
  const invoiceDist: Record<string, number> = {};
  if (input.invoicesSource && input.invoicesSource.availability === 'available') {
    for (const inv of input.invoicesSource.records) {
      invoiceDist[inv.status] = (invoiceDist[inv.status] ?? 0) + 1;
      if (!VALID_INVOICE_STATUSES.has(inv.status)) {
        exceptions.push(
          makeException(
            'high',
            'invoice',
            inv.invoiceId,
            'UNKNOWN_LIFECYCLE_STATUS',
            input.invoicesSource.sourceName,
            `Invoice ${inv.invoiceId} has unrecognized status "${inv.status}".`,
            'Inspect invoice record; do not normalize unknown status.',
          ),
        );
      }
      if (inv.taxPolicyHold || inv.numberingPolicyHold) {
        exceptions.push(
          makeException(
            'medium',
            'invoice',
            inv.invoiceId,
            'INVOICE_GOVERNANCE_HOLD',
            'p6.15.governance',
            `Invoice ${inv.invoiceId} held by unresolved policy gate(s): ${[
              inv.taxPolicyHold ? 'P6-OD-04' : null,
              inv.numberingPolicyHold ? 'P6-OD-05' : null,
            ]
              .filter(Boolean)
              .join(', ')}.`,
            'Await written owner policy ratification before invoice finalization.',
          ),
        );
      }
      void (inv.status as InvoiceStatus);
    }
  }

  // 7. Customer & Credit Visibility (never derive balances from dashboard aggregates)
  let restrictedOrHeldCount = 0;
  let incompleteCreditCount = 0;
  let totalReceivables = 0n;
  let hasAnyAuthoritativeBalance = false;
  const projectedCredit: ProjectedCustomerCreditSummary[] = [];

  if (input.creditSource && input.creditSource.availability === 'available') {
    for (const c of input.creditSource.records) {
      if (c.customerRestrictedOrHeld) {
        restrictedOrHeldCount += 1;
        exceptions.push(
          makeException(
            'high',
            'customer_credit',
            c.customerId,
            'CUSTOMER_RESTRICTED_OR_HELD',
            input.creditSource.sourceName,
            `Customer ${c.customerId} is currently restricted or under hold.`,
            'Review hold release approvals before confirming new orders.',
          ),
        );
      }

      if (
        c.authoritativeLedgerBalancePaisa !== null &&
        c.dashboardProjectionHintPaisa !== null &&
        c.authoritativeLedgerBalancePaisa !== c.dashboardProjectionHintPaisa
      ) {
        exceptions.push(
          makeException(
            'critical',
            'customer_credit',
            c.customerId,
            'LEDGER_PROJECTION_MISMATCH',
            input.creditSource.sourceName,
            `Dashboard projection (${c.dashboardProjectionHintPaisa.toString()} paisa) disagrees with authoritative AR ledger (${c.authoritativeLedgerBalancePaisa.toString()} paisa).`,
            'Discard projection cache and rely exclusively on authoritative AR ledger.',
          ),
        );
      }

      if (c.authoritativeLedgerBalancePaisa !== null) {
        hasAnyAuthoritativeBalance = true;
        totalReceivables += c.authoritativeLedgerBalancePaisa;
      }

      let creditLimitPaisa: string | null = null;
      let creditOutcome: string | null = null;

      if (!c.creditSnapshot) {
        incompleteCreditCount += 1;
        exceptions.push(
          makeException(
            'medium',
            'customer_credit',
            c.customerId,
            'CREDIT_EVIDENCE_MISSING',
            input.creditSource.sourceName,
            `Customer ${c.customerId} is missing a verified P6.09 credit exposure snapshot.`,
            'Recompute credit exposure before approving new credit orders.',
          ),
        );
      } else {
        const cv = verifyCreditExposureSnapshot(c.creditSnapshot);
        if (!cv.valid || c.creditSnapshot.inputs.tenantId !== input.targetTenantId) {
          incompleteCreditCount += 1;
          exceptions.push(
            makeException(
              'critical',
              'customer_credit',
              c.customerId,
              'CREDIT_EVIDENCE_INVALID',
              'p6.09.credit',
              `Customer ${c.customerId} credit snapshot failed verification.`,
              'Block credit decisions and investigate snapshot integrity.',
            ),
          );
        } else {
          creditLimitPaisa = c.creditSnapshot.inputs.approvedCreditLimitPaisa;
          creditOutcome = c.creditSnapshot.outcome;
          const evFresh = evaluateFreshness(
            rw.asOfIso,
            c.evidenceAsOfIso,
            rw.maxDataAgeSeconds,
            'available',
          );
          if (evFresh === 'stale') {
            incompleteCreditCount += 1;
            exceptions.push(
              makeException(
                'high',
                'customer_credit',
                c.customerId,
                'CREDIT_EVIDENCE_STALE',
                input.creditSource.sourceName,
                `Customer ${c.customerId} credit evidence is stale.`,
                'Refresh authoritative credit snapshot prior to order confirmation.',
              ),
            );
          }
        }
      }

      projectedCredit.push({
        customerId: c.customerId,
        customerRelationshipId: c.customerRelationshipId,
        customerRestrictedOrHeld: c.customerRestrictedOrHeld,
        authoritativeLedgerBalancePaisa:
          c.authoritativeLedgerBalancePaisa !== null
            ? c.authoritativeLedgerBalancePaisa.toString()
            : null,
        creditLimitPaisa,
        creditOutcome,
        balanceAuthority: 'ar_ledger_only',
      });
    }
    projectedCredit.sort((a, b) => utf16Compare(a.customerId, b.customerId));
  }

  // 8. Warehouse & Reservation Visibility (P3.3 remains stock authority)
  let totalPendingResQty = 0n;
  let hasResQty = false;
  const projectedWarehouses: ProjectedWarehouseSummary[] = [];

  if (input.warehousesSource && input.warehousesSource.availability === 'available') {
    for (const w of input.warehousesSource.records) {
      if (w.reservationPendingQtyScaled !== null) {
        hasResQty = true;
        totalPendingResQty += w.reservationPendingQtyScaled;
      }
      if (!w.isStockLedgerAvailable) {
        exceptions.push(
          makeException(
            'medium',
            'fulfilment',
            w.warehouseId,
            'SOURCE_UNAVAILABLE',
            'p3.3.stock_ledger',
            `P3.3 stock ledger availability is unavailable for warehouse ${w.warehouseId}.`,
            'Restore P3.3 StockLedger read source; never estimate stock from sales data.',
          ),
        );
      }
      projectedWarehouses.push({
        warehouseId: w.warehouseId,
        reservationPendingQtyScaled:
          w.reservationPendingQtyScaled !== null
            ? w.reservationPendingQtyScaled.toString()
            : null,
        stockLedgerAvailableQtyScaled:
          w.isStockLedgerAvailable && w.stockLedgerAvailableQtyScaled !== null
            ? w.stockLedgerAvailableQtyScaled.toString()
            : null,
        stockLedgerAsOfIso: w.stockLedgerAsOfIso,
        stockAvailabilityAuthority: 'P3.3_STOCK_LEDGER',
        availabilityStatus: w.isStockLedgerAvailable ? 'AVAILABLE' : 'UNAVAILABLE',
      });
    }
    projectedWarehouses.sort((a, b) => utf16Compare(a.warehouseId, b.warehouseId));
  }

  // 9. P6.16 Offline Synchronization Conflicts
  if (input.syncConflictsSource && input.syncConflictsSource.availability === 'available') {
    for (const sc of input.syncConflictsSource.records) {
      exceptions.push(
        makeException(
          sc.outcome === 'ambiguous_transaction_outcome' || sc.outcome === 'payload_mismatch'
            ? 'high'
            : 'medium',
          'offline_sync',
          sc.commandId,
          'OFFLINE_SYNC_CONFLICT',
          'p6.16.offline_sync',
          `Offline command ${sc.commandId} for order ${sc.salesOrderId} reported ${sc.outcome} (${sc.reasonCode}).`,
          'Reconcile conflict manually; do not auto-retry ambiguous commands.',
        ),
      );
    }
  }

  exceptions.sort((a, b) => {
    const sr = severityRank(a.severity) - severityRank(b.severity);
    if (sr !== 0) return sr;
    const cr = utf16Compare(a.reasonCode, b.reasonCode);
    if (cr !== 0) return cr;
    return utf16Compare(a.affectedEntityId, b.affectedEntityId);
  });

  const ordersAvailable = ordersProv.availability === 'AVAILABLE';
  const invoicesAvailable = invoicesProv.availability === 'AVAILABLE';
  const creditAvailable = creditProv.availability === 'AVAILABLE';
  const warehousesAvailable = warehousesProv.availability === 'AVAILABLE';

  const unsigned: Omit<SalesCommandCentreReadModel, 'integrityDigest'> = {
    version: SALES_COMMAND_CENTRE_VERSION,
    integrityAlgorithm: SALES_COMMAND_CENTRE_INTEGRITY_ALGORITHM,
    domainId: DomainId.CoreDistribution,
    aiAuthorityLevel: AiAuthorityLevel.None,
    currency: SUPPORTED_COST_CURRENCY,
    quantityScale: SALES_COMMAND_CENTRE_QUANTITY_SCALE,
    tenantId: input.targetTenantId,
    reportingWindow: rw,
    isReadOnly: true,
    mutationsPerformed: false,
    liveDatabaseBacked: false,
    realPostgresVerified: false,
    stockDerivedFromSalesProjection: false,
    balancesDerivedFromDashboardAggregates: false,
    sensitivePiiExposed: false,
    openPolicyGates: collectOpenPolicyGates(),
    provenance: {
      orders: ordersProv,
      credit: creditProv,
      warehouses: warehousesProv,
      invoices: invoicesProv,
      syncConflicts: syncProv,
    },
    salesOverview: {
      availability: ordersAvailable ? 'AVAILABLE' : 'UNAVAILABLE',
      totalSalesNetPaisa: ordersAvailable ? totalSalesNetPaisa.toString() : null,
      orderCount: ordersAvailable ? projectedOrders.length : null,
      confirmedOrderCount: ordersAvailable ? confirmedOrderCount : null,
      pendingOrderCount: ordersAvailable ? pendingOrderCount : null,
      cancelledOrderCount: ordersAvailable ? cancelledOrderCount : null,
      orderedQtyScaled: ordersAvailable ? totalOrderedQty.toString() : null,
      fulfilledQtyScaled: ordersAvailable ? totalFulfilledQty.toString() : null,
      partiallyFulfilledOrderCount: ordersAvailable ? partiallyFulfilledCount : null,
      backorderedQtyScaled: ordersAvailable ? totalBackorderedQty.toString() : null,
      cancelledQtyScaled: ordersAvailable ? totalCancelledQty.toString() : null,
      returnedQtyScaled: ordersAvailable ? totalReturnedQty.toString() : null,
      orderStatusDistribution: ordersAvailable ? orderDist : null,
      invoiceStatusDistribution: invoicesAvailable ? invoiceDist : null,
    },
    orderOperations: {
      awaitingConfirmationCount: ordersAvailable ? awaitingConfirmationCount : null,
      awaitingFulfilmentCount: ordersAvailable ? awaitingFulfilmentCount : null,
      partiallyFulfilledCount: ordersAvailable ? partiallyFulfilledCount : null,
      backorderOrderCount: ordersAvailable ? backorderOrderCount : null,
      delayedOrBlockedCount: ordersAvailable ? delayedOrBlockedCount : null,
      pendingDeliveryHandoverCount: ordersAvailable ? pendingDeliveryHandoverCount : null,
      attentionRequiredCount: ordersAvailable ? attentionRequiredCount : null,
      orders: ordersAvailable ? paginate(projectedOrders, pagination) : null,
    },
    customerCredit: {
      restrictedOrHeldCount: creditAvailable ? restrictedOrHeldCount : null,
      totalAuthoritativeReceivablesPaisa:
        creditAvailable && hasAnyAuthoritativeBalance ? totalReceivables.toString() : null,
      customersWithIncompleteEvidence: creditAvailable ? incompleteCreditCount : null,
      customers: creditAvailable ? paginate(projectedCredit, pagination) : null,
    },
    fulfilmentAndInventory: {
      totalPendingReservationQtyScaled:
        warehousesAvailable && hasResQty ? totalPendingResQty.toString() : null,
      warehouses: warehousesAvailable ? paginate(projectedWarehouses, pagination) : null,
    },
    exceptions: paginate(exceptions, pagination),
  };

  const readModel: SalesCommandCentreReadModel = deepFreeze({
    ...unsigned,
    integrityDigest: computeDigest(unsigned),
  });

  return deepFreeze({ ok: true, readModel });
}
