/**
 * DISTROVA — P4.12: Pure, Deterministic Procurement Cost Evidence Bridge &
 * P3.9.2 Snapshot Eligibility Validators.
 *
 * Schema Version: `p4.12.v1`
 *
 * - Pure TypeScript, deterministic, DB-agnostic, zero-float BigInt arithmetic.
 * - Reuses exact P3.9.2 `validateAndNormalizeCostEvidenceSnapshot`,
 *   `normalizePaisaEvidenceAmount`, `normalizeNeutralExactDecimalRate`,
 *   `COST_EVIDENCE_SCHEMA_VERSION`, `SUPPORTED_COST_CURRENCY`, `MAX_COST_PAISA`,
 *   `CostEvidenceAvailabilityState`, `TaxRecoverabilityStatus`.
 * - Reuses `addPaisa`, `asPaisa` (`./money.ts`), `MAX_INVENTORY_SCALED_QUANTITY`
 *   (`./inventory.ts`), `QUANTITY_SCALE` (`./constants.ts`),
 *   `validateBatchIdentifierStrict` (`./batchInventory.ts`),
 *   `FORBIDDEN_PROTOTYPE_KEYS`, `parseStrictIsoTimestamp`
 *   (`./inventoryEvidenceContracts.ts`), and `DISALLOWED_SUPPLIER_PII_FIELDS`
 *   (`./supplierIdentityContracts.ts`).
 * - ZERO valuation calculation, cost-layer creation, unit-cost rounding,
 *   allocation execution, financial reversals, AP/GL, or inventory posting.
 */

import { validateBatchIdentifierStrict } from './batchInventory.ts';
import { QUANTITY_SCALE } from './constants.ts';
import {
  COST_EVIDENCE_SCHEMA_VERSION,
  CostEvidenceAvailabilityState,
  MAX_COST_PAISA,
  SUPPORTED_COST_CURRENCY,
  TaxRecoverabilityStatus,
  normalizeNeutralExactDecimalRate,
  serializeCostEvidenceForJson,
  validateAndNormalizeCostEvidenceSnapshot,
  type CostEvidenceFinding,
  type CostEvidenceQualitySummary,
  type NormalizedCostEvidenceSnapshot,
  type SupportedCostCurrency,
} from './costEvidenceContracts.ts';
import { COSTING_POLICY_SCHEMA_VERSION } from './costingPolicyArchitecture.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { LANDED_COST_ALLOCATION_SCHEMA_VERSION } from './landedCostAllocation.ts';
import { addPaisa, asPaisa, serializePaisa, type PaisaAmount } from './money.ts';
import {
  COST_COMPONENT_TO_P39_MAPPING,
  CostBridgeErrorCode,
  CostBridgeSeverity,
  MAX_COST_BRIDGE_COLLECTION_SIZE,
  PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION,
  PROCUREMENT_COST_EVIDENCE_NON_CLAIMS,
  ProcurementCostComponentClass,
  type CostBridgeEligibilityOutcome,
  type CostBridgeFinding,
  type CostBridgeValidationResult,
  type CostBridgeValidationStatus,
  type CostEvidencePolicyVersionRef,
  type ExcludedCostComponentEvidence,
  type IncludedCostComponentSummary,
  type ProcurementCostBridgeRequest,
  type ProcurementCostBridgeSummary,
  type ProcurementCostComponentEvidence,
  type ProcurementCostComponentId,
  type ProcurementCostCorrectionRecord,
  type ProcurementCostEvidenceRecord,
  type RawEligibleMonetaryAggregation,
} from './procurementCostEvidenceContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers (Zero Float, Canonical UTF-16 Sort, Cycle Guard)
// ---------------------------------------------------------------------------

const MAX_SCAN_DEPTH = 14;
const MAX_SCAN_NODES = 6_000;

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: CostBridgeErrorCode,
  field: string,
  message: string,
  severity: CostBridgeSeverity = CostBridgeSeverity.Error,
  componentId: string | null = null,
): CostBridgeFinding {
  return Object.freeze({ code, severity, field, componentId, message });
}

function makeResult<T>(
  status: CostBridgeValidationStatus,
  value: T | null,
  findings: readonly CostBridgeFinding[],
): CostBridgeValidationResult<T> {
  const valid = status === 'VALID';
  return Object.freeze({
    valid,
    status,
    value,
    findings: Object.freeze([...findings]),
    contractVersion: PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION,
    nonClaims: PROCUREMENT_COST_EVIDENCE_NON_CLAIMS,
  });
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) deepFreeze(value[i], seen);
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key], seen);
    }
  }
  return Object.freeze(value);
}

/**
 * Deterministic canonical JSON serializer converting `bigint` to base-10 string
 * and sorting plain-object keys in canonical ASCII/UTF-16 order.
 */
export function serializeCostBridgeDeterministically(value: unknown): string {
  const normalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return node.toString(10);
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(normalize);
    const rec = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(rec).sort(cmpAscii)) {
      out[key] = normalize(rec[key]);
    }
    return out;
  };
  return JSON.stringify(serializeCostEvidenceForJson(normalize(value)));
}

/**
 * Structural hostile-input guard checking own `__proto__`/prototype-pollution
 * keys, disallowed supplier PII fields, circular references, getter/setter
 * accessors, depth limits, and node-count limits.
 */
export function detectCostBridgeHostileInput(
  root: unknown,
  path = 'input',
): CostBridgeFinding[] {
  const findings: CostBridgeFinding[] = [];
  const activeStack = new WeakSet<object>();
  let visitedNodes = 0;

  const walk = (node: unknown, currentPath: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    visitedNodes += 1;
    if (visitedNodes > MAX_SCAN_NODES) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.CollectionLimitExceeded,
          currentPath,
          `Input exceeds maximum scanned node bound (${MAX_SCAN_NODES}).`,
          CostBridgeSeverity.Critical,
        ),
      );
      return;
    }
    if (depth > MAX_SCAN_DEPTH) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.MalformedInput,
          currentPath,
          `Input exceeds maximum nesting depth (${MAX_SCAN_DEPTH}).`,
          CostBridgeSeverity.Critical,
        ),
      );
      return;
    }
    if (activeStack.has(node)) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.MalformedInput,
          currentPath,
          'Circular reference detected in cost bridge input.',
          CostBridgeSeverity.Critical,
        ),
      );
      return;
    }
    activeStack.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > MAX_COST_BRIDGE_COLLECTION_SIZE) {
          findings.push(
            makeFinding(
              CostBridgeErrorCode.CollectionLimitExceeded,
              currentPath,
              `Array length (${node.length}) exceeds MAX_COST_BRIDGE_COLLECTION_SIZE (${MAX_COST_BRIDGE_COLLECTION_SIZE}).`,
              CostBridgeSeverity.Critical,
            ),
          );
          return;
        }
        for (let i = 0; i < node.length; i += 1) {
          const desc = Object.getOwnPropertyDescriptor(node, String(i));
          if (desc && (desc.get || desc.set)) {
            findings.push(
              makeFinding(
                CostBridgeErrorCode.MalformedInput,
                `${currentPath}[${i}]`,
                'Accessor getter/setter forbidden on array element.',
                CostBridgeSeverity.Critical,
              ),
            );
            return;
          }
          walk(node[i], `${currentPath}[${i}]`, depth + 1);
        }
        return;
      }

      const proto = Object.getPrototypeOf(node);
      if (proto !== Object.prototype && proto !== null) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.MalformedInput,
            currentPath,
            'Non-plain object / class instance rejected in cost bridge input.',
            CostBridgeSeverity.Critical,
          ),
        );
        return;
      }

      const keys = Object.getOwnPropertyNames(node);
      if (keys.length > MAX_COST_BRIDGE_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.CollectionLimitExceeded,
            currentPath,
            `Object key count (${keys.length}) exceeds MAX_COST_BRIDGE_COLLECTION_SIZE (${MAX_COST_BRIDGE_COLLECTION_SIZE}).`,
            CostBridgeSeverity.Critical,
          ),
        );
        return;
      }
      for (const key of keys) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          findings.push(
            makeFinding(
              CostBridgeErrorCode.PrototypePollutionKey,
              `${currentPath}.${key}`,
              `Forbidden prototype-pollution key "${key}" detected.`,
              CostBridgeSeverity.Critical,
            ),
          );
          continue;
        }
        if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
          findings.push(
            makeFinding(
              CostBridgeErrorCode.DisallowedPiiField,
              `${currentPath}.${key}`,
              `Disallowed supplier PII field "${key}" rejected in cost bridge input.`,
              CostBridgeSeverity.Critical,
            ),
          );
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(node, key);
        if (!desc || desc.get || desc.set) {
          findings.push(
            makeFinding(
              CostBridgeErrorCode.MalformedInput,
              `${currentPath}.${key}`,
              `Accessor getter/setter property "${key}" forbidden.`,
              CostBridgeSeverity.Critical,
            ),
          );
          continue;
        }
        walk(desc.value, `${currentPath}.${key}`, depth + 1);
      }
    } finally {
      activeStack.delete(node);
    }
  };

  walk(root, path, 0);
  return findings;
}

