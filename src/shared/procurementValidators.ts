/**
 * DISTROVA — P4.2: Pure, Deterministic Procurement & GRN Policy Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for money, quantities, or ratios.
 * - Zero silent clamping, rounding, discarding, or reinterpretation of quantities.
 * - Physical `received` quantity is NEVER equivalent to `accepted` or `posted`.
 * - Rejected or damaged quantities can NEVER become accepted or posted.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Unresolved `OD-01`–`OD-10` remain explicit unresolved inputs (fail closed).
 * - All results carry `PROCUREMENT_NON_CLAIMS`.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  validateBatchDatePair,
  validateBatchIdentifierStrict,
  validateIsoDateOnly,
} from './batchInventory.ts';
import { validateIdentifier } from './catalogue.ts';
import {
  assertDimensionCompatible,
  convertQuantityExact,
  normalizePositiveRational,
  parsePositiveRational,
  TaxonomyError,
  type ExactRational,
} from './catalogueTaxonomy.ts';
import { DomainId, QUANTITY_SCALE_BIGINT } from './constants.ts';
import {
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
} from './costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { type PaisaAmount } from './money.ts';
import {
  ApprovalLifecycleStatus,
  MAX_PROCUREMENT_COLLECTION_SIZE,
  PROCUREMENT_CONTRACT_VERSION,
  PROCUREMENT_NON_CLAIMS,
  ProcurementErrorCode,
  ProcurementFindingSeverity,
  type ApprovalEvidenceRecord,
  type ApprovalRequirement,
  type BatchExpiryInspectionEvidence,
  type CommercialTermsEvidence,
  type GoodsReceiptLineRecord,
  type GrnUomConversionTrace,
  type MoqPackConstraint,
  type ProcurementAuditEventEnvelope,
  type ProcurementFinding,
  type ProcurementOwnerDecisionId,
  type ProcurementQuantityProfile,
  type ProcurementValidationResult,
  type SubstitutionRequestEvidence,
  type SupplierInvoiceRecord,
  type SupplierOfferEvidence,
  type ThreeWayMatchTolerancePolicy,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { validateWarehouseId, type WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Deterministic, Zero Mutation, Zero Locale Sort)
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function finding(
  code: ProcurementErrorCode,
  field: string,
  message: string,
  severity: ProcurementFindingSeverity = ProcurementFindingSeverity.Error,
  policyRef: ProcurementOwnerDecisionId | null = null,
): ProcurementFinding {
  return Object.freeze({ code, severity, field, message, policyRef });
}

function makeResult<T>(
  value: T | null,
  findings: readonly ProcurementFinding[],
): ProcurementValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === ProcurementFindingSeverity.Error ||
      f.severity === ProcurementFindingSeverity.Critical,
  );
  return Object.freeze({
    valid: !hasError,
    value: hasError ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: PROCUREMENT_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly ProcurementFinding[],
): ProcurementValidationResult<T> {
  return Object.freeze({
    valid: false,
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: PROCUREMENT_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: ProcurementFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(
      finding(
        ProcurementErrorCode.InvalidQuantity,
        field,
        `${field} must be a BigInt ScaledQuantity (scale 1000).`,
      ),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      finding(
        ProcurementErrorCode.InvalidQuantity,
        field,
        `${field} cannot be negative (received ${raw.toString()}).`,
      ),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityOverflow,
        field,
        `${field} exceeds signed 64-bit BIGINT ceiling.`,
      ),
    );
    return false;
  }
  return true;
}

function parseExactDecimalToRational(raw: string): ExactRational | null {
  const trimmed = raw.trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const [, whole, frac = ''] = match;
  if (frac.length === 0) {
    const n = BigInt(whole);
    return n === 0n ? { numerator: 0n, denominator: 1n } : { numerator: n, denominator: 1n };
  }
  const scale = 10n ** BigInt(frac.length);
  const numerator = BigInt(whole) * scale + BigInt(frac);
  return { numerator, denominator: scale };
}

function compareDecimalRateStrings(a: string, b: string): -1 | 0 | 1 | null {
  const ra = parseExactDecimalToRational(a);
  const rb = parseExactDecimalToRational(b);
  if (!ra || !rb) return null;
  const lhs = ra.numerator * rb.denominator;
  const rhs = rb.numerator * ra.denominator;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

/** Recursively detect forbidden prototype-pollution keys without mutating input. */
export function detectForbiddenPrototypeKeys(
  value: unknown,
  maxDepth = 12,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        finding(
          ProcurementErrorCode.MalformedInput,
          path,
          `Input nesting depth exceeds maximum (${maxDepth}).`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_PROCUREMENT_COLLECTION_SIZE) {
        findings.push(
          finding(
            ProcurementErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_PROCUREMENT_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    const keys = Object.getOwnPropertyNames(node);
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) {
      // Allow plain/frozen records; reject unusual objects with own forbidden keys below.
    }
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          finding(
            ProcurementErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            ProcurementFindingSeverity.Critical,
          ),
        );
      }
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return makeResult(true, findings);
}

/** Deterministic canonical JSON serializer supporting BigInt without float loss. */
export function serializeProcurementDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') {
      return `${node.toString()}n`;
    }
    if (node === null || typeof node !== 'object') {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(canonicalize);
    }
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(node as Record<string, unknown>).sort(cmpAscii);
    for (const key of keys) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

// ---------------------------------------------------------------------------
// 1. Cross-Tenant & Warehouse Scope Contract Validator
// ---------------------------------------------------------------------------

export interface CrossTenantScopeCheckInput {
  readonly tenantContext: TenantContext | null | undefined;
  readonly principal: AuthPrincipal | null | undefined;
  readonly documentTenantId: TenantId;
  readonly referencedTenantIds: readonly { readonly field: string; readonly tenantId: TenantId }[];
  readonly documentWarehouseId?: WarehouseId | null;
  readonly referencedWarehouseIds?: readonly {
    readonly field: string;
    readonly warehouseId: WarehouseId | null;
  }[];
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export function validateCrossTenantAndWarehouseScope(
  input: CrossTenantScopeCheckInput,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];

