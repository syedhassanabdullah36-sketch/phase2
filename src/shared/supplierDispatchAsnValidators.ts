/**
 * DISTROVA — P4.7: Pure, Deterministic Supplier Dispatch Advice (ASN),
 * Shipment Evidence & Quantity Reconciliation Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for quantities or pack conversions.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Zero silent clamping, rounding, discarding, or history fabrication.
 * - ASN is supplier-reported dispatch evidence ONLY (never GRN, receipt, or stock).
 * - Missing historical dispatch evidence returns `UNAVAILABLE_HISTORY`.
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL ASN state mutations.
 * - `rolePermissionMatrixVerified` remains `false`.
 */

import {
  compareIsoDateOnly,
  diffIsoDateDays,
  resolveBusinessDateForTimezone,
  validateBatchDatePair,
  validateIsoDateOnly,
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
  ASN_EVIDENCE_CONTRACT_VERSION,
  ASN_EVIDENCE_LIFECYCLE_TRANSITIONS,
  ASN_EVIDENCE_NON_CLAIMS,
  ASN_EVIDENCE_TERMINAL_STATES,
  AsnEvidenceErrorCode,
  AsnEvidenceLifecycleStatus,
  AsnEvidenceSeverity,
  MAX_ASN_COLLECTION_SIZE,
  type AsnEvaluationSummary,
  type AsnEvidenceFinding,
  type AsnLifecycleTransitionRule,
  type AsnLineEvidenceRecord,
  type AsnValidationResult,
  type ShipmentHeaderEvidence,
  type SupplierDispatchAsnRecord,
} from './supplierDispatchAsnContracts.ts';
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
  code: AsnEvidenceErrorCode,
  field: string,
  message: string,
  severity: AsnEvidenceSeverity = AsnEvidenceSeverity.Error,
): AsnEvidenceFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult<T>(
  value: T | null,
  findings: readonly AsnEvidenceFinding[],
  statusOverride?: AsnValidationResult<T>['status'],
): AsnValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === AsnEvidenceSeverity.Error ||
      f.severity === AsnEvidenceSeverity.Critical,
  );
  const status: AsnValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : statusOverride ?? 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: ASN_EVIDENCE_CONTRACT_VERSION,
    nonClaims: ASN_EVIDENCE_NON_CLAIMS,
  });
}

function makeFailure<T>(findings: readonly AsnEvidenceFinding[]): AsnValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: ASN_EVIDENCE_CONTRACT_VERSION,
    nonClaims: ASN_EVIDENCE_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: AsnEvidenceFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.InvalidQuantity, field, `${field} must be a BigInt ScaledQuantity.`),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.InvalidQuantity, field, `${field} cannot be negative.`),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.QuantityOverflow, field, `${field} exceeds BIGINT ceiling.`),
    );
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeAsnDeterministically(value: unknown): string {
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

/** Recursively detects prototype-pollution keys, disallowed PII keys, deep nesting & oversized arrays. */
export function detectAsnHostileInput(
  value: unknown,
  maxDepth = 14,
): AsnValidationResult<true> {
  const findings: AsnEvidenceFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.MalformedInput, path, `Input nesting depth exceeds ${maxDepth}.`),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_ASN_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            AsnEvidenceErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_ASN_COLLECTION_SIZE}.`,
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
            AsnEvidenceErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            AsnEvidenceSeverity.Critical,
          ),
        );
      } else if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            AsnEvidenceErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Disallowed personal PII field "${key}" rejected in ASN shipment evidence.`,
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
// 1. Extended ASN Evidence Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export interface AsnTransitionRequest {
  readonly from: AsnEvidenceLifecycleStatus;
  readonly to: AsnEvidenceLifecycleStatus;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly targetWarehouseId: WarehouseId;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
}

