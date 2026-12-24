/**
 * DISTROVA — P4.8: Pure, Deterministic Goods Receipt & Physical Receiving
 * Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for quantities or pack conversions.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Physical receipt is NOT inspection, acceptance, valuation, or stock posting.
 * - `acceptedQty` MUST be `0n` in P4.8 (zero auto-acceptance).
 * - Missing prior dispatch/receipt history returns `UNAVAILABLE_HISTORY` (never assumes `0n`).
 * - Reuses P4.7 ASN reconciliation when ASN evidence is supplied.
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL GRN mutations.
 * - `rolePermissionMatrixVerified` remains `false`.
 */

import {
  resolveBusinessDateForTimezone,
  validateBatchDatePair,
  validateSupplierBatchRef,
} from './batchInventory.ts';
import {
  assertDimensionCompatible,
  convertQuantityExact,
  normalizePositiveRational,
  parsePositiveRational,
  TaxonomyError,
  type ExactRational,
} from './catalogueTaxonomy.ts';
import {
  GRN_RECEIVING_CONTRACT_VERSION,
  GRN_RECEIVING_LIFECYCLE_TRANSITIONS,
  GRN_RECEIVING_NON_CLAIMS,
  GRN_RECEIVING_TERMINAL_STATES,
  GrnReceivingErrorCode,
  GrnReceivingLifecycleStatus,
  GrnReceivingSeverity,
  MAX_GRN_COLLECTION_SIZE,
  type GoodsReceiptReceivingRecord,
  type GrnExistingBatchScopeRef,
  type GrnReceivingDiscrepancyRecord,
  type GrnReceivingEvaluationSummary,
  type GrnReceivingFinding,
  type GrnReceivingTransitionRule,
  type GrnReceivingValidationResult,
} from './goodsReceiptReceivingContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import {
  PurchaseOrderLifecycleStatus,
  type PurchaseOrderRecord,
} from './procurementContracts.ts';
import { validateCrossTenantAndWarehouseScope } from './procurementValidators.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import {
  AsnEvidenceLifecycleStatus,
  type SupplierDispatchAsnRecord,
} from './supplierDispatchAsnContracts.ts';
import { validateAsnLineReconciliationAndHistory } from './supplierDispatchAsnValidators.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';
import { evaluateSupplierProcurementEligibility } from './supplierIdentityValidators.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: GrnReceivingErrorCode,
  field: string,
  message: string,
  severity: GrnReceivingSeverity = GrnReceivingSeverity.Error,
): GrnReceivingFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult<T>(
  value: T | null,
  findings: readonly GrnReceivingFinding[],
  statusOverride?: GrnReceivingValidationResult<T>['status'],
): GrnReceivingValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === GrnReceivingSeverity.Error ||
      f.severity === GrnReceivingSeverity.Critical,
  );
  const status: GrnReceivingValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : statusOverride ?? 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_RECEIVING_CONTRACT_VERSION,
    nonClaims: GRN_RECEIVING_NON_CLAIMS,
  });
}

function makeFailure<T>(findings: readonly GrnReceivingFinding[]): GrnReceivingValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_RECEIVING_CONTRACT_VERSION,
    nonClaims: GRN_RECEIVING_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: GrnReceivingFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidQuantity, field, `${field} must be a BigInt ScaledQuantity.`));
    return false;
  }
  if (raw < 0n) {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidQuantity, field, `${field} cannot be negative.`));
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(makeFinding(GrnReceivingErrorCode.QuantityOverflow, field, `${field} exceeds BIGINT ceiling.`));
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeGrnReceivingDeterministically(value: unknown): string {
  const canonicalize = (node: unknown): unknown => {
    if (typeof node === 'bigint') return `${node.toString()}n`;
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(canonicalize);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(node as Record<string, unknown>).sort(cmpAscii)) {
      sorted[key] = canonicalize((node as Record<string, unknown>)[key]);
    }
    return sorted;
  };
  return JSON.stringify(canonicalize(value));
}

/** Recursively rejects forbidden prototype keys, disallowed PII keys, deep nesting & oversized arrays. */
export function detectGrnReceivingHostileInput(
  value: unknown,
  maxDepth = 14,
): GrnReceivingValidationResult<true> {
  const findings: GrnReceivingFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(makeFinding(GrnReceivingErrorCode.MalformedInput, path, `Input nesting depth exceeds ${maxDepth}.`));
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_GRN_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            GrnReceivingErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_GRN_COLLECTION_SIZE}.`,
          ),
        );
        return;
      }
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        findings.push(
          makeFinding(
            GrnReceivingErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            GrnReceivingSeverity.Critical,
          ),
        );
      } else if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            GrnReceivingErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Disallowed personal PII field "${key}" rejected in GRN receiving evidence.`,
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