  if (!input.tenantContext || input.tenantContext.source !== 'auth_token') {
    findings.push(
      finding(
        ProcurementErrorCode.TenantContextUnverified,
        'tenantContext',
        'A verified auth_token TenantContext is required.',
      ),
    );
  } else if (input.tenantContext.tenantId !== input.documentTenantId) {
    findings.push(
      finding(
        ProcurementErrorCode.TenantMismatch,
        'documentTenantId',
        `Document tenant "${input.documentTenantId}" does not match context "${input.tenantContext.tenantId}".`,
      ),
    );
  }

  if (input.principal && input.principal.tenantId !== input.documentTenantId) {
    findings.push(
      finding(
        ProcurementErrorCode.TenantMismatch,
        'principal.tenantId',
        `Principal tenant "${input.principal.tenantId}" does not match document tenant "${input.documentTenantId}".`,
      ),
    );
  }

  for (const ref of input.referencedTenantIds) {
    if (ref.tenantId !== input.documentTenantId) {
      findings.push(
        finding(
          ProcurementErrorCode.TenantMismatch,
          ref.field,
          `Cross-tenant reference detected: "${ref.tenantId}" !== "${input.documentTenantId}".`,
        ),
      );
    }
  }

  if (input.documentWarehouseId !== undefined && input.documentWarehouseId !== null) {
    const whCheck = validateWarehouseId(input.documentWarehouseId, 'documentWarehouseId');
    if (!whCheck.valid) {
      findings.push(
        finding(ProcurementErrorCode.WarehouseMismatch, 'documentWarehouseId', whCheck.message),
      );
    }

    for (const ref of input.referencedWarehouseIds ?? []) {
      if (ref.warehouseId !== null && ref.warehouseId !== input.documentWarehouseId) {
        findings.push(
          finding(
            ProcurementErrorCode.WarehouseMismatch,
            ref.field,
            `Cross-warehouse reference detected: "${ref.warehouseId}" !== "${input.documentWarehouseId}".`,
          ),
        );
      }
    }

    if (input.warehouseAccessGrant !== undefined) {
      if (
        !input.warehouseAccessGrant ||
        input.warehouseAccessGrant.status === 'unavailable'
      ) {
        findings.push(
          finding(
            ProcurementErrorCode.WarehouseAccessUnavailable,
            'warehouseAccessGrant',
            'WarehouseAccessGrant unavailable (fail-closed per MW-GAP-10).',
          ),
        );
      } else if (input.warehouseAccessGrant.tenantId !== input.documentTenantId) {
        findings.push(
          finding(
            ProcurementErrorCode.TenantMismatch,
            'warehouseAccessGrant.tenantId',
            'WarehouseAccessGrant tenant does not match document tenant.',
          ),
        );
      } else if (!input.warehouseAccessGrant.allowedWarehouseIds.includes(input.documentWarehouseId)) {
        findings.push(
          finding(
            ProcurementErrorCode.WarehouseAccessDenied,
            'warehouseAccessGrant.allowedWarehouseIds',
            `Warehouse "${input.documentWarehouseId}" is not in allowedWarehouseIds.`,
          ),
        );
      }
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 2. Quantity Conservation & Reconciliation Validators
// ---------------------------------------------------------------------------

/**
 * Validates all 15 distinct quantities without clamping, rounding, or conflating
 * physical `received` with `accepted` or `posted`.
 */
export function validateLineQuantityConservation(
  profile: ProcurementQuantityProfile,
): ProcurementValidationResult<ProcurementQuantityProfile> {
  const findings: ProcurementFinding[] = [];
  const fields: (keyof ProcurementQuantityProfile)[] = [
    'ordered',
    'approved',
    'dispatched',
    'received',
    'inspected',
    'accepted',
    'rejected',
    'damaged',
    'short',
    'excess',
    'pending',
    'posted',
    'invoiced',
    'returned',
    'freeGoodsPromotional',
  ];

  let allTypesOk = true;
  for (const key of fields) {
    if (!checkScaledNonNegative(profile[key], key, findings)) {
      allTypesOk = false;
    }
  }
  if (!allTypesOk) {
    return makeFailure( findings);
  }

  // Conservation: accepted + rejected + damaged === received exactly
  const dispositionSum = profile.accepted + profile.rejected + profile.damaged;
  if (dispositionSum !== profile.received) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'received',
        `received (${profile.received}) must strictly equal accepted (${profile.accepted}) + rejected (${profile.rejected}) + damaged (${profile.damaged}) = ${dispositionSum}.`,
      ),
    );
  }

  // Physical received cannot be blindly equated to accepted when rejected/damaged > 0
  if (
    (profile.rejected > 0n || profile.damaged > 0n) &&
    profile.accepted === profile.received
  ) {
    findings.push(
      finding(
        ProcurementErrorCode.RejectedOrDamagedAccepted,
        'accepted',
        'Rejected or damaged quantities can never be included in accepted quantity.',
      ),
    );
  }

  // Inspected cannot exceed physical received
  if (profile.inspected > profile.received) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'inspected',
        `inspected (${profile.inspected}) cannot exceed received (${profile.received}).`,
      ),
    );
  }

  // Posted can never exceed accepted (and unaccepted physical receipt cannot post)
  if (profile.posted > profile.accepted) {
    findings.push(
      finding(
        ProcurementErrorCode.PostedExceedsAccepted,
        'posted',
        `posted (${profile.posted}) cannot exceed accepted (${profile.accepted}).`,
      ),
    );
  }

  // Returned cannot exceed accepted
  if (profile.returned > profile.accepted) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'returned',
        `returned (${profile.returned}) cannot exceed accepted (${profile.accepted}).`,
      ),
    );
  }

  // Short vs Excess mutual consistency relative to ordered & accepted
  if (profile.short > 0n && profile.excess > 0n) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'short',
        'A single line cannot simultaneously declare both positive short and positive excess.',
      ),
    );
  }

  const effectiveOpen = profile.ordered > profile.accepted ? profile.ordered - profile.accepted : 0n;
  const computedExcess = profile.accepted > profile.ordered ? profile.accepted - profile.ordered : 0n;
  if (profile.excess !== computedExcess) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'excess',
        `Declared excess (${profile.excess}) does not match accepted - ordered (${computedExcess}).`,
      ),
    );
  }
  if (profile.short > effectiveOpen) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'short',
        `Declared short (${profile.short}) exceeds unfulfilled ordered balance (${effectiveOpen}).`,
      ),
    );
  }

  // Pending must match remaining unfulfilled ordered minus short
  const expectedPending = effectiveOpen > profile.short ? effectiveOpen - profile.short : 0n;
  if (profile.pending !== expectedPending) {
    findings.push(
      finding(
        ProcurementErrorCode.QuantityConservationFailed,
        'pending',
        `Declared pending (${profile.pending}) does not match expected pending (${expectedPending}).`,
      ),
    );
  }

  return makeResult(profile, findings);
}