export function validateAsnLifecycleTransition(
  request: AsnTransitionRequest,
): AsnValidationResult<AsnLifecycleTransitionRule> {
  const findings: AsnEvidenceFinding[] = [];
  const allStates = Object.values(AsnEvidenceLifecycleStatus);

  if (!allStates.includes(request.from)) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.InvalidLifecycleState, 'from', `Unknown ASN state "${String(request.from)}".`),
    );
  }
  if (!allStates.includes(request.to)) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.InvalidLifecycleState, 'to', `Unknown ASN state "${String(request.to)}".`),
    );
  }
  if (findings.length > 0) return makeFailure(findings);

  if (request.from === request.to) {
    return makeFailure([
      makeFinding(AsnEvidenceErrorCode.SelfTransitionRejected, 'to', `Self-transition "${request.from}" -> "${request.to}" rejected.`),
    ]);
  }
  if (ASN_EVIDENCE_TERMINAL_STATES.includes(request.from)) {
    return makeFailure([
      makeFinding(AsnEvidenceErrorCode.TerminalStateLocked, 'from', `Terminal ASN state "${request.from}" cannot transition to "${request.to}".`),
    ]);
  }

  const rule = ASN_EVIDENCE_LIFECYCLE_TRANSITIONS.find(
    (r) => r.from === request.from && r.to === request.to,
  );
  if (!rule) {
    return makeFailure([
      makeFinding(AsnEvidenceErrorCode.IllegalLifecycleTransition, 'transition', `Illegal ASN transition "${request.from}" -> "${request.to}".`),
    ]);
  }

  // Tenant, principal & warehouse scope checks
  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.TenantContextUnverified, 'tenantContext', 'Verified auth_token TenantContext required.'),
    );
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.TenantMismatch, 'targetTenantId', 'TenantContext mismatch.'),
    );
  }

  if (!request.principal) {
    findings.push(
      makeFinding(AsnEvidenceErrorCode.PermissionDenied, 'principal', 'Authenticated principal required.'),
    );
  } else if (request.principal.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.AiMutationForbidden,
        'principal.actorKind',
        'AI actors are permanently denied ASN lifecycle mutations.',
        AsnEvidenceSeverity.Critical,
      ),
    );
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
            ? AsnEvidenceErrorCode.TenantMismatch
            : AsnEvidenceErrorCode.PermissionDenied,
          'principal',
          guard.reason,
        ),
      );
    }
  }

  if (rule.requiresWarehouseScope) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status === 'unavailable') {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.WarehouseAccessUnavailable,
          'warehouseAccessGrant',
          'WarehouseAccessGrant unavailable (fail-closed per MW-GAP-10).',
        ),
      );
    } else if (request.warehouseAccessGrant.tenantId !== request.targetTenantId) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.TenantMismatch, 'warehouseAccessGrant.tenantId', 'WarehouseAccessGrant tenant mismatch.'),
      );
    } else if (!request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.WarehouseAccessDenied,
          'warehouseAccessGrant.allowedWarehouseIds',
          `Principal lacks access grant for warehouse "${request.targetWarehouseId}".`,
        ),
      );
    }
  }

  const providedSet = new Set(request.providedEvidence);
  for (const reqEv of [...rule.requiredEvidence].sort(cmpAscii)) {
    if (!providedSet.has(reqEv)) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.MissingRequiredEvidence,
          `evidence.${reqEv}`,
          `Missing required evidence "${reqEv}" for ASN transition "${request.from}" -> "${request.to}".`,
        ),
      );
    }
  }

  return makeResult(rule, findings);
}

// ---------------------------------------------------------------------------
// 2. Shipment, Timezone, Carrier, Delivery Window & Revised ETA Validator
// ---------------------------------------------------------------------------

