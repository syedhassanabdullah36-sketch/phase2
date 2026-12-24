/**
 * DISTROVA — P4.6: Pure, Deterministic Purchase Order, Revision Chain,
 * Approval Governance & Commitment-Intent Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for money, quantities, or approval limits.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Zero silent repair, clamping, rounding, or default policy fabrication.
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL approval authority.
 * - `rolePermissionMatrixVerified` remains `false`.
 * - Non-persistent commitment intent NEVER implies GL, AP, obligation, or stock.
 */

import { compareIsoDateOnly, validateIsoDateOnly } from './batchInventory.ts';
import { SUPPORTED_COST_CURRENCY } from './costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import type { PaisaAmount } from './money.ts';
import {
  ApprovalLifecycleStatus,
  PurchaseOrderLifecycleStatus,
  RequisitionLifecycleStatus,
  type PurchaseOrderLine,
  type PurchaseOrderRecord,
  type PurchaseOrderRevisionRecord,
  type PurchaseRequisitionRecord,
  type UnresolvedPolicyInput,
} from './procurementContracts.ts';
import {
  PURCHASE_ORDER_LIFECYCLE,
  evaluateLifecycleTransition,
  type EvaluatedTransitionResult,
} from './procurementLifecycles.ts';
import {
  validateApprovalEvidence,
  validateCommercialTermsEvidence,
  validateCrossTenantAndWarehouseScope,
  validateMoqAndPackConstraints,
  validateUnresolvedOdPolicyInputs,
} from './procurementValidators.ts';
import {
  MAX_PO_COLLECTION_SIZE,
  PURCHASE_ORDER_CONTRACT_VERSION,
  PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
  PurchaseOrderGovernanceErrorCode,
  PurchaseOrderGovernanceSeverity,
  asCommitmentIntentId,
  type ApprovalDelegationEvidence,
  type ApprovalGovernanceEvaluationResult,
  type ApprovalGovernanceOutcome,
  type ApprovalGovernancePolicyInput,
  type PurchaseOrderCommitmentIntentRecord,
  type PurchaseOrderCommitmentIntentState,
  type PurchaseOrderDeliveryWindow,
  type PurchaseOrderGovernanceFinding,
  type PurchaseOrderProposalRecord,
  type PurchaseOrderRevisionProposalRecord,
  type PurchaseOrderValidationResult,
  type RevisionChangeFieldRecord,
  type RevisionComparisonResult,
  type RevisionMaterialityClass,
  type StageApprovalEvidenceRecord,
} from './purchaseOrderContracts.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import { ActorKind, type TenantId } from './security.ts';
import { validateSupplierCommercialOffer } from './supplierCommercialOfferValidators.ts';
import { evaluateSupplierProcurementEligibility } from './supplierIdentityValidators.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: PurchaseOrderGovernanceErrorCode,
  field: string,
  message: string,
  severity: PurchaseOrderGovernanceSeverity = PurchaseOrderGovernanceSeverity.Error,
  policyRef: PurchaseOrderGovernanceFinding['policyRef'] = null,
): PurchaseOrderGovernanceFinding {
  return Object.freeze({ code, severity, field, message, policyRef });
}

function makeResult<T>(
  value: T | null,
  findings: readonly PurchaseOrderGovernanceFinding[],
  unresolved = false,
): PurchaseOrderValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === PurchaseOrderGovernanceSeverity.Error ||
      f.severity === PurchaseOrderGovernanceSeverity.Critical,
  );
  const status: PurchaseOrderValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : unresolved
      ? 'UNRESOLVED_POLICY_REQUIRED'
      : 'VALID';
  return Object.freeze({
    valid: !hasError && !unresolved,
    status,
    value: hasError || unresolved ? null : value,
    findings: Object.freeze([...findings]),
    contractVersion: PURCHASE_ORDER_CONTRACT_VERSION,
    nonClaims: PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly PurchaseOrderGovernanceFinding[],
): PurchaseOrderValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: PURCHASE_ORDER_CONTRACT_VERSION,
    nonClaims: PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: PurchaseOrderGovernanceFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidQuantity,
        field,
        `${field} must be a BigInt ScaledQuantity.`,
      ),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidQuantity,
        field,
        `${field} cannot be negative.`,
      ),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.QuantityOverflow,
        field,
        `${field} exceeds BIGINT ceiling.`,
      ),
    );
    return false;
  }
  return true;
}

function checkNonNegativePaisa(
  raw: unknown,
  field: string,
  findings: PurchaseOrderGovernanceFinding[],
): raw is PaisaAmount {
  if (typeof raw !== 'bigint' || raw < 0n) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidMoneyOrCurrency,
        field,
        `${field} must be a non-negative BigInt PaisaAmount.`,
      ),
    );
    return false;
  }
  return true;
}

function computeLineNetSumPaisa(lines: readonly PurchaseOrderLine[]): PaisaAmount {
  let sum = 0n;
  for (const line of lines) {
    if (typeof line.lineTotalPaisa === 'bigint') {
      sum += line.lineTotalPaisa;
    }
  }
  return sum as PaisaAmount;
}