/** Ensures physical receipt is explicitly NOT treated as accepted or posted stock. */
export function assertReceiptNotEquatedToStock(
  receivedQty: ScaledQuantity,
  acceptedQty: ScaledQuantity,
  postedQty: ScaledQuantity,
  hasInspectionAndAcceptance: boolean,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  if (
    !checkScaledNonNegative(receivedQty, 'receivedQty', findings) ||
    !checkScaledNonNegative(acceptedQty, 'acceptedQty', findings) ||
    !checkScaledNonNegative(postedQty, 'postedQty', findings)
  ) {
    return makeFailure( findings);
  }

  if (!hasInspectionAndAcceptance && (acceptedQty > 0n || postedQty > 0n)) {
    findings.push(
      finding(
        ProcurementErrorCode.PhysicalReceiptEquatedToAccepted,
        'acceptedQty',
        'Physical receipt cannot be treated as accepted or posted without inspection and acceptance evidence.',
      ),
    );
  }
  if (postedQty > acceptedQty) {
    findings.push(
      finding(
        ProcurementErrorCode.PostedExceedsAccepted,
        'postedQty',
        `postedQty (${postedQty}) exceeds acceptedQty (${acceptedQty}).`,
      ),
    );
  }
  return makeResult(true, findings);
}

export interface PartialReceiptCheckInput {
  readonly orderedQty: ScaledQuantity;
  readonly cancelledQty: ScaledQuantity;
  readonly shortClosedQty: ScaledQuantity;
  readonly priorCumulativeAcceptedQty: ScaledQuantity;
  readonly currentAcceptedQty: ScaledQuantity;
}

export interface PartialReceiptSummary {
  readonly netOrderedQty: ScaledQuantity;
  readonly newCumulativeAcceptedQty: ScaledQuantity;
  readonly remainingOpenQty: ScaledQuantity;
  readonly excessQty: ScaledQuantity;
  readonly isPartial: boolean;
  readonly isExactComplete: boolean;
  readonly isOverReceipt: boolean;
}

export function validatePartialReceipt(
  input: PartialReceiptCheckInput,
): ProcurementValidationResult<PartialReceiptSummary> {
  const findings: ProcurementFinding[] = [];
  if (
    !checkScaledNonNegative(input.orderedQty, 'orderedQty', findings) ||
    !checkScaledNonNegative(input.cancelledQty, 'cancelledQty', findings) ||
    !checkScaledNonNegative(input.shortClosedQty, 'shortClosedQty', findings) ||
    !checkScaledNonNegative(input.priorCumulativeAcceptedQty, 'priorCumulativeAcceptedQty', findings) ||
    !checkScaledNonNegative(input.currentAcceptedQty, 'currentAcceptedQty', findings)
  ) {
    return makeFailure( findings);
  }

  const reductions = input.cancelledQty + input.shortClosedQty;
  if (reductions > input.orderedQty) {
    findings.push(
      finding(
        ProcurementErrorCode.PartialReceiptExceedsRemaining,
        'cancelledQty',
        'cancelledQty + shortClosedQty cannot exceed orderedQty.',
      ),
    );
    return makeFailure( findings);
  }

  const netOrdered = input.orderedQty - reductions;
  const newCumulative = input.priorCumulativeAcceptedQty + input.currentAcceptedQty;
  const isOverReceipt = newCumulative > netOrdered;
  const remaining = isOverReceipt ? 0n : netOrdered - newCumulative;
  const excess = isOverReceipt ? newCumulative - netOrdered : 0n;

  if (isOverReceipt) {
    findings.push(
      finding(
        ProcurementErrorCode.OverReceiptNotPermitted,
        'currentAcceptedQty',
        `Cumulative accepted (${newCumulative}) exceeds net ordered (${netOrdered}) by ${excess}.`,
      ),
    );
  }

  return makeResult(
    Object.freeze({
      netOrderedQty: asScaledQuantity(netOrdered),
      newCumulativeAcceptedQty: asScaledQuantity(newCumulative),
      remainingOpenQty: asScaledQuantity(remaining),
      excessQty: asScaledQuantity(excess),
      isPartial: newCumulative > 0n && newCumulative < netOrdered,
      isExactComplete: newCumulative === netOrdered,
      isOverReceipt,
    }),
    findings,
  );
}

export interface OverReceiptPolicyDecisionInput {
  readonly excessQty: ScaledQuantity;
  readonly tolerancePolicy: ThreeWayMatchTolerancePolicy | null;
  readonly overrideApproval: ApprovalEvidenceRecord | null;
  readonly targetTenantId: TenantId;
  readonly asOfTimestamp: string;
}

export function validateOverReceiptDecision(
  input: OverReceiptPolicyDecisionInput,
): ProcurementValidationResult<{ readonly permitted: boolean; readonly mode: 'NONE' | 'TOLERANCE' | 'OVERRIDE' }> {
  const findings: ProcurementFinding[] = [];
  if (!checkScaledNonNegative(input.excessQty, 'excessQty', findings)) {
    return makeFailure( findings);
  }
  if (input.excessQty === 0n) {
    return makeResult(Object.freeze({ permitted: true, mode: 'NONE' }), []);
  }

  if (
    input.tolerancePolicy &&
    input.tolerancePolicy.tenantId === input.targetTenantId &&
    input.tolerancePolicy.allowOverReceiptWithoutOverride &&
    input.excessQty <= input.tolerancePolicy.qtyToleranceBaseUnits
  ) {
    return makeResult(Object.freeze({ permitted: true, mode: 'TOLERANCE' }), []);
  }

  if (input.overrideApproval) {
    const check = validateApprovalEvidence(
      input.overrideApproval,
      {
        requiredPermission: 'core-distribution:procurement:grn:override',
        requiresSegregationOfDuties: true,
        subjectType: 'grn_override',
        subjectId: input.overrideApproval.subjectId,
        subjectRevision: input.overrideApproval.subjectRevision,
        tenantId: input.targetTenantId,
        warehouseId: input.overrideApproval.warehouseId,
      },
      input.asOfTimestamp,
    );
    if (check.valid) {
      return makeResult(Object.freeze({ permitted: true, mode: 'OVERRIDE' }), []);
    }
    findings.push(...check.findings);
  }

  findings.push(
    finding(
      ProcurementErrorCode.OverReceiptNotPermitted,
      'excessQty',
      `Over-receipt of ${input.excessQty} base units fails closed without explicit tolerance or valid override approval.`,
    ),
  );
  return makeFailure( findings);
}