function checkNonNegativeScaled(
  value: unknown,
  field: string,
  findings: CostBridgeFinding[],
): value is ScaledQuantity {
  if (typeof value !== 'bigint') {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidQuantityOrOverflow,
        field,
        `${field} must be a bigint ScaledQuantity.`,
      ),
    );
    return false;
  }
  if (value < 0n) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidQuantityOrOverflow,
        field,
        `${field} cannot be negative.`,
      ),
    );
    return false;
  }
  if (value > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidQuantityOrOverflow,
        field,
        `${field} exceeds MAX_INVENTORY_SCALED_QUANTITY.`,
      ),
    );
    return false;
  }
  return true;
}

function checkNonNegativePaisa(
  value: unknown,
  field: string,
  findings: CostBridgeFinding[],
  allowNegative = false,
): value is PaisaAmount {
  if (typeof value !== 'bigint') {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidMoneyOrOverflow,
        field,
        `${field} must be a bigint PaisaAmount.`,
      ),
    );
    return false;
  }
  if (!allowNegative && value < 0n) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidMoneyOrOverflow,
        field,
        `${field} cannot be negative.`,
      ),
    );
    return false;
  }
  if (value > MAX_COST_PAISA || value < -MAX_COST_PAISA) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidMoneyOrOverflow,
        field,
        `${field} exceeds MAX_COST_PAISA safe BIGINT bound.`,
      ),
    );
    return false;
  }
  return true;
}

function isDisputedMatchOutcome(outcome: string): boolean {
  return (
    outcome === 'DISPUTED' ||
    outcome === 'DUPLICATE_SUSPECTED' ||
    outcome === 'BLOCKED_MISSING_EVIDENCE'
  );
}

/**
 * Enforces P414-F01: conditional cost components require explicit owner
 * ratification (`isRatifiedByOwner === true`) AND a non-empty, non-whitespace
 * `ratificationEvidenceRef`. Missing, false, null, or malformed values fail
 * closed as `UNRESOLVED_POLICY_REQUIRED`.
 */
function hasVerifiedPolicyRatification(
  policyRef: CostEvidencePolicyVersionRef | null | undefined,
): boolean {
  return (
    policyRef !== null &&
    policyRef !== undefined &&
    policyRef.isRatifiedByOwner === true &&
    typeof policyRef.ratificationEvidenceRef === 'string' &&
    policyRef.ratificationEvidenceRef.trim().length > 0
  );
}

// ---------------------------------------------------------------------------
// 1. Append-Only Reconciliation & Correction Chain Validator
// ---------------------------------------------------------------------------

/**
 * Validates append-only correction/reconciliation records WITHOUT executing
 * financial reversals, inventory movements, or accounting adjustments.
 */
export function validateCostCorrectionChain(
  corrections: readonly ProcurementCostCorrectionRecord[],
  recordsById: ReadonlyMap<string, ProcurementCostEvidenceRecord>,
  trustedTenantId: string,
): CostBridgeValidationResult<readonly ProcurementCostCorrectionRecord[]> {
  const findings: CostBridgeFinding[] = [];
  const hostile = detectCostBridgeHostileInput(corrections, 'corrections');
  if (hostile.length > 0) {
    return makeResult<readonly ProcurementCostCorrectionRecord[]>('INVALID', null, hostile);
  }
  if (corrections.length > MAX_COST_BRIDGE_COLLECTION_SIZE) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.CollectionLimitExceeded,
        'corrections',
        `Correction count (${corrections.length}) exceeds MAX_COST_BRIDGE_COLLECTION_SIZE.`,
        CostBridgeSeverity.Critical,
      ),
    );
    return makeResult<readonly ProcurementCostCorrectionRecord[]>('INVALID', null, findings);
  }

  const seenCorrectionIds = new Set<string>();
  const seenIdempotencyKeys = new Set<string>();
  const supersededBy = new Map<string, string>();
  const validated: ProcurementCostCorrectionRecord[] = [];

  for (let i = 0; i < corrections.length; i += 1) {
    const corr = corrections[i];
    const base = `corrections[${i}]`;

    if (
      corr.isFinancialReversal !== false ||
      corr.isInventoryMovement !== false ||
      corr.isAccountingAdjustment !== false
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.ClaimedAuthorityForbidden,
          base,
          'Correction records cannot claim financial reversal, inventory movement, or accounting adjustment authority.',
          CostBridgeSeverity.Critical,
        ),
      );
      continue;
    }

    if (seenCorrectionIds.has(corr.correctionId)) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.DuplicateEvidenceOrReplay,
          `${base}.correctionId`,
          `Duplicate correctionId "${corr.correctionId}".`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }
    seenCorrectionIds.add(corr.correctionId);

    if (seenIdempotencyKeys.has(corr.idempotencyKey)) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.DuplicateEvidenceOrReplay,
          `${base}.idempotencyKey`,
          `Replayed correction idempotencyKey "${corr.idempotencyKey}".`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }
    seenIdempotencyKeys.add(corr.idempotencyKey);

    if (corr.tenantId !== trustedTenantId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.TenantMismatch,
          `${base}.tenantId`,
          `Correction tenantId "${corr.tenantId}" mismatches verified auth_token tenantId.`,
          CostBridgeSeverity.Critical,
        ),
      );
      continue;
    }

    if (corr.currency !== SUPPORTED_COST_CURRENCY) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.UnsupportedCurrency,
          `${base}.currency`,
          `Correction currency "${corr.currency}" is unsupported (only ${SUPPORTED_COST_CURRENCY}).`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }

    const orig = recordsById.get(corr.originalEvidenceId);
    if (!orig) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidCorrectionChain,
          `${base}.originalEvidenceId`,
          `Correction references missing originalEvidenceId "${corr.originalEvidenceId}".`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }

    if (
      orig.tenantId !== corr.tenantId ||
      orig.warehouseId !== corr.warehouseId ||
      orig.supplierId !== corr.supplierId ||
      orig.productId !== corr.productId
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidCorrectionChain,
          base,
          'Correction tenant/warehouse/supplier/product must match the original immutable evidence record.',
          CostBridgeSeverity.Critical,
        ),
      );
      continue;
    }

    if (corr.batchId !== null) {
      const batchCheck = validateBatchIdentifierStrict(corr.batchId, `${base}.batchId`);
      if (!batchCheck.valid) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.InvalidBatchIdentifier,
            `${base}.batchId`,
            batchCheck.message,
            CostBridgeSeverity.Error,
          ),
        );
        continue;
      }
      if (
        orig.quantityBasis.batchAllocations.length > 0 &&
        !orig.quantityBasis.batchAllocations.some((b) => b.batchId === corr.batchId)
      ) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.BatchMismatch,
            `${base}.batchId`,
            `Correction batchId "${corr.batchId}" is absent from original evidence batchAllocations.`,
            CostBridgeSeverity.Error,
          ),
        );
        continue;
      }
    }

    if (corr.supersedesEvidenceId !== null) {
      if (corr.supersedesEvidenceId === corr.originalEvidenceId && corr.correctionKind !== 'SUPERSEDED_EVIDENCE') {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.InvalidCorrectionChain,
            `${base}.supersedesEvidenceId`,
            `Self-superseding originalEvidenceId "${corr.originalEvidenceId}" is only permitted for correctionKind "SUPERSEDED_EVIDENCE".`,
            CostBridgeSeverity.Error,
          ),
        );
        continue;
      }
      if (supersededBy.has(corr.supersedesEvidenceId)) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.InvalidCorrectionChain,
            `${base}.supersedesEvidenceId`,
            `Evidence "${corr.supersedesEvidenceId}" is already superseded by "${supersededBy.get(corr.supersedesEvidenceId)}".`,
            CostBridgeSeverity.Error,
          ),
        );
        continue;
      }
      if (corr.supersedesEvidenceId === (corr.correctionId as unknown as string)) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.InvalidCorrectionChain,
            `${base}.supersedesEvidenceId`,
            'Self-supersession cycle rejected.',
            CostBridgeSeverity.Critical,
          ),
        );
        continue;
      }
      supersededBy.set(corr.supersedesEvidenceId, corr.correctionId);
    }

    const corrTs = parseStrictIsoTimestamp(corr.occurredAtIso, `${base}.occurredAtIso`);
    const origTs = parseStrictIsoTimestamp(orig.recordedAtIso, `${base}.original.recordedAtIso`);
    if (!corrTs.valid || !origTs.valid) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidTimestamp,
          `${base}.occurredAtIso`,
          'Correction or original timestamp is invalid ISO-8601.',
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }
    if (corrTs.value.epochMs < origTs.value.epochMs) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidCorrectionChain,
          `${base}.occurredAtIso`,
          'Correction timestamp cannot precede original evidence recordedAtIso.',
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }

    if (corr.deltaAmountPaisa !== null) {
      if (!checkNonNegativePaisa(corr.deltaAmountPaisa, `${base}.deltaAmountPaisa`, findings, true)) {
        continue;
      }
    }
    if (corr.deltaQuantity !== null && typeof corr.deltaQuantity !== 'bigint') {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidQuantityOrOverflow,
          `${base}.deltaQuantity`,
          `${base}.deltaQuantity must be a bigint ScaledQuantity when provided.`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }
    if (
      corr.deltaQuantity !== null &&
      (corr.deltaQuantity > MAX_INVENTORY_SCALED_QUANTITY ||
        corr.deltaQuantity < -MAX_INVENTORY_SCALED_QUANTITY)
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidQuantityOrOverflow,
          `${base}.deltaQuantity`,
          `${base}.deltaQuantity exceeds MAX_INVENTORY_SCALED_QUANTITY bound.`,
          CostBridgeSeverity.Error,
        ),
      );
      continue;
    }

    validated.push(deepFreeze(corr));
  }

  const hasErrors = findings.some(
    (f) => f.severity === CostBridgeSeverity.Error || f.severity === CostBridgeSeverity.Critical,
  );
  return makeResult(hasErrors ? 'INVALID' : 'VALID', hasErrors ? null : Object.freeze(validated), findings);
}