function validateDeliveryWindow(
  window: PurchaseOrderDeliveryWindow,
  expectedWarehouseId: WarehouseId,
  fieldPrefix: string,
  findings: PurchaseOrderGovernanceFinding[],
): void {
  if (window.destinationWarehouseId !== expectedWarehouseId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
        `${fieldPrefix}.destinationWarehouseId`,
        `Delivery warehouse "${window.destinationWarehouseId}" does not match PO warehouse "${expectedWarehouseId}".`,
      ),
    );
  }
  if (!window.deliveryAddressRef || window.deliveryAddressRef.trim().length === 0) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidDeliveryWindow,
        `${fieldPrefix}.deliveryAddressRef`,
        'deliveryAddressRef must be non-empty.',
      ),
    );
  }

  for (const [subName, eff] of [
    ['expectedDispatchWindow', window.expectedDispatchWindow],
    ['expectedDeliveryWindow', window.expectedDeliveryWindow],
  ] as const) {
    const fromCheck = validateIsoDateOnly(eff.validFrom, `${fieldPrefix}.${subName}.validFrom`);
    if (!fromCheck.valid) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidDeliveryWindow,
          `${fieldPrefix}.${subName}.validFrom`,
          fromCheck.message,
        ),
      );
      continue;
    }
    if (eff.validUntil !== null) {
      const untilCheck = validateIsoDateOnly(eff.validUntil, `${fieldPrefix}.${subName}.validUntil`);
      if (!untilCheck.valid) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.InvalidDeliveryWindow,
            `${fieldPrefix}.${subName}.validUntil`,
            untilCheck.message,
          ),
        );
      } else if (compareIsoDateOnly(eff.validUntil, eff.validFrom) < 0) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.InvalidDeliveryWindow,
            `${fieldPrefix}.${subName}.validUntil`,
            `${subName}.validUntil precedes validFrom.`,
          ),
        );
      }
    }
  }

  if (
    validateIsoDateOnly(window.expectedDispatchWindow.validFrom, 'd').valid &&
    validateIsoDateOnly(window.expectedDeliveryWindow.validFrom, 'd').valid &&
    compareIsoDateOnly(
      window.expectedDeliveryWindow.validFrom,
      window.expectedDispatchWindow.validFrom,
    ) < 0
  ) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidDeliveryWindow,
        `${fieldPrefix}.expectedDeliveryWindow.validFrom`,
        'expectedDeliveryWindow.validFrom precedes expectedDispatchWindow.validFrom.',
      ),
    );
  }
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializePurchaseOrderDeterministically(value: unknown): string {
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

/** Recursively detects own forbidden prototype keys, deep nesting, or oversized arrays. */
export function detectPurchaseOrderHostileInput(
  value: unknown,
  maxDepth = 14,
): PurchaseOrderValidationResult<true> {
  const findings: PurchaseOrderGovernanceFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.MalformedInput,
          path,
          `Input nesting depth exceeds maximum (${maxDepth}).`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_PO_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_PO_COLLECTION_SIZE}.`,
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
            PurchaseOrderGovernanceErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            PurchaseOrderGovernanceSeverity.Critical,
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
// 1. Duplicate PO & Replay Detection
// ---------------------------------------------------------------------------

export function validateNoDuplicatePurchaseOrders(
  orders: readonly Pick<
    PurchaseOrderRecord,
    'purchaseOrderId' | 'poNumber' | 'tenantId' | 'currentRevisionNumber' | 'currentRevision'
  >[],
): PurchaseOrderValidationResult<true> {
  const hostile = detectPurchaseOrderHostileInput(orders);
  if (!hostile.valid) return hostile;

  const findings: PurchaseOrderGovernanceFinding[] = [];
  const seenIds = new Set<string>();
  const seenNumbers = new Set<string>();
  const seenReplayKeys = new Set<string>();

  for (let i = 0; i < orders.length; i++) {
    const po = orders[i];
    if (seenIds.has(po.purchaseOrderId)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicatePurchaseOrder,
          `orders[${i}].purchaseOrderId`,
          `Duplicate purchaseOrderId "${po.purchaseOrderId}".`,
        ),
      );
    } else {
      seenIds.add(po.purchaseOrderId);
    }

    const numKey = JSON.stringify([po.tenantId, po.poNumber.trim().toUpperCase()]);
    if (seenNumbers.has(numKey)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicatePurchaseOrder,
          `orders[${i}].poNumber`,
          `Duplicate PO number "${po.poNumber}" in tenant "${po.tenantId}".`,
        ),
      );
    } else {
      seenNumbers.add(numKey);
    }

    const replayKey = JSON.stringify([
      po.tenantId,
      po.purchaseOrderId,
      po.currentRevisionNumber,
      po.currentRevision.payloadHash,
    ]);
    if (seenReplayKeys.has(replayKey)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.ReplayDetected,
          `orders[${i}]`,
          `Replay-shaped duplicate (tenant, PO, revision, payloadHash) for "${po.purchaseOrderId}".`,
        ),
      );
    } else {
      seenReplayKeys.add(replayKey);
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 2. PO Proposal Identity, Scope, Supplier & Line Integrity
// ---------------------------------------------------------------------------

export function validatePurchaseOrderProposalIntegrity(
  proposal: PurchaseOrderProposalRecord,
  expectedTenantId: TenantId,
  businessDate: string,
): PurchaseOrderValidationResult<true> {
  const hostile = detectPurchaseOrderHostileInput(proposal);
  if (!hostile.valid) return hostile;

  const findings: PurchaseOrderGovernanceFinding[] = [];
  const po = proposal.po;
  const rev = po.currentRevision;

  if (po.tenantId !== expectedTenantId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.TenantMismatch,
        'po.tenantId',
        `PO tenant "${po.tenantId}" does not match expected "${expectedTenantId}".`,
      ),
    );
  }
  if (rev.purchaseOrderId !== po.purchaseOrderId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
        'po.currentRevision.purchaseOrderId',
        'Current revision purchaseOrderId does not match header purchaseOrderId.',
      ),
    );
  }
  if (rev.revisionNumber !== po.currentRevisionNumber) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidRevisionSequence,
        'po.currentRevisionNumber',
        `Header currentRevisionNumber (${po.currentRevisionNumber}) != currentRevision.revisionNumber (${rev.revisionNumber}).`,
      ),
    );
  }
  if (rev.isImmutableSnapshot !== true) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.HistoricalRevisionMutation,
        'po.currentRevision.isImmutableSnapshot',
        'Current PO revision snapshot must declare isImmutableSnapshot: true.',
      ),
    );
  }
  if (rev.tenantId !== po.tenantId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.TenantMismatch,
        'po.currentRevision.tenantId',
        'Current revision tenant does not match PO header tenant.',
      ),
    );
  }
  if (rev.warehouseId !== po.warehouseId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
        'po.currentRevision.warehouseId',
        'Current revision warehouse does not match PO header warehouse.',
      ),
    );
  }
  if (rev.supplierId !== po.supplierId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.SupplierMismatch,
        'po.currentRevision.supplierId',
        'Current revision supplier does not match PO header supplier.',
      ),
    );
  }
  if (proposal.isSupplierMasterAuthority !== false || proposal.isPersisted !== false) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.MalformedInput,
        'proposal',
        'PO proposal cannot claim supplier-master authority or persistence.',
      ),
    );
  }

  // Canonical cross-tenant & fail-closed warehouse scope check (`MW-GAP-10`).
  const scopeCheck = validateCrossTenantAndWarehouseScope({
    tenantContext: proposal.actorContext.tenantContext,
    principal: proposal.actorContext.principal,
    documentTenantId: po.tenantId,
    referencedTenantIds: [
      { field: 'po.currentRevision.tenantId', tenantId: rev.tenantId },
      ...(proposal.supplierProfileRef
        ? [{ field: 'supplierProfileRef.identity.tenantId', tenantId: proposal.supplierProfileRef.identity.tenantId }]
        : []),
    ],
    documentWarehouseId: po.warehouseId,
    referencedWarehouseIds: [
      { field: 'po.currentRevision.warehouseId', warehouseId: rev.warehouseId },
      { field: 'deliveryWindow.destinationWarehouseId', warehouseId: proposal.deliveryWindow.destinationWarehouseId },
    ],
    warehouseAccessGrant: proposal.actorContext.warehouseAccessGrant,
  });
  if (!scopeCheck.valid) {
    for (const f of scopeCheck.findings) {
      findings.push(
        makeFinding(
          f.code.includes('TENANT_CONTEXT')
            ? PurchaseOrderGovernanceErrorCode.TenantContextUnverified
            : f.code.includes('TENANT')
              ? PurchaseOrderGovernanceErrorCode.TenantMismatch
              : f.code.includes('ACCESS_UNAVAILABLE')
                ? PurchaseOrderGovernanceErrorCode.WarehouseAccessUnavailable
                : f.code.includes('ACCESS_DENIED')
                  ? PurchaseOrderGovernanceErrorCode.WarehouseAccessDenied
                  : PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
          f.field,
          f.message,
        ),
      );
    }
  }

  // Supplier eligibility (never creates a supplier master).
  if (!proposal.supplierProfileRef) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.SupplierIneligible,
        'supplierProfileRef',
        'Supplier procurement profile reference is required to verify eligibility.',
      ),
    );
  } else {
    if (proposal.supplierProfileRef.identity.supplierId !== po.supplierId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.SupplierMismatch,
          'supplierProfileRef.identity.supplierId',
          'Supplier profile supplierId does not match PO supplierId.',
        ),
      );
    }
    const elig = evaluateSupplierProcurementEligibility({
      profile: proposal.supplierProfileRef,
      expectedTenantId: po.tenantId,
      targetWarehouseId: po.warehouseId,
      businessDate,
    });
    if (!elig.valid) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.SupplierIneligible,
          'supplierProfileRef',
          `Supplier "${po.supplierId}" ineligible: ${elig.value?.decision ?? 'invalid profile'}.`,
        ),
      );
    }
  }

  // Delivery window
  validateDeliveryWindow(proposal.deliveryWindow, po.warehouseId, 'deliveryWindow', findings);

  // Line uniqueness, exact BigInt quantities & money, header/proposal alignment
  if (rev.lines.length === 0) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.MalformedInput,
        'po.currentRevision.lines',
        'PO revision must contain at least one line.',
      ),
    );
  }

  const seenLineIds = new Set<string>();
  const seenProdUnits = new Set<string>();
  for (let i = 0; i < rev.lines.length; i++) {
    const line = rev.lines[i];
    if (seenLineIds.has(line.lineId)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicateLineId,
          `po.currentRevision.lines[${i}].lineId`,
          `Duplicate PO lineId "${line.lineId}".`,
        ),
      );
    } else {
      seenLineIds.add(line.lineId);
    }
    const prodKey = JSON.stringify([line.productId, line.baseUnitId]);
    if (seenProdUnits.has(prodKey)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicateProductLine,
          `po.currentRevision.lines[${i}]`,
          `Duplicate product/unit line for "${line.productId}" / "${line.baseUnitId}".`,
        ),
      );
    } else {
      seenProdUnits.add(prodKey);
    }

    checkScaledNonNegative(line.orderedQty, `lines[${i}].orderedQty`, findings);
    checkScaledNonNegative(line.approvedQty, `lines[${i}].approvedQty`, findings);
    checkScaledNonNegative(line.freeGoodsQty, `lines[${i}].freeGoodsQty`, findings);
    checkScaledNonNegative(line.cancelledQty, `lines[${i}].cancelledQty`, findings);
    checkScaledNonNegative(line.shortClosedQty, `lines[${i}].shortClosedQty`, findings);
    checkNonNegativePaisa(line.lineTotalPaisa, `lines[${i}].lineTotalPaisa`, findings);

    if (line.orderedQty === 0n && line.freeGoodsQty === 0n) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidQuantity,
          `lines[${i}]`,
          'PO line must order a positive paid or free-goods quantity.',
        ),
      );
    }
    if (line.cancelledQty + line.shortClosedQty > line.orderedQty) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidQuantity,
          `lines[${i}].cancelledQty`,
          'cancelledQty + shortClosedQty cannot exceed orderedQty.',
        ),
      );
    }
    if (line.currency !== proposal.commercialTerms.currency) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidMoneyOrCurrency,
          `lines[${i}].currency`,
          `Line currency "${line.currency}" mismatches commercial terms currency "${proposal.commercialTerms.currency}".`,
        ),
      );
    }
  }

  for (let i = 0; i < proposal.lineProposals.length; i++) {
    const lp = proposal.lineProposals[i];
    if (!seenLineIds.has(lp.line.lineId)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.MalformedInput,
          `lineProposals[${i}].line.lineId`,
          `lineProposal references unknown PO lineId "${lp.line.lineId}".`,
        ),
      );
    }
    if (lp.productId !== lp.line.productId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.ProductMismatch,
          `lineProposals[${i}].productId`,
          'lineProposal productId does not match canonical PO line productId.',
        ),
      );
    }
    if (lp.baseUnitId !== lp.line.baseUnitId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.UnitMismatch,
          `lineProposals[${i}].baseUnitId`,
          'lineProposal baseUnitId does not match canonical PO line baseUnitId.',
        ),
      );
    }
    validateDeliveryWindow(lp.deliveryWindow, po.warehouseId, `lineProposals[${i}].deliveryWindow`, findings);
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 3. Requisition-to-PO Quantity Consistency
// ---------------------------------------------------------------------------

export function validatePurchaseOrderRequisitionConsistency(
  proposal: PurchaseOrderProposalRecord,
  requisitions: readonly PurchaseRequisitionRecord[],
): PurchaseOrderValidationResult<true> {
  const findings: PurchaseOrderGovernanceFinding[] = [];
  const reqMap = new Map<string, PurchaseRequisitionRecord>();
  for (const req of requisitions) {
    reqMap.set(req.requisitionId, req);
  }

  const seenReqLineRefs = new Set<string>();

  for (const reqId of proposal.linkedRequisitionIds) {
    const req = reqMap.get(reqId);
    if (!req) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.RequisitionLineMissing,
          `linkedRequisitionIds.${reqId}`,
          `Linked requisition "${reqId}" was not supplied.`,
        ),
      );
      continue;
    }
    if (req.tenantId !== proposal.po.tenantId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.TenantMismatch,
          `requisition.${reqId}.tenantId`,
          'Linked requisition tenant does not match PO tenant.',
        ),
      );
    }
    if (req.warehouseId !== proposal.po.warehouseId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
          `requisition.${reqId}.warehouseId`,
          'Linked requisition warehouse does not match PO warehouse.',
        ),
      );
    }
    if (
      req.status !== RequisitionLifecycleStatus.Approved &&
      req.status !== RequisitionLifecycleStatus.ConvertedToPo
    ) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.RequisitionNotApproved,
          `requisition.${reqId}.status`,
          `Requisition "${reqId}" status "${req.status}" is not approved or converted_to_po.`,
        ),
      );
    }
  }

  for (let i = 0; i < proposal.lineProposals.length; i++) {
    const lp = proposal.lineProposals[i];
    if (!lp.requisitionId || !lp.requisitionLineId) continue;

    const refKey = JSON.stringify([lp.requisitionId, lp.requisitionLineId]);
    if (seenReqLineRefs.has(refKey)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicateLineId,
          `lineProposals[${i}].requisitionLineId`,
          `Duplicate mapping to requisition line "${lp.requisitionId}:${lp.requisitionLineId}".`,
        ),
      );
    } else {
      seenReqLineRefs.add(refKey);
    }

    const req = reqMap.get(lp.requisitionId);
    if (!req) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.RequisitionLineMissing,
          `lineProposals[${i}].requisitionId`,
          `Referenced requisition "${lp.requisitionId}" not found.`,
        ),
      );
      continue;
    }
    const reqLine = req.lines.find((l) => l.lineId === lp.requisitionLineId);
    if (!reqLine) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.RequisitionLineMissing,
          `lineProposals[${i}].requisitionLineId`,
          `Requisition line "${lp.requisitionLineId}" not found on "${lp.requisitionId}".`,
        ),
      );
      continue;
    }
    if (reqLine.productId !== lp.productId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.ProductMismatch,
          `lineProposals[${i}].productId`,
          'PO line productId differs from linked requisition line productId.',
        ),
      );
    }
    if (reqLine.baseUnitId !== lp.baseUnitId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.UnitMismatch,
          `lineProposals[${i}].baseUnitId`,
          'PO line baseUnitId differs from linked requisition line baseUnitId.',
        ),
      );
    }
    if (
      lp.requestedFromRequisitionQty !== null &&
      lp.requestedFromRequisitionQty !== reqLine.requestedQty
    ) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidQuantity,
          `lineProposals[${i}].requestedFromRequisitionQty`,
          `Declared requestedFromRequisitionQty (${lp.requestedFromRequisitionQty}) differs from requisition line requestedQty (${reqLine.requestedQty}).`,
        ),
      );
    }
    if (lp.line.orderedQty > reqLine.requestedQty && !lp.excessOverRequisitionOverrideRef) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.OrderedExceedsRequisition,
          `lineProposals[${i}].line.orderedQty`,
          `PO orderedQty (${lp.line.orderedQty}) exceeds requisition requestedQty (${reqLine.requestedQty}) without override approval reference.`,
        ),
      );
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 4. Offer, MOQ/Pack & Commercial Terms Integrity (Preserves OD-01–OD-10)
// ---------------------------------------------------------------------------

export function validatePurchaseOrderOfferAndCommercialIntegrity(
  proposal: PurchaseOrderProposalRecord,
  businessDate: string,
  unresolvedOdPolicies: readonly UnresolvedPolicyInput[] = [],
): PurchaseOrderValidationResult<true> {
  const findings: PurchaseOrderGovernanceFinding[] = [];
  let hasUnresolvedPolicy = false;

  if (proposal.commercialTerms.currency !== SUPPORTED_COST_CURRENCY) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidMoneyOrCurrency,
        'commercialTerms.currency',
        `Currency "${proposal.commercialTerms.currency}" requires ratified OD-06 FX policy.`,
        PurchaseOrderGovernanceSeverity.Error,
        'OD-06',
      ),
    );
  }

  // Reuse canonical P4.2 commercial terms validator (preserves OD-04/05/06 warnings/errors).
  const termsCheck = validateCommercialTermsEvidence(proposal.commercialTerms);
  for (const f of termsCheck.findings) {
    if (f.severity === 'WARNING') {
      hasUnresolvedPolicy = true;
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.UnresolvedOwnerDecision,
          `commercialTerms.${f.field}`,
          f.message,
          PurchaseOrderGovernanceSeverity.Warning,
          f.policyRef ?? null,
        ),
      );
    } else {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.CommercialTermsInvalid,
          `commercialTerms.${f.field}`,
          f.message,
          PurchaseOrderGovernanceSeverity.Error,
          f.policyRef ?? null,
        ),
      );
    }
  }

  // Check caller-supplied OD-01–OD-10 policy wrappers.
  if (unresolvedOdPolicies.length > 0) {
    const odCheck = validateUnresolvedOdPolicyInputs(unresolvedOdPolicies);
    for (const f of odCheck.findings) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.UnresolvedOwnerDecision,
          f.field,
          f.message,
          PurchaseOrderGovernanceSeverity.Error,
          f.policyRef ?? null,
        ),
      );
    }
  }

  // Validate per-line offers, MOQ, pack multiple, and exact rate alignment.
  for (let i = 0; i < proposal.lineProposals.length; i++) {
    const lp = proposal.lineProposals[i];
    const line = lp.line;
    const offer = proposal.candidateOffersByLineId[line.lineId];

    if (line.offerRef && !offer) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.OfferInvalidOrExpired,
          `lineProposals[${i}].line.offerRef`,
          `Referenced offer "${line.offerRef}" not supplied in candidateOffersByLineId.`,
        ),
      );
      continue;
    }

    if (offer) {
      if (offer.supplierId !== proposal.po.supplierId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.SupplierMismatch,
            `candidateOffersByLineId.${line.lineId}.supplierId`,
            'Offer supplierId does not match PO supplierId.',
          ),
        );
      }
      if (offer.productId !== line.productId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.ProductMismatch,
            `candidateOffersByLineId.${line.lineId}.productId`,
            'Offer productId does not match PO line productId.',
          ),
        );
      }
      if (offer.warehouseId !== null && offer.warehouseId !== proposal.po.warehouseId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
            `candidateOffersByLineId.${line.lineId}.warehouseId`,
            'Offer warehouseId does not match PO warehouseId.',
          ),
        );
      }
      if (lp.priceListId !== null && lp.priceListId !== offer.priceListId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.OfferPriceListMismatch,
            `lineProposals[${i}].priceListId`,
            'PO line priceListId mismatches offer priceListId.',
          ),
        );
      }
      if (lp.priceListRevisionId !== null && lp.priceListRevisionId !== offer.priceListRevisionId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.OfferPriceListMismatch,
            `lineProposals[${i}].priceListRevisionId`,
            'PO line priceListRevisionId mismatches offer priceListRevisionId.',
          ),
        );
      }

      const offerCheck = validateSupplierCommercialOffer({
        offer,
        expectedTenantId: proposal.po.tenantId,
        tenantContext: proposal.actorContext.tenantContext,
        businessDate,
      });
      if (!offerCheck.valid) {
        if (offerCheck.status === 'UNRESOLVED_POLICY_REQUIRED') {
          hasUnresolvedPolicy = true;
          findings.push(
            makeFinding(
              PurchaseOrderGovernanceErrorCode.UnresolvedOwnerDecision,
              `candidateOffersByLineId.${line.lineId}`,
              'Offer carries unresolved OD-03 unit-cost precision policy.',
              PurchaseOrderGovernanceSeverity.Warning,
              'OD-03',
            ),
          );
        } else {
          findings.push(
            makeFinding(
              PurchaseOrderGovernanceErrorCode.OfferInvalidOrExpired,
              `candidateOffersByLineId.${line.lineId}`,
              `Offer "${offer.offerId}" failed validity checks (${offerCheck.findings.map((f) => f.code).join(', ')}).`,
            ),
          );
        }
      }

      // Check exact rate consistency when both line & offer expose canonical decimals.
      if (
        lp.exactOfferRate &&
        lp.exactOfferRate.canonicalDecimal !== line.unitRate.canonicalDecimal
      ) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.OfferRateMismatch,
            `lineProposals[${i}].exactOfferRate`,
            `PO line rate "${line.unitRate.canonicalDecimal}" differs from referenced offer rate "${lp.exactOfferRate.canonicalDecimal}".`,
          ),
        );
      }

      // Reuse canonical MOQ & pack-multiple validator.
      const moqCheck = validateMoqAndPackConstraints(
        line.orderedQty,
        offer.moqConstraint,
        Boolean(lp.moqOverrideApprovalRef || offer.moqConstraint.allowBelowMoqOverrideRef),
      );
      if (!moqCheck.valid) {
        for (const f of moqCheck.findings) {
          findings.push(
            makeFinding(
              f.code === 'PROC_MOQ_NOT_MET'
                ? PurchaseOrderGovernanceErrorCode.MoqNotMet
                : PurchaseOrderGovernanceErrorCode.PackMultipleViolation,
              `lineProposals[${i}].line.orderedQty`,
              f.message,
            ),
          );
        }
      }
    } else if (line.moqConstraint) {
      const moqCheck = validateMoqAndPackConstraints(
        line.orderedQty,
        line.moqConstraint,
        Boolean(lp.moqOverrideApprovalRef || line.moqConstraint.allowBelowMoqOverrideRef),
      );
      if (!moqCheck.valid) {
        for (const f of moqCheck.findings) {
          findings.push(
            makeFinding(
              f.code === 'PROC_MOQ_NOT_MET'
                ? PurchaseOrderGovernanceErrorCode.MoqNotMet
                : PurchaseOrderGovernanceErrorCode.PackMultipleViolation,
              `lineProposals[${i}].line.orderedQty`,
              f.message,
            ),
          );
        }
      }
    }
  }

  return makeResult(true, findings, hasUnresolvedPolicy);
}

// ---------------------------------------------------------------------------
// 5. Immutable Revision Comparison & Chain Validation
// ---------------------------------------------------------------------------

/**
 * Deterministic diff between two PO revision snapshots.
 * Conservative rule: any change to supplier, warehouse, currency, product, unit,
 * quantity, rate, total, free goods, tax, discount, freight, or scheme is `MATERIAL`.
 * Only `changeReason` metadata changes are `NON_MATERIAL`.
 */
export function comparePurchaseOrderRevisions(
  previous: PurchaseOrderRevisionRecord,
  next: PurchaseOrderRevisionRecord,
): RevisionComparisonResult {
  const changes: RevisionChangeFieldRecord[] = [];
  const findings: PurchaseOrderGovernanceFinding[] = [];

  if (previous.purchaseOrderId !== next.purchaseOrderId) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
        'purchaseOrderId',
        'Cannot compare revisions belonging to different purchase orders.',
      ),
    );
  }

  const pushChange = (
    fieldPath: string,
    category: RevisionChangeFieldRecord['category'],
    materiality: RevisionMaterialityClass,
    prevVal: string,
    nextVal: string,
    reason: string,
  ): void => {
    changes.push(
      Object.freeze({
        fieldPath,
        category,
        materiality,
        previousValueSummary: prevVal,
        nextValueSummary: nextVal,
        reason,
      }),
    );
  };

  if (previous.supplierId !== next.supplierId) {
    pushChange('supplierId', 'supplier_identity', 'MATERIAL', previous.supplierId, next.supplierId, 'Supplier changed.');
  }
  if (previous.warehouseId !== next.warehouseId) {
    pushChange('warehouseId', 'header_scope', 'MATERIAL', previous.warehouseId, next.warehouseId, 'Destination warehouse changed.');
  }
  if (previous.commercialTerms.currency !== next.commercialTerms.currency) {
    pushChange('commercialTerms.currency', 'currency', 'MATERIAL', previous.commercialTerms.currency, next.commercialTerms.currency, 'Currency changed.');
  }
  if (
    serializePurchaseOrderDeterministically(previous.commercialTerms) !==
    serializePurchaseOrderDeterministically(next.commercialTerms)
  ) {
    pushChange(
      'commercialTerms',
      'commercial_terms',
      'MATERIAL',
      `hash:${previous.commercialTerms.availabilityState}`,
      `hash:${next.commercialTerms.availabilityState}`,
      'Commercial terms (discount/freight/tax/credit/schemes) changed.',
    );
  }

  const prevLines = new Map(previous.lines.map((l) => [l.lineId, l]));
  const nextLines = new Map(next.lines.map((l) => [l.lineId, l]));

  const allLineIds = [...new Set([...prevLines.keys(), ...nextLines.keys()])].sort(cmpAscii);
  for (const lineId of allLineIds) {
    const p = prevLines.get(lineId);
    const n = nextLines.get(lineId);
    if (!p && n) {
      pushChange(`lines.${lineId}`, 'line_added', 'MATERIAL', 'ABSENT', `${n.productId}:${n.orderedQty}`, 'Line added.');
      continue;
    }
    if (p && !n) {
      pushChange(`lines.${lineId}`, 'line_removed', 'MATERIAL', `${p.productId}:${p.orderedQty}`, 'ABSENT', 'Line removed.');
      continue;
    }
    if (!p || !n) continue;

    if (p.productId !== n.productId || p.baseUnitId !== n.baseUnitId) {
      pushChange(`lines.${lineId}.productOrUnit`, 'line_product_or_unit', 'MATERIAL', `${p.productId}/${p.baseUnitId}`, `${n.productId}/${n.baseUnitId}`, 'Line SKU or base unit changed.');
    }
    if (p.orderedQty !== n.orderedQty || p.approvedQty !== n.approvedQty) {
      pushChange(`lines.${lineId}.quantity`, 'line_quantity', 'MATERIAL', `${p.orderedQty}/${p.approvedQty}`, `${n.orderedQty}/${n.approvedQty}`, 'Ordered or approved quantity changed.');
    }
    if (p.freeGoodsQty !== n.freeGoodsQty) {
      pushChange(`lines.${lineId}.freeGoodsQty`, 'line_free_goods', 'MATERIAL', `${p.freeGoodsQty}`, `${n.freeGoodsQty}`, 'Free-goods quantity changed.');
    }
    if (
      p.unitRate.canonicalDecimal !== n.unitRate.canonicalDecimal ||
      p.lineTotalPaisa !== n.lineTotalPaisa ||
      p.currency !== n.currency
    ) {
      pushChange(
        `lines.${lineId}.pricing`,
        'line_price_or_rate',
        'MATERIAL',
        `${p.currency}:${p.unitRate.canonicalDecimal}:${p.lineTotalPaisa}`,
        `${n.currency}:${n.unitRate.canonicalDecimal}:${n.lineTotalPaisa}`,
        'Unit rate, currency, or line total changed.',
      );
    }
    if (serializePurchaseOrderDeterministically(p.taxLines) !== serializePurchaseOrderDeterministically(n.taxLines)) {
      pushChange(`lines.${lineId}.taxLines`, 'line_tax', 'MATERIAL', `${p.taxLines.length} lines`, `${n.taxLines.length} lines`, 'Tax evidence lines changed.');
    }
  }

  if (changes.length === 0 && previous.changeReason !== next.changeReason) {
    pushChange(
      'changeReason',
      'metadata_only',
      'NON_MATERIAL',
      previous.changeReason,
      next.changeReason,
      'Non-material administrative note change only.',
    );
  }

  const overallMateriality: RevisionMaterialityClass = changes.some((c) => c.materiality === 'MATERIAL')
    ? 'MATERIAL'
    : changes.some((c) => c.materiality === 'UNKNOWN_REQUIRES_REVIEW')
      ? 'UNKNOWN_REQUIRES_REVIEW'
      : 'NON_MATERIAL';

  return Object.freeze({
    purchaseOrderId: next.purchaseOrderId,
    fromRevisionId: previous.revisionId,
    toRevisionId: next.revisionId,
    fromRevisionNumber: previous.revisionNumber,
    toRevisionNumber: next.revisionNumber,
    overallMateriality,
    requiresReapproval: overallMateriality !== 'NON_MATERIAL',
    changes: Object.freeze(changes),
    findings: Object.freeze(findings),
  });
}

export interface RevisionChainValidationSummary {
  readonly purchaseOrderId: string;
  readonly revisionCount: number;
  readonly latestRevisionNumber: number;
  readonly latestRevisionId: string;
  readonly comparisons: readonly RevisionComparisonResult[];
  readonly latestChangeMateriality: RevisionMaterialityClass | null;
  readonly requiresReapprovalFromLatestChange: boolean;
}

export function validatePurchaseOrderRevisionChain(
  revisions: readonly PurchaseOrderRevisionProposalRecord[],
  expectedTenantId: TenantId,
  expectedWarehouseId: WarehouseId,
  maxChainLength: number | null = null,
): PurchaseOrderValidationResult<RevisionChainValidationSummary> {
  const hostile = detectPurchaseOrderHostileInput(revisions);
  if (!hostile.valid) return makeFailure<RevisionChainValidationSummary>(hostile.findings);

  const findings: PurchaseOrderGovernanceFinding[] = [];
  if (revisions.length === 0) {
    return makeFailure([
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidRevisionSequence,
        'revisions',
        'Revision chain cannot be empty.',
      ),
    ]);
  }
  if (maxChainLength !== null && revisions.length > maxChainLength) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.CollectionLimitExceeded,
        'revisions',
        `Revision chain length (${revisions.length}) exceeds policy maxRevisionChainLength (${maxChainLength}).`,
      ),
    );
  }

  const poId = revisions[0].revision.purchaseOrderId;
  const seenIds = new Set<string>();
  const seenNums = new Set<number>();

  // Check duplicates and per-revision snapshot invariants BEFORE sorting.
  for (let i = 0; i < revisions.length; i++) {
    const r = revisions[i];
    const rev = r.revision;
    if (seenIds.has(rev.revisionId)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicateRevisionId,
          `revisions[${i}].revision.revisionId`,
          `Duplicate revisionId "${rev.revisionId}".`,
        ),
      );
    } else {
      seenIds.add(rev.revisionId);
    }

    if (!Number.isInteger(rev.revisionNumber) || rev.revisionNumber < 1) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidRevisionSequence,
          `revisions[${i}].revision.revisionNumber`,
          `Revision number must be a positive integer >= 1 (got ${rev.revisionNumber}).`,
        ),
      );
    } else if (seenNums.has(rev.revisionNumber)) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.DuplicateRevisionNumber,
          `revisions[${i}].revision.revisionNumber`,
          `Duplicate revisionNumber ${rev.revisionNumber}.`,
        ),
      );
    } else {
      seenNums.add(rev.revisionNumber);
    }

    if (rev.purchaseOrderId !== poId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
          `revisions[${i}].revision.purchaseOrderId`,
          `Revision "${rev.revisionId}" belongs to PO "${rev.purchaseOrderId}", expected "${poId}".`,
        ),
      );
    }
    if (rev.tenantId !== expectedTenantId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.TenantMismatch,
          `revisions[${i}].revision.tenantId`,
          'Revision tenant mismatch.',
        ),
      );
    }
    if (rev.warehouseId !== expectedWarehouseId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.WarehouseMismatch,
          `revisions[${i}].revision.warehouseId`,
          'Revision warehouse mismatch.',
        ),
      );
    }
    if (rev.isImmutableSnapshot !== true || r.isDurableImmutabilityGuaranteed !== false) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.HistoricalRevisionMutation,
          `revisions[${i}]`,
          'Revision must declare isImmutableSnapshot: true and isDurableImmutabilityGuaranteed: false.',
        ),
      );
    }
    if (!rev.payloadHash || rev.payloadHash.trim().length === 0) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.HistoricalRevisionMutation,
          `revisions[${i}].revision.payloadHash`,
          'Revision payloadHash is required to anchor immutable snapshot identity.',
        ),
      );
    }
    if (r.previousRevisionId !== rev.supersededRevisionId) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
          `revisions[${i}].previousRevisionId`,
          'previousRevisionId disagrees with canonical supersededRevisionId.',
        ),
      );
    }
    if (r.revisionStatus === 'cancelled') {
      if (!r.cancellationEvidence || !r.cancellationEvidence.reason.trim()) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.InvalidCancellationEvidence,
            `revisions[${i}].cancellationEvidence`,
            'Cancelled revision requires explicit cancellationEvidence with reason.',
          ),
        );
      }
    }
  }

  // Sort deterministically by revisionNumber to verify contiguous sequence & chain links.
  const ordered = [...revisions].sort((a, b) => a.revision.revisionNumber - b.revision.revisionNumber);
  const comparisons: RevisionComparisonResult[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const curr = ordered[i];
    const expectedNum = i + 1;
    if (curr.revision.revisionNumber !== expectedNum) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.InvalidRevisionSequence,
          `revisions[${i}].revision.revisionNumber`,
          `Expected contiguous revisionNumber ${expectedNum}, got ${curr.revision.revisionNumber}.`,
        ),
      );
    }

    if (i === 0) {
      if (curr.revision.supersededRevisionId !== null || curr.previousRevisionNumber !== null) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
            `revisions[0].previousRevisionId`,
            'Initial revision 1 cannot reference a prior superseded revision.',
          ),
        );
      }
    } else {
      const prev = ordered[i - 1];
      if (curr.revision.supersededRevisionId !== prev.revision.revisionId) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
            `revisions[${i}].supersededRevisionId`,
            `Revision ${curr.revision.revisionNumber} must link to previous revisionId "${prev.revision.revisionId}".`,
          ),
        );
      }
      if (
        curr.previousRevisionNumber !== null &&
        curr.previousRevisionNumber !== prev.revision.revisionNumber
      ) {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.BrokenRevisionChain,
            `revisions[${i}].previousRevisionNumber`,
            `Revision ${curr.revision.revisionNumber} previousRevisionNumber (${curr.previousRevisionNumber}) != ${prev.revision.revisionNumber}.`,
          ),
        );
      }

      // Historical mutation guard: superseded earlier revision must carry matching supersession evidence!
      if (prev.revisionStatus !== 'superseded' && prev.revisionStatus !== 'cancelled') {
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.HistoricalRevisionMutation,
            `revisions[${i - 1}].revisionStatus`,
            `Prior revision ${prev.revision.revisionNumber} must be marked superseded or cancelled when revision ${curr.revision.revisionNumber} exists.`,
          ),
        );
      }
      if (prev.revisionStatus === 'superseded') {
        if (
          !prev.supersessionEvidence ||
          prev.supersessionEvidence.supersededByRevisionId !== curr.revision.revisionId ||
          prev.supersessionEvidence.supersededByRevisionNumber !== curr.revision.revisionNumber
        ) {
          findings.push(
            makeFinding(
              PurchaseOrderGovernanceErrorCode.InvalidSupersessionEvidence,
              `revisions[${i - 1}].supersessionEvidence`,
              `Prior revision ${prev.revision.revisionNumber} lacks matching supersessionEvidence pointing to "${curr.revision.revisionId}".`,
            ),
          );
        }
      }

      comparisons.push(comparePurchaseOrderRevisions(prev.revision, curr.revision));
    }
  }

  const latest = ordered[ordered.length - 1];
  const latestCmp = comparisons.length > 0 ? comparisons[comparisons.length - 1] : null;
  const summary: RevisionChainValidationSummary = Object.freeze({
    purchaseOrderId: poId,
    revisionCount: ordered.length,
    latestRevisionNumber: latest.revision.revisionNumber,
    latestRevisionId: latest.revision.revisionId,
    comparisons: Object.freeze(comparisons),
    latestChangeMateriality: latestCmp ? latestCmp.overallMateriality : null,
    requiresReapprovalFromLatestChange: latestCmp ? latestCmp.requiresReapproval : false,
  });

  return makeResult(summary, findings);
}

/** Reuses canonical P4.2 `PURCHASE_ORDER_LIFECYCLE` transition evaluator. */
export function validatePurchaseOrderTransition(
  proposal: PurchaseOrderProposalRecord,
  toStatus: PurchaseOrderLifecycleStatus,
  providedEvidence: readonly string[],
): PurchaseOrderValidationResult<EvaluatedTransitionResult<PurchaseOrderLifecycleStatus>> {
  const res = evaluateLifecycleTransition(PURCHASE_ORDER_LIFECYCLE, {
    from: proposal.po.status,
    to: toStatus,
    providedEvidence,
    principal: proposal.actorContext.principal,
    tenantContext: proposal.actorContext.tenantContext,
    targetTenantId: proposal.po.tenantId,
    targetWarehouseId: proposal.po.warehouseId,
    warehouseAccessGrant: proposal.actorContext.warehouseAccessGrant,
    creatorActorId: proposal.po.createdBy,
  });

  if (!res.valid || !res.value) {
    return makeFailure(
      res.findings.map((f) =>
        makeFinding(
          f.code === 'PROC_AI_MUTATION_FORBIDDEN'
            ? PurchaseOrderGovernanceErrorCode.AiApprovalForbidden
            : f.code === 'PROC_SOD_VIOLATION'
              ? PurchaseOrderGovernanceErrorCode.SegregationOfDutiesViolation
              : f.code === 'PROC_TENANT_MISMATCH'
                ? PurchaseOrderGovernanceErrorCode.TenantMismatch
                : f.code === 'PROC_TENANT_CONTEXT_UNVERIFIED'
                  ? PurchaseOrderGovernanceErrorCode.TenantContextUnverified
                  : f.code === 'PROC_WAREHOUSE_ACCESS_UNAVAILABLE'
                    ? PurchaseOrderGovernanceErrorCode.WarehouseAccessUnavailable
                    : f.code === 'PROC_WAREHOUSE_ACCESS_DENIED'
                      ? PurchaseOrderGovernanceErrorCode.WarehouseAccessDenied
                      : PurchaseOrderGovernanceErrorCode.IllegalLifecycleTransition,
          f.field,
          f.message,
        ),
      ),
    );
  }

  return makeResult(res.value, []);
}

// ---------------------------------------------------------------------------
// 6. Deterministic Approval Governance Evaluator
// ---------------------------------------------------------------------------

function validateDelegation(
  delegation: ApprovalDelegationEvidence,
  expectedTenantId: TenantId,
  expectedWarehouseId: WarehouseId,
  requiredPermission: string,
  totalAmountPaisa: PaisaAmount,
  currency: string,
  creatorActorId: string,
  approverActorId: string,
  policyAllowsDelegation: boolean,
  asOfTimestamp: string,
  fieldPrefix: string,
  findings: PurchaseOrderGovernanceFinding[],
): boolean {
  const before = findings.length;
  if (!policyAllowsDelegation || !delegation.policyAllowsDelegation) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.DelegationInvalid,
        fieldPrefix,
        'Approval delegation is not permitted by explicit policy.',
      ),
    );
  }
  if (delegation.tenantId !== expectedTenantId) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.TenantMismatch, `${fieldPrefix}.tenantId`, 'Delegation tenant mismatch.'));
  }
  if (delegation.warehouseId !== null && delegation.warehouseId !== expectedWarehouseId) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.WarehouseMismatch, `${fieldPrefix}.warehouseId`, 'Delegation warehouse mismatch.'));
  }
  if (delegation.delegateActorId !== approverActorId) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, `${fieldPrefix}.delegateActorId`, 'Delegation delegateActorId does not match approverActorId.'));
  }
  if (delegation.delegatorActorId === creatorActorId || delegation.delegateActorId === creatorActorId) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.SegregationOfDutiesViolation, fieldPrefix, 'Delegation cannot bypass Segregation of Duties against creator.'));
  }
  if (delegation.requiredPermission !== requiredPermission) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, `${fieldPrefix}.requiredPermission`, 'Delegation permission scope mismatch.'));
  }
  if (delegation.currency !== currency) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, `${fieldPrefix}.currency`, 'Delegation currency mismatch.'));
  }
  if (delegation.maxAmountPaisa !== null && totalAmountPaisa > delegation.maxAmountPaisa) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.DelegationInvalid,
        `${fieldPrefix}.maxAmountPaisa`,
        `PO total (${totalAmountPaisa}) exceeds delegation cap (${delegation.maxAmountPaisa}).`,
      ),
    );
  }
  if (delegation.revokedAt !== null) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, `${fieldPrefix}.revokedAt`, 'Delegation has been revoked.'));
  }
  if (!delegation.signOffEvidenceRef || delegation.signOffEvidenceRef.trim().length === 0) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, `${fieldPrefix}.signOffEvidenceRef`, 'Delegation requires signOffEvidenceRef.'));
  }

  const fromOk = parseStrictIsoTimestamp(delegation.validFrom, `${fieldPrefix}.validFrom`);
  const untilOk = parseStrictIsoTimestamp(delegation.validUntil, `${fieldPrefix}.validUntil`);
  const asOfOk = parseStrictIsoTimestamp(asOfTimestamp, 'asOfTimestamp');
  if (!fromOk.valid || !untilOk.valid || !asOfOk.valid) {
    findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, fieldPrefix, 'Invalid ISO timestamps on delegation validity window.'));
  } else {
    const asOfMs = Date.parse(asOfOk.value.raw);
    if (asOfMs < Date.parse(fromOk.value.raw) || asOfMs > Date.parse(untilOk.value.raw)) {
      findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.DelegationInvalid, fieldPrefix, 'Delegation is outside its valid window.'));
    }
  }

  return findings.length === before;
}

export interface ApprovalGovernanceEvaluationInput {
  readonly po: PurchaseOrderRecord;
  readonly policy: ApprovalGovernancePolicyInput;
  readonly stageEvidence: readonly StageApprovalEvidenceRecord[];
  readonly latestChangeMateriality: RevisionMaterialityClass | null;
  readonly asOfTimestamp: string;
}

export function evaluatePurchaseOrderApprovalGovernance(
  input: ApprovalGovernanceEvaluationInput,
): ApprovalGovernanceEvaluationResult {
  const findings: PurchaseOrderGovernanceFinding[] = [];
  const rev = input.po.currentRevision;
  const totalAmountPaisa = computeLineNetSumPaisa(rev.lines);
  const currency = rev.commercialTerms.currency;

  const makeOutcome = (
    outcome: ApprovalGovernanceOutcome,
    requiredStageIds: readonly string[],
    satisfiedStageIds: readonly string[],
    missingStageIds: readonly string[],
    conflictingStageIds: readonly string[],
    reapprovalRequired: boolean,
  ): ApprovalGovernanceEvaluationResult =>
    Object.freeze({
      outcome,
      purchaseOrderId: input.po.purchaseOrderId,
      revisionId: rev.revisionId,
      revisionNumber: rev.revisionNumber,
      totalPoAmountPaisa: totalAmountPaisa,
      currency,
      requiredStageIds: Object.freeze([...requiredStageIds]),
      satisfiedStageIds: Object.freeze([...satisfiedStageIds]),
      missingStageIds: Object.freeze([...missingStageIds]),
      conflictingStageIds: Object.freeze([...conflictingStageIds]),
      reapprovalRequired,
      rolePermissionMatrixVerified: false,
      isLiveApprovalExecution: false,
      findings: Object.freeze(findings),
      contractVersion: PURCHASE_ORDER_CONTRACT_VERSION,
      nonClaims: PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
    });

  // Explicit policy gate — zero invented financial thresholds or permissions.
  if (
    input.policy.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' ||
    !input.policy.signOffEvidenceRef ||
    input.policy.stages.length === 0 ||
    input.policy.requireFullReapprovalOnMaterialChange === null
  ) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.UnresolvedApprovalPolicy,
        'policy',
        'Explicit caller-supplied approval policy (signOffEvidenceRef, stages, requireFullReapprovalOnMaterialChange) is required.',
        PurchaseOrderGovernanceSeverity.Warning,
      ),
    );
    return makeOutcome('UNRESOLVED_POLICY_REQUIRED', [], [], [], [], false);
  }

  if (input.policy.currency !== currency) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.InvalidMoneyOrCurrency,
        'policy.currency',
        `Approval policy currency "${input.policy.currency}" mismatches PO currency "${currency}".`,
      ),
    );
    return makeOutcome('DENIED_INVALID_EVIDENCE', [], [], [], [], false);
  }

  const materialChangeRequiresReapproval =
    input.latestChangeMateriality === 'MATERIAL' &&
    input.policy.requireFullReapprovalOnMaterialChange === true;

  // Determine required stages for this exact total amount using BigInt bounds.
  const applicableStages = [...input.policy.stages]
    .filter((s) => {
      const aboveMin = s.minAmountPaisa === null || totalAmountPaisa >= s.minAmountPaisa;
      const belowMax = s.maxAmountPaisa === null || totalAmountPaisa <= s.maxAmountPaisa;
      const matFilter = materialChangeRequiresReapproval ? s.requiredOnMaterialRevision || true : true;
      return aboveMin && belowMax && matFilter;
    })
    .sort((a, b) => a.stageOrder - b.stageOrder || cmpAscii(a.stageId, b.stageId));

  const requiredStageIds = applicableStages.map((s) => s.stageId);
  const satisfied = new Set<string>();
  const conflicting = new Set<string>();
  let anyRejected = false;
  let anyExpired = false;
  let anyInvalid = false;
  let missingMaterialReapproval = false;

  for (const stage of applicableStages) {
    const records = input.stageEvidence.filter((e) => e.stageId === stage.stageId);
    let hasApprove = false;
    let hasReject = false;

    for (const entry of records) {
      const app = entry.approval;
      // Permanent AI denial regardless of status/permission flags.
      if (app.approverActorKind === ActorKind.AiAgent) {
        anyInvalid = true;
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.AiApprovalForbidden,
            `stageEvidence.${stage.stageId}.${app.approvalId}`,
            'AI agents are permanently denied purchase-order approval authority.',
            PurchaseOrderGovernanceSeverity.Critical,
          ),
        );
        continue;
      }

      // Role-label-only spoofing guard.
      if (entry.claimedRoleLabelOnly && !app.approverPermissionGranted) {
        anyInvalid = true;
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.ApprovalSpoofingSuspected,
            `stageEvidence.${stage.stageId}.${app.approvalId}`,
            `Role label "${entry.claimedRoleLabelOnly}" cannot substitute for verified permission proof.`,
          ),
        );
        continue;
      }

      if (entry.decisionKind === 'reject' || app.status === ApprovalLifecycleStatus.Rejected) {
        hasReject = true;
        anyRejected = true;
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.ApprovalRejected,
            `stageEvidence.${stage.stageId}.${app.approvalId}`,
            `Stage "${stage.stageId}" was explicitly rejected.`,
          ),
        );
        continue;
      }

      if (entry.decisionKind === 'expire' || app.status === ApprovalLifecycleStatus.Expired) {
        anyExpired = true;
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.ApprovalExpired,
            `stageEvidence.${stage.stageId}.${app.approvalId}`,
            `Approval "${app.approvalId}" for stage "${stage.stageId}" is expired.`,
          ),
        );
        continue;
      }

      if (entry.decisionKind !== 'approve') {
        continue;
      }

      // Check payloadHash & revision match BEFORE accepting approval.
      if (app.subjectRevision !== rev.revisionNumber) {
        if (materialChangeRequiresReapproval) {
          missingMaterialReapproval = true;
          findings.push(
            makeFinding(
              PurchaseOrderGovernanceErrorCode.MaterialChangeReapprovalRequired,
              `stageEvidence.${stage.stageId}.${app.approvalId}`,
              `Material revision ${rev.revisionNumber} requires fresh reapproval (evidence covers revision ${app.subjectRevision}).`,
            ),
          );
        } else {
          anyInvalid = true;
          findings.push(
            makeFinding(
              PurchaseOrderGovernanceErrorCode.ApprovalSubjectMismatch,
              `stageEvidence.${stage.stageId}.${app.approvalId}`,
              `Approval subjectRevision (${app.subjectRevision}) != PO revisionNumber (${rev.revisionNumber}).`,
            ),
          );
        }
        continue;
      }

      if (app.payloadHash !== rev.payloadHash) {
        anyInvalid = true;
        findings.push(
          makeFinding(
            PurchaseOrderGovernanceErrorCode.ApprovalPayloadHashMismatch,
            `stageEvidence.${stage.stageId}.${app.approvalId}`,
            'Approval payloadHash does not match current PO revision snapshot hash.',
          ),
        );
        continue;
      }

      // Reuse canonical P4.2 approval validator (tenant, warehouse, SoD, expiry, permission).
      const check = validateApprovalEvidence(
        app,
        {
          requiredPermission: stage.requiredPermission,
          requiresSegregationOfDuties: stage.requiresSegregationOfDuties,
          subjectType: 'purchase_order_revision',
          subjectId: rev.revisionId,
          subjectRevision: rev.revisionNumber,
          tenantId: input.po.tenantId,
          warehouseId: input.po.warehouseId,
        },
        input.asOfTimestamp,
      );
      if (!check.valid) {
        for (const f of check.findings) {
          if (f.code === 'PROC_APPROVAL_EXPIRED') {
            anyExpired = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.ApprovalExpired, f.field, f.message));
          } else if (f.code === 'PROC_SOD_VIOLATION') {
            anyInvalid = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.SegregationOfDutiesViolation, f.field, f.message));
          } else if (f.code === 'PROC_PERMISSION_DENIED') {
            anyInvalid = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.PermissionDenied, f.field, f.message));
          } else if (f.code === 'PROC_TENANT_MISMATCH') {
            anyInvalid = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.TenantMismatch, f.field, f.message));
          } else if (f.code === 'PROC_WAREHOUSE_MISMATCH') {
            anyInvalid = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.WarehouseMismatch, f.field, f.message));
          } else {
            anyInvalid = true;
            findings.push(makeFinding(PurchaseOrderGovernanceErrorCode.ApprovalSubjectMismatch, f.field, f.message));
          }
        }
        continue;
      }

      // Check explicit delegation if supplied.
      if (entry.delegationRef) {
        const delOk = validateDelegation(
          entry.delegationRef,
          input.po.tenantId,
          input.po.warehouseId,
          stage.requiredPermission,
          totalAmountPaisa,
          currency,
          app.creatorActorId,
          app.approverActorId,
          stage.allowDelegation,
          input.asOfTimestamp,
          `stageEvidence.${stage.stageId}.${app.approvalId}.delegationRef`,
          findings,
        );
        if (!delOk) {
          anyInvalid = true;
          continue;
        }
      }

      hasApprove = true;
      satisfied.add(stage.stageId);
    }

    if (hasApprove && hasReject) {
      conflicting.add(stage.stageId);
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.ApprovalConflict,
          `stageEvidence.${stage.stageId}`,
          `Conflicting approve and reject decisions recorded for stage "${stage.stageId}".`,
          PurchaseOrderGovernanceSeverity.Critical,
        ),
      );
    }
  }

  const missingStageIds = requiredStageIds.filter((id) => !satisfied.has(id));
  for (const id of missingStageIds) {
    if (!missingMaterialReapproval && !anyRejected && !anyExpired) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.ApprovalMissingForStage,
          `stages.${id}`,
          `Required approval stage "${id}" has no valid approval evidence.`,
          PurchaseOrderGovernanceSeverity.Warning,
        ),
      );
    }
  }

  let outcome: ApprovalGovernanceOutcome;
  if (conflicting.size > 0 || anyInvalid) {
    outcome = 'DENIED_INVALID_EVIDENCE';
  } else if (anyRejected) {
    outcome = 'REJECTED';
  } else if (missingMaterialReapproval) {
    outcome = 'REAPPROVAL_REQUIRED';
  } else if (anyExpired && missingStageIds.length > 0) {
    outcome = 'EXPIRED';
  } else if (missingStageIds.length > 0) {
    outcome = 'PENDING_STAGES';
  } else {
    outcome = 'APPROVED_PROPOSAL';
  }

  return makeOutcome(
    outcome,
    requiredStageIds,
    [...satisfied].sort(cmpAscii),
    missingStageIds,
    [...conflicting].sort(cmpAscii),
    missingMaterialReapproval,
  );
}

// ---------------------------------------------------------------------------
// 7. Non-Persistent Commitment-Intent Boundary Evaluator
// ---------------------------------------------------------------------------

export interface CommitmentIntentEvaluationInput {
  readonly commitmentIntentId: string;
  readonly po: PurchaseOrderRecord;
  readonly approvalResult: ApprovalGovernanceEvaluationResult;
  readonly commercialCheckValid: boolean;
  readonly revisionChainValid: boolean;
  readonly recordedAt: string;
}

export function evaluatePurchaseOrderCommitmentIntent(
  input: CommitmentIntentEvaluationInput,
): PurchaseOrderValidationResult<PurchaseOrderCommitmentIntentRecord> {
  const findings: PurchaseOrderGovernanceFinding[] = [];
  const rev = input.po.currentRevision;

  const tsCheck = parseStrictIsoTimestamp(input.recordedAt, 'recordedAt');
  if (!tsCheck.valid) {
    findings.push(
      makeFinding(
        PurchaseOrderGovernanceErrorCode.MalformedInput,
        'recordedAt',
        tsCheck.explanation,
      ),
    );
    return makeFailure(findings);
  }

  let totalOrderedPaid = 0n;
  let totalFree = 0n;
  let totalNetPaisa = 0n;
  for (const line of rev.lines) {
    const netLineOrdered = line.orderedQty - line.cancelledQty - line.shortClosedQty;
    totalOrderedPaid += netLineOrdered > 0n ? netLineOrdered : 0n;
    totalFree += line.freeGoodsQty;
    totalNetPaisa += line.lineTotalPaisa;
  }

  let intentState: PurchaseOrderCommitmentIntentState;
  if (input.po.status === PurchaseOrderLifecycleStatus.Cancelled) {
    intentState = 'cancelled_proposal';
  } else if (input.approvalResult.outcome === 'REJECTED') {
    intentState = 'rejected_proposal';
  } else if (
    input.po.status === PurchaseOrderLifecycleStatus.Approved ||
    input.po.status === PurchaseOrderLifecycleStatus.Issued
  ) {
    if (
      input.approvalResult.outcome !== 'APPROVED_PROPOSAL' ||
      !input.revisionChainValid ||
      !input.commercialCheckValid
    ) {
      findings.push(
        makeFinding(
          PurchaseOrderGovernanceErrorCode.CommitmentIntentInvalid,
          'intentState',
          'Cannot classify PO as approved/commitment-ready without valid revision chain, commercial check, and approved governance outcome.',
        ),
      );
      return makeFailure(findings);
    }
    intentState =
      input.po.status === PurchaseOrderLifecycleStatus.Issued
        ? 'commitment_ready_proposal'
        : 'approved_proposal';
  } else if (input.po.status === PurchaseOrderLifecycleStatus.PendingApproval) {
    intentState = 'submitted_for_approval';
  } else {
    intentState = 'draft_proposal';
  }

  const record: PurchaseOrderCommitmentIntentRecord = Object.freeze({
    commitmentIntentId: asCommitmentIntentId(input.commitmentIntentId),
    tenantId: input.po.tenantId,
    warehouseId: input.po.warehouseId,
    supplierId: input.po.supplierId,
    purchaseOrderId: input.po.purchaseOrderId,
    revisionId: rev.revisionId,
    revisionNumber: rev.revisionNumber,
    poStatus: input.po.status,
    intentState,
    totalOrderedPaidQty: asScaledQuantity(totalOrderedPaid),
    totalFreeGoodsQty: asScaledQuantity(totalFree),
    totalLineNetPaisa: totalNetPaisa as PaisaAmount,
    currency: rev.commercialTerms.currency,
    sourceApprovalIds: Object.freeze(input.po.approvalEvidence.map((a) => a.approvalId)),
    isFinancialLedgerOrGl: false,
    isPersistedCommitment: false,
    isSupplierObligation: false,
    isAccountsPayableEntry: false,
    isExecutablePurchaseAuthorization: false,
    requiresFuturePersistenceBoundary: true,
    recordedAt: input.recordedAt,
    contractVersion: PURCHASE_ORDER_CONTRACT_VERSION,
    nonClaims: PURCHASE_ORDER_GOVERNANCE_NON_CLAIMS,
  });

  return makeResult(record, findings);
}