// ---------------------------------------------------------------------------
// 1. Receiving Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export interface GrnReceivingTransitionRequest {
  readonly from: GrnReceivingLifecycleStatus;
  readonly to: GrnReceivingLifecycleStatus;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly targetWarehouseId: WarehouseId;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export function validateGrnReceivingLifecycleTransition(
  request: GrnReceivingTransitionRequest,
): GrnReceivingValidationResult<GrnReceivingTransitionRule> {
  const findings: GrnReceivingFinding[] = [];
  const allStates = Object.values(GrnReceivingLifecycleStatus);

  if (!allStates.includes(request.from)) {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidLifecycleState, 'from', `Unknown receiving state "${String(request.from)}".`));
  }
  if (!allStates.includes(request.to)) {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidLifecycleState, 'to', `Unknown receiving state "${String(request.to)}".`));
  }
  if (findings.length > 0) return makeFailure(findings);

  if (request.from === request.to) {
    return makeFailure([makeFinding(GrnReceivingErrorCode.SelfTransitionRejected, 'to', `Self-transition "${request.from}" -> "${request.to}" rejected.`)]);
  }
  if (GRN_RECEIVING_TERMINAL_STATES.includes(request.from)) {
    return makeFailure([makeFinding(GrnReceivingErrorCode.TerminalStateLocked, 'from', `Terminal state "${request.from}" cannot transition to "${request.to}".`)]);
  }

  const rule = GRN_RECEIVING_LIFECYCLE_TRANSITIONS.find((r) => r.from === request.from && r.to === request.to);
  if (!rule) {
    return makeFailure([makeFinding(GrnReceivingErrorCode.IllegalLifecycleTransition, 'transition', `Illegal transition "${request.from}" -> "${request.to}".`)]);
  }

  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(makeFinding(GrnReceivingErrorCode.TenantContextUnverified, 'tenantContext', 'Verified auth_token TenantContext required.'));
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(makeFinding(GrnReceivingErrorCode.TenantMismatch, 'targetTenantId', 'TenantContext mismatch.'));
  }

  if (!request.principal) {
    findings.push(makeFinding(GrnReceivingErrorCode.PermissionDenied, 'principal', 'Authenticated principal required.'));
  } else if (request.principal.actorKind === ActorKind.AiAgent) {
    findings.push(makeFinding(GrnReceivingErrorCode.AiMutationForbidden, 'principal.actorKind', 'AI actors are permanently denied GRN lifecycle mutations.', GrnReceivingSeverity.Critical));
  } else {
    const guard = evaluateGovernanceGuard({
      principal: request.principal,
      targetTenantId: request.targetTenantId,
      requiredPermission: rule.requiredPermission,
      isStateMutating: true,
    });
    if (!guard.allowed) {
      findings.push(
        makeFinding(
          request.principal.tenantId !== request.targetTenantId
            ? GrnReceivingErrorCode.TenantMismatch
            : GrnReceivingErrorCode.PermissionDenied,
          'principal',
          guard.reason,
        ),
      );
    }
  }

  if (rule.requiresWarehouseScope) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status === 'unavailable') {
      findings.push(makeFinding(GrnReceivingErrorCode.WarehouseAccessUnavailable, 'warehouseAccessGrant', 'WarehouseAccessGrant unavailable (fail-closed per MW-GAP-10).'));
    } else if (request.warehouseAccessGrant.tenantId !== request.targetTenantId) {
      findings.push(makeFinding(GrnReceivingErrorCode.TenantMismatch, 'warehouseAccessGrant.tenantId', 'WarehouseAccessGrant tenant mismatch.'));
    } else if (!request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)) {
      findings.push(makeFinding(GrnReceivingErrorCode.WarehouseAccessDenied, 'warehouseAccessGrant.allowedWarehouseIds', `No access grant for warehouse "${request.targetWarehouseId}".`));
    }
  }

  const providedSet = new Set(request.providedEvidence);
  for (const reqEv of [...rule.requiredEvidence].sort(cmpAscii)) {
    if (!providedSet.has(reqEv)) {
      findings.push(makeFinding(GrnReceivingErrorCode.MissingRequiredEvidence, `evidence.${reqEv}`, `Missing required evidence "${reqEv}".`));
    }
  }

  return makeResult(rule, findings);
}

// ---------------------------------------------------------------------------
// 2. Scope, PO/Revision/ASN Linkage, Unscheduled Policy & Timestamp Validator
// ---------------------------------------------------------------------------

const RECEIVABLE_PO_STATUSES: ReadonlySet<PurchaseOrderLifecycleStatus> = new Set([
  PurchaseOrderLifecycleStatus.Approved,
  PurchaseOrderLifecycleStatus.Issued,
  PurchaseOrderLifecycleStatus.PartiallyReceived,
]);

const RECEIVABLE_ASN_STATUSES: ReadonlySet<AsnEvidenceLifecycleStatus> = new Set([
  AsnEvidenceLifecycleStatus.Dispatched,
  AsnEvidenceLifecycleStatus.PartiallyDelivered,
  AsnEvidenceLifecycleStatus.Delivered,
  AsnEvidenceLifecycleStatus.Disputed,
]);