export function validateShipmentAndDeliveryEvidence(
  shipment: ShipmentHeaderEvidence,
  expectedWarehouseId: WarehouseId,
): AsnValidationResult<{ readonly dispatchBusinessDate: string; readonly hasDelayedRevisedEta: boolean }> {
  const findings: AsnEvidenceFinding[] = [];

  if (!shipment.dispatchRef || shipment.dispatchRef.trim().length === 0) {
    findings.push(makeFinding(AsnEvidenceErrorCode.MalformedInput, 'shipment.dispatchRef', 'dispatchRef is required.'));
  }
  if (!shipment.originAddressRef || shipment.originAddressRef.trim().length === 0) {
    findings.push(makeFinding(AsnEvidenceErrorCode.MalformedInput, 'shipment.originAddressRef', 'originAddressRef is required.'));
  }
  if (shipment.destinationWarehouseId !== expectedWarehouseId) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.WarehouseMismatch,
        'shipment.destinationWarehouseId',
        `ASN destination warehouse "${shipment.destinationWarehouseId}" mismatches "${expectedWarehouseId}".`,
      ),
    );
  }
  if (shipment.isSupplierSuppliedUntrusted !== true || shipment.isConfirmedPhysicalDelivery !== false) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.ClaimedVerificationForbidden,
        'shipment',
        'ASN shipment evidence must remain untrusted and cannot claim confirmed physical delivery.',
      ),
    );
  }
  if (shipment.carrier && (shipment.carrier.isCarrierVerified !== false || shipment.carrier.isGpsTracked !== false || shipment.carrier.isPersonalPii !== false)) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.ClaimedVerificationForbidden,
        'shipment.carrier',
        'ASN carrier evidence cannot claim carrier verification, GPS tracking, or store personal PII.',
      ),
    );
  }
  if (shipment.deliveryContact && shipment.deliveryContact.isPersonalPii !== false) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.DisallowedPiiField,
        'shipment.deliveryContact',
        'Delivery contact ref must not carry personal PII.',
      ),
    );
  }
  if (shipment.handlingDeclaration) {
    const h = shipment.handlingDeclaration;
    if (h.isVerifiedCondition !== false) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.ClaimedVerificationForbidden, 'shipment.handlingDeclaration', 'Handling declarations cannot claim verified physical condition.'),
      );
    }
    if (
      h.temperatureMinCelsius !== null &&
      h.temperatureMaxCelsius !== null &&
      h.temperatureMinCelsius > h.temperatureMaxCelsius
    ) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.MalformedInput, 'shipment.handlingDeclaration', 'temperatureMinCelsius exceeds temperatureMaxCelsius.'),
      );
    }
  }

  // Strict timestamp & IANA timezone validation via P3.4 helper
  const tsCheck = parseStrictIsoTimestamp(shipment.dispatchedAtIso, 'shipment.dispatchedAtIso');
  if (!tsCheck.valid) {
    findings.push(makeFinding(AsnEvidenceErrorCode.InvalidTimestampOrTimezone, 'shipment.dispatchedAtIso', tsCheck.explanation));
  }
  const tzDate = resolveBusinessDateForTimezone(shipment.dispatchedAtIso, shipment.dispatchTimezone);
  if (!tzDate.valid) {
    findings.push(makeFinding(AsnEvidenceErrorCode.InvalidTimestampOrTimezone, 'shipment.dispatchTimezone', tzDate.message));
  }

  const dispatchBusinessDate = tzDate.valid ? tzDate.value : '';

  // Expected arrival window validation
  const arrFrom = validateIsoDateOnly(shipment.expectedArrivalWindow.validFrom, 'shipment.expectedArrivalWindow.validFrom');
  if (!arrFrom.valid) {
    findings.push(makeFinding(AsnEvidenceErrorCode.InvalidDeliveryWindow, 'shipment.expectedArrivalWindow.validFrom', arrFrom.message));
  } else {
    if (shipment.expectedArrivalWindow.validUntil !== null) {
      const arrUntil = validateIsoDateOnly(shipment.expectedArrivalWindow.validUntil, 'shipment.expectedArrivalWindow.validUntil');
      if (!arrUntil.valid) {
        findings.push(makeFinding(AsnEvidenceErrorCode.InvalidDeliveryWindow, 'shipment.expectedArrivalWindow.validUntil', arrUntil.message));
      } else if (compareIsoDateOnly(arrUntil.value, arrFrom.value) < 0) {
        findings.push(makeFinding(AsnEvidenceErrorCode.InvalidDeliveryWindow, 'shipment.expectedArrivalWindow.validUntil', 'expectedArrivalWindow.validUntil precedes validFrom.'));
      }
    }
    if (dispatchBusinessDate && compareIsoDateOnly(arrFrom.value, dispatchBusinessDate) < 0) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.InvalidDeliveryWindow,
          'shipment.expectedArrivalWindow.validFrom',
          `Expected arrival (${arrFrom.value}) precedes supplier dispatch date (${dispatchBusinessDate}).`,
        ),
      );
    }
  }

  // Revised ETA validation (delay detection without claiming live ETA)
  let hasDelayedRevisedEta = false;
  if (shipment.revisedEta) {
    const rev = shipment.revisedEta;
    if (rev.isLiveEta !== false) {
      findings.push(makeFinding(AsnEvidenceErrorCode.ClaimedVerificationForbidden, 'shipment.revisedEta.isLiveEta', 'Revised ETA cannot claim live tracking.'));
    }
    if (!rev.delayReasonCode || rev.delayReasonCode.trim().length === 0) {
      findings.push(makeFinding(AsnEvidenceErrorCode.InvalidRevisedEta, 'shipment.revisedEta.delayReasonCode', 'delayReasonCode is required for revised ETA.'));
    }
    const revTz = resolveBusinessDateForTimezone(rev.reportedAtIso, rev.reportedTimezone);
    if (!revTz.valid) {
      findings.push(makeFinding(AsnEvidenceErrorCode.InvalidTimestampOrTimezone, 'shipment.revisedEta.reportedTimezone', revTz.message));
    }
    const revFrom = validateIsoDateOnly(rev.revisedExpectedArrivalWindow.validFrom, 'revisedEta.validFrom');
    const origFrom = validateIsoDateOnly(rev.originalExpectedArrivalWindow.validFrom, 'revisedEta.origValidFrom');
    if (!revFrom.valid || !origFrom.valid) {
      findings.push(makeFinding(AsnEvidenceErrorCode.InvalidRevisedEta, 'shipment.revisedEta', 'Invalid ISO dates on revised ETA windows.'));
    } else {
      if (
        rev.revisedExpectedArrivalWindow.validUntil !== null &&
        (!validateIsoDateOnly(rev.revisedExpectedArrivalWindow.validUntil, 'r').valid ||
          compareIsoDateOnly(rev.revisedExpectedArrivalWindow.validUntil, revFrom.value) < 0)
      ) {
        findings.push(makeFinding(AsnEvidenceErrorCode.InvalidRevisedEta, 'shipment.revisedEta.revisedExpectedArrivalWindow.validUntil', 'Revised ETA validUntil is invalid or precedes validFrom.'));
      }
      hasDelayedRevisedEta = compareIsoDateOnly(revFrom.value, origFrom.value) > 0;
    }
  }

  return makeResult(
    Object.freeze({ dispatchBusinessDate, hasDelayedRevisedEta }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 3. PO/Revision Linkage, Supplier Identity & Warehouse Scope Validator
// ---------------------------------------------------------------------------

const DISPATCH_ELIGIBLE_PO_STATUSES: ReadonlySet<PurchaseOrderLifecycleStatus> = new Set([
  PurchaseOrderLifecycleStatus.Approved,
  PurchaseOrderLifecycleStatus.Issued,
  PurchaseOrderLifecycleStatus.PartiallyReceived,
]);

export function validateAsnPoLinkageAndScope(
  asn: SupplierDispatchAsnRecord,
  po: PurchaseOrderRecord,
  expectedTenantId: TenantId,
  businessDate: string,
): AsnValidationResult<true> {
  const findings: AsnEvidenceFinding[] = [];

  if (asn.isGrnOrPhysicalReceipt !== false || asn.isInspectedOrAcceptedStock !== false || asn.isInventoryPosted !== false) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.ClaimedVerificationForbidden,
        'asn',
        'ASN cannot claim GRN, physical receipt, accepted stock, or inventory posting.',
        AsnEvidenceSeverity.Critical,
      ),
    );
  }

  if (asn.purchaseOrderId !== po.purchaseOrderId) {
    findings.push(makeFinding(AsnEvidenceErrorCode.PoMismatch, 'purchaseOrderId', `ASN PO "${asn.purchaseOrderId}" does not match supplied PO "${po.purchaseOrderId}".`));
  }
  if (asn.poRevisionId !== po.currentRevision.revisionId || asn.poRevisionNumber !== po.currentRevisionNumber) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.PoRevisionMismatch,
        'poRevisionId',
        `ASN references PO revision "${asn.poRevisionId}" (#${asn.poRevisionNumber}) != active PO revision "${po.currentRevision.revisionId}" (#${po.currentRevisionNumber}).`,
      ),
    );
  }
  if (asn.poRevisionStatus === 'superseded' || asn.poRevisionStatus === 'cancelled') {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.PoRevisionSupersededOrCancelled,
        'poRevisionStatus',
        `ASN cannot dispatch against "${asn.poRevisionStatus}" PO revision.`,
      ),
    );
  }
  if (!DISPATCH_ELIGIBLE_PO_STATUSES.has(po.status) || !DISPATCH_ELIGIBLE_PO_STATUSES.has(asn.poStatus)) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.PoStatusNotDispatchEligible,
        'poStatus',
        `PO status "${po.status}" is not eligible for supplier dispatch (allowed: approved, issued, partially_received).`,
      ),
    );
  }
  if (asn.supplierId !== po.supplierId) {
    findings.push(
      makeFinding(
        AsnEvidenceErrorCode.SupplierSpoofingSuspected,
        'supplierId',
        `ASN supplier "${asn.supplierId}" does not match PO supplier "${po.supplierId}".`,
        AsnEvidenceSeverity.Critical,
      ),
    );
  }

  // Tenant & warehouse scope reuse from P4.2
  const scopeCheck = validateCrossTenantAndWarehouseScope({
    tenantContext: asn.actorContext.tenantContext,
    principal: asn.actorContext.principal,
    documentTenantId: expectedTenantId,
    referencedTenantIds: [
      { field: 'asn.tenantId', tenantId: asn.tenantId },
      { field: 'po.tenantId', tenantId: po.tenantId },
      ...(asn.supplierProfileRef
        ? [{ field: 'supplierProfileRef.identity.tenantId', tenantId: asn.supplierProfileRef.identity.tenantId }]
        : []),
    ],
    documentWarehouseId: asn.warehouseId,
    referencedWarehouseIds: [
      { field: 'po.warehouseId', warehouseId: po.warehouseId },
      { field: 'shipment.destinationWarehouseId', warehouseId: asn.shipment.destinationWarehouseId },
      ...(asn.poDeliveryWindow
        ? [{ field: 'poDeliveryWindow.destinationWarehouseId', warehouseId: asn.poDeliveryWindow.destinationWarehouseId }]
        : []),
    ],
    warehouseAccessGrant: asn.actorContext.warehouseAccessGrant,
  });
  if (!scopeCheck.valid) {
    for (const f of scopeCheck.findings) {
      findings.push(
        makeFinding(
          f.code.includes('TENANT_CONTEXT')
            ? AsnEvidenceErrorCode.TenantContextUnverified
            : f.code.includes('TENANT')
              ? AsnEvidenceErrorCode.TenantMismatch
              : f.code.includes('ACCESS_UNAVAILABLE')
                ? AsnEvidenceErrorCode.WarehouseAccessUnavailable
                : f.code.includes('ACCESS_DENIED')
                  ? AsnEvidenceErrorCode.WarehouseAccessDenied
                  : AsnEvidenceErrorCode.WarehouseMismatch,
          f.field,
          f.message,
        ),
      );
    }
  }

  if (asn.supplierProfileRef) {
    if (asn.supplierProfileRef.identity.supplierId !== asn.supplierId) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.SupplierSpoofingSuspected, 'supplierProfileRef', 'Supplier profile ID does not match ASN supplierId.'),
      );
    }
    const elig = evaluateSupplierProcurementEligibility({
      profile: asn.supplierProfileRef,
      expectedTenantId: asn.tenantId,
      targetWarehouseId: asn.warehouseId,
      businessDate,
    });
    if (!elig.valid) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.SupplierIneligible, 'supplierProfileRef', `Supplier "${asn.supplierId}" ineligible for dispatch.`),
      );
    }
  }

  // Optional delivery-window compatibility check against PO window
  if (
    asn.poDeliveryWindow &&
    validateIsoDateOnly(asn.shipment.expectedArrivalWindow.validFrom, 'a').valid &&
    validateIsoDateOnly(asn.poDeliveryWindow.expectedDeliveryWindow.validFrom, 'b').valid
  ) {
    if (
      asn.poDeliveryWindow.expectedDeliveryWindow.validUntil !== null &&
      validateIsoDateOnly(asn.poDeliveryWindow.expectedDeliveryWindow.validUntil, 'u').valid &&
      compareIsoDateOnly(
        asn.shipment.expectedArrivalWindow.validFrom,
        asn.poDeliveryWindow.expectedDeliveryWindow.validUntil,
      ) > 0
    ) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.DeliveryWindowIncompatibleWithPo,
          'shipment.expectedArrivalWindow.validFrom',
          'ASN earliest expected arrival exceeds PO delivery window validUntil.',
          AsnEvidenceSeverity.Warning,
        ),
      );
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 4. Line Reconciliation, Partial Dispatch, History, Over-Dispatch & Pack Rational
// ---------------------------------------------------------------------------