/** Rejects duplicate receipt-line IDs and replay-shaped duplicate idempotency keys. */
export function validateUniqueReceiptLineIds(
  lines: readonly Pick<GoodsReceiptLineRecord, 'lineId' | 'lineIdempotencyKey'>[],
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  if (lines.length > MAX_PROCUREMENT_COLLECTION_SIZE) {
    return makeFailure( [
      finding(
        ProcurementErrorCode.CollectionLimitExceeded,
        'lines',
        `Receipt line count ${lines.length} exceeds limit ${MAX_PROCUREMENT_COLLECTION_SIZE}.`,
      ),
    ]);
  }

  const seenLineIds = new Set<string>();
  const seenKeys = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (seenLineIds.has(line.lineId)) {
      findings.push(
        finding(
          ProcurementErrorCode.DuplicateLineId,
          `lines[${i}].lineId`,
          `Duplicate receipt lineId "${line.lineId}".`,
        ),
      );
    } else {
      seenLineIds.add(line.lineId);
    }

    if (!line.lineIdempotencyKey || line.lineIdempotencyKey.trim().length === 0) {
      findings.push(
        finding(
          ProcurementErrorCode.MalformedInput,
          `lines[${i}].lineIdempotencyKey`,
          'Each receipt line requires a non-empty lineIdempotencyKey.',
        ),
      );
    } else if (seenKeys.has(line.lineIdempotencyKey)) {
      findings.push(
        finding(
          ProcurementErrorCode.ReplayDetected,
          `lines[${i}].lineIdempotencyKey`,
          `Replay-shaped duplicate lineIdempotencyKey "${line.lineIdempotencyKey}".`,
        ),
      );
    } else {
      seenKeys.add(line.lineIdempotencyKey);
    }
  }

  return makeResult(true, findings);
}

/**
 * Validates UOM/pack conversion consistency using canonical `ExactRational`
 * helpers from `src/shared/catalogueTaxonomy.ts`.
 * Never silently rounds: when `exactProductRequired` is true, any non-zero
 * fractional remainder is rejected deterministically.
 */
export function validateUomPackConversionConsistency(
  trace: GrnUomConversionTrace,
): ProcurementValidationResult<ExactRational> {
  const findings: ProcurementFinding[] = [];
  if (
    !checkScaledNonNegative(trace.enteredQty, 'enteredQty', findings) ||
    !checkScaledNonNegative(trace.baseQty, 'baseQty', findings)
  ) {
    return makeFailure( findings);
  }

  try {
    assertDimensionCompatible(trace.enteredDimension, trace.baseDimension);
  } catch (err) {
    const message = err instanceof TaxonomyError ? err.message : 'Incompatible UOM dimensions.';
    findings.push(finding(ProcurementErrorCode.UomDimensionMismatch, 'enteredDimension', message));
    return makeFailure( findings);
  }

  let normalized: ExactRational;
  try {
    if (
      typeof trace.factor.numerator === 'bigint' &&
      typeof trace.factor.denominator === 'bigint'
    ) {
      normalized = normalizePositiveRational(trace.factor.numerator, trace.factor.denominator);
    } else {
      normalized = parsePositiveRational(trace.factor);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid rational conversion factor.';
    findings.push(finding(ProcurementErrorCode.InvalidRationalFactor, 'factor', message));
    return makeFailure( findings);
  }

  const numerator = trace.enteredQty * normalized.numerator;
  const remainder = numerator % normalized.denominator;

  if (trace.exactProductRequired && remainder !== 0n) {
    findings.push(
      finding(
        ProcurementErrorCode.UomRoundingDrift,
        'baseQty',
        `Non-exact conversion: (${trace.enteredQty} * ${normalized.numerator}) / ${normalized.denominator} leaves remainder ${remainder}. Silent rounding is forbidden.`,
      ),
    );
    return makeFailure( findings);
  }

  if (trace.exactProductRequired) {
    const exactBase = numerator / normalized.denominator;
    if (exactBase !== trace.baseQty) {
      findings.push(
        finding(
          ProcurementErrorCode.UomConversionMismatch,
          'baseQty',
          `Declared baseQty (${trace.baseQty}) !== exact converted qty (${exactBase}).`,
        ),
      );
      return makeFailure( findings);
    }
  } else {
    if (!trace.roundingMode) {
      findings.push(
        finding(
          ProcurementErrorCode.UomRoundingDrift,
          'roundingMode',
          'Explicit roundingMode is required when non-exact conversion is permitted.',
        ),
      );
      return makeFailure( findings);
    }
    const expectedRounded = convertQuantityExact(trace.enteredQty, normalized, trace.roundingMode);
    if (expectedRounded !== trace.baseQty) {
      findings.push(
        finding(
          ProcurementErrorCode.UomConversionMismatch,
          'baseQty',
          `Declared baseQty (${trace.baseQty}) !== converted qty (${expectedRounded}) under roundingMode ${trace.roundingMode}.`,
        ),
      );
      return makeFailure( findings);
    }
  }

  return makeResult(normalized, findings);
}

// ---------------------------------------------------------------------------
// 3. Commercial & Policy Evidence Validators
// ---------------------------------------------------------------------------

export function validateSupplierOfferEvidence(
  offer: SupplierOfferEvidence,
  asOfTimestamp: string,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];

  if (offer.currency !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      finding(
        ProcurementErrorCode.UnsupportedCurrency,
        'currency',
        `Currency "${offer.currency}" unsupported without ratified OD-06 FX policy (only ${SUPPORTED_COST_CURRENCY} verified).`,
        ProcurementFindingSeverity.Error,
        'OD-06',
      ),
    );
  }

  const fromParsed = parseStrictIsoTimestamp(offer.validFrom, 'validFrom');
  const untilParsed = parseStrictIsoTimestamp(offer.validUntil, 'validUntil');
  const asOfParsed = parseStrictIsoTimestamp(asOfTimestamp, 'asOfTimestamp');

  if (!fromParsed.valid) {
    findings.push(finding(ProcurementErrorCode.MalformedInput, 'validFrom', fromParsed.explanation));
  }
  if (!untilParsed.valid) {
    findings.push(finding(ProcurementErrorCode.MalformedInput, 'validUntil', untilParsed.explanation));
  }
  if (!asOfParsed.valid) {
    findings.push(finding(ProcurementErrorCode.MalformedInput, 'asOfTimestamp', asOfParsed.explanation));
  }

  if (fromParsed.valid && untilParsed.valid && asOfParsed.valid) {
    const fromMs = Date.parse(fromParsed.value.raw);
    const untilMs = Date.parse(untilParsed.value.raw);
    const asOfMs = Date.parse(asOfParsed.value.raw);
    if (untilMs < fromMs) {
      findings.push(
        finding(ProcurementErrorCode.InvalidCommercialTerms, 'validUntil', 'validUntil precedes validFrom.'),
      );
    } else if (asOfMs < fromMs) {
      findings.push(
        finding(ProcurementErrorCode.OfferNotYetValid, 'validFrom', `Offer not yet valid at ${asOfTimestamp}.`),
      );
    } else if (asOfMs > untilMs) {
      findings.push(
        finding(ProcurementErrorCode.OfferExpired, 'validUntil', `Offer expired at ${offer.validUntil}.`),
      );
    }
  }

  if (offer.unitRate.isNegative || !parseExactDecimalToRational(offer.unitRate.canonicalDecimal)) {
    findings.push(
      finding(ProcurementErrorCode.InvalidCommercialTerms, 'unitRate', 'unitRate must be a non-negative exact decimal rate.'),
    );
  }

  return makeResult(true, findings);
}