export function validateGrnReceivingScopeAndLinkage(
  grn: GoodsReceiptReceivingRecord,
  po: PurchaseOrderRecord | null,
  asn: SupplierDispatchAsnRecord | null,
  expectedTenantId: TenantId,
  businessDate: string,
): GrnReceivingValidationResult<{ readonly receivedBusinessDate: string }> {
  const findings: GrnReceivingFinding[] = [];
  let unresolvedPolicy = false;

  if (
    grn.isInspectionCompleted !== false ||
    grn.isQualityAccepted !== false ||
    grn.isInventoryPosted !== false ||
    grn.isSellableStockAvailable !== false
  ) {
    findings.push(
      makeFinding(
        GrnReceivingErrorCode.ClaimedVerificationForbidden,
        'grn',
        'P4.8 physical receipt cannot claim inspection completion, quality acceptance, inventory posting, or sellable stock.',
        GrnReceivingSeverity.Critical,
      ),
    );
  }

  if (!grn.deliveryDocumentRef || grn.deliveryDocumentRef.trim().length === 0) {
    findings.push(makeFinding(GrnReceivingErrorCode.MalformedInput, 'deliveryDocumentRef', 'deliveryDocumentRef is required.'));
  }
  if (!grn.receivingDockRef || grn.receivingDockRef.trim().length === 0) {
    findings.push(makeFinding(GrnReceivingErrorCode.MalformedInput, 'receivingDockRef', 'receivingDockRef is required.'));
  }

  // Strict receiving timestamp & IANA timezone via P3.4 helper
  const tsCheck = parseStrictIsoTimestamp(grn.receivedAtIso, 'receivedAtIso');
  if (!tsCheck.valid) {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidTimestampOrTimezone, 'receivedAtIso', tsCheck.explanation));
  }
  const tzRes = resolveBusinessDateForTimezone(grn.receivedAtIso, grn.receivedTimezone);
  if (!tzRes.valid) {
    findings.push(makeFinding(GrnReceivingErrorCode.InvalidTimestampOrTimezone, 'receivedTimezone', tzRes.message));
  }

  // Canonical cross-tenant & fail-closed warehouse scope
  const scopeCheck = validateCrossTenantAndWarehouseScope({
    tenantContext: grn.actorContext.tenantContext,
    principal: grn.actorContext.principal,
    documentTenantId: expectedTenantId,
    referencedTenantIds: [
      { field: 'grn.tenantId', tenantId: grn.tenantId },
      ...(po ? [{ field: 'po.tenantId', tenantId: po.tenantId }] : []),
      ...(asn ? [{ field: 'asn.tenantId', tenantId: asn.tenantId }] : []),
      ...(grn.supplierProfileRef
        ? [{ field: 'supplierProfileRef.identity.tenantId', tenantId: grn.supplierProfileRef.identity.tenantId }]
        : []),
    ],
    documentWarehouseId: grn.warehouseId,
    referencedWarehouseIds: [
      ...(po ? [{ field: 'po.warehouseId', warehouseId: po.warehouseId }] : []),
      ...(asn ? [{ field: 'asn.warehouseId', warehouseId: asn.warehouseId }] : []),
    ],
    warehouseAccessGrant: grn.actorContext.warehouseAccessGrant,
  });
  if (!scopeCheck.valid) {
    for (const f of scopeCheck.findings) {
      findings.push(
        makeFinding(
          f.code.includes('TENANT_CONTEXT')
            ? GrnReceivingErrorCode.TenantContextUnverified
            : f.code.includes('TENANT')
              ? GrnReceivingErrorCode.TenantMismatch
              : f.code.includes('ACCESS_UNAVAILABLE')
                ? GrnReceivingErrorCode.WarehouseAccessUnavailable
                : f.code.includes('ACCESS_DENIED')
                  ? GrnReceivingErrorCode.WarehouseAccessDenied
                  : GrnReceivingErrorCode.WarehouseMismatch,
          f.field,
          f.message,
        ),
      );
    }
  }

  // Unscheduled receipt policy gate
  if (grn.sourceClassification === 'unscheduled_receipt') {
    const pol = grn.receivingPolicy;
    if (pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' || pol.allowUnscheduledReceipt === null) {
      unresolvedPolicy = true;
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.UnscheduledReceiptPolicyUnresolved,
          'receivingPolicy.allowUnscheduledReceipt',
          'Unscheduled receipt policy is unresolved (requires explicit owner sign-off).',
          GrnReceivingSeverity.Warning,
        ),
      );
    } else if (!pol.allowUnscheduledReceipt || !pol.signOffEvidenceRef) {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.UnscheduledReceiptRejected,
          'sourceClassification',
          'Unscheduled receipts are prohibited by explicit policy.',
        ),
      );
    }
  } else {
    // PO linkage required for asn_linked and po_direct_no_asn
    if (!po || !grn.purchaseOrderId || !grn.poRevisionId || grn.poRevisionNumber === null) {
      findings.push(makeFinding(GrnReceivingErrorCode.PoMismatch, 'purchaseOrderId', 'PO and immutable approved revision references are required for scheduled receipts.'));
    } else {
      if (grn.purchaseOrderId !== po.purchaseOrderId) {
        findings.push(makeFinding(GrnReceivingErrorCode.PoMismatch, 'purchaseOrderId', 'GRN purchaseOrderId mismatches supplied PO.'));
      }
      if (grn.supplierId !== po.supplierId) {
        findings.push(makeFinding(GrnReceivingErrorCode.SupplierMismatch, 'supplierId', 'GRN supplierId mismatches PO supplierId.'));
      }
      if (grn.poRevisionId !== po.currentRevision.revisionId || grn.poRevisionNumber !== po.currentRevisionNumber) {
        findings.push(makeFinding(GrnReceivingErrorCode.PoRevisionMismatch, 'poRevisionId', 'GRN references a mismatched PO revision.'));
      }
      if (grn.poRevisionStatus === 'superseded' || grn.poRevisionStatus === 'cancelled') {
        findings.push(makeFinding(GrnReceivingErrorCode.PoRevisionSupersededOrCancelled, 'poRevisionStatus', `Cannot receive against "${grn.poRevisionStatus}" PO revision.`));
      }
      if (!RECEIVABLE_PO_STATUSES.has(po.status)) {
        findings.push(makeFinding(GrnReceivingErrorCode.PoStatusNotReceivable, 'poStatus', `PO status "${po.status}" is not receivable.`));
      }
    }
  }

  // ASN linkage check when sourceClassification === 'asn_linked'
  if (grn.sourceClassification === 'asn_linked') {
    if (!asn || !grn.asnId) {
      findings.push(makeFinding(GrnReceivingErrorCode.AsnMismatch, 'asnId', 'ASN reference is required for asn_linked receiving.'));
    } else {
      if (grn.asnId !== asn.asnId) {
        findings.push(makeFinding(GrnReceivingErrorCode.AsnMismatch, 'asnId', 'GRN asnId mismatches supplied ASN.'));
      }
      if (grn.supplierId !== asn.supplierId) {
        findings.push(makeFinding(GrnReceivingErrorCode.SupplierMismatch, 'asn.supplierId', 'GRN supplierId mismatches ASN supplierId.'));
      }
      if (po && asn.purchaseOrderId !== po.purchaseOrderId) {
        findings.push(makeFinding(GrnReceivingErrorCode.PoMismatch, 'asn.purchaseOrderId', 'ASN purchaseOrderId mismatches PO.'));
      }
      if (po && asn.poRevisionId !== po.currentRevision.revisionId) {
        findings.push(makeFinding(GrnReceivingErrorCode.PoRevisionMismatch, 'asn.poRevisionId', 'ASN poRevisionId mismatches active PO revision.'));
      }
      if (!RECEIVABLE_ASN_STATUSES.has(asn.status)) {
        findings.push(makeFinding(GrnReceivingErrorCode.AsnCancelledOrInvalid, 'asnStatus', `ASN status "${asn.status}" cannot back physical receipt.`));
      }
    }
  }

  if (grn.supplierProfileRef) {
    if (grn.supplierProfileRef.identity.supplierId !== grn.supplierId) {
      findings.push(makeFinding(GrnReceivingErrorCode.SupplierMismatch, 'supplierProfileRef', 'Supplier profile ID mismatches GRN supplierId.'));
    }
    const elig = evaluateSupplierProcurementEligibility({
      profile: grn.supplierProfileRef,
      expectedTenantId: grn.tenantId,
      targetWarehouseId: grn.warehouseId,
      businessDate,
    });
    if (!elig.valid) {
      findings.push(makeFinding(GrnReceivingErrorCode.SupplierMismatch, 'supplierProfileRef', `Supplier "${grn.supplierId}" ineligible.`));
    }
  }

  return makeResult(
    Object.freeze({ receivedBusinessDate: tzRes.valid ? tzRes.value : '' }),
    findings,
    unresolvedPolicy ? 'UNRESOLVED_POLICY_REQUIRED' : 'VALID',
  );
}