export function validateAsnLineReconciliationAndHistory(
  asn: SupplierDispatchAsnRecord,
  po: PurchaseOrderRecord,
): AsnValidationResult<{
  readonly totalDeclaredBaseQty: ScaledQuantity;
  readonly totalDispatchedBaseQty: ScaledQuantity;
  readonly totalRemainingOpenBaseQty: ScaledQuantity;
  readonly totalDisputedBaseQty: ScaledQuantity;
}> {
  const findings: AsnEvidenceFinding[] = [];
  let missingHistory = false;
  let unresolvedPolicy = false;

  if (asn.lines.length === 0) {
    return makeFailure([
      makeFinding(AsnEvidenceErrorCode.MalformedInput, 'lines', 'ASN must contain at least one line.'),
    ]);
  }

  const poLineMap = new Map(po.currentRevision.lines.map((l) => [l.lineId, l]));
  const seenLineIds = new Set<string>();
  let totalDeclared = 0n;
  let totalDispatched = 0n;
  let totalRemaining = 0n;
  let totalDisputed = 0n;

  for (let i = 0; i < asn.lines.length; i++) {
    const line: AsnLineEvidenceRecord = asn.lines[i];
    if (seenLineIds.has(line.asnLineId)) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.DuplicateLineId, `lines[${i}].asnLineId`, `Duplicate ASN lineId "${line.asnLineId}".`),
      );
    } else {
      seenLineIds.add(line.asnLineId);
    }

    const poLine = poLineMap.get(line.purchaseOrderLineId);
    if (!poLine) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.PoLineMissing, `lines[${i}].purchaseOrderLineId`, `PO line "${line.purchaseOrderLineId}" not found on active PO revision.`),
      );
      continue;
    }
    if (line.productId !== poLine.productId) {
      findings.push(makeFinding(AsnEvidenceErrorCode.ProductMismatch, `lines[${i}].productId`, 'ASN line productId does not match PO line productId.'));
    }
    if (line.baseUnitId !== poLine.baseUnitId) {
      findings.push(makeFinding(AsnEvidenceErrorCode.UnitMismatch, `lines[${i}].baseUnitId`, 'ASN line baseUnitId does not match PO line baseUnitId.'));
    }

    const q = line.quantities;
    const ok =
      checkScaledNonNegative(q.poOrderedQty, `lines[${i}].poOrderedQty`, findings) &&
      checkScaledNonNegative(q.poApprovedQty, `lines[${i}].poApprovedQty`, findings) &&
      checkScaledNonNegative(q.asnDeclaredQty, `lines[${i}].asnDeclaredQty`, findings) &&
      checkScaledNonNegative(q.dispatchedQty, `lines[${i}].dispatchedQty`, findings) &&
      checkScaledNonNegative(q.remainingOpenQty, `lines[${i}].remainingOpenQty`, findings) &&
      checkScaledNonNegative(q.cancelledQty, `lines[${i}].cancelledQty`, findings) &&
      checkScaledNonNegative(q.undeliveredQty, `lines[${i}].undeliveredQty`, findings) &&
      checkScaledNonNegative(q.disputedQty, `lines[${i}].disputedQty`, findings) &&
      (q.previouslyDispatchedQty === null || checkScaledNonNegative(q.previouslyDispatchedQty, `lines[${i}].previouslyDispatchedQty`, findings)) &&
      (q.previouslyReceivedQty === null || checkScaledNonNegative(q.previouslyReceivedQty, `lines[${i}].previouslyReceivedQty`, findings));
    if (!ok) continue;

    if (q.poOrderedQty !== poLine.orderedQty) {
      findings.push(makeFinding(AsnEvidenceErrorCode.QuantityConservationFailed, `lines[${i}].poOrderedQty`, 'Declared poOrderedQty disagrees with PO line orderedQty.'));
    }
    if (q.poApprovedQty !== poLine.approvedQty) {
      findings.push(makeFinding(AsnEvidenceErrorCode.QuantityConservationFailed, `lines[${i}].poApprovedQty`, 'Declared poApprovedQty disagrees with PO line approvedQty.'));
    }
    if (q.cancelledQty > q.poOrderedQty) {
      findings.push(makeFinding(AsnEvidenceErrorCode.QuantityConservationFailed, `lines[${i}].cancelledQty`, 'cancelledQty cannot exceed poOrderedQty.'));
    }
    if (q.dispatchedQty > q.asnDeclaredQty) {
      findings.push(makeFinding(AsnEvidenceErrorCode.QuantityConservationFailed, `lines[${i}].dispatchedQty`, 'dispatchedQty cannot exceed asnDeclaredQty.'));
    }
    if (q.undeliveredQty + q.disputedQty > q.dispatchedQty) {
      findings.push(makeFinding(AsnEvidenceErrorCode.QuantityConservationFailed, `lines[${i}].undeliveredQty`, 'undeliveredQty + disputedQty cannot exceed dispatchedQty.'));
    }

    if (q.previouslyReceivedQty === null) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.MissingAuthoritativeReceiptEvidence,
          `lines[${i}].previouslyReceivedQty`,
          'Authoritative GRN receipt history unavailable; ASN does not fabricate prior received qty.',
          AsnEvidenceSeverity.Info,
        ),
      );
    }

    if (q.previouslyDispatchedQty === null) {
      missingHistory = true;
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.MissingHistoricalDispatchEvidence,
          `lines[${i}].previouslyDispatchedQty`,
          'Historical dispatch quantity unavailable; cannot verify remaining open balance without inventing history.',
          AsnEvidenceSeverity.Warning,
        ),
      );
    } else {
      const netPoQty = q.poOrderedQty > q.cancelledQty ? q.poOrderedQty - q.cancelledQty : 0n;
      const cumulativeDispatched = q.previouslyDispatchedQty + q.dispatchedQty;
      const expectedRemaining = netPoQty > cumulativeDispatched ? netPoQty - cumulativeDispatched : 0n;

      if (q.remainingOpenQty !== expectedRemaining) {
        findings.push(
          makeFinding(
            AsnEvidenceErrorCode.QuantityConservationFailed,
            `lines[${i}].remainingOpenQty`,
            `Declared remainingOpenQty (${q.remainingOpenQty}) != expected (${expectedRemaining}).`,
          ),
        );
      }

      if (cumulativeDispatched > netPoQty) {
        const overQty = cumulativeDispatched - netPoQty;
        const pol = asn.overDispatchPolicy;
        if (pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' || pol.allowOverDispatch === null) {
          unresolvedPolicy = true;
          findings.push(
            makeFinding(
              AsnEvidenceErrorCode.UnresolvedOverDispatchPolicy,
              `lines[${i}].dispatchedQty`,
              `Cumulative dispatch (${cumulativeDispatched}) exceeds net PO (${netPoQty}) by ${overQty}; over-dispatch policy unresolved.`,
              AsnEvidenceSeverity.Warning,
            ),
          );
        } else if (
          !pol.allowOverDispatch ||
          !pol.signOffEvidenceRef ||
          (pol.maxOverDispatchBaseQty !== null && overQty > pol.maxOverDispatchBaseQty)
        ) {
          findings.push(
            makeFinding(
              AsnEvidenceErrorCode.OverDispatchRejected,
              `lines[${i}].dispatchedQty`,
              `Over-dispatch of ${overQty} base units rejected by explicit policy.`,
            ),
          );
        }
      }
    }

    // Optional exact-rational packaging conversion check (zero silent rounding)
    if (line.packagingConversion) {
      const conv = line.packagingConversion;
      try {
        assertDimensionCompatible(conv.enteredDimension, conv.baseDimension);
        const rat: ExactRational =
          typeof conv.factor.numerator === 'bigint' &&
          typeof conv.factor.denominator === 'bigint'
            ? normalizePositiveRational(conv.factor.numerator, conv.factor.denominator)
            : parsePositiveRational(conv.factor);
        const num = conv.enteredQty * rat.numerator;
        const rem = num % rat.denominator;
        if (conv.exactProductRequired && rem !== 0n) {
          findings.push(
            makeFinding(
              AsnEvidenceErrorCode.UomRoundingDrift,
              `lines[${i}].packagingConversion`,
              `Non-exact packaging conversion leaves remainder ${rem}; silent rounding forbidden.`,
            ),
          );
        } else if (conv.exactProductRequired) {
          if (num / rat.denominator !== conv.baseQty) {
            findings.push(
              makeFinding(AsnEvidenceErrorCode.UomRoundingDrift, `lines[${i}].packagingConversion.baseQty`, 'Declared baseQty != exact converted quantity.'),
            );
          }
        } else if (!conv.roundingMode) {
          findings.push(
            makeFinding(AsnEvidenceErrorCode.UomRoundingDrift, `lines[${i}].packagingConversion.roundingMode`, 'Explicit roundingMode required when non-exact conversion is allowed.'),
          );
        } else if (convertQuantityExact(conv.enteredQty, rat, conv.roundingMode) !== conv.baseQty) {
          findings.push(
            makeFinding(AsnEvidenceErrorCode.UomRoundingDrift, `lines[${i}].packagingConversion.baseQty`, 'Declared baseQty mismatches converted quantity under specified roundingMode.'),
          );
        }
      } catch (err) {
        const msg = err instanceof TaxonomyError ? err.message : 'Invalid packaging rational conversion.';
        findings.push(
          makeFinding(
            err instanceof TaxonomyError && msg.toLowerCase().includes('dimension')
              ? AsnEvidenceErrorCode.UomDimensionMismatch
              : AsnEvidenceErrorCode.InvalidRationalFactor,
            `lines[${i}].packagingConversion`,
            msg,
          ),
        );
      }
    }

    totalDeclared += q.asnDeclaredQty;
    totalDispatched += q.dispatchedQty;
    totalRemaining += q.remainingOpenQty;
    totalDisputed += q.disputedQty;
  }

  return makeResult(
    Object.freeze({
      totalDeclaredBaseQty: asScaledQuantity(totalDeclared),
      totalDispatchedBaseQty: asScaledQuantity(totalDispatched),
      totalRemainingOpenBaseQty: asScaledQuantity(totalRemaining),
      totalDisputedBaseQty: asScaledQuantity(totalDisputed),
    }),
    findings,
    missingHistory ? 'UNAVAILABLE_HISTORY' : unresolvedPolicy ? 'UNRESOLVED_POLICY_REQUIRED' : 'VALID',
  );
}