export function validateMoqAndPackConstraints(
  orderedQty: ScaledQuantity,
  constraint: MoqPackConstraint,
  hasValidOverride: boolean,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  if (
    !checkScaledNonNegative(orderedQty, 'orderedQty', findings) ||
    !checkScaledNonNegative(constraint.minimumOrderQty, 'minimumOrderQty', findings) ||
    !checkScaledNonNegative(constraint.packMultipleQty, 'packMultipleQty', findings)
  ) {
    return makeFailure( findings);
  }

  if (orderedQty < constraint.minimumOrderQty && !hasValidOverride) {
    findings.push(
      finding(
        ProcurementErrorCode.MoqNotMet,
        'orderedQty',
        `orderedQty (${orderedQty}) is below MOQ (${constraint.minimumOrderQty}).`,
      ),
    );
  }

  if (constraint.packMultipleQty > 0n && orderedQty % constraint.packMultipleQty !== 0n) {
    findings.push(
      finding(
        ProcurementErrorCode.PackMultipleViolation,
        'orderedQty',
        `orderedQty (${orderedQty}) is not an exact multiple of packMultipleQty (${constraint.packMultipleQty}).`,
      ),
    );
  }

  return makeResult(true, findings);
}

export function validateCommercialTermsEvidence(
  terms: CommercialTermsEvidence,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];

  if (terms.currency !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      finding(
        ProcurementErrorCode.UnsupportedCurrency,
        'currency',
        `Currency "${terms.currency}" requires unresolved OD-06 FX policy.`,
        ProcurementFindingSeverity.Error,
        'OD-06',
      ),
    );
  }

  if (terms.creditTerms && (!Number.isInteger(terms.creditTerms.creditDays) || terms.creditTerms.creditDays < 0)) {
    findings.push(
      finding(ProcurementErrorCode.InvalidCommercialTerms, 'creditTerms.creditDays', 'creditDays must be a non-negative integer.'),
    );
  }

  if (terms.discountAmountPaisa !== null && terms.discountAmountPaisa < 0n) {
    findings.push(
      finding(ProcurementErrorCode.InvalidCommercialTerms, 'discountAmountPaisa', 'discountAmountPaisa cannot be negative.'),
    );
  }

  for (let i = 0; i < terms.freightCharges.length; i++) {
    const freight = terms.freightCharges[i];
    if (freight.currency !== SUPPORTED_COST_CURRENCY) {
      findings.push(
        finding(ProcurementErrorCode.UnsupportedCurrency, `freightCharges[${i}].currency`, 'Non-PKR freight charge requires OD-06.', ProcurementFindingSeverity.Error, 'OD-06'),
      );
    }
    if (freight.amountPaisa < 0n) {
      findings.push(
        finding(ProcurementErrorCode.InvalidCommercialTerms, `freightCharges[${i}].amountPaisa`, 'Freight amount cannot be negative.'),
      );
    }
    if (freight.allocationPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
      findings.push(
        finding(
          ProcurementErrorCode.UnresolvedOwnerDecision,
          `freightCharges[${i}].allocationPolicyRef`,
          'OD-04 freight capitalization policy remains unresolved.',
          ProcurementFindingSeverity.Warning,
          'OD-04',
        ),
      );
    }
  }

  for (let i = 0; i < terms.taxLines.length; i++) {
    const tax = terms.taxLines[i];
    if (tax.amountPaisa < 0n) {
      findings.push(
        finding(ProcurementErrorCode.InvalidCommercialTerms, `taxLines[${i}].amountPaisa`, 'Tax amount cannot be negative.'),
      );
    }
    if (
      tax.recoverability === TaxRecoverabilityStatus.Recoverable ||
      tax.recoverability === TaxRecoverabilityStatus.NonRecoverable
    ) {
      if (tax.taxPolicyRef.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
        findings.push(
          finding(
            ProcurementErrorCode.TaxPolicyUnresolved,
            `taxLines[${i}].taxPolicyRef`,
            'Cannot assert tax recoverability while OD-06 remains unresolved.',
            ProcurementFindingSeverity.Error,
            'OD-06',
          ),
        );
      }
    }
  }

  for (let i = 0; i < terms.freeGoodsSchemes.length; i++) {
    const scheme = terms.freeGoodsSchemes[i];
    checkScaledNonNegative(scheme.paidBaseQty, `freeGoodsSchemes[${i}].paidBaseQty`, findings);
    checkScaledNonNegative(scheme.freeGoodsBaseQty, `freeGoodsSchemes[${i}].freeGoodsBaseQty`, findings);
    if (scheme.accountingTreatmentPolicy.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED') {
      findings.push(
        finding(
          ProcurementErrorCode.BonusQuantityPolicyUnresolved,
          `freeGoodsSchemes[${i}].accountingTreatmentPolicy`,
          'OD-05 free-goods/bonus-stock accounting treatment remains unresolved.',
          ProcurementFindingSeverity.Warning,
          'OD-05',
        ),
      );
    }
  }

  return makeResult(true, findings);
}