// ---------------------------------------------------------------------------
// 3. Line Quantity Reconciliation (Reuses P4.7), History & Packaging Rational
// ---------------------------------------------------------------------------

export function validateGrnLineReconciliationAndHistory(
  grn: GoodsReceiptReceivingRecord,
  po: PurchaseOrderRecord | null,
  asn: SupplierDispatchAsnRecord | null,
): GrnReceivingValidationResult<{
  readonly totalCurrentReceivedBaseQty: ScaledQuantity;
  readonly totalPendingInspectionBaseQty: ScaledQuantity;
  readonly totalShortBaseQty: ScaledQuantity;
  readonly totalExcessBaseQty: ScaledQuantity;
  readonly totalDamagedBaseQty: ScaledQuantity;
  readonly totalDisputedBaseQty: ScaledQuantity;
}> {
  const findings: GrnReceivingFinding[] = [];
  let missingHistory = false;
  let unresolvedPolicy = false;

  if (grn.lines.length === 0) {
    return makeFailure([makeFinding(GrnReceivingErrorCode.MalformedInput, 'lines', 'GRN must contain at least one line.')]);
  }

  // Reuse P4.7 ASN reconciliation when both ASN and PO are supplied.
  if (asn && po) {
    const asnRec = validateAsnLineReconciliationAndHistory(asn, po);
    if (asnRec.status === 'UNAVAILABLE_HISTORY') {
      missingHistory = true;
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.MissingHistoricalDispatchEvidence,
          'asn',
          'P4.7 ASN reconciliation reports UNAVAILABLE_HISTORY for prior dispatch evidence.',
          GrnReceivingSeverity.Warning,
        ),
      );
    } else if (!asnRec.valid && asnRec.status === 'INVALID') {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.AsnMismatch,
          'asn',
          `P4.7 ASN reconciliation failed: ${asnRec.findings.map((f) => f.code).join(', ')}.`,
        ),
      );
    }
  }

  const poLineMap = po ? new Map(po.currentRevision.lines.map((l) => [l.lineId, l])) : new Map();
  const asnLineMap = asn ? new Map(asn.lines.map((l) => [l.asnLineId, l])) : new Map();

  let totalReceived = 0n;
  let totalPending = 0n;
  let totalShort = 0n;
  let totalExcess = 0n;
  let totalDamaged = 0n;
  let totalDisputed = 0n;

  for (let i = 0; i < grn.lines.length; i++) {
    const line = grn.lines[i];
    const q = line.quantities;

    if (line.isSubstitutionProposed && !line.substitutionApprovalRef) {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.UnapprovedSubstitution,
          `lines[${i}].substitutionApprovalRef`,
          'Proposed substitution cannot be accepted without explicit approvalRef.',
        ),
      );
    }

    if (line.purchaseOrderLineId && po) {
      const poLine = poLineMap.get(line.purchaseOrderLineId);
      if (!poLine) {
        findings.push(makeFinding(GrnReceivingErrorCode.LineReferenceMissing, `lines[${i}].purchaseOrderLineId`, `PO line "${line.purchaseOrderLineId}" missing on active PO revision.`));
      } else {
        if (line.productId !== null && !line.isSubstitutionProposed && line.productId !== poLine.productId) {
          findings.push(makeFinding(GrnReceivingErrorCode.ProductMismatch, `lines[${i}].productId`, 'GRN line productId mismatches PO line productId.'));
        }
        if (line.baseUnitId !== poLine.baseUnitId) {
          findings.push(makeFinding(GrnReceivingErrorCode.UnitMismatch, `lines[${i}].baseUnitId`, 'GRN line baseUnitId mismatches PO line baseUnitId.'));
        }
      }
    }
    if (line.asnLineId && asn) {
      const asnLine = asnLineMap.get(line.asnLineId);
      if (!asnLine) {
        findings.push(makeFinding(GrnReceivingErrorCode.LineReferenceMissing, `lines[${i}].asnLineId`, `ASN line "${line.asnLineId}" missing on supplied ASN.`));
      } else if (line.productId !== null && !line.isSubstitutionProposed && line.productId !== asnLine.productId) {
        findings.push(makeFinding(GrnReceivingErrorCode.ProductMismatch, `lines[${i}].productId`, 'GRN line productId mismatches ASN line productId.'));
      }
    }

    const ok =
      checkScaledNonNegative(q.currentReceivedQty, `lines[${i}].currentReceivedQty`, findings) &&
      checkScaledNonNegative(q.shortQty, `lines[${i}].shortQty`, findings) &&
      checkScaledNonNegative(q.excessQty, `lines[${i}].excessQty`, findings) &&
      checkScaledNonNegative(q.damagedQty, `lines[${i}].damagedQty`, findings) &&
      checkScaledNonNegative(q.disputedQty, `lines[${i}].disputedQty`, findings) &&
      checkScaledNonNegative(q.pendingInspectionQty, `lines[${i}].pendingInspectionQty`, findings) &&
      checkScaledNonNegative(q.acceptedQty, `lines[${i}].acceptedQty`, findings) &&
      (q.poOrderedQty === null || checkScaledNonNegative(q.poOrderedQty, `lines[${i}].poOrderedQty`, findings)) &&
      (q.poApprovedQty === null || checkScaledNonNegative(q.poApprovedQty, `lines[${i}].poApprovedQty`, findings)) &&
      (q.asnDeclaredQty === null || checkScaledNonNegative(q.asnDeclaredQty, `lines[${i}].asnDeclaredQty`, findings)) &&
      (q.asnDispatchedQty === null || checkScaledNonNegative(q.asnDispatchedQty, `lines[${i}].asnDispatchedQty`, findings)) &&
      (q.previouslyDispatchedQty === null || checkScaledNonNegative(q.previouslyDispatchedQty, `lines[${i}].previouslyDispatchedQty`, findings)) &&
      (q.previouslyReceivedQty === null || checkScaledNonNegative(q.previouslyReceivedQty, `lines[${i}].previouslyReceivedQty`, findings)) &&
      (q.cumulativeReceivedQty === null || checkScaledNonNegative(q.cumulativeReceivedQty, `lines[${i}].cumulativeReceivedQty`, findings)) &&
      (q.previouslyPostedQty === null || checkScaledNonNegative(q.previouslyPostedQty, `lines[${i}].previouslyPostedQty`, findings));
    if (!ok) continue;

    // P4.8 invariant: physical receipt NEVER auto-accepts stock!
    if (q.acceptedQty !== 0n) {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.AutoAcceptanceForbidden,
          `lines[${i}].acceptedQty`,
          `P4.8 physical receipt cannot record acceptedQty (${q.acceptedQty}) prior to inspection/acceptance.`,
          GrnReceivingSeverity.Critical,
        ),
      );
    }

    // Physical conservation: currentReceivedQty === pendingInspectionQty + damagedQty + disputedQty
    const physSum = q.pendingInspectionQty + q.damagedQty + q.disputedQty;
    if (physSum !== q.currentReceivedQty) {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.QuantityConservationFailed,
          `lines[${i}].currentReceivedQty`,
          `currentReceivedQty (${q.currentReceivedQty}) must equal pendingInspection (${q.pendingInspectionQty}) + damaged (${q.damagedQty}) + disputed (${q.disputedQty}) = ${physSum}.`,
        ),
      );
    }

    if (q.previouslyPostedQty === null) {
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.MissingAuthoritativePostingEvidence,
          `lines[${i}].previouslyPostedQty`,
          'Authoritative P3.3 ledger posting history unavailable (never assumed zero).',
          GrnReceivingSeverity.Info,
        ),
      );
    }

    if (q.previouslyReceivedQty === null) {
      missingHistory = true;
      findings.push(
        makeFinding(
          GrnReceivingErrorCode.MissingHistoricalReceiptEvidence,
          `lines[${i}].previouslyReceivedQty`,
          'Prior receipt history unavailable; cumulative received balance cannot be verified.',
          GrnReceivingSeverity.Warning,
        ),
      );
    } else {
      const expectedCum = q.previouslyReceivedQty + q.currentReceivedQty;
      if (q.cumulativeReceivedQty !== expectedCum) {
        findings.push(
          makeFinding(
            GrnReceivingErrorCode.QuantityConservationFailed,
            `lines[${i}].cumulativeReceivedQty`,
            `Declared cumulativeReceivedQty (${String(q.cumulativeReceivedQty)}) != previouslyReceived (${q.previouslyReceivedQty}) + currentReceived (${q.currentReceivedQty}) = ${expectedCum}.`,
          ),
        );
      }

      if (q.poOrderedQty !== null && expectedCum > q.poOrderedQty) {
        const overQty = expectedCum - q.poOrderedQty;
        const pol = grn.receivingPolicy;
        if (pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' || pol.allowOverReceipt === null) {
          unresolvedPolicy = true;
          findings.push(
            makeFinding(
              GrnReceivingErrorCode.OverReceiptPolicyUnresolved,
              `lines[${i}].currentReceivedQty`,
              `Cumulative receipt (${expectedCum}) exceeds PO ordered (${q.poOrderedQty}) by ${overQty}; over-receipt policy unresolved.`,
              GrnReceivingSeverity.Warning,
            ),
          );
        } else if (
          !pol.allowOverReceipt ||
          !pol.signOffEvidenceRef ||
          (pol.maxOverReceiptBaseQty !== null && overQty > pol.maxOverReceiptBaseQty)
        ) {
          findings.push(
            makeFinding(
              GrnReceivingErrorCode.OverReceiptRejected,
              `lines[${i}].currentReceivedQty`,
              `Over-receipt of ${overQty} base units rejected by explicit policy.`,
            ),
          );
        }
      }
    }

    // Optional exact-rational packaging conversion
    if (line.packagingTrace) {
      const conv = line.packagingTrace;
      try {
        assertDimensionCompatible(conv.enteredDimension, conv.baseDimension);
        const rat: ExactRational =
          typeof conv.factor.numerator === 'bigint' && typeof conv.factor.denominator === 'bigint'
            ? normalizePositiveRational(conv.factor.numerator, conv.factor.denominator)
            : parsePositiveRational(conv.factor);
        const num = conv.enteredQty * rat.numerator;
        const rem = num % rat.denominator;
        if (conv.exactProductRequired && rem !== 0n) {
          findings.push(makeFinding(GrnReceivingErrorCode.UomRoundingDrift, `lines[${i}].packagingTrace`, `Non-exact packaging conversion leaves remainder ${rem}; silent rounding forbidden.`));
        } else if (conv.exactProductRequired) {
          if (num / rat.denominator !== conv.baseQty) {
            findings.push(makeFinding(GrnReceivingErrorCode.UomRoundingDrift, `lines[${i}].packagingTrace.baseQty`, 'Declared baseQty != exact converted quantity.'));
          }
        } else if (!conv.roundingMode) {
          findings.push(makeFinding(GrnReceivingErrorCode.UomRoundingDrift, `lines[${i}].packagingTrace.roundingMode`, 'Explicit roundingMode required when non-exact conversion is allowed.'));
        } else if (convertQuantityExact(conv.enteredQty, rat, conv.roundingMode) !== conv.baseQty) {
          findings.push(makeFinding(GrnReceivingErrorCode.UomRoundingDrift, `lines[${i}].packagingTrace.baseQty`, 'Declared baseQty mismatches converted qty under roundingMode.'));
        }
      } catch (err) {
        const msg = err instanceof TaxonomyError ? err.message : 'Invalid packaging rational factor.';
        findings.push(
          makeFinding(
            err instanceof TaxonomyError && msg.toLowerCase().includes('dimension')
              ? GrnReceivingErrorCode.UomDimensionMismatch
              : GrnReceivingErrorCode.InvalidRationalFactor,
            `lines[${i}].packagingTrace`,
            msg,
          ),
        );
      }
    }

    totalReceived += q.currentReceivedQty;
    totalPending += q.pendingInspectionQty;
    totalShort += q.shortQty;
    totalExcess += q.excessQty;
    totalDamaged += q.damagedQty;
    totalDisputed += q.disputedQty;
  }

  return makeResult(
    Object.freeze({
      totalCurrentReceivedBaseQty: asScaledQuantity(totalReceived),
      totalPendingInspectionBaseQty: asScaledQuantity(totalPending),
      totalShortBaseQty: asScaledQuantity(totalShort),
      totalExcessBaseQty: asScaledQuantity(totalExcess),
      totalDamagedBaseQty: asScaledQuantity(totalDamaged),
      totalDisputedBaseQty: asScaledQuantity(totalDisputed),
    }),
    findings,
    missingHistory ? 'UNAVAILABLE_HISTORY' : unresolvedPolicy ? 'UNRESOLVED_POLICY_REQUIRED' : 'VALID',
  );
}