// ---------------------------------------------------------------------------
// 5. Batch, Expiry & Substitution Declaration Validator (Unverified Only)
// ---------------------------------------------------------------------------

export function validateAsnBatchAndSubstitutionDeclarations(
  lines: readonly AsnLineEvidenceRecord[],
  businessDate: string,
): AsnValidationResult<true> {
  const findings: AsnEvidenceFinding[] = [];
  const bizOk = validateIsoDateOnly(businessDate, 'businessDate').valid;

  for (let i = 0; i < lines.length; i++) {
    const batch = lines[i].declaredBatch;
    if (batch) {
      if (batch.isInspectedOrAcceptedBatch !== false || batch.isBatchFefoAuthority !== false) {
        findings.push(
          makeFinding(
            AsnEvidenceErrorCode.ClaimedBatchAuthorityForbidden,
            `lines[${i}].declaredBatch`,
            'Supplier batch declaration cannot claim inspected/accepted status or FEFO authority.',
          ),
        );
      }
      const refCheck = validateSupplierBatchRef(batch.supplierBatchRef);
      if (!refCheck.valid) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.InvalidBatchDeclaration, `lines[${i}].declaredBatch.supplierBatchRef`, refCheck.message),
        );
      }
      const pairCheck = validateBatchDatePair(batch.manufacturingDate, batch.expiryDate, {
        expiryTrackingRequired: false,
      });
      if (!pairCheck.valid) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.InvalidExpiryDateDeclaration, `lines[${i}].declaredBatch`, pairCheck.message),
        );
      } else if (
        bizOk &&
        pairCheck.value.expiryDate !== null &&
        batch.declaredRemainingShelfLifeDays !== null
      ) {
        const actualDays = diffIsoDateDays(businessDate, pairCheck.value.expiryDate);
        if (batch.declaredRemainingShelfLifeDays !== actualDays) {
          findings.push(
            makeFinding(
              AsnEvidenceErrorCode.ShelfLifeDeclarationMismatch,
              `lines[${i}].declaredBatch.declaredRemainingShelfLifeDays`,
              `Supplier declared remaining shelf life (${batch.declaredRemainingShelfLifeDays}d) != computed (${actualDays}d) from expiryDate.`,
              AsnEvidenceSeverity.Warning,
            ),
          );
        }
      }
    }

    const sub = lines[i].substitutionRequest;
    if (sub) {
      if (sub.isAuthorizedSubstitution !== false) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.UnauthorizedSubstitutionRequest, `lines[${i}].substitutionRequest`, 'Supplier substitution declaration cannot self-authorize.'),
        );
      }
      if (!sub.approvalRef) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.UnauthorizedSubstitutionRequest, `lines[${i}].substitutionRequest.approvalRef`, 'Substitution request requires explicit approvalRef.'),
        );
      }
      if (sub.originalProductId === sub.proposedSubstituteProductId) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.MalformedInput, `lines[${i}].substitutionRequest`, 'Proposed substitute product must differ from original product.'),
        );
      }
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 6. Duplicate, Replay, Shipment Reuse & Amendment Integrity
// ---------------------------------------------------------------------------