export function validateBatchExpiryAndShelfLife(
  evidence: BatchExpiryInspectionEvidence,
  businessDate: string,
): ProcurementValidationResult<{ readonly remainingShelfLifeDays: number | null }> {
  const findings: ProcurementFinding[] = [];
  const bizCheck = validateIsoDateOnly(businessDate, 'businessDate');
  if (!bizCheck.valid) {
    return makeFailure( [finding(ProcurementErrorCode.MalformedInput, 'businessDate', bizCheck.message)]);
  }

  if (evidence.requirement.batchTrackingRequired) {
    if (!evidence.batchId) {
      findings.push(
        finding(ProcurementErrorCode.BatchRequirementFailed, 'batchId', 'batchId is required for batch-tracked SKU.'),
      );
    } else {
      const idCheck = validateBatchIdentifierStrict(evidence.batchId, 'batchId');
      if (!idCheck.valid) {
        findings.push(finding(ProcurementErrorCode.BatchRequirementFailed, 'batchId', idCheck.message));
      }
    }
  } else if (evidence.batchId !== null) {
    findings.push(
      finding(ProcurementErrorCode.BatchRequirementFailed, 'batchId', 'Non-batch SKU must not fabricate a batchId.'),
    );
  }

  const pairCheck = validateBatchDatePair(
    evidence.manufacturingDate,
    evidence.expiryDate,
    { expiryTrackingRequired: evidence.requirement.expiryTrackingRequired },
  );
  if (!pairCheck.valid) {
    findings.push(finding(ProcurementErrorCode.BatchRequirementFailed, 'expiryDate', pairCheck.message));
    return makeFailure( findings);
  }

  let remainingDays: number | null = null;
  if (pairCheck.value.expiryDate !== null) {
    if (compareIsoDateOnly(pairCheck.value.expiryDate, businessDate) <= 0) {
      remainingDays = diffIsoDateDays(businessDate, pairCheck.value.expiryDate);
      findings.push(
        finding(
          ProcurementErrorCode.ShelfLifeViolation,
          'expiryDate',
          `Batch expired or expires on businessDate (${pairCheck.value.expiryDate} <= ${businessDate}).`,
        ),
      );
    } else {
      remainingDays = diffIsoDateDays(businessDate, pairCheck.value.expiryDate);
      const minDays = evidence.requirement.minRemainingShelfLifeDays;
      if (minDays !== null && remainingDays < minDays && !evidence.requirement.concessionApprovalId) {
        findings.push(
          finding(
            ProcurementErrorCode.ShelfLifeViolation,
            'expiryDate',
            `Remaining shelf life (${remainingDays}d) is below required minimum (${minDays}d) with no concession approval.`,
          ),
        );
      }
    }
  }

  return makeResult(Object.freeze({ remainingShelfLifeDays: remainingDays }), findings);
}

export function validateApprovalEvidence(
  approval: ApprovalEvidenceRecord,
  requirement: ApprovalRequirement,
  asOfTimestamp: string,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];

  if (approval.status !== ApprovalLifecycleStatus.Approved) {
    findings.push(
      finding(
        ProcurementErrorCode.InvalidApprovalEvidence,
        'status',
        `Approval status must be "${ApprovalLifecycleStatus.Approved}", got "${approval.status}".`,
      ),
    );
  }
  if (approval.tenantId !== requirement.tenantId) {
    findings.push(finding(ProcurementErrorCode.TenantMismatch, 'tenantId', 'Approval tenant mismatch.'));
  }
  if (
    requirement.warehouseId !== null &&
    approval.warehouseId !== null &&
    approval.warehouseId !== requirement.warehouseId
  ) {
    findings.push(finding(ProcurementErrorCode.WarehouseMismatch, 'warehouseId', 'Approval warehouse mismatch.'));
  }
  if (
    approval.subjectType !== requirement.subjectType ||
    approval.subjectId !== requirement.subjectId ||
    approval.subjectRevision !== requirement.subjectRevision
  ) {
    findings.push(
      finding(
        ProcurementErrorCode.ApprovalSubjectMismatch,
        'subject',
        'Approval subject type, ID, or revision does not match requirement.',
      ),
    );
  }
  if (approval.approverActorKind === ActorKind.AiAgent) {
    findings.push(
      finding(
        ProcurementErrorCode.AiMutationForbidden,
        'approverActorKind',
        'AI agents can never issue binding procurement approvals.',
      ),
    );
  }
  if (!approval.approverPermissionGranted) {
    findings.push(
      finding(
        ProcurementErrorCode.PermissionDenied,
        'approverPermissionGranted',
        'Approver lacks required permission proof.',
      ),
    );
  }
  if (requirement.requiresSegregationOfDuties && approval.approverActorId === approval.creatorActorId) {
    findings.push(
      finding(
        ProcurementErrorCode.SegregationOfDutiesViolation,
        'approverActorId',
        'Approver cannot be the same actor as creator.',
      ),
    );
  }
  if (!approval.payloadHash || approval.payloadHash.trim().length === 0) {
    findings.push(finding(ProcurementErrorCode.InvalidApprovalEvidence, 'payloadHash', 'payloadHash is required.'));
  }
  if (approval.expiresAt !== null) {
    const exp = parseStrictIsoTimestamp(approval.expiresAt, 'expiresAt');
    const asOf = parseStrictIsoTimestamp(asOfTimestamp, 'asOfTimestamp');
    if (!exp.valid || !asOf.valid) {
      findings.push(finding(ProcurementErrorCode.MalformedInput, 'expiresAt', 'Invalid ISO timestamp on approval expiry check.'));
    } else if (Date.parse(asOf.value.raw) > Date.parse(exp.value.raw)) {
      findings.push(finding(ProcurementErrorCode.ApprovalExpired, 'expiresAt', `Approval expired at ${approval.expiresAt}.`));
    }
  }

  return makeResult(true, findings);
}