// ---------------------------------------------------------------------------
// 4. Batch/Expiry Capture & Discrepancy Validators
// ---------------------------------------------------------------------------

export function validateGrnBatchAndExpiryEvidence(
  grn: GoodsReceiptReceivingRecord,
  existingBatches: readonly GrnExistingBatchScopeRef[] = [],
): GrnReceivingValidationResult<true> {
  const findings: GrnReceivingFinding[] = [];
  let unresolvedPolicy = false;
  const batchMap = new Map(existingBatches.map((b) => [b.batchId, b]));

  for (let i = 0; i < grn.lines.length; i++) {
    const line = grn.lines[i];
    if (line.batchEntries.length > 1) {
      const pol = grn.receivingPolicy;
      if (pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' || pol.allowMixedBatchLines === null) {
        unresolvedPolicy = true;
        findings.push(makeFinding(GrnReceivingErrorCode.MixedBatchPolicyUnresolved, `lines[${i}].batchEntries`, 'Mixed-batch receiving line policy unresolved.', GrnReceivingSeverity.Warning));
      } else if (!pol.allowMixedBatchLines) {
        findings.push(makeFinding(GrnReceivingErrorCode.MixedBatchPolicyRejected, `lines[${i}].batchEntries`, 'Mixed-batch receiving lines are disallowed by explicit policy.'));
      }
    }

    for (let j = 0; j < line.batchEntries.length; j++) {
      const b = line.batchEntries[j];
      if (b.isVerifiedBatchRecord !== false || b.isBatchFefoAuthority !== false) {
        findings.push(makeFinding(GrnReceivingErrorCode.ClaimedVerificationForbidden, `lines[${i}].batchEntries[${j}]`, 'Receiving batch capture cannot claim verified batch status or FEFO authority.'));
      }
      checkScaledNonNegative(b.observedQty, `lines[${i}].batchEntries[${j}].observedQty`, findings);

      const supRef = validateSupplierBatchRef(b.supplierDeclaredBatchRef);
      if (!supRef.valid) {
        findings.push(makeFinding(GrnReceivingErrorCode.InvalidBatchEvidence, `lines[${i}].batchEntries[${j}].supplierDeclaredBatchRef`, supRef.message));
      }
      const obsRef = validateSupplierBatchRef(b.physicallyObservedBatchRef);
      if (!obsRef.valid) {
        findings.push(makeFinding(GrnReceivingErrorCode.InvalidBatchEvidence, `lines[${i}].batchEntries[${j}].physicallyObservedBatchRef`, obsRef.message));
      }

      const supPair = validateBatchDatePair(b.supplierDeclaredMfgDate, b.supplierDeclaredExpiryDate, { expiryTrackingRequired: false });
      if (!supPair.valid) {
        findings.push(makeFinding(GrnReceivingErrorCode.InvalidExpiryOrMfgDate, `lines[${i}].batchEntries[${j}].supplierDates`, supPair.message));
      }
      const obsPair = validateBatchDatePair(b.physicallyObservedMfgDate, b.physicallyObservedExpiryDate, {
        expiryTrackingRequired: grn.receivingPolicy.requireBatchAndExpiry === true && !b.isUnidentifiedBatch,
      });
      if (!obsPair.valid) {
        findings.push(makeFinding(GrnReceivingErrorCode.InvalidExpiryOrMfgDate, `lines[${i}].batchEntries[${j}].observedDates`, obsPair.message));
      }

      if (b.existingCanonicalBatchId) {
        const ref = batchMap.get(b.existingCanonicalBatchId);
        if (ref) {
          if (ref.tenantId !== grn.tenantId) {
            findings.push(makeFinding(GrnReceivingErrorCode.TenantMismatch, `lines[${i}].batchEntries[${j}].existingCanonicalBatchId`, 'Existing BatchId tenant mismatch.'));
          }
          if (ref.warehouseId !== grn.warehouseId) {
            findings.push(makeFinding(GrnReceivingErrorCode.BatchScopeMismatch, `lines[${i}].batchEntries[${j}].existingCanonicalBatchId`, 'Existing BatchId warehouse mismatch.'));
          }
          if (line.productId !== null && ref.productId !== line.productId) {
            findings.push(makeFinding(GrnReceivingErrorCode.BatchScopeMismatch, `lines[${i}].batchEntries[${j}].existingCanonicalBatchId`, 'Existing BatchId product mismatch.'));
          }
        }
      }
    }
  }

  return makeResult(true, findings, unresolvedPolicy ? 'UNRESOLVED_POLICY_REQUIRED' : 'VALID');
}