export function validateNoDuplicateOrReplayAsns(
  asns: readonly SupplierDispatchAsnRecord[],
): AsnValidationResult<true> {
  const hostile = detectAsnHostileInput(asns);
  if (!hostile.valid) return hostile;

  const findings: AsnEvidenceFinding[] = [];
  const seenAsnIds = new Set<string>();
  const seenDispatchRefs = new Set<string>();
  const seenShipmentsToPo = new Map<string, string>();
  const seenReplayKeys = new Set<string>();
  const asnById = new Map(asns.map((a) => [a.asnId, a]));

  for (let i = 0; i < asns.length; i++) {
    const a = asns[i];
    if (seenAsnIds.has(a.asnId)) {
      findings.push(makeFinding(AsnEvidenceErrorCode.DuplicateAsnId, `asns[${i}].asnId`, `Duplicate asnId "${a.asnId}".`));
    } else {
      seenAsnIds.add(a.asnId);
    }

    const dispKey = JSON.stringify([a.tenantId, a.supplierId, a.shipment.dispatchRef.trim().toUpperCase()]);
    if (seenDispatchRefs.has(dispKey)) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.DuplicateDispatchRef, `asns[${i}].shipment.dispatchRef`, `Duplicate dispatchRef "${a.shipment.dispatchRef}" for supplier "${a.supplierId}".`),
      );
    } else {
      seenDispatchRefs.add(dispKey);
    }

    const shipKey = JSON.stringify([a.tenantId, a.shipment.shipmentId]);
    const priorPo = seenShipmentsToPo.get(shipKey);
    if (priorPo && priorPo !== a.purchaseOrderId) {
      findings.push(
        makeFinding(
          AsnEvidenceErrorCode.ShipmentReusedAcrossPos,
          `asns[${i}].shipment.shipmentId`,
          `Shipment "${a.shipment.shipmentId}" reused across different POs ("${priorPo}" vs "${a.purchaseOrderId}").`,
          AsnEvidenceSeverity.Critical,
        ),
      );
    } else {
      seenShipmentsToPo.set(shipKey, a.purchaseOrderId);
    }

    const replayKey = JSON.stringify([
      a.tenantId,
      a.asnId,
      a.shipment.shipmentId,
      a.poRevisionId,
      a.shipment.dispatchedAtIso,
    ]);
    if (seenReplayKeys.has(replayKey)) {
      findings.push(
        makeFinding(AsnEvidenceErrorCode.ReplayDetected, `asns[${i}]`, `Replay-shaped ASN submission detected for "${a.asnId}".`),
      );
    } else {
      seenReplayKeys.add(replayKey);
    }

    if (a.amendmentRef) {
      const prev = asnById.get(a.amendmentRef.previousAsnId);
      if (!a.amendmentRef.reason.trim() || !a.amendmentRef.approvalRef) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.UnauthorizedAmendment, `asns[${i}].amendmentRef`, 'ASN amendment requires non-empty reason and explicit approvalRef.'),
        );
      }
      if (prev && (prev.supplierId !== a.supplierId || prev.purchaseOrderId !== a.purchaseOrderId)) {
        findings.push(
          makeFinding(AsnEvidenceErrorCode.UnauthorizedAmendment, `asns[${i}].amendmentRef`, 'ASN amendment cannot swap supplier or purchaseOrderId.'),
        );
      }
    }
  }

  return makeResult(true, findings);
}