export function validateSubstitutionEvidence(
  sub: SubstitutionRequestEvidence,
  asOfTimestamp: string,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  if (sub.originalProductId === sub.substitutedProductId) {
    findings.push(
      finding(ProcurementErrorCode.MalformedInput, 'substitutedProductId', 'Substituted product must differ from original product.'),
    );
  }
  if (!sub.approvalEvidence) {
    findings.push(
      finding(ProcurementErrorCode.SubstitutionUnauthorized, 'approvalEvidence', 'Substitution requires explicit approval evidence.'),
    );
    return makeFailure( findings);
  }
  const approvalCheck = validateApprovalEvidence(
    sub.approvalEvidence,
    {
      requiredPermission: 'core-distribution:procurement:substitution:approve',
      requiresSegregationOfDuties: true,
      subjectType: 'substitution',
      subjectId: sub.substitutionId,
      subjectRevision: 1,
      tenantId: sub.tenantId,
      warehouseId: sub.approvalEvidence.warehouseId,
    },
    asOfTimestamp,
  );
  if (!approvalCheck.valid) {
    findings.push(...approvalCheck.findings);
  }
  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 4. Invoice Duplicate Detection & Three-Way Reconciliation
// ---------------------------------------------------------------------------

/** Canonical invoice-number normalization for duplicate detection (e.g. `INV-01` -> `INV01`). */
export function normalizeSupplierInvoiceNumber(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function validateNoDuplicateSupplierInvoices(
  invoices: readonly Pick<
    SupplierInvoiceRecord,
    'invoiceId' | 'tenantId' | 'supplierId' | 'rawInvoiceNumber' | 'fiscalYear'
  >[],
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  const seen = new Map<string, string>();

  for (let i = 0; i < invoices.length; i++) {
    const inv = invoices[i];
    const norm = normalizeSupplierInvoiceNumber(inv.rawInvoiceNumber);
    if (norm.length === 0) {
      findings.push(
        finding(ProcurementErrorCode.MalformedInput, `invoices[${i}].rawInvoiceNumber`, 'Invoice number has no alphanumeric characters.'),
      );
      continue;
    }
    const key = JSON.stringify([inv.tenantId, inv.supplierId, norm, inv.fiscalYear.trim()]);
    const existing = seen.get(key);
    if (existing) {
      findings.push(
        finding(
          ProcurementErrorCode.DuplicateInvoice,
          `invoices[${i}].rawInvoiceNumber`,
          `Duplicate invoice "${inv.rawInvoiceNumber}" collides with "${existing}" after normalization ("${norm}").`,
        ),
      );
    } else {
      seen.set(key, inv.invoiceId);
    }
  }

  return makeResult(true, findings);
}

export interface ThreeWayReconciliationLineInput {
  readonly poLineId: string;
  readonly poOrderedPaidQty: ScaledQuantity;
  readonly poFreeGoodsQty: ScaledQuantity;
  readonly poUnitRateDecimal: string;
  readonly acceptedGrnPaidQty: ScaledQuantity;
  readonly acceptedGrnFreeGoodsQty: ScaledQuantity;
  readonly returnedForCreditQty: ScaledQuantity;
  readonly alreadyInvoicedPaidQty: ScaledQuantity;
  readonly invoicePaidQty: ScaledQuantity;
  readonly invoiceFreeGoodsQty: ScaledQuantity;
  readonly invoiceUnitRateDecimal: string;
  readonly invoiceLineNetPaisa: PaisaAmount;
  readonly expectedLineNetPaisa: PaisaAmount;
  readonly hasGrnReference: boolean;
}

export interface ThreeWayReconciliationSummary {
  readonly totalQtyVariance: ScaledQuantity;
  readonly totalPriceVariancePaisa: PaisaAmount;
  readonly totalFreeGoodsVariance: ScaledQuantity;
  readonly matchedExact: boolean;
  readonly matchedWithinTolerance: boolean;
}

export function validateThreeWayQuantityReconciliation(
  lines: readonly ThreeWayReconciliationLineInput[],
  tolerancePolicy: ThreeWayMatchTolerancePolicy,
): ProcurementValidationResult<ThreeWayReconciliationSummary> {
  const findings: ProcurementFinding[] = [];
  let totalQtyVar = 0n;
  let totalPriceVar = 0n;
  let totalFreeVar = 0n;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.hasGrnReference) {
      findings.push(
        finding(ProcurementErrorCode.MissingGrnReference, `lines[${i}]`, `PO line "${l.poLineId}" has no accepted GRN reference.`),
      );
    }

    const qtysOk =
      checkScaledNonNegative(l.poOrderedPaidQty, `lines[${i}].poOrderedPaidQty`, findings) &&
      checkScaledNonNegative(l.acceptedGrnPaidQty, `lines[${i}].acceptedGrnPaidQty`, findings) &&
      checkScaledNonNegative(l.returnedForCreditQty, `lines[${i}].returnedForCreditQty`, findings) &&
      checkScaledNonNegative(l.alreadyInvoicedPaidQty, `lines[${i}].alreadyInvoicedPaidQty`, findings) &&
      checkScaledNonNegative(l.invoicePaidQty, `lines[${i}].invoicePaidQty`, findings) &&
      checkScaledNonNegative(l.poFreeGoodsQty, `lines[${i}].poFreeGoodsQty`, findings) &&
      checkScaledNonNegative(l.acceptedGrnFreeGoodsQty, `lines[${i}].acceptedGrnFreeGoodsQty`, findings) &&
      checkScaledNonNegative(l.invoiceFreeGoodsQty, `lines[${i}].invoiceFreeGoodsQty`, findings);
    if (!qtysOk) continue;

    // Paid invoiceable cap = acceptedGrnPaidQty - returnedForCreditQty - alreadyInvoicedPaidQty
    const rawCap = l.acceptedGrnPaidQty - l.returnedForCreditQty - l.alreadyInvoicedPaidQty;
    const invoiceableCap = rawCap > 0n ? rawCap : 0n;
    const qtyDiff = l.invoicePaidQty - invoiceableCap;
    const absQtyDiff = qtyDiff < 0n ? -qtyDiff : qtyDiff;
    totalQtyVar += absQtyDiff;

    if (absQtyDiff > tolerancePolicy.qtyToleranceBaseUnits) {
      findings.push(
        finding(
          ProcurementErrorCode.ThreeWayQtyMismatch,
          `lines[${i}].invoicePaidQty`,
          `Invoiced paid qty (${l.invoicePaidQty}) deviates from invoiceable accepted GRN qty (${invoiceableCap}) by ${qtyDiff} (tolerance ${tolerancePolicy.qtyToleranceBaseUnits}).`,
        ),
      );
    }

    // Separate free-goods check (NEVER folded into paid qty)
    const freeDiff = l.invoiceFreeGoodsQty - l.acceptedGrnFreeGoodsQty;
    const absFreeDiff = freeDiff < 0n ? -freeDiff : freeDiff;
    totalFreeVar += absFreeDiff;
    if (freeDiff > 0n) {
      findings.push(
        finding(
          ProcurementErrorCode.ThreeWayQtyMismatch,
          `lines[${i}].invoiceFreeGoodsQty`,
          `Invoiced free goods (${l.invoiceFreeGoodsQty}) exceed received free goods (${l.acceptedGrnFreeGoodsQty}).`,
        ),
      );
    }

    // Exact decimal rate comparison
    const rateCmp = compareDecimalRateStrings(l.invoiceUnitRateDecimal, l.poUnitRateDecimal);
    if (rateCmp === null) {
      findings.push(
        finding(ProcurementErrorCode.MalformedInput, `lines[${i}].invoiceUnitRateDecimal`, 'Invalid exact decimal rate string.'),
      );
    } else if (rateCmp !== 0) {
      const priceDiff = l.invoiceLineNetPaisa - l.expectedLineNetPaisa;
      const absPriceDiff = priceDiff < 0n ? -priceDiff : priceDiff;
      totalPriceVar += absPriceDiff;
      if (absPriceDiff > tolerancePolicy.priceTolerancePaisa) {
        findings.push(
          finding(
            ProcurementErrorCode.ThreeWayPriceMismatch,
            `lines[${i}].invoiceUnitRateDecimal`,
            `Invoice rate "${l.invoiceUnitRateDecimal}" differs from PO rate "${l.poUnitRateDecimal}" (delta ${priceDiff} paisa, tolerance ${tolerancePolicy.priceTolerancePaisa}).`,
          ),
        );
      }
    }
  }

  const matchedExact = totalQtyVar === 0n && totalPriceVar === 0n && totalFreeVar === 0n && findings.length === 0;
  const matchedWithinTolerance = !matchedExact && findings.length === 0;

  return makeResult(
    Object.freeze({
      totalQtyVariance: asScaledQuantity(totalQtyVar),
      totalPriceVariancePaisa: totalPriceVar as PaisaAmount,
      totalFreeGoodsVariance: asScaledQuantity(totalFreeVar),
      matchedExact,
      matchedWithinTolerance,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 5. Unresolved OD-01–OD-10 Policy Inputs & Audit Envelope Validators
// ---------------------------------------------------------------------------

export function validateUnresolvedOdPolicyInputs(
  inputs: readonly UnresolvedPolicyInput[],
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const item = inputs[i];
    if (
      item.resolutionState === 'UNRESOLVED_OWNER_SIGN_OFF_REQUIRED' &&
      item.value !== null
    ) {
      findings.push(
        finding(
          ProcurementErrorCode.UnresolvedOwnerDecision,
          `inputs[${i}].value`,
          `Unresolved owner decision ${item.decisionId} cannot supply an active policy value without sign-off.`,
          ProcurementFindingSeverity.Error,
          item.decisionId,
        ),
      );
    }
    if (
      item.resolutionState === 'EXPLICIT_CALLER_SUPPLIED' &&
      (!item.signOffEvidenceRef || item.signOffEvidenceRef.trim().length === 0)
    ) {
      findings.push(
        finding(
          ProcurementErrorCode.UnresolvedOwnerDecision,
          `inputs[${i}].signOffEvidenceRef`,
          `Decision ${item.decisionId} marked EXPLICIT_CALLER_SUPPLIED requires signOffEvidenceRef.`,
          ProcurementFindingSeverity.Error,
          item.decisionId,
        ),
      );
    }
  }
  return makeResult(true, findings);
}

export function validateProcurementAuditEventEnvelope(
  envelope: ProcurementAuditEventEnvelope,
  expectedTenantId: TenantId,
): ProcurementValidationResult<true> {
  const findings: ProcurementFinding[] = [];
  if (envelope.sourceDomain !== DomainId.CoreDistribution) {
    findings.push(
      finding(ProcurementErrorCode.InvalidAuditEnvelope, 'sourceDomain', `Expected sourceDomain "${DomainId.CoreDistribution}".`),
    );
  }
  if (envelope.tenantId !== expectedTenantId) {
    findings.push(
      finding(ProcurementErrorCode.TenantMismatch, 'tenantId', 'Audit event tenant does not match expected tenant.'),
    );
  }
  for (const field of ['eventId', 'correlationId', 'idempotencyKey'] as const) {
    try {
      validateIdentifier(envelope[field], field);
    } catch {
      findings.push(finding(ProcurementErrorCode.InvalidAuditEnvelope, field, `Invalid or empty ${field}.`));
    }
  }
  const ts = parseStrictIsoTimestamp(envelope.occurredAt, 'occurredAt');
  if (!ts.valid) {
    findings.push(finding(ProcurementErrorCode.InvalidAuditEnvelope, 'occurredAt', ts.explanation));
  }
  if (envelope.payload.isPersisted !== false || envelope.payload.isOutboxGuaranteed !== false) {
    findings.push(
      finding(
        ProcurementErrorCode.InvalidAuditEnvelope,
        'payload',
        'P4.2 audit envelopes must not claim persistence or transactional outbox guarantees.',
      ),
    );
  }
  return makeResult(true, findings);
}

// Re-export unused-safe scale check helper reference for clarity
export { QUANTITY_SCALE_BIGINT };