export function validateGrnDiscrepancies(
  discrepancies: readonly GrnReceivingDiscrepancyRecord[],
  fieldPrefix = 'discrepancies',
): GrnReceivingValidationResult<true> {
  const findings: GrnReceivingFinding[] = [];
  for (let i = 0; i < discrepancies.length; i++) {
    const d = discrepancies[i];
    if (d.decidesQualityAcceptance !== false || d.decidesSupplierCredit !== false) {
      findings.push(makeFinding(GrnReceivingErrorCode.ClaimedVerificationForbidden, `${fieldPrefix}[${i}]`, 'Receiving discrepancies cannot decide final quality acceptance or supplier credit.'));
    }
    if (d.quantity !== null) {
      checkScaledNonNegative(d.quantity, `${fieldPrefix}[${i}].quantity`, findings);
    }
    if (!d.notes || d.notes.trim().length === 0) {
      findings.push(makeFinding(GrnReceivingErrorCode.InvalidDiscrepancyRecord, `${fieldPrefix}[${i}].notes`, 'Discrepancy notes must be non-empty.'));
    }
  }
  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 5. Duplicate, Replay & Amendment Integrity
// ---------------------------------------------------------------------------

export function validateNoDuplicateOrReplayReceipts(
  receipts: readonly GoodsReceiptReceivingRecord[],
): GrnReceivingValidationResult<true> {
  const hostile = detectGrnReceivingHostileInput(receipts);
  if (!hostile.valid) return hostile;

  const findings: GrnReceivingFinding[] = [];
  const seenIds = new Set<string>();
  const seenGrnNums = new Set<string>();
  const seenReplayKeys = new Set<string>();
  const byId = new Map(receipts.map((r) => [r.goodsReceiptId, r]));

  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    if (seenIds.has(r.goodsReceiptId)) {
      findings.push(makeFinding(GrnReceivingErrorCode.DuplicateReceiptId, `receipts[${i}].goodsReceiptId`, `Duplicate goodsReceiptId "${r.goodsReceiptId}".`));
    } else {
      seenIds.add(r.goodsReceiptId);
    }

    const numKey = JSON.stringify([r.tenantId, r.grnNumber.trim().toUpperCase()]);
    if (seenGrnNums.has(numKey)) {
      findings.push(makeFinding(GrnReceivingErrorCode.DuplicateGrnNumber, `receipts[${i}].grnNumber`, `Duplicate grnNumber "${r.grnNumber}".`));
    } else {
      seenGrnNums.add(numKey);
    }

    const replayKey = JSON.stringify([r.tenantId, r.goodsReceiptId, r.receivingSessionId, r.receivedAtIso]);
    if (seenReplayKeys.has(replayKey)) {
      findings.push(makeFinding(GrnReceivingErrorCode.ReplayDetected, `receipts[${i}]`, `Replay-shaped receipt detected for "${r.goodsReceiptId}".`));
    } else {
      seenReplayKeys.add(replayKey);
    }

    const seenLineIds = new Set<string>();
    const seenLineKeys = new Set<string>();
    for (let j = 0; j < r.lines.length; j++) {
      const l = r.lines[j];
      if (seenLineIds.has(l.lineId)) {
        findings.push(makeFinding(GrnReceivingErrorCode.DuplicateLineId, `receipts[${i}].lines[${j}].lineId`, `Duplicate receipt lineId "${l.lineId}".`));
      } else {
        seenLineIds.add(l.lineId);
      }
      if (!l.lineIdempotencyKey || !l.lineIdempotencyKey.trim()) {
        findings.push(makeFinding(GrnReceivingErrorCode.DuplicateIdempotencyKey, `receipts[${i}].lines[${j}].lineIdempotencyKey`, 'Non-empty lineIdempotencyKey required.'));
      } else if (seenLineKeys.has(l.lineIdempotencyKey)) {
        findings.push(makeFinding(GrnReceivingErrorCode.DuplicateIdempotencyKey, `receipts[${i}].lines[${j}].lineIdempotencyKey`, `Duplicate lineIdempotencyKey "${l.lineIdempotencyKey}".`));
      } else {
        seenLineKeys.add(l.lineIdempotencyKey);
      }
    }

    if (r.amendmentRef) {
      const prev = byId.get(r.amendmentRef.previousGoodsReceiptId);
      if (!r.amendmentRef.reason.trim() || !r.amendmentRef.approvalRef) {
        findings.push(makeFinding(GrnReceivingErrorCode.UnauthorizedAmendment, `receipts[${i}].amendmentRef`, 'Receipt amendment requires reason and approvalRef.'));
      }
      if (prev && (prev.supplierId !== r.supplierId || prev.warehouseId !== r.warehouseId || prev.purchaseOrderId !== r.purchaseOrderId)) {
        findings.push(makeFinding(GrnReceivingErrorCode.UnauthorizedAmendment, `receipts[${i}].amendmentRef`, 'Receipt amendment cannot swap supplier, warehouse, or purchaseOrderId.'));
      }
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 6. Full Pure Physical Receiving Evaluator (Orchestrator)
// ---------------------------------------------------------------------------

export function evaluateGoodsReceiptReceiving(
  grn: GoodsReceiptReceivingRecord,
  po: PurchaseOrderRecord | null,
  asn: SupplierDispatchAsnRecord | null,
  expectedTenantId: TenantId,
  businessDate: string,
  existingBatches: readonly GrnExistingBatchScopeRef[] = [],
): GrnReceivingValidationResult<GrnReceivingEvaluationSummary> {
  const hostile = detectGrnReceivingHostileInput(grn);
  if (!hostile.valid) return makeFailure<GrnReceivingEvaluationSummary>(hostile.findings);

  const scopeRes = validateGrnReceivingScopeAndLinkage(grn, po, asn, expectedTenantId, businessDate);
  const qtyRes = validateGrnLineReconciliationAndHistory(grn, po, asn);
  const batchRes = validateGrnBatchAndExpiryEvidence(grn, existingBatches);
  const headerDiscRes = validateGrnDiscrepancies(grn.headerDiscrepancies, 'headerDiscrepancies');
  const lineDiscFindings: GrnReceivingFinding[] = [];
  for (let i = 0; i < grn.lines.length; i++) {
    lineDiscFindings.push(...validateGrnDiscrepancies(grn.lines[i].discrepancies, `lines[${i}].discrepancies`).findings);
  }

  const findings: GrnReceivingFinding[] = [
    ...scopeRes.findings,
    ...qtyRes.findings,
    ...batchRes.findings,
    ...headerDiscRes.findings,
    ...lineDiscFindings,
  ];

  const hasError = findings.some(
    (f) => f.severity === GrnReceivingSeverity.Error || f.severity === GrnReceivingSeverity.Critical,
  );
  if (hasError) return makeFailure<GrnReceivingEvaluationSummary>(findings);

  if (qtyRes.status === 'UNAVAILABLE_HISTORY') {
    return makeResult<GrnReceivingEvaluationSummary>(null, findings, 'UNAVAILABLE_HISTORY');
  }
  if (
    scopeRes.status === 'UNRESOLVED_POLICY_REQUIRED' ||
    qtyRes.status === 'UNRESOLVED_POLICY_REQUIRED' ||
    batchRes.status === 'UNRESOLVED_POLICY_REQUIRED'
  ) {
    return makeResult<GrnReceivingEvaluationSummary>(null, findings, 'UNRESOLVED_POLICY_REQUIRED');
  }

  const discCount =
    grn.headerDiscrepancies.length +
    grn.lines.reduce((acc, l) => acc + l.discrepancies.length, 0);

  return makeResult(
    Object.freeze({
      goodsReceiptId: grn.goodsReceiptId,
      sourceClassification: grn.sourceClassification,
      lineCount: grn.lines.length,
      totalCurrentReceivedBaseQty: qtyRes.value!.totalCurrentReceivedBaseQty,
      totalPendingInspectionBaseQty: qtyRes.value!.totalPendingInspectionBaseQty,
      totalShortBaseQty: qtyRes.value!.totalShortBaseQty,
      totalExcessBaseQty: qtyRes.value!.totalExcessBaseQty,
      totalDamagedBaseQty: qtyRes.value!.totalDamagedBaseQty,
      totalDisputedBaseQty: qtyRes.value!.totalDisputedBaseQty,
      discrepancyCount: discCount,
      receivedBusinessDate: scopeRes.value!.receivedBusinessDate,
      isInspectionCompleted: false,
      isQualityAccepted: false,
      isInventoryPosted: false,
      isSellableStockAvailable: false,
      rolePermissionMatrixVerified: false,
    }),
    findings,
  );
}