// ---------------------------------------------------------------------------
// 2. Primary P4.12 -> P3.9.2 Cost Evidence Bridge Validator
// ---------------------------------------------------------------------------

/**
 * Evaluates procurement cost evidence records, maps supported eligible items
 * into a candidate P3.9.2 snapshot validated directly by
 * `validateAndNormalizeCostEvidenceSnapshot`, isolates unsupported/disputed/
 * unratified components into explicit exclusions, and validates append-only
 * corrections.
 *
 * NEVER calculates valuation, allocates freight, values free goods, rounds unit
 * costs, creates cost layers, executes reversals, or resolves OD-01–OD-10.
 */
export function buildProcurementCostEvidenceBridge(
  request: ProcurementCostBridgeRequest,
): CostBridgeValidationResult<ProcurementCostBridgeSummary> {
  const findings: CostBridgeFinding[] = [];

  // 1. Structural hostile-input & PII guard
  const hostile = detectCostBridgeHostileInput(request, 'request');
  if (hostile.length > 0) {
    return makeResult<ProcurementCostBridgeSummary>('INVALID', null, hostile);
  }

  // 2. Trusted tenant context (`auth_token` ONLY)
  const ctx = request.trustedTenantContext;
  if (!ctx || ctx.source !== 'auth_token' || typeof ctx.tenantId !== 'string' || ctx.tenantId.trim().length === 0) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.UntrustedTenantContext,
        'request.trustedTenantContext',
        'Verified auth_token TenantContext is required; payload tenantId is never trusted.',
        CostBridgeSeverity.Critical,
      ),
    );
    return makeResult<ProcurementCostBridgeSummary>('BLOCKED', null, findings);
  }
  const trustedTenantId = ctx.tenantId;

  const refTs = parseStrictIsoTimestamp(request.referenceTimeIso, 'request.referenceTimeIso');
  if (!refTs.valid) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.InvalidTimestamp,
        'request.referenceTimeIso',
        refTs.explanation,
        CostBridgeSeverity.Error,
      ),
    );
    return makeResult<ProcurementCostBridgeSummary>('INVALID', null, findings);
  }

  if (!Array.isArray(request.records) || request.records.length === 0) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.MalformedInput,
        'request.records',
        'At least one procurement cost evidence record is required.',
        CostBridgeSeverity.Error,
      ),
    );
    return makeResult<ProcurementCostBridgeSummary>('INVALID', null, findings);
  }

  if (request.records.length > MAX_COST_BRIDGE_COLLECTION_SIZE) {
    findings.push(
      makeFinding(
        CostBridgeErrorCode.CollectionLimitExceeded,
        'request.records',
        `Record count (${request.records.length}) exceeds MAX_COST_BRIDGE_COLLECTION_SIZE.`,
        CostBridgeSeverity.Critical,
      ),
    );
    return makeResult<ProcurementCostBridgeSummary>('INVALID', null, findings);
  }

  // 3. Duplicate / replay tracking (strictly LOCAL_CALLER_SUPPLIED_ONLY)
  const seenEvidenceIds = new Set<string>();
  const seenIdempotencyKeys = new Set<string>();
  const seenComponentIds = new Set<string>();
  const recordsById = new Map<string, ProcurementCostEvidenceRecord>();
  const poRevisionSeen = new Map<string, string>();
  const poSupplierSeen = new Map<string, string>();
  const invoiceSupplierSeen = new Map<string, string>();
  const lineIdentitySeen = new Map<string, { supplierId: string; productId: string; baseUnitId: string }>();
  const invoiceGrnSeen = new Map<string, string>();

  const includedComponents: IncludedCostComponentSummary[] = [];
  const excludedComponents: ExcludedCostComponentEvidence[] = [];
  const unresolvedPolicyComponentIds: ProcurementCostComponentId[] = [];

  // Raw eligible totals (ONLY explicitly permitted PKR paisa totals — zero unit cost, zero allocation)
  let eligiblePurchaseTotal = asPaisa(0n);
  let eligibleDiscountTotal = asPaisa(0n);
  let eligibleFreightTotal = asPaisa(0n);
  let eligibleNonRecTaxTotal = asPaisa(0n);
  let freeGoodsQtyNotValued = asScaledQuantity(0n);

  // P3.9.2 candidate arrays
  const p39Invoices: Record<string, unknown>[] = [];
  const p39PurchaseLines: Record<string, unknown>[] = [];
  const p39Freight: Record<string, unknown>[] = [];
  const p39Discounts: Record<string, unknown>[] = [];
  const p39FreeGoods: Record<string, unknown>[] = [];
  const p39Taxes: Record<string, unknown>[] = [];
  const seenP39InvoiceIds = new Set<string>();

  let hasContradiction = false;
  let hasUnavailableHistory = false;
  let hasUnresolvedPolicy = false;
  let hasHardBlock = false;
  let primaryWarehouseId: string | null = null;

  for (let i = 0; i < request.records.length; i += 1) {
    const rec = request.records[i];
    const base = `records[${i}]`;

    // Claimed-authority forgery guard
    if (
      rec.isValuationResult !== false ||
      rec.isCostLayerCreated !== false ||
      rec.isFinancialRecognition !== false ||
      rec.isInventoryPosted !== false
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.ClaimedAuthorityForbidden,
          base,
          'Procurement cost evidence cannot claim valuation, cost-layer, financial-recognition, or inventory-posting authority.',
          CostBridgeSeverity.Critical,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    // Tenant isolation
    if (rec.tenantId !== trustedTenantId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.TenantMismatch,
          `${base}.tenantId`,
          `Record tenantId "${rec.tenantId}" does not match verified auth_token tenantId.`,
          CostBridgeSeverity.Critical,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    // Warehouse access grant (MW-GAP-10 fail-closed)
    const grant = request.warehouseAccessGrant;
    if (
      !grant ||
      grant.status !== 'explicit_allowlist' ||
      grant.tenantId !== trustedTenantId ||
      !grant.allowedWarehouseIds.includes(rec.warehouseId)
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.WarehouseAccessDenied,
          `${base}.warehouseId`,
          `Warehouse "${rec.warehouseId}" is not authorized by explicit WarehouseAccessGrant (MW-GAP-10).`,
          CostBridgeSeverity.Critical,
        ),
      );
      hasHardBlock = true;
      continue;
    }
    if (primaryWarehouseId === null) {
      primaryWarehouseId = rec.warehouseId;
    } else if (primaryWarehouseId !== rec.warehouseId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.WarehouseMismatch,
          `${base}.warehouseId`,
          `Bridge batch mixes warehouseId "${rec.warehouseId}" with "${primaryWarehouseId}".`,
          CostBridgeSeverity.Error,
        ),
      );
      hasContradiction = true;
      continue;
    }

    // Duplicate & replay checks (local caller-supplied only)
    if (seenEvidenceIds.has(rec.evidenceId) || seenIdempotencyKeys.has(rec.idempotencyKey)) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.DuplicateEvidenceOrReplay,
          `${base}.evidenceId`,
          `Duplicate evidenceId "${rec.evidenceId}" or replayed idempotencyKey "${rec.idempotencyKey}".`,
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
      continue;
    }
    seenEvidenceIds.add(rec.evidenceId);
    seenIdempotencyKeys.add(rec.idempotencyKey);
    recordsById.set(rec.evidenceId, rec);

    // Currency check (PKR only; zero FX invention)
    if (rec.currency !== SUPPORTED_COST_CURRENCY) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.UnsupportedCurrency,
          `${base}.currency`,
          `Unsupported currency "${rec.currency}"; only "${SUPPORTED_COST_CURRENCY}" is verified without FX conversion.`,
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    // Policy version & schema alignment checks
    if (
      rec.policyRef.p392SchemaVersion !== COST_EVIDENCE_SCHEMA_VERSION ||
      rec.policyRef.p393SchemaVersion !== LANDED_COST_ALLOCATION_SCHEMA_VERSION ||
      rec.policyRef.p394SchemaVersion !== COSTING_POLICY_SCHEMA_VERSION ||
      rec.policyRef.policyVersion !== request.expectedActivePolicyVersion ||
      rec.policyRef.policyVersion !== rec.policyRef.expectedActivePolicyVersion
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.StalePolicyVersion,
          `${base}.policyRef`,
          `Stale or mismatched policy/schema version "${rec.policyRef.policyVersion}" (expected "${request.expectedActivePolicyVersion}").`,
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    // Timestamps validation
    const obsTs = parseStrictIsoTimestamp(rec.observedAtIso, `${base}.observedAtIso`);
    const effTs = parseStrictIsoTimestamp(rec.effectiveAtIso, `${base}.effectiveAtIso`);
    const recTs = parseStrictIsoTimestamp(rec.recordedAtIso, `${base}.recordedAtIso`);
    if (!obsTs.valid || !effTs.valid || !recTs.valid) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvalidTimestamp,
          base,
          'Invalid ISO-8601 observedAt/effectiveAt/recordedAt timestamp on cost evidence record.',
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    // Contradictory PO revision check
    const expectedPoRev = request.expectedPoRevisionsByOrder[rec.trace.purchaseOrderId];
    if (expectedPoRev && rec.trace.poRevisionId !== expectedPoRev) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.PoRevisionContradiction,
          `${base}.trace.poRevisionId`,
          `PO "${rec.trace.purchaseOrderId}" references revision "${rec.trace.poRevisionId}", contradicting expected "${expectedPoRev}".`,
          CostBridgeSeverity.Error,
        ),
      );
      hasContradiction = true;
      continue;
    }
    const prevPoRev = poRevisionSeen.get(rec.trace.purchaseOrderId);
    if (prevPoRev && prevPoRev !== rec.trace.poRevisionId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.PoRevisionContradiction,
          `${base}.trace.poRevisionId`,
          `Contradictory PO revisions ("${prevPoRev}" vs "${rec.trace.poRevisionId}") for PO "${rec.trace.purchaseOrderId}".`,
          CostBridgeSeverity.Error,
        ),
      );
      hasContradiction = true;
      continue;
    }
    poRevisionSeen.set(rec.trace.purchaseOrderId, rec.trace.poRevisionId);

    // Invoice <-> GRN binding consistency
    const invLineKey = `${rec.trace.supplierInvoiceId}::${rec.trace.supplierInvoiceLineId}`;
    const poLineKey = `${rec.trace.purchaseOrderId}::${rec.trace.purchaseOrderLineId}`;
    const grnLineKey = `${rec.trace.goodsReceiptId}::${rec.trace.goodsReceiptLineId}`;
    const prevPoSupplier = poSupplierSeen.get(rec.trace.purchaseOrderId);
    if (prevPoSupplier && prevPoSupplier !== rec.supplierId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.SupplierMismatch,
          `${base}.supplierId`,
          `PO "${rec.trace.purchaseOrderId}" binds to conflicting supplierId values ("${prevPoSupplier}" vs "${rec.supplierId}").`,
          CostBridgeSeverity.Critical,
        ),
      );
      hasContradiction = true;
      continue;
    }
    poSupplierSeen.set(rec.trace.purchaseOrderId, rec.supplierId);

    const prevInvSupplier = invoiceSupplierSeen.get(rec.trace.supplierInvoiceId);
    if (prevInvSupplier && prevInvSupplier !== rec.supplierId) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.SupplierMismatch,
          `${base}.supplierId`,
          `Invoice "${rec.trace.supplierInvoiceId}" binds to conflicting supplierId values ("${prevInvSupplier}" vs "${rec.supplierId}").`,
          CostBridgeSeverity.Critical,
        ),
      );
      hasContradiction = true;
      continue;
    }
    invoiceSupplierSeen.set(rec.trace.supplierInvoiceId, rec.supplierId);

    const prevLineId = lineIdentitySeen.get(invLineKey) ?? lineIdentitySeen.get(poLineKey);
    if (prevLineId) {
      if (prevLineId.supplierId !== rec.supplierId) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.SupplierMismatch,
            `${base}.supplierId`,
            `Conflicting supplierId ("${prevLineId.supplierId}" vs "${rec.supplierId}") for line binding.`,
            CostBridgeSeverity.Critical,
          ),
        );
        hasContradiction = true;
        continue;
      }
      if (prevLineId.productId !== rec.productId) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.ProductMismatch,
            `${base}.productId`,
            `Conflicting productId ("${prevLineId.productId}" vs "${rec.productId}") for line binding.`,
            CostBridgeSeverity.Error,
          ),
        );
        hasContradiction = true;
        continue;
      }
      if (prevLineId.baseUnitId !== rec.quantityBasis.baseUnitId) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.UnitMismatch,
            `${base}.quantityBasis.baseUnitId`,
            `Conflicting baseUnitId ("${prevLineId.baseUnitId}" vs "${rec.quantityBasis.baseUnitId}") for line binding.`,
            CostBridgeSeverity.Error,
          ),
        );
        hasContradiction = true;
        continue;
      }
    }
    const lineIdentity = {
      supplierId: rec.supplierId,
      productId: rec.productId,
      baseUnitId: rec.quantityBasis.baseUnitId,
    };
    lineIdentitySeen.set(invLineKey, lineIdentity);
    lineIdentitySeen.set(poLineKey, lineIdentity);

    const prevGrnKey = invoiceGrnSeen.get(invLineKey);
    if (prevGrnKey && prevGrnKey !== grnLineKey) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.InvoiceGrnMismatch,
          `${base}.trace`,
          `Invoice line "${invLineKey}" binds to conflicting GRN lines ("${prevGrnKey}" vs "${grnLineKey}").`,
          CostBridgeSeverity.Error,
        ),
      );
      hasContradiction = true;
      continue;
    }
    invoiceGrnSeen.set(invLineKey, grnLineKey);

    // Disputed invoice treated as matched guard
    if (
      rec.invoiceEvidenceState === 'disputed' ||
      isDisputedMatchOutcome(rec.invoiceMatchOutcome)
    ) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.DisputedInvoiceTreatedAsMatched,
          `${base}.invoiceMatchOutcome`,
          `Invoice "${rec.trace.supplierInvoiceId}" has outcome "${rec.invoiceMatchOutcome}" / state "${rec.invoiceEvidenceState}" and cannot enter P3.9.2 cost evidence as matched.`,
          CostBridgeSeverity.Error,
        ),
      );
      for (const comp of rec.components) {
        excludedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            reasonCode: CostBridgeErrorCode.DisputedInvoiceTreatedAsMatched,
            treatmentStatus: comp.treatmentDecision,
            explanation: `Excluded due to invoice match outcome "${rec.invoiceMatchOutcome}" / state "${rec.invoiceEvidenceState}".`,
          }),
        );
      }
      hasHardBlock = true;
      continue;
    }

    if (rec.invoiceMatchOutcome === 'UNRESOLVED_POLICY_REQUIRED') {
      hasUnresolvedPolicy = true;
      findings.push(
        makeFinding(
          CostBridgeErrorCode.UnresolvedTreatmentPolicy,
          `${base}.invoiceMatchOutcome`,
          'Invoice match outcome is UNRESOLVED_POLICY_REQUIRED.',
          CostBridgeSeverity.Warning,
        ),
      );
    }

    // Quantity basis validation (no float, overflow-safe, unaccepted qty blocked, null history never 0n)
    const qb = rec.quantityBasis;
    const qtyOk =
      checkNonNegativeScaled(qb.purchasedQty, `${base}.quantityBasis.purchasedQty`, findings) &&
      checkNonNegativeScaled(qb.acceptedQty, `${base}.quantityBasis.acceptedQty`, findings) &&
      checkNonNegativeScaled(qb.freeGoodsQty, `${base}.quantityBasis.freeGoodsQty`, findings) &&
      checkNonNegativeScaled(qb.rejectedQty, `${base}.quantityBasis.rejectedQty`, findings) &&
      checkNonNegativeScaled(qb.damagedQty, `${base}.quantityBasis.damagedQty`, findings) &&
      checkNonNegativeScaled(
        qb.claimedCostBearingQty,
        `${base}.quantityBasis.claimedCostBearingQty`,
        findings,
      );
    if (!qtyOk) {
      hasHardBlock = true;
      continue;
    }

    if (qb.claimedCostBearingQty > qb.acceptedQty) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.UnacceptedQuantityIncluded,
          `${base}.quantityBasis.claimedCostBearingQty`,
          `Claimed cost-bearing qty (${qb.claimedCostBearingQty}) exceeds accepted GRN qty (${qb.acceptedQty}); rejected/damaged/unaccepted stock cannot enter cost evidence.`,
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
      continue;
    }

    if (!qb.allocationHistoryAvailable || qb.priorAllocatedQty === null) {
      hasUnavailableHistory = true;
      findings.push(
        makeFinding(
          CostBridgeErrorCode.MissingAllocationHistory,
          `${base}.quantityBasis.priorAllocatedQty`,
          'Allocation history is unavailable (null priorAllocatedQty is never coerced to 0n).',
          CostBridgeSeverity.Warning,
        ),
      );
      continue;
    }

    if (!checkNonNegativeScaled(qb.priorAllocatedQty, `${base}.quantityBasis.priorAllocatedQty`, findings)) {
      hasHardBlock = true;
      continue;
    }

    // Batch-level validation
    let batchInvalid = false;
    let sumBatchAccepted = 0n;
    const seenBatchIds = new Set<string>();
    for (let b = 0; b < qb.batchAllocations.length; b += 1) {
      const ba = qb.batchAllocations[b];
      const bv = validateBatchIdentifierStrict(ba.batchId, `${base}.quantityBasis.batchAllocations[${b}].batchId`);
      if (!bv.valid) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.InvalidBatchIdentifier,
            `${base}.quantityBasis.batchAllocations[${b}].batchId`,
            bv.message,
            CostBridgeSeverity.Error,
          ),
        );
        batchInvalid = true;
        break;
      }
      if (seenBatchIds.has(ba.batchId)) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.DuplicateEvidenceOrReplay,
            `${base}.quantityBasis.batchAllocations[${b}].batchId`,
            `Duplicate batchId "${ba.batchId}" in batchAllocations.`,
            CostBridgeSeverity.Error,
          ),
        );
        batchInvalid = true;
        break;
      }
      seenBatchIds.add(ba.batchId);
      if (
        !checkNonNegativeScaled(ba.acceptedQty, `${base}.batchAllocations[${b}].acceptedQty`, findings) ||
        !checkNonNegativeScaled(ba.freeGoodsQty, `${base}.batchAllocations[${b}].freeGoodsQty`, findings) ||
        !checkNonNegativeScaled(ba.rejectedQty, `${base}.batchAllocations[${b}].rejectedQty`, findings) ||
        !checkNonNegativeScaled(ba.damagedQty, `${base}.batchAllocations[${b}].damagedQty`, findings)
      ) {
        batchInvalid = true;
        break;
      }
      sumBatchAccepted += ba.acceptedQty;
    }
    if (batchInvalid) {
      hasHardBlock = true;
      continue;
    }
    if (qb.batchAllocations.length > 0 && sumBatchAccepted !== qb.acceptedQty) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.BatchMismatch,
          `${base}.quantityBasis.batchAllocations`,
          `Sum of batch acceptedQty (${sumBatchAccepted}) does not equal line acceptedQty (${qb.acceptedQty}).`,
          CostBridgeSeverity.Error,
        ),
      );
      hasContradiction = true;
      continue;
    }

    const firstBatchId =
      qb.batchAllocations.length > 0 ? qb.batchAllocations[0].batchId : null;
    const p39SourceBase = {
      sourceSystem: 'distrova_p4_procurement_bridge',
      sourceRevision: rec.trace.poRevisionId,
      tenantId: trustedTenantId,
      observedAt: rec.observedAtIso,
      effectiveAt: rec.effectiveAtIso,
      recordedAt: rec.recordedAtIso,
    };

    const invoiceRefId = rec.trace.supplierInvoiceId;
    const purchaseLineId = rec.trace.supplierInvoiceLineId;
    const linkedInvoiceIdsForLine = [invoiceRefId];
    const linkedPurchaseLineIdsForLine = [purchaseLineId];
    let hasEligiblePurchaseLine = false;
    let freeGoodsCountedForRecord = false;

    // 4. Component classification, exclusion & P3.9.2 mapping
    for (let c = 0; c < rec.components.length; c += 1) {
      const comp: ProcurementCostComponentEvidence = rec.components[c];
      const cBase = `${base}.components[${c}]`;

      if (seenComponentIds.has(comp.componentId)) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.DuplicateEvidenceOrReplay,
            `${cBase}.componentId`,
            `Duplicate componentId "${comp.componentId}".`,
            CostBridgeSeverity.Error,
            comp.componentId,
          ),
        );
        hasHardBlock = true;
        continue;
      }
      seenComponentIds.add(comp.componentId);

      if (comp.currency !== SUPPORTED_COST_CURRENCY) {
        findings.push(
          makeFinding(
            CostBridgeErrorCode.CurrencyMismatch,
            `${cBase}.currency`,
            `Component currency "${comp.currency}" mismatches "${SUPPORTED_COST_CURRENCY}".`,
            CostBridgeSeverity.Error,
            comp.componentId,
          ),
        );
        excludedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            reasonCode: CostBridgeErrorCode.CurrencyMismatch,
            treatmentStatus: comp.treatmentDecision,
            explanation: `Unsupported or mismatched currency "${comp.currency}".`,
          }),
        );
        hasHardBlock = true;
        continue;
      }

      if (comp.extendedAmountPaisa !== null) {
        if (
          !checkNonNegativePaisa(
            comp.extendedAmountPaisa,
            `${cBase}.extendedAmountPaisa`,
            findings,
            false,
          )
        ) {
          hasHardBlock = true;
          continue;
        }
      }

      if (comp.unitOrRateDecimal !== null) {
        const rateCheck = normalizeNeutralExactDecimalRate(comp.unitOrRateDecimal.raw, {
          allowNegative: false,
          fieldName: `${cBase}.unitOrRateDecimal`,
        });
        if (!rateCheck.valid) {
          findings.push(
            makeFinding(
              CostBridgeErrorCode.InvalidDecimalRate,
              `${cBase}.unitOrRateDecimal`,
              rateCheck.explanation,
              CostBridgeSeverity.Error,
              comp.componentId,
            ),
          );
          hasHardBlock = true;
          continue;
        }
      }

      // Disputed component exclusion
      if (comp.isDisputed) {
        excludedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            reasonCode: CostBridgeErrorCode.DisputedInvoiceTreatedAsMatched,
            treatmentStatus: comp.treatmentDecision,
            explanation: 'Disputed cost component excluded from P3.9.2 cost evidence.',
          }),
        );
        findings.push(
          makeFinding(
            CostBridgeErrorCode.DisputedInvoiceTreatedAsMatched,
            cBase,
            `Disputed component "${comp.componentId}" excluded.`,
            CostBridgeSeverity.Warning,
            comp.componentId,
          ),
        );
        continue;
      }

      const mapping = COST_COMPONENT_TO_P39_MAPPING[comp.componentClass];

      // Unsupported direct P3.9.2 categories (credit notes, unallocated/disputed)
      if (!mapping.supportedInP392Snapshot || mapping.p392Category === null) {
        excludedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            reasonCode: CostBridgeErrorCode.UnsupportedP39Component,
            treatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
            explanation: mapping.boundaryNotes,
          }),
        );
        unresolvedPolicyComponentIds.push(comp.componentId);
        hasUnresolvedPolicy = true;
        findings.push(
          makeFinding(
            CostBridgeErrorCode.UnsupportedP39Component,
            cBase,
            mapping.boundaryNotes,
            CostBridgeSeverity.Warning,
            comp.componentId,
          ),
        );
        continue;
      }

      // Component-specific policy gates (never invent defaults for OD-04 / OD-05 / OD-06)
      if (comp.componentClass === ProcurementCostComponentClass.PurchasePrice) {
        if (comp.availability !== CostEvidenceAvailabilityState.Present || comp.extendedAmountPaisa === null) {
          excludedComponents.push(
            Object.freeze({
              evidenceId: rec.evidenceId,
              componentId: comp.componentId,
              componentClass: comp.componentClass,
              reasonCode: CostBridgeErrorCode.MalformedInput,
              treatmentStatus: comp.treatmentDecision,
              explanation: 'Purchase price requires PRESENT integer paisa extended amount.',
            }),
          );
          continue;
        }
        hasEligiblePurchaseLine = true;
        eligiblePurchaseTotal = addPaisa(eligiblePurchaseTotal, comp.extendedAmountPaisa);

        p39PurchaseLines.push({
          lineId: purchaseLineId,
          supplierInvoiceRefId: invoiceRefId,
          supplierId: rec.supplierId,
          linkage: {
            productId: rec.productId,
            baseUnitId: qb.baseUnitId,
            batchId: firstBatchId,
            warehouseId: rec.warehouseId,
            inventoryTransactionId: null,
            stockMovementId: null,
          },
          currency: SUPPORTED_COST_CURRENCY,
          paidQuantity: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { scaledInteger: qb.claimedCostBearingQty.toString(10), scale: QUANTITY_SCALE },
          },
          extendedLineAmount: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { paisaInteger: serializePaisa(comp.extendedAmountPaisa), currency: SUPPORTED_COST_CURRENCY },
          },
          unitCostRate:
            comp.unitOrRateDecimal !== null
              ? { availability: CostEvidenceAvailabilityState.Present, value: comp.unitOrRateDecimal.raw }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          source: {
            ...p39SourceBase,
            sourceRefId: comp.componentId,
            condition: comp.condition,
          },
        });

        includedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            p392Category: mapping.p392Category,
            currency: SUPPORTED_COST_CURRENCY,
            extendedAmountPaisa: comp.extendedAmountPaisa,
            trace: rec.trace,
          }),
        );
      } else if (comp.componentClass === ProcurementCostComponentClass.DiscountOrRebate) {
        if (
          comp.discountTiming !== 'ON_INVOICE' ||
          !comp.discountVerifiedByPo ||
          comp.treatmentDecision === 'UNRESOLVED_POLICY_REQUIRED' ||
          comp.treatmentPolicyRef === null ||
          !hasVerifiedPolicyRatification(rec.policyRef)
        ) {
          excludedComponents.push(
            Object.freeze({
              evidenceId: rec.evidenceId,
              componentId: comp.componentId,
              componentClass: comp.componentClass,
              reasonCode: CostBridgeErrorCode.UnresolvedTreatmentPolicy,
              treatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
              explanation:
                'Discount/rebate requires PO verification, ON_INVOICE timing, and explicit ratified policy reference (OD-04/OD-05).',
            }),
          );
          unresolvedPolicyComponentIds.push(comp.componentId);
          hasUnresolvedPolicy = true;
          findings.push(
            makeFinding(
              CostBridgeErrorCode.UnresolvedTreatmentPolicy,
              cBase,
              'Discount/rebate treatment unresolved; returning UNRESOLVED_POLICY_REQUIRED.',
              CostBridgeSeverity.Warning,
              comp.componentId,
            ),
          );
          continue;
        }
        if (comp.extendedAmountPaisa !== null) {
          eligibleDiscountTotal = addPaisa(eligibleDiscountTotal, comp.extendedAmountPaisa);
        }
        p39Discounts.push({
          discountId: comp.componentId,
          discountKind: comp.discountKind ?? 'on_invoice_trade_discount',
          timing: 'ON_INVOICE',
          currency: SUPPORTED_COST_CURRENCY,
          amount:
            comp.extendedAmountPaisa !== null
              ? {
                  availability: CostEvidenceAvailabilityState.Present,
                  value: { paisaInteger: serializePaisa(comp.extendedAmountPaisa), currency: SUPPORTED_COST_CURRENCY },
                }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          rateRaw:
            comp.unitOrRateDecimal !== null
              ? { availability: CostEvidenceAvailabilityState.Present, value: comp.unitOrRateDecimal.raw }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          linkedInvoiceRefIds: linkedInvoiceIdsForLine,
          linkedPurchaseLineIds: linkedPurchaseLineIdsForLine,
          supplierId: rec.supplierId,
          warehouseId: rec.warehouseId,
          source: {
            ...p39SourceBase,
            sourceRefId: comp.componentId,
            condition: comp.condition,
          },
        });
        includedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            p392Category: mapping.p392Category,
            currency: SUPPORTED_COST_CURRENCY,
            extendedAmountPaisa: comp.extendedAmountPaisa,
            trace: rec.trace,
          }),
        );
      } else if (comp.componentClass === ProcurementCostComponentClass.FreeGoodsEvidence) {
        // OD-05 permanently unresolved: record in P3.9.2 with UNCONFIGURED_POLICY, NEVER value it
        if (!freeGoodsCountedForRecord) {
          freeGoodsQtyNotValued = asScaledQuantity(freeGoodsQtyNotValued + qb.freeGoodsQty);
          freeGoodsCountedForRecord = true;
        }
        unresolvedPolicyComponentIds.push(comp.componentId);
        hasUnresolvedPolicy = true;
        findings.push(
          makeFinding(
            CostBridgeErrorCode.UnconfiguredFreeGoodsPolicy,
            cBase,
            'Free-goods scheme emitted as UNCONFIGURED_POLICY evidence only; valuation treatment unresolved (OD-05).',
            CostBridgeSeverity.Warning,
            comp.componentId,
          ),
        );
        p39FreeGoods.push({
          schemeId: comp.componentId,
          schemeRefCode: comp.schemeRefCode,
          linkage: {
            productId: rec.productId,
            baseUnitId: qb.baseUnitId,
            batchId: firstBatchId,
            warehouseId: rec.warehouseId,
            inventoryTransactionId: null,
            stockMovementId: null,
          },
          freeQuantity: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { scaledInteger: qb.freeGoodsQty.toString(10), scale: QUANTITY_SCALE },
          },
          triggerPaidQuantity: {
            availability: CostEvidenceAvailabilityState.Present,
            value: { scaledInteger: qb.claimedCostBearingQty.toString(10), scale: QUANTITY_SCALE },
          },
          linkedPurchaseLineIds: linkedPurchaseLineIdsForLine,
          source: {
            ...p39SourceBase,
            sourceRefId: comp.componentId,
            condition: comp.condition,
          },
        });
        excludedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            reasonCode: CostBridgeErrorCode.UnconfiguredFreeGoodsPolicy,
            treatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
            explanation: 'Free goods are never valued or allocated without ratified OD-05.',
          }),
        );
      } else if (comp.componentClass === ProcurementCostComponentClass.FreightAndHandling) {
        if (
          comp.treatmentDecision === 'UNRESOLVED_POLICY_REQUIRED' ||
          comp.treatmentPolicyRef === null ||
          !rec.policyRef.landedCostCapitalizationPolicyRef ||
          !hasVerifiedPolicyRatification(rec.policyRef)
        ) {
          excludedComponents.push(
            Object.freeze({
              evidenceId: rec.evidenceId,
              componentId: comp.componentId,
              componentClass: comp.componentClass,
              reasonCode: CostBridgeErrorCode.UnresolvedTreatmentPolicy,
              treatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
              explanation: 'Freight capitalization and allocation basis require ratified OD-04 policy.',
            }),
          );
          unresolvedPolicyComponentIds.push(comp.componentId);
          hasUnresolvedPolicy = true;
          findings.push(
            makeFinding(
              CostBridgeErrorCode.UnresolvedTreatmentPolicy,
              cBase,
              'Freight/handling capitalization unresolved; returning UNRESOLVED_POLICY_REQUIRED.',
              CostBridgeSeverity.Warning,
              comp.componentId,
            ),
          );
          continue;
        }
        if (comp.extendedAmountPaisa !== null) {
          eligibleFreightTotal = addPaisa(eligibleFreightTotal, comp.extendedAmountPaisa);
        }
        p39Freight.push({
          componentId: comp.componentId,
          componentKind: comp.freightKind ?? 'freight',
          currency: SUPPORTED_COST_CURRENCY,
          amount:
            comp.extendedAmountPaisa !== null
              ? {
                  availability: CostEvidenceAvailabilityState.Present,
                  value: { paisaInteger: serializePaisa(comp.extendedAmountPaisa), currency: SUPPORTED_COST_CURRENCY },
                }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          linkedInvoiceRefIds: linkedInvoiceIdsForLine,
          linkedPurchaseLineIds: linkedPurchaseLineIdsForLine,
          warehouseId: rec.warehouseId,
          source: {
            ...p39SourceBase,
            sourceRefId: comp.componentId,
            condition: comp.condition,
          },
        });
        includedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            p392Category: mapping.p392Category,
            currency: SUPPORTED_COST_CURRENCY,
            extendedAmountPaisa: comp.extendedAmountPaisa,
            trace: rec.trace,
          }),
        );
      } else if (comp.componentClass === ProcurementCostComponentClass.TaxDeclaration) {
        if (
          comp.taxRecoverabilityStatus === null ||
          comp.taxRecoverabilityStatus === TaxRecoverabilityStatus.Unknown ||
          comp.taxRecoverabilityStatus === TaxRecoverabilityStatus.NotProvided ||
          comp.treatmentDecision === 'UNRESOLVED_POLICY_REQUIRED' ||
          comp.treatmentPolicyRef === null ||
          !hasVerifiedPolicyRatification(rec.policyRef)
        ) {
          excludedComponents.push(
            Object.freeze({
              evidenceId: rec.evidenceId,
              componentId: comp.componentId,
              componentClass: comp.componentClass,
              reasonCode: CostBridgeErrorCode.UnknownTaxRecoverability,
              treatmentStatus: 'UNRESOLVED_POLICY_REQUIRED',
              explanation:
                'Tax recoverability/capitalization is never inferred; requires explicit status and ratified OD-06 policy.',
            }),
          );
          unresolvedPolicyComponentIds.push(comp.componentId);
          hasUnresolvedPolicy = true;
          findings.push(
            makeFinding(
              CostBridgeErrorCode.UnknownTaxRecoverability,
              cBase,
              'Tax recoverability unresolved; returning UNRESOLVED_POLICY_REQUIRED.',
              CostBridgeSeverity.Warning,
              comp.componentId,
            ),
          );
          continue;
        }
        if (
          comp.taxRecoverabilityStatus === TaxRecoverabilityStatus.NonRecoverable &&
          comp.extendedAmountPaisa !== null
        ) {
          eligibleNonRecTaxTotal = addPaisa(eligibleNonRecTaxTotal, comp.extendedAmountPaisa);
        }
        p39Taxes.push({
          taxComponentId: comp.componentId,
          taxKind: comp.taxKind ?? 'gst',
          currency: SUPPORTED_COST_CURRENCY,
          amount:
            comp.extendedAmountPaisa !== null
              ? {
                  availability: CostEvidenceAvailabilityState.Present,
                  value: { paisaInteger: serializePaisa(comp.extendedAmountPaisa), currency: SUPPORTED_COST_CURRENCY },
                }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          rateRaw:
            comp.unitOrRateDecimal !== null
              ? { availability: CostEvidenceAvailabilityState.Present, value: comp.unitOrRateDecimal.raw }
              : { availability: CostEvidenceAvailabilityState.NotProvided, value: null },
          recoverabilityStatus: comp.taxRecoverabilityStatus,
          authorityOrRuleRef: comp.treatmentPolicyRef,
          linkedInvoiceRefIds: linkedInvoiceIdsForLine,
          linkedPurchaseLineIds: linkedPurchaseLineIdsForLine,
          warehouseId: rec.warehouseId,
          source: {
            ...p39SourceBase,
            sourceRefId: comp.componentId,
            condition: comp.condition,
          },
        });
        includedComponents.push(
          Object.freeze({
            evidenceId: rec.evidenceId,
            componentId: comp.componentId,
            componentClass: comp.componentClass,
            p392Category: mapping.p392Category,
            currency: SUPPORTED_COST_CURRENCY,
            extendedAmountPaisa: comp.extendedAmountPaisa,
            trace: rec.trace,
          }),
        );
      }
    }

    if (hasEligiblePurchaseLine && !seenP39InvoiceIds.has(invoiceRefId)) {
      seenP39InvoiceIds.add(invoiceRefId);
      const purchaseTotalForInv = rec.components
        .filter(
          (c: ProcurementCostComponentEvidence) =>
            c.componentClass === ProcurementCostComponentClass.PurchasePrice &&
            !c.isDisputed &&
            c.availability === CostEvidenceAvailabilityState.Present &&
            c.currency === SUPPORTED_COST_CURRENCY &&
            c.extendedAmountPaisa !== null,
        )
        .reduce((acc: PaisaAmount, c: ProcurementCostComponentEvidence) => addPaisa(acc, c.extendedAmountPaisa!), asPaisa(0n));
      p39Invoices.push({
        invoiceRefId,
        supplierId: rec.supplierId,
        invoiceNumber: invoiceRefId,
        invoiceDate: rec.effectiveAtIso.slice(0, 10),
        currency: SUPPORTED_COST_CURRENCY,
        totalAmount: {
          availability: CostEvidenceAvailabilityState.Present,
          value: { paisaInteger: serializePaisa(purchaseTotalForInv), currency: SUPPORTED_COST_CURRENCY },
        },
        warehouseId: rec.warehouseId,
        source: {
          ...p39SourceBase,
          sourceRefId: `inv-${invoiceRefId}`,
          condition: 'VERIFIED',
        },
      });
    }
  }

  // 5. Validate append-only correction chain
  const corrRes = validateCostCorrectionChain(request.corrections, recordsById, trustedTenantId);
  if (!corrRes.valid) {
    findings.push(...corrRes.findings);
    hasHardBlock = true;
  }

  // 6. Delegate directly to existing P3.9.2 validator if any eligible records exist
  let p39Snapshot: NormalizedCostEvidenceSnapshot | null = null;
  let p39Quality: CostEvidenceQualitySummary | null = null;
  let p39Findings: readonly CostEvidenceFinding[] = Object.freeze([]);

  const totalP39Records =
    p39Invoices.length +
    p39PurchaseLines.length +
    p39Freight.length +
    p39Discounts.length +
    p39FreeGoods.length +
    p39Taxes.length;

  if (totalP39Records > 0 && primaryWarehouseId !== null && !hasHardBlock && !hasContradiction) {
    const rawP39Snapshot = {
      schemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
      snapshotId: `p412-${request.bridgeRunId}`,
      tenantId: trustedTenantId,
      currency: SUPPORTED_COST_CURRENCY,
      warehouseId: primaryWarehouseId,
      capturedAt: request.referenceTimeIso,
      supplierInvoices: p39Invoices,
      purchaseLines: p39PurchaseLines,
      freightHandling: p39Freight,
      discountsRebates: p39Discounts,
      freeGoodsSchemes: p39FreeGoods,
      taxComponents: p39Taxes,
    };

    const p39Res = validateAndNormalizeCostEvidenceSnapshot(rawP39Snapshot, {
      trustedTenantContext: request.trustedTenantContext,
      warehouseAccessGrant: request.warehouseAccessGrant,
      referenceTime: request.referenceTimeIso,
      maxAgeMs: request.maxAgeMs,
    });
    p39Snapshot = p39Res.snapshot;
    p39Quality = p39Res.quality;
    p39Findings = p39Res.findings;

    if (!p39Res.ok) {
      findings.push(
        makeFinding(
          CostBridgeErrorCode.P39SnapshotValidationFailed,
          'p39Snapshot',
          `P3.9.2 validation failed with quality status "${p39Res.quality.status}".`,
          CostBridgeSeverity.Error,
        ),
      );
      hasHardBlock = true;
    }
  }

  // 7. Determine honest outcome & status
  let outcome: CostBridgeEligibilityOutcome;
  let status: CostBridgeValidationStatus;

  if (hasContradiction) {
    outcome = 'CONTRADICTORY_EVIDENCE';
    status = 'CONTRADICTORY';
  } else if (hasHardBlock) {
    outcome = 'BLOCKED_EXCLUDED_EVIDENCE';
    status = 'BLOCKED';
  } else if (hasUnavailableHistory) {
    outcome = 'UNAVAILABLE_HISTORY';
    status = 'UNAVAILABLE_HISTORY';
  } else if (includedComponents.length === 0 && hasUnresolvedPolicy) {
    outcome = 'UNRESOLVED_POLICY_REQUIRED';
    status = 'UNRESOLVED_POLICY_REQUIRED';
  } else if (excludedComponents.length > 0 || hasUnresolvedPolicy) {
    outcome = 'PARTIALLY_ELIGIBLE_WITH_EXCLUSIONS';
    status = 'VALID';
  } else {
    outcome = 'ELIGIBLE_FOR_P39_EVIDENCE_ONLY';
    status = 'VALID';
  }

  const rawAggregation: RawEligibleMonetaryAggregation | null =
    includedComponents.length > 0
      ? Object.freeze({
          currency: SUPPORTED_COST_CURRENCY as SupportedCostCurrency,
          eligiblePurchasePriceTotalPaisa: eligiblePurchaseTotal,
          eligiblePoVerifiedOnInvoiceDiscountTotalPaisa: eligibleDiscountTotal,
          eligibleFreightEvidenceTotalPaisa: eligibleFreightTotal,
          eligibleNonRecoverableTaxEvidenceTotalPaisa: eligibleNonRecTaxTotal,
          excludedComponentCount: excludedComponents.length,
          freeGoodsQtyNotValued,
          isNetInventoryCost: false,
          isValuationComputed: false,
          isRoundingPerformed: false,
        })
      : null;

  const summary: ProcurementCostBridgeSummary = deepFreeze({
    bridgeRunId: request.bridgeRunId,
    contractVersion: PROCUREMENT_COST_EVIDENCE_CONTRACT_VERSION,
    p392SchemaVersion: COST_EVIDENCE_SCHEMA_VERSION,
    tenantId: trustedTenantId,
    outcome,
    includedComponents: [...includedComponents].sort((a, b) => cmpAscii(a.componentId, b.componentId)),
    excludedComponents: [...excludedComponents].sort((a, b) => cmpAscii(a.componentId, b.componentId)),
    validatedCorrectionCount: corrRes.value ? corrRes.value.length : 0,
    rawAggregation,
    p392Snapshot: p39Snapshot,
    p392Quality: p39Quality,
    p392Findings: p39Findings,
    unresolvedPolicyComponentIds: [...unresolvedPolicyComponentIds].sort(cmpAscii),
    duplicateCheckScope: 'LOCAL_CALLER_SUPPLIED_ONLY',
    isGloballyAuthoritativeDuplicateCheck: false,
    isValuationResult: false,
    isCostLayerCreated: false,
    isFinancialRecognition: false,
    isAccountsPayablePosted: false,
    isSupplierPaymentAuthorized: false,
    isInventoryPosted: false,
    modifiesP39Authority: false,
    rolePermissionMatrixVerified: false,
  });

  return makeResult<ProcurementCostBridgeSummary>(status, summary, findings);
}