// ---------------------------------------------------------------------------
// 7. Complete Pure ASN Evaluator (Orchestrator)
// ---------------------------------------------------------------------------

export function evaluateSupplierDispatchAsn(
  asn: SupplierDispatchAsnRecord,
  po: PurchaseOrderRecord,
  expectedTenantId: TenantId,
  businessDate: string,
): AsnValidationResult<AsnEvaluationSummary> {
  const hostile = detectAsnHostileInput(asn);
  if (!hostile.valid) return makeFailure<AsnEvaluationSummary>(hostile.findings);

  const shipRes = validateShipmentAndDeliveryEvidence(asn.shipment, asn.warehouseId);
  const linkRes = validateAsnPoLinkageAndScope(asn, po, expectedTenantId, businessDate);
  const qtyRes = validateAsnLineReconciliationAndHistory(asn, po);
  const batchRes = validateAsnBatchAndSubstitutionDeclarations(asn.lines, businessDate);

  const findings: AsnEvidenceFinding[] = [
    ...shipRes.findings,
    ...linkRes.findings,
    ...qtyRes.findings,
    ...batchRes.findings,
  ];

  const hasError = findings.some(
    (f) => f.severity === AsnEvidenceSeverity.Error || f.severity === AsnEvidenceSeverity.Critical,
  );
  if (hasError) {
    return makeFailure(findings);
  }
  if (qtyRes.status === 'UNAVAILABLE_HISTORY' || qtyRes.status === 'UNRESOLVED_POLICY_REQUIRED') {
    return makeResult<AsnEvaluationSummary>(null, findings, qtyRes.status);
  }

  return makeResult(
    Object.freeze({
      asnId: asn.asnId,
      purchaseOrderId: asn.purchaseOrderId,
      poRevisionId: asn.poRevisionId,
      lineCount: asn.lines.length,
      totalDeclaredBaseQty: qtyRes.value!.totalDeclaredBaseQty,
      totalDispatchedBaseQty: qtyRes.value!.totalDispatchedBaseQty,
      totalRemainingOpenBaseQty: qtyRes.value!.totalRemainingOpenBaseQty,
      totalDisputedBaseQty: qtyRes.value!.totalDisputedBaseQty,
      dispatchBusinessDate: shipRes.value!.dispatchBusinessDate,
      hasDelayedRevisedEta: shipRes.value!.hasDelayedRevisedEta,
      isGrnOrPhysicalReceipt: false,
      isInspectedOrAcceptedStock: false,
      isInventoryPosted: false,
      rolePermissionMatrixVerified: false,
    }),
    findings,
  );
}
