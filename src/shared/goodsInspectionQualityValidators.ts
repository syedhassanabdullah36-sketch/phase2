/**
 * DISTROVA — P4.9: Pure, Deterministic Goods Inspection, Quality Gates &
 * Discrepancy Resolution Validators.
 *
 * STRICT INVARIANTS:
 * - Zero floating-point arithmetic for quantities.
 * - Zero `Date.now()`, zero `Math.random()`, zero `.localeCompare()`, zero mutation.
 * - Determines eligibility for acceptance REVIEW ONLY (never final GRN acceptance,
 *   never inventory posting, never quarantine ledger mutation, never AP/credit-note).
 * - Missing policies, missing shelf-life rules, and missing criteria NEVER auto-pass;
 *   they yield explicit `UNRESOLVED_POLICY_REQUIRED` or `BLOCKED_PENDING_EVIDENCE`.
 * - Missing acceptance history (`previouslyAcceptedQty: null`) remains
 *   `UNAVAILABLE_HISTORY` (never assumed zero).
 * - Supplier declarations cannot masquerade as `observed_fact`.
 * - AI actors (`ActorKind.AiAgent`) are permanently denied ALL inspection mutations.
 * - `rolePermissionMatrixVerified` remains `false`.
 */

import {
  ExpiryBoundaryPolicy,
  compareIsoDateOnly,
  diffIsoDateDays,
  resolveBusinessDateForTimezone,
  validateBatchDatePair,
  validateSupplierBatchRef,
} from './batchInventory.ts';
import {
  GRN_INSPECTION_CONTRACT_VERSION,
  GRN_INSPECTION_LIFECYCLE_TRANSITIONS,
  GRN_INSPECTION_NON_CLAIMS,
  GRN_INSPECTION_TERMINAL_STATES,
  GoodsInspectionLifecycleStatus,
  GrnInspectionErrorCode,
  GrnInspectionSeverity,
  MAX_INSPECTION_COLLECTION_SIZE,
  type AcceptanceEligibilityOutcome,
  type GoodsInspectionRecord,
  type GrnInspectionFinding,
  type GrnInspectionTransitionRule,
  type GrnInspectionValidationResult,
  type InspectionBatchScopeLookup,
  type InspectionCriterionId,
  type InspectionDiscrepancyRecord,
  type InspectionLineEligibilityResult,
  type InspectionQualityGateSummary,
} from './goodsInspectionQualityContracts.ts';
import {
  GrnReceivingLifecycleStatus,
  type GoodsReceiptReceivingRecord,
} from './goodsReceiptReceivingContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  parseStrictIsoTimestamp,
} from './inventoryEvidenceContracts.ts';
import { validateCrossTenantAndWarehouseScope } from './procurementValidators.ts';
import { asScaledQuantity, type ScaledQuantity } from './quantity.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import type { WarehouseAccessGrant } from './securityTenantIsolationContracts.ts';
import { DISALLOWED_SUPPLIER_PII_FIELDS } from './supplierIdentityContracts.ts';
import type { WarehouseId } from './warehouse.ts';

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function cmpAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeFinding(
  code: GrnInspectionErrorCode,
  field: string,
  message: string,
  severity: GrnInspectionSeverity = GrnInspectionSeverity.Error,
): GrnInspectionFinding {
  return Object.freeze({ code, severity, field, message });
}

function makeResult<T>(
  value: T | null,
  findings: readonly GrnInspectionFinding[],
  statusOverride?: GrnInspectionValidationResult<T>['status'],
): GrnInspectionValidationResult<T> {
  const hasError = findings.some(
    (f) =>
      f.severity === GrnInspectionSeverity.Error ||
      f.severity === GrnInspectionSeverity.Critical,
  );
  const status: GrnInspectionValidationResult<T>['status'] = hasError
    ? 'INVALID'
    : statusOverride ?? 'VALID';
  return Object.freeze({
    valid: status === 'VALID',
    status,
    value: status === 'VALID' ? value : null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_INSPECTION_CONTRACT_VERSION,
    nonClaims: GRN_INSPECTION_NON_CLAIMS,
  });
}

function makeFailure<T>(
  findings: readonly GrnInspectionFinding[],
): GrnInspectionValidationResult<T> {
  return Object.freeze({
    valid: false,
    status: 'INVALID',
    value: null,
    findings: Object.freeze([...findings]),
    contractVersion: GRN_INSPECTION_CONTRACT_VERSION,
    nonClaims: GRN_INSPECTION_NON_CLAIMS,
  });
}

function checkScaledNonNegative(
  raw: unknown,
  field: string,
  findings: GrnInspectionFinding[],
): raw is ScaledQuantity {
  if (typeof raw !== 'bigint') {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidQuantity,
        field,
        `${field} must be a BigInt ScaledQuantity.`,
      ),
    );
    return false;
  }
  if (raw < 0n) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidQuantity,
        field,
        `${field} cannot be negative.`,
      ),
    );
    return false;
  }
  if (raw > MAX_INVENTORY_SCALED_QUANTITY) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.QuantityOverflow,
        field,
        `${field} exceeds BIGINT ceiling.`,
      ),
    );
    return false;
  }
  return true;
}

/** Deterministic BigInt-safe canonical JSON serializer. */
export function serializeInspectionDeterministically(value: unknown): string {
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
export function detectInspectionHostileInput(
  value: unknown,
  maxDepth = 14,
): GrnInspectionValidationResult<true> {
  const findings: GrnInspectionFinding[] = [];
  const visited = new WeakSet<object>();

  const walk = (node: unknown, path: string, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth > maxDepth) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.MalformedInput,
          path,
          `Input nesting depth exceeds ${maxDepth}.`,
        ),
      );
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      if (node.length > MAX_INSPECTION_COLLECTION_SIZE) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.CollectionLimitExceeded,
            path,
            `Collection length ${node.length} exceeds limit ${MAX_INSPECTION_COLLECTION_SIZE}.`,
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
            GrnInspectionErrorCode.PrototypePollutionKey,
            `${path}.${key}`,
            `Forbidden prototype key "${key}" rejected.`,
            GrnInspectionSeverity.Critical,
          ),
        );
      } else if (DISALLOWED_SUPPLIER_PII_FIELDS.has(key)) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.DisallowedPiiField,
            `${path}.${key}`,
            `Disallowed personal PII field "${key}" rejected in inspection evidence.`,
          ),
        );
      }
    }
    for (const key of Object.keys(node as Record<string, unknown>)) {
      walk((node as Record<string, unknown>)[key], `${path}.${key}`, depth + 1);
    }
  };

  walk(value, '$', 0);
  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 1. Inspection Lifecycle Transition Validator
// ---------------------------------------------------------------------------

export interface InspectionTransitionRequest {
  readonly from: GoodsInspectionLifecycleStatus;
  readonly to: GoodsInspectionLifecycleStatus;
  readonly providedEvidence: readonly string[];
  readonly principal: AuthPrincipal | null | undefined;
  readonly tenantContext: TenantContext | null | undefined;
  readonly targetTenantId: TenantId;
  readonly targetWarehouseId: WarehouseId;
  readonly warehouseAccessGrant?: WarehouseAccessGrant | null;
  readonly receivedByActorId?: ActorId | null;
}

export function validateInspectionLifecycleTransition(
  request: InspectionTransitionRequest,
): GrnInspectionValidationResult<GrnInspectionTransitionRule> {
  const findings: GrnInspectionFinding[] = [];
  const allStates = Object.values(GoodsInspectionLifecycleStatus);

  if (!allStates.includes(request.from)) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidLifecycleState,
        'from',
        `Unknown inspection state "${String(request.from)}".`,
      ),
    );
  }
  if (!allStates.includes(request.to)) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidLifecycleState,
        'to',
        `Unknown inspection state "${String(request.to)}".`,
      ),
    );
  }
  if (findings.length > 0) return makeFailure<GrnInspectionTransitionRule>(findings);

  if (request.from === request.to) {
    return makeFailure<GrnInspectionTransitionRule>([
      makeFinding(
        GrnInspectionErrorCode.SelfTransitionRejected,
        'to',
        `Self-transition "${request.from}" -> "${request.to}" rejected.`,
      ),
    ]);
  }
  if (GRN_INSPECTION_TERMINAL_STATES.includes(request.from)) {
    return makeFailure<GrnInspectionTransitionRule>([
      makeFinding(
        GrnInspectionErrorCode.TerminalStateLocked,
        'from',
        `Terminal state "${request.from}" cannot transition to "${request.to}".`,
      ),
    ]);
  }

  const rule = GRN_INSPECTION_LIFECYCLE_TRANSITIONS.find(
    (r) => r.from === request.from && r.to === request.to,
  );
  if (!rule) {
    return makeFailure<GrnInspectionTransitionRule>([
      makeFinding(
        GrnInspectionErrorCode.IllegalLifecycleTransition,
        'transition',
        `Illegal transition "${request.from}" -> "${request.to}".`,
      ),
    ]);
  }

  if (!request.tenantContext || request.tenantContext.source !== 'auth_token') {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.TenantContextUnverified,
        'tenantContext',
        'Verified auth_token TenantContext required.',
      ),
    );
  } else if (request.tenantContext.tenantId !== request.targetTenantId) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.TenantMismatch,
        'targetTenantId',
        'TenantContext mismatch.',
      ),
    );
  }

  if (!request.principal) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.PermissionDenied,
        'principal',
        'Authenticated principal required.',
      ),
    );
  } else if (request.principal.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.AiMutationForbidden,
        'principal.actorKind',
        'AI actors are permanently denied inspection lifecycle mutations.',
        GrnInspectionSeverity.Critical,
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
            ? GrnInspectionErrorCode.TenantMismatch
            : GrnInspectionErrorCode.PermissionDenied,
          'principal',
          guard.reason,
        ),
      );
    }
    if (
      rule.requiresSegregationOfDuties &&
      request.receivedByActorId &&
      request.principal.actorId === request.receivedByActorId
    ) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.SegregationOfDutiesViolation,
          'principal.actorId',
          `Actor "${request.principal.actorId}" cannot self-approve conditional pass for goods they received.`,
        ),
      );
    }
  }

  if (rule.requiresWarehouseScope) {
    if (!request.warehouseAccessGrant || request.warehouseAccessGrant.status === 'unavailable') {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.WarehouseAccessUnavailable,
          'warehouseAccessGrant',
          'WarehouseAccessGrant unavailable (fail-closed per MW-GAP-10).',
        ),
      );
    } else if (request.warehouseAccessGrant.tenantId !== request.targetTenantId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.TenantMismatch,
          'warehouseAccessGrant.tenantId',
          'WarehouseAccessGrant tenant mismatch.',
        ),
      );
    } else if (
      !request.warehouseAccessGrant.allowedWarehouseIds.includes(request.targetWarehouseId)
    ) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.WarehouseAccessDenied,
          'warehouseAccessGrant.allowedWarehouseIds',
          `No access grant for warehouse "${request.targetWarehouseId}".`,
        ),
      );
    }
  }

  const providedSet = new Set(request.providedEvidence);
  for (const reqEv of [...rule.requiredEvidence].sort(cmpAscii)) {
    if (!providedSet.has(reqEv)) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.MissingRequiredEvidence,
          `evidence.${reqEv}`,
          `Missing required evidence "${reqEv}".`,
        ),
      );
    }
  }

  return makeResult<GrnInspectionTransitionRule>(rule, findings);
}

// ---------------------------------------------------------------------------
// 2. Scope, Receipt Linkage, Actor Spoofing & Timestamp Validator
// ---------------------------------------------------------------------------

const INSPECTABLE_GRN_STATUSES: ReadonlySet<GrnReceivingLifecycleStatus> = new Set([
  GrnReceivingLifecycleStatus.Received,
  GrnReceivingLifecycleStatus.AwaitingInspection,
  GrnReceivingLifecycleStatus.Disputed,
]);

export function validateInspectionScopeAndLinkage(
  inspection: GoodsInspectionRecord,
  grn: GoodsReceiptReceivingRecord | null,
  expectedTenantId: TenantId,
): GrnInspectionValidationResult<{ readonly inspectedBusinessDate: string }> {
  const findings: GrnInspectionFinding[] = [];

  if (
    inspection.isFinalGrnAcceptance !== false ||
    inspection.isInventoryPosted !== false ||
    inspection.isSellableStockAvailable !== false ||
    inspection.isQuarantineMutationExecuted !== false ||
    inspection.isValuationOrCostingAuthority !== false ||
    inspection.isInvoiceRecognized !== false ||
    inspection.isAccountsPayableEffect !== false
  ) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.ClaimedAuthorityForbidden,
        'inspection',
        'P4.9 inspection cannot claim final GRN acceptance, stock posting, quarantine mutation, valuation, invoice recognition, or AP effects.',
        GrnInspectionSeverity.Critical,
      ),
    );
  }

  const tsCheck = parseStrictIsoTimestamp(inspection.inspectedAtIso, 'inspectedAtIso');
  if (!tsCheck.valid) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidTimestampOrTimezone,
        'inspectedAtIso',
        tsCheck.explanation,
      ),
    );
  }
  const tzRes = resolveBusinessDateForTimezone(
    inspection.inspectedAtIso,
    inspection.inspectionTimezone,
  );
  if (!tzRes.valid) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.InvalidTimestampOrTimezone,
        'inspectionTimezone',
        tzRes.message,
      ),
    );
  }

  // Actor spoofing & AI guard
  const principal = inspection.actorContext.principal;
  if (!principal) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.PermissionDenied,
        'actorContext.principal',
        'Authenticated principal required for inspection evidence.',
      ),
    );
  } else {
    if (principal.actorKind === ActorKind.AiAgent) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.AiMutationForbidden,
          'actorContext.principal.actorKind',
          'AI actors are permanently denied inspection execution/mutation.',
          GrnInspectionSeverity.Critical,
        ),
      );
    }
    if (inspection.inspectedBy !== principal.actorId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ActorSpoofingDetected,
          'inspectedBy',
          `Declared inspectedBy ("${inspection.inspectedBy}") does not match authenticated principal actorId ("${principal.actorId}").`,
          GrnInspectionSeverity.Critical,
        ),
      );
    }
  }

  // Canonical cross-tenant & fail-closed warehouse scope
  const scopeCheck = validateCrossTenantAndWarehouseScope({
    tenantContext: inspection.actorContext.tenantContext,
    principal,
    documentTenantId: expectedTenantId,
    referencedTenantIds: [
      { field: 'inspection.tenantId', tenantId: inspection.tenantId },
      ...(grn ? [{ field: 'grn.tenantId', tenantId: grn.tenantId }] : []),
    ],
    documentWarehouseId: inspection.warehouseId,
    referencedWarehouseIds: [
      ...(grn ? [{ field: 'grn.warehouseId', warehouseId: grn.warehouseId }] : []),
    ],
    warehouseAccessGrant: inspection.actorContext.warehouseAccessGrant,
  });
  if (!scopeCheck.valid) {
    for (const f of scopeCheck.findings) {
      findings.push(
        makeFinding(
          f.code.includes('TENANT_CONTEXT')
            ? GrnInspectionErrorCode.TenantContextUnverified
            : f.code.includes('TENANT')
              ? GrnInspectionErrorCode.TenantMismatch
              : f.code.includes('ACCESS_UNAVAILABLE')
                ? GrnInspectionErrorCode.WarehouseAccessUnavailable
                : f.code.includes('ACCESS_DENIED')
                  ? GrnInspectionErrorCode.WarehouseAccessDenied
                  : GrnInspectionErrorCode.WarehouseMismatch,
          f.field,
          f.message,
        ),
      );
    }
  }

  if (grn) {
    if (inspection.goodsReceiptId !== grn.goodsReceiptId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptMismatch,
          'goodsReceiptId',
          'Inspection goodsReceiptId mismatches supplied GRN.',
        ),
      );
    }
    if (inspection.supplierId !== grn.supplierId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.SupplierMismatch,
          'supplierId',
          'Inspection supplierId mismatches GRN supplierId.',
        ),
      );
    }
    if (inspection.receivingSessionId !== grn.receivingSessionId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptMismatch,
          'receivingSessionId',
          'Inspection receivingSessionId mismatches GRN receivingSessionId.',
        ),
      );
    }
    if (!INSPECTABLE_GRN_STATUSES.has(grn.status)) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptStatusNotInspectable,
          'grn.status',
          `GRN status "${grn.status}" is not inspectable.`,
        ),
      );
    }
    if (inspection.purchaseOrderId !== grn.purchaseOrderId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptMismatch,
          'purchaseOrderId',
          'Inspection purchaseOrderId mismatches GRN purchaseOrderId.',
        ),
      );
    }
    if (inspection.poRevisionId !== grn.poRevisionId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptMismatch,
          'poRevisionId',
          'Inspection poRevisionId mismatches GRN poRevisionId.',
        ),
      );
    }
    if (inspection.asnId !== grn.asnId) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReceiptMismatch,
          'asnId',
          'Inspection asnId mismatches GRN asnId.',
        ),
      );
    }
  }

  return makeResult<{ readonly inspectedBusinessDate: string }>(
    Object.freeze({ inspectedBusinessDate: tzRes.valid ? tzRes.value : '' }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 3. Quality Criteria, Policy Version, Batch/Expiry & Shelf-Life Evaluator
// ---------------------------------------------------------------------------

export function validateInspectionEvidenceAndCriteria(
  inspection: GoodsInspectionRecord,
  inspectedBusinessDate: string,
  existingBatches: InspectionBatchScopeLookup = [],
): GrnInspectionValidationResult<{
  readonly unresolvedPolicy: boolean;
  readonly insufficientEvidence: boolean;
  readonly failedLineIds: ReadonlySet<string>;
  readonly conditionalLineIds: ReadonlySet<string>;
  readonly blockedLineIds: ReadonlySet<string>;
  readonly remainingShelfLifeByLine: ReadonlyMap<string, number | null>;
  readonly missingCriteriaByLine: ReadonlyMap<string, readonly InspectionCriterionId[]>;
}> {
  const findings: GrnInspectionFinding[] = [];
  const pol = inspection.policy;
  let unresolvedPolicy = false;
  let insufficientEvidence = false;

  if (!pol.policyId.trim() || !pol.policyVersionId.trim()) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.MalformedInput,
        'policy',
        'policyId and policyVersionId are required.',
      ),
    );
  }
  if (pol.isRegulatoryStandardCertified !== false || pol.allowExpiredConcession !== false) {
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.ClaimedAuthorityForbidden,
        'policy',
        'P4.9 policy cannot claim regulatory certification or allow expired-batch concession.',
        GrnInspectionSeverity.Critical,
      ),
    );
  }

  if (
    pol.resolutionState !== 'EXPLICIT_CALLER_SUPPLIED' ||
    !pol.signOffEvidenceRef ||
    pol.batchTrackingRequired === null ||
    pol.expiryTrackingRequired === null ||
    pol.allowConditionalPass === null ||
    pol.criteria.length === 0
  ) {
    unresolvedPolicy = true;
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.PolicyUnresolved,
        'policy',
        'Inspection policy is unresolved or missing mandatory policy parameters (no automatic pass permitted).',
        GrnInspectionSeverity.Warning,
      ),
    );
  }

  if (
    pol.expiryTrackingRequired === true &&
    (pol.expiryBoundaryPolicy === null || pol.minRemainingShelfLifeDays === null)
  ) {
    unresolvedPolicy = true;
    findings.push(
      makeFinding(
        GrnInspectionErrorCode.ShelfLifePolicyUnresolved,
        'policy.minRemainingShelfLifeDays',
        'expiryTrackingRequired is true but expiryBoundaryPolicy or minRemainingShelfLifeDays is unresolved (no default threshold invented).',
        GrnInspectionSeverity.Warning,
      ),
    );
  }

  const batchMap = new Map(existingBatches.map((b) => [b.batchId, b]));
  const criteriaById = new Map(pol.criteria.map((c) => [c.criterionId, c]));
  const failedLineIds = new Set<string>();
  const conditionalLineIds = new Set<string>();
  const blockedLineIds = new Set<string>();
  const remainingShelfLifeByLine = new Map<string, number | null>();
  const missingCriteriaByLine = new Map<string, readonly InspectionCriterionId[]>();

  for (let i = 0; i < inspection.lines.length; i++) {
    const line = inspection.lines[i];
    const lineMissing: InspectionCriterionId[] = [];
    const seenObsOutcomes = new Map<string, string>();

    for (let j = 0; j < line.observations.length; j++) {
      const obs = line.observations[j];
      if (obs.isRegulatoryStandardCertified !== false) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.ClaimedAuthorityForbidden,
            `lines[${i}].observations[${j}].isRegulatoryStandardCertified`,
            'Observation cannot claim regulatory standard certification.',
            GrnInspectionSeverity.Critical,
          ),
        );
      }

      // Prevent supplier declaration masquerading as observed fact
      if (obs.derivedFromSupplierSubmission && obs.origin === 'observed_fact') {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.SupplierDeclarationMisrepresented,
            `lines[${i}].observations[${j}].origin`,
            'Supplier-submitted evidence cannot be labelled as observed_fact.',
            GrnInspectionSeverity.Critical,
          ),
        );
      }

      const prevOutcome = seenObsOutcomes.get(obs.criterionId);
      if (prevOutcome !== undefined) {
        if (prevOutcome !== obs.outcome) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.ContradictoryCriteriaOutcome,
              `lines[${i}].observations[${j}]`,
              `Conflicting outcomes ("${prevOutcome}" vs "${obs.outcome}") for criterion "${obs.criterionId}".`,
            ),
          );
        } else {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.DuplicateCriterionEvidence,
              `lines[${i}].observations[${j}]`,
              `Duplicate observation recorded for criterion "${obs.criterionId}".`,
            ),
          );
        }
      } else {
        seenObsOutcomes.set(obs.criterionId, obs.outcome);
      }

      const def = criteriaById.get(obs.criterionId);
      if (def?.requiresObservedFact && obs.origin !== 'observed_fact') {
        insufficientEvidence = true;
        blockedLineIds.add(line.inspectionLineId);
        lineMissing.push(obs.criterionId);
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.MissingMandatoryCriterion,
            `lines[${i}].observations[${j}].origin`,
            `Criterion "${obs.criterionId}" requires observed_fact origin (got "${obs.origin}").`,
            GrnInspectionSeverity.Warning,
          ),
        );
      }

      if (obs.outcome === 'fail') {
        failedLineIds.add(line.inspectionLineId);
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.QualityGateFailed,
            `lines[${i}].observations[${j}]`,
            `Criterion "${obs.criterionId}" failed under policy "${pol.policyId}@${pol.policyVersionId}".`,
            GrnInspectionSeverity.Warning,
          ),
        );
      } else if (obs.outcome === 'conditional') {
        if (def && !def.allowsConditionalPass) {
          failedLineIds.add(line.inspectionLineId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.QualityGateFailed,
              `lines[${i}].observations[${j}]`,
              `Criterion "${obs.criterionId}" does not allow conditional pass under supplied policy.`,
              GrnInspectionSeverity.Warning,
            ),
          );
        } else if (pol.allowConditionalPass === false) {
          failedLineIds.add(line.inspectionLineId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.QualityGateFailed,
              `lines[${i}].observations[${j}]`,
              'Policy explicitly disallows conditional passes.',
              GrnInspectionSeverity.Warning,
            ),
          );
        } else if (pol.allowConditionalPass === true) {
          conditionalLineIds.add(line.inspectionLineId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.QualityGateConditional,
              `lines[${i}].observations[${j}]`,
              `Criterion "${obs.criterionId}" requires concession approval for conditional pass.`,
              GrnInspectionSeverity.Info,
            ),
          );
        } else {
          unresolvedPolicy = true;
        }
      } else if (obs.outcome === 'unavailable') {
        if (!def || def.mandatory) {
          insufficientEvidence = true;
          blockedLineIds.add(line.inspectionLineId);
          lineMissing.push(obs.criterionId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.MissingMandatoryCriterion,
              `lines[${i}].observations[${j}]`,
              `Mandatory criterion "${obs.criterionId}" evidence is unavailable (never auto-passed).`,
              GrnInspectionSeverity.Warning,
            ),
          );
        }
      }
    }

    for (const def of pol.criteria) {
      if (def.mandatory && !seenObsOutcomes.has(def.criterionId)) {
        insufficientEvidence = true;
        blockedLineIds.add(line.inspectionLineId);
        lineMissing.push(def.criterionId);
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.MissingMandatoryCriterion,
            `lines[${i}].observations`,
            `Missing mandatory criterion "${def.criterionId}" ("${def.label}").`,
            GrnInspectionSeverity.Warning,
          ),
        );
      }
    }
    missingCriteriaByLine.set(line.inspectionLineId, Object.freeze([...new Set(lineMissing)]));

    // Batch & Expiry Evidence (reuses P3.4 canonical helpers)
    const b = line.batchExpiry;
    if (b.isBatchFefoAuthority !== false || b.isVerifiedInventoryBatch !== false) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ClaimedAuthorityForbidden,
          `lines[${i}].batchExpiry`,
          'Inspection batch evidence cannot claim FEFO authority or verified inventory batch status.',
          GrnInspectionSeverity.Critical,
        ),
      );
    }

    const supRef = validateSupplierBatchRef(b.supplierDeclaredBatchRef);
    if (!supRef.valid) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.InvalidBatchEvidence,
          `lines[${i}].batchExpiry.supplierDeclaredBatchRef`,
          supRef.message,
        ),
      );
    }
    const obsRef = validateSupplierBatchRef(b.observedBatchRef);
    if (!obsRef.valid) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.InvalidBatchEvidence,
          `lines[${i}].batchExpiry.observedBatchRef`,
          obsRef.message,
        ),
      );
    }

    const supPair = validateBatchDatePair(b.supplierDeclaredMfgDate, b.supplierDeclaredExpiryDate, {
      expiryTrackingRequired: false,
    });
    if (!supPair.valid) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.InvalidExpiryOrMfgDate,
          `lines[${i}].batchExpiry.supplierDates`,
          supPair.message,
        ),
      );
    }

    const obsPair = validateBatchDatePair(b.observedMfgDate, b.observedExpiryDate, {
      expiryTrackingRequired: pol.expiryTrackingRequired === true && !b.isUnidentifiedBatch,
    });
    let remainingDays: number | null = null;
    if (!obsPair.valid) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.InvalidExpiryOrMfgDate,
          `lines[${i}].batchExpiry.observedDates`,
          obsPair.message,
        ),
      );
    } else if (obsPair.value.expiryDate !== null && inspectedBusinessDate) {
      remainingDays = diffIsoDateDays(inspectedBusinessDate, obsPair.value.expiryDate);
      if (pol.expiryBoundaryPolicy !== null) {
        const cmp = compareIsoDateOnly(obsPair.value.expiryDate, inspectedBusinessDate);
        const isExpired =
          pol.expiryBoundaryPolicy === ExpiryBoundaryPolicy.OnOrAfter ? cmp <= 0 : cmp < 0;
        if (isExpired) {
          failedLineIds.add(line.inspectionLineId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.ExpiredBatchDetected,
              `lines[${i}].batchExpiry.observedExpiryDate`,
              `Observed expiryDate (${obsPair.value.expiryDate}) is expired relative to ${inspectedBusinessDate} under ${pol.expiryBoundaryPolicy}.`,
              GrnInspectionSeverity.Warning,
            ),
          );
        } else if (
          pol.minRemainingShelfLifeDays !== null &&
          remainingDays < pol.minRemainingShelfLifeDays
        ) {
          failedLineIds.add(line.inspectionLineId);
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.ShelfLifeBelowPolicyMinimum,
              `lines[${i}].batchExpiry.observedExpiryDate`,
              `Remaining shelf life (${remainingDays}d) is below explicit policy minimum (${pol.minRemainingShelfLifeDays}d).`,
              GrnInspectionSeverity.Warning,
            ),
          );
        }
      }
    }
    remainingShelfLifeByLine.set(line.inspectionLineId, remainingDays);

    if (b.existingCanonicalBatchId) {
      const ref = batchMap.get(b.existingCanonicalBatchId);
      if (ref) {
        if (ref.tenantId !== inspection.tenantId) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.TenantMismatch,
              `lines[${i}].batchExpiry.existingCanonicalBatchId`,
              'Existing BatchId tenant mismatch.',
            ),
          );
        }
        if (ref.warehouseId !== inspection.warehouseId) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.BatchScopeMismatch,
              `lines[${i}].batchExpiry.existingCanonicalBatchId`,
              'Existing BatchId warehouse mismatch.',
            ),
          );
        }
        if (ref.productId !== line.productId) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.BatchScopeMismatch,
              `lines[${i}].batchExpiry.existingCanonicalBatchId`,
              'Existing BatchId product mismatch.',
            ),
          );
        }
      }
    }
  }

  const statusOverride = unresolvedPolicy
    ? 'UNRESOLVED_POLICY_REQUIRED'
    : insufficientEvidence
      ? 'INSUFFICIENT_EVIDENCE'
      : 'VALID';

  return makeResult(
    Object.freeze({
      unresolvedPolicy,
      insufficientEvidence,
      failedLineIds,
      conditionalLineIds,
      blockedLineIds,
      remainingShelfLifeByLine,
      missingCriteriaByLine,
    }),
    findings,
    statusOverride,
  );
}

// ---------------------------------------------------------------------------
// 4. Quantity Disposition & Conservation Validator
// ---------------------------------------------------------------------------

export function validateInspectionQuantityDisposition(
  inspection: GoodsInspectionRecord,
  grn: GoodsReceiptReceivingRecord | null,
): GrnInspectionValidationResult<{
  readonly totalPhysicallyReceivedQty: ScaledQuantity;
  readonly totalInspectedQty: ScaledQuantity;
  readonly totalPassedQty: ScaledQuantity;
  readonly totalConditionallyPassedQty: ScaledQuantity;
  readonly totalFailedQty: ScaledQuantity;
  readonly totalDamagedQty: ScaledQuantity;
  readonly totalRejectedQty: ScaledQuantity;
  readonly totalQuarantinedQty: ScaledQuantity;
  readonly totalPendingInspectionQty: ScaledQuantity;
}> {
  const findings: GrnInspectionFinding[] = [];
  let missingHistory = false;

  if (inspection.lines.length === 0) {
    return makeFailure([
      makeFinding(
        GrnInspectionErrorCode.MalformedInput,
        'lines',
        'Inspection must contain at least one line.',
      ),
    ]);
  }

  const grnLineMap = grn ? new Map(grn.lines.map((l) => [l.lineId, l])) : new Map();

  let totalPhys = 0n;
  let totalInsp = 0n;
  let totalPass = 0n;
  let totalCond = 0n;
  let totalFail = 0n;
  let totalDmg = 0n;
  let totalRej = 0n;
  let totalQuar = 0n;
  let totalPend = 0n;

  for (let i = 0; i < inspection.lines.length; i++) {
    const line = inspection.lines[i];
    const q = line.quantities;

    if (grn) {
      const grnLine = grnLineMap.get(line.goodsReceiptLineId);
      if (!grnLine) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.ReceiptLineMissing,
            `lines[${i}].goodsReceiptLineId`,
            `GRN line "${line.goodsReceiptLineId}" missing on supplied GRN.`,
          ),
        );
      } else {
        if (grnLine.productId !== null && grnLine.productId !== line.productId) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.ProductMismatch,
              `lines[${i}].productId`,
              'Inspection line productId mismatches GRN line productId.',
            ),
          );
        }
        if (grnLine.baseUnitId !== line.baseUnitId) {
          findings.push(
            makeFinding(
              GrnInspectionErrorCode.UnitMismatch,
              `lines[${i}].baseUnitId`,
              'Inspection line baseUnitId mismatches GRN line baseUnitId.',
            ),
          );
        }
      }
    }

    const ok =
      checkScaledNonNegative(q.physicallyReceivedQty, `lines[${i}].physicallyReceivedQty`, findings) &&
      checkScaledNonNegative(q.inspectedQty, `lines[${i}].inspectedQty`, findings) &&
      checkScaledNonNegative(q.passedQty, `lines[${i}].passedQty`, findings) &&
      checkScaledNonNegative(q.failedQty, `lines[${i}].failedQty`, findings) &&
      checkScaledNonNegative(q.conditionallyPassedQty, `lines[${i}].conditionallyPassedQty`, findings) &&
      checkScaledNonNegative(q.damagedQty, `lines[${i}].damagedQty`, findings) &&
      checkScaledNonNegative(q.rejectedQty, `lines[${i}].rejectedQty`, findings) &&
      checkScaledNonNegative(q.quarantinedQty, `lines[${i}].quarantinedQty`, findings) &&
      checkScaledNonNegative(q.pendingInspectionQty, `lines[${i}].pendingInspectionQty`, findings) &&
      (q.previouslyAcceptedQty === null ||
        checkScaledNonNegative(q.previouslyAcceptedQty, `lines[${i}].previouslyAcceptedQty`, findings)) &&
      (line.sampleSizeQty === null ||
        checkScaledNonNegative(line.sampleSizeQty, `lines[${i}].sampleSizeQty`, findings));
    if (!ok) continue;

    if (grn) {
      const grnLine = grnLineMap.get(line.goodsReceiptLineId);
      if (grnLine && q.physicallyReceivedQty !== grnLine.quantities.currentReceivedQty) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.ReceiptQuantityDrift,
            `lines[${i}].physicallyReceivedQty`,
            `Inspection physicallyReceivedQty (${q.physicallyReceivedQty}) != GRN currentReceivedQty (${grnLine.quantities.currentReceivedQty}).`,
          ),
        );
      }
    }

    // Primary conservation: passed + failed + conditionallyPassed === inspected
    const inspectedSum = q.passedQty + q.failedQty + q.conditionallyPassedQty;
    if (inspectedSum !== q.inspectedQty) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.QuantityConservationFailed,
          `lines[${i}].inspectedQty`,
          `inspectedQty (${q.inspectedQty}) must equal passed (${q.passedQty}) + failed (${q.failedQty}) + conditionallyPassed (${q.conditionallyPassedQty}) = ${inspectedSum}.`,
        ),
      );
    }

    // Physical total conservation: inspected + pendingInspection === physicallyReceived
    const physicalSum = inspectedSum + q.pendingInspectionQty;
    if (physicalSum !== q.physicallyReceivedQty) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.QuantityConservationFailed,
          `lines[${i}].physicallyReceivedQty`,
          `physicallyReceivedQty (${q.physicallyReceivedQty}) must equal passed + failed + conditionallyPassed + pendingInspection = ${physicalSum}.`,
        ),
      );
    }

    // Segregation guards: damaged/rejected/quarantined cannot be silently promoted into passedQty
    const nonPassPool = q.physicallyReceivedQty - q.passedQty;
    if (q.damagedQty > nonPassPool || q.rejectedQty > nonPassPool || q.quarantinedQty > nonPassPool) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.SegregatedQtyPromotedToPass,
          `lines[${i}].passedQty`,
          `Segregated quantities (damaged=${q.damagedQty}, rejected=${q.rejectedQty}, quarantined=${q.quarantinedQty}) exceed non-pass pool (${nonPassPool}); damaged/quarantined/rejected stock cannot be promoted to pass.`,
          GrnInspectionSeverity.Critical,
        ),
      );
    }
    if (q.rejectedQty > q.failedQty) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.QuantityConservationFailed,
          `lines[${i}].rejectedQty`,
          `rejectedQty (${q.rejectedQty}) cannot exceed failedQty (${q.failedQty}).`,
        ),
      );
    }
    if (q.quarantinedQty > q.failedQty + q.conditionallyPassedQty + q.pendingInspectionQty) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.QuantityConservationFailed,
          `lines[${i}].quarantinedQty`,
          `quarantinedQty (${q.quarantinedQty}) exceeds non-passed pool (failed + conditionallyPassed + pendingInspection).`,
        ),
      );
    }

    if (q.previouslyAcceptedQty === null) {
      missingHistory = true;
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.MissingAcceptanceHistory,
          `lines[${i}].previouslyAcceptedQty`,
          'Prior authoritative acceptance history unavailable (never assumed zero).',
          GrnInspectionSeverity.Warning,
        ),
      );
    }

    totalPhys += q.physicallyReceivedQty;
    totalInsp += q.inspectedQty;
    totalPass += q.passedQty;
    totalCond += q.conditionallyPassedQty;
    totalFail += q.failedQty;
    totalDmg += q.damagedQty;
    totalRej += q.rejectedQty;
    totalQuar += q.quarantinedQty;
    totalPend += q.pendingInspectionQty;
  }

  return makeResult(
    Object.freeze({
      totalPhysicallyReceivedQty: asScaledQuantity(totalPhys),
      totalInspectedQty: asScaledQuantity(totalInsp),
      totalPassedQty: asScaledQuantity(totalPass),
      totalConditionallyPassedQty: asScaledQuantity(totalCond),
      totalFailedQty: asScaledQuantity(totalFail),
      totalDamagedQty: asScaledQuantity(totalDmg),
      totalRejectedQty: asScaledQuantity(totalRej),
      totalQuarantinedQty: asScaledQuantity(totalQuar),
      totalPendingInspectionQty: asScaledQuantity(totalPend),
    }),
    findings,
    missingHistory ? 'UNAVAILABLE_HISTORY' : 'VALID',
  );
}

// ---------------------------------------------------------------------------
// 5. Discrepancy & Commercial Claim Evidence Separation Validator
// ---------------------------------------------------------------------------

export function validateInspectionDiscrepanciesAndClaims(
  discrepancies: readonly InspectionDiscrepancyRecord[],
  fieldPrefix = 'discrepancies',
): GrnInspectionValidationResult<true> {
  const findings: GrnInspectionFinding[] = [];
  for (let i = 0; i < discrepancies.length; i++) {
    const d = discrepancies[i];
    if (
      d.decidesFinalGrnAcceptance !== false ||
      d.decidesCreditNote !== false ||
      d.decidesSupplierPayment !== false
    ) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ClaimedAuthorityForbidden,
          `${fieldPrefix}[${i}]`,
          'Inspection discrepancies cannot decide final GRN acceptance, credit notes, or supplier payments.',
          GrnInspectionSeverity.Critical,
        ),
      );
    }
    if (d.quantity !== null) {
      checkScaledNonNegative(d.quantity, `${fieldPrefix}[${i}].quantity`, findings);
    }
    if (!d.notes || d.notes.trim().length === 0) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.InvalidDiscrepancyRecord,
          `${fieldPrefix}[${i}].notes`,
          'Discrepancy notes must be non-empty.',
        ),
      );
    }
    if (d.resolution) {
      const ts = parseStrictIsoTimestamp(
        d.resolution.resolvedAtIso,
        `${fieldPrefix}[${i}].resolution.resolvedAtIso`,
      );
      if (!ts.valid) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.InvalidTimestampOrTimezone,
            `${fieldPrefix}[${i}].resolution.resolvedAtIso`,
            ts.explanation,
          ),
        );
      }
      if (!d.resolution.resolutionSummary.trim()) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.InvalidDiscrepancyRecord,
            `${fieldPrefix}[${i}].resolution.resolutionSummary`,
            'Resolution summary must be non-empty.',
          ),
        );
      }
    }
    if (d.commercialClaimRef) {
      const c = d.commercialClaimRef;
      if (
        c.decidesCreditNote !== false ||
        c.decidesSupplierPayment !== false ||
        c.isAccountsPayableEffect !== false
      ) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.InvalidClaimEvidenceRecord,
            `${fieldPrefix}[${i}].commercialClaimRef`,
            'Commercial claim reference cannot execute credit notes, supplier payments, or AP effects.',
            GrnInspectionSeverity.Critical,
          ),
        );
      }
    }
  }
  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 6. Duplicate, Replay & Reinspection/Correction Integrity
// ---------------------------------------------------------------------------

export function validateNoDuplicateOrReplayInspections(
  inspections: readonly GoodsInspectionRecord[],
): GrnInspectionValidationResult<true> {
  const hostile = detectInspectionHostileInput(inspections);
  if (!hostile.valid) return hostile;

  const findings: GrnInspectionFinding[] = [];
  const seenIds = new Set<string>();
  const seenReplayKeys = new Set<string>();
  const byId = new Map(inspections.map((r) => [r.inspectionId, r]));

  for (let i = 0; i < inspections.length; i++) {
    const r = inspections[i];
    if (seenIds.has(r.inspectionId)) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.DuplicateInspectionId,
          `inspections[${i}].inspectionId`,
          `Duplicate inspectionId "${r.inspectionId}".`,
        ),
      );
    } else {
      seenIds.add(r.inspectionId);
    }

    const replayKey = JSON.stringify([
      r.tenantId,
      r.inspectionId,
      r.inspectionSessionId,
      r.inspectedAtIso,
    ]);
    if (seenReplayKeys.has(replayKey)) {
      findings.push(
        makeFinding(
          GrnInspectionErrorCode.ReplayDetected,
          `inspections[${i}]`,
          `Replay-shaped inspection detected for "${r.inspectionId}".`,
        ),
      );
    } else {
      seenReplayKeys.add(replayKey);
    }

    const seenLineIds = new Set<string>();
    const seenLineKeys = new Set<string>();
    for (let j = 0; j < r.lines.length; j++) {
      const l = r.lines[j];
      if (seenLineIds.has(l.inspectionLineId)) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.DuplicateLineId,
            `inspections[${i}].lines[${j}].inspectionLineId`,
            `Duplicate inspectionLineId "${l.inspectionLineId}".`,
          ),
        );
      } else {
        seenLineIds.add(l.inspectionLineId);
      }
      if (!l.lineIdempotencyKey || !l.lineIdempotencyKey.trim()) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.DuplicateIdempotencyKey,
            `inspections[${i}].lines[${j}].lineIdempotencyKey`,
            'Non-empty lineIdempotencyKey required.',
          ),
        );
      } else if (seenLineKeys.has(l.lineIdempotencyKey)) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.DuplicateIdempotencyKey,
            `inspections[${i}].lines[${j}].lineIdempotencyKey`,
            `Duplicate lineIdempotencyKey "${l.lineIdempotencyKey}".`,
          ),
        );
      } else {
        seenLineKeys.add(l.lineIdempotencyKey);
      }
    }

    if (r.revisionRef) {
      const prev = byId.get(r.revisionRef.previousInspectionId);
      if (!r.revisionRef.reason.trim() || !r.revisionRef.approvalRef) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.UnauthorizedRevision,
            `inspections[${i}].revisionRef`,
            'Inspection reinspection/correction requires non-empty reason and approvalRef.',
          ),
        );
      }
      if (
        prev &&
        (prev.goodsReceiptId !== r.goodsReceiptId ||
          prev.supplierId !== r.supplierId ||
          prev.warehouseId !== r.warehouseId)
      ) {
        findings.push(
          makeFinding(
            GrnInspectionErrorCode.UnauthorizedRevision,
            `inspections[${i}].revisionRef`,
            'Reinspection/correction cannot swap goodsReceiptId, supplierId, or warehouseId.',
          ),
        );
      }
    }
  }

  return makeResult<true>(true, findings);
}

// ---------------------------------------------------------------------------
// 7. Full Pure Quality-Gate & Acceptance-Eligibility Evaluator
// ---------------------------------------------------------------------------

export function evaluateGoodsInspectionQualityGate(
  inspection: GoodsInspectionRecord,
  grn: GoodsReceiptReceivingRecord | null,
  expectedTenantId: TenantId,
  existingBatches: InspectionBatchScopeLookup = [],
): GrnInspectionValidationResult<InspectionQualityGateSummary> {
  const hostile = detectInspectionHostileInput(inspection);
  if (!hostile.valid) return makeFailure<InspectionQualityGateSummary>(hostile.findings);

  const scopeRes = validateInspectionScopeAndLinkage(inspection, grn, expectedTenantId);
  const qtyRes = validateInspectionQuantityDisposition(inspection, grn);
  const critRes = validateInspectionEvidenceAndCriteria(
    inspection,
    scopeRes.valid && scopeRes.value ? scopeRes.value.inspectedBusinessDate : '',
    existingBatches,
  );
  const headerDiscRes = validateInspectionDiscrepanciesAndClaims(
    inspection.headerDiscrepancies,
    'headerDiscrepancies',
  );
  const lineDiscFindings: GrnInspectionFinding[] = [];
  for (let i = 0; i < inspection.lines.length; i++) {
    lineDiscFindings.push(
      ...validateInspectionDiscrepanciesAndClaims(
        inspection.lines[i].discrepancies,
        `lines[${i}].discrepancies`,
      ).findings,
    );
  }

  const findings: GrnInspectionFinding[] = [
    ...scopeRes.findings,
    ...qtyRes.findings,
    ...critRes.findings,
    ...headerDiscRes.findings,
    ...lineDiscFindings,
  ];

  const hasError = findings.some(
    (f) =>
      f.severity === GrnInspectionSeverity.Error ||
      f.severity === GrnInspectionSeverity.Critical,
  );
  if (hasError) return makeFailure<InspectionQualityGateSummary>(findings);

  if (qtyRes.status === 'UNAVAILABLE_HISTORY') {
    return makeResult<InspectionQualityGateSummary>(null, findings, 'UNAVAILABLE_HISTORY');
  }

  const policyUnresolved = critRes.status === 'UNRESOLVED_POLICY_REQUIRED';
  const evidenceInsufficient = critRes.status === 'INSUFFICIENT_EVIDENCE';

  const allEvidenceRefs = new Set<string>(inspection.supportingDocRefs);
  const lineResults: InspectionLineEligibilityResult[] = [];
  let eligibleCount = 0;
  let rejectedCount = 0;
  let blockedCount = 0;
  let partialCount = 0;

  for (const line of inspection.lines) {
    for (const ref of line.evidenceRefs) allEvidenceRefs.add(ref);
    for (const obs of line.observations) {
      for (const ref of obs.evidenceRefs) allEvidenceRefs.add(ref);
    }

    const q = line.quantities;
    const obsFailed = critRes.status === 'VALID' && critRes.value?.failedLineIds.has(line.inspectionLineId);
    const obsBlocked =
      (critRes.status === 'VALID' && critRes.value?.blockedLineIds.has(line.inspectionLineId)) ||
      findings.some(
        (f) =>
          f.code === GrnInspectionErrorCode.MissingMandatoryCriterion &&
          f.field.startsWith(`lines[${inspection.lines.indexOf(line)}]`),
      );
    const hasQtyFailed = q.failedQty > 0n || q.rejectedQty > 0n || q.quarantinedQty > 0n;
    const hasQtyPassed = q.passedQty > 0n || q.conditionallyPassedQty > 0n;
    const hasQtyPending = q.pendingInspectionQty > 0n;
    const hasMissingCriteria = findings.some(
      (f) =>
        f.code === GrnInspectionErrorCode.MissingMandatoryCriterion &&
        f.field.startsWith(`lines[${inspection.lines.indexOf(line)}]`),
    );
    const hasLineFailFinding = findings.some(
      (f) =>
        (f.code === GrnInspectionErrorCode.QualityGateFailed ||
          f.code === GrnInspectionErrorCode.ExpiredBatchDetected ||
          f.code === GrnInspectionErrorCode.ShelfLifeBelowPolicyMinimum) &&
        f.field.startsWith(`lines[${inspection.lines.indexOf(line)}]`),
    );

    let lineOutcome: AcceptanceEligibilityOutcome;
    if (policyUnresolved) {
      lineOutcome = 'UNRESOLVED_POLICY_REQUIRED';
    } else if (hasMissingCriteria || obsBlocked) {
      lineOutcome = 'BLOCKED_PENDING_EVIDENCE';
      blockedCount++;
    } else if (obsFailed || hasLineFailFinding) {
      lineOutcome = hasQtyPassed && !hasLineFailFinding ? 'PARTIALLY_ELIGIBLE' : 'REJECTED_UNDER_SUPPLIED_POLICY';
      if (lineOutcome === 'REJECTED_UNDER_SUPPLIED_POLICY') rejectedCount++;
      else partialCount++;
    } else if (hasQtyFailed || hasQtyPending) {
      lineOutcome = hasQtyPassed ? 'PARTIALLY_ELIGIBLE' : 'REJECTED_UNDER_SUPPLIED_POLICY';
      if (lineOutcome === 'PARTIALLY_ELIGIBLE') partialCount++;
      else rejectedCount++;
    } else {
      lineOutcome = 'ELIGIBLE_FOR_ACCEPTANCE_REVIEW';
      eligibleCount++;
    }

    const lineEv = new Set<string>(line.evidenceRefs);
    for (const obs of line.observations) {
      for (const ref of obs.evidenceRefs) lineEv.add(ref);
    }

    const missingIds = [
      ...new Set(
        findings
          .filter(
            (f) =>
              f.code === GrnInspectionErrorCode.MissingMandatoryCriterion &&
              f.field.startsWith(`lines[${inspection.lines.indexOf(line)}]`),
          )
          .map((f) => {
            const match = /"([^"]+)"/.exec(f.message);
            return (match ? match[1] : f.field) as InspectionCriterionId;
          }),
      ),
    ];

    lineResults.push(
      Object.freeze({
        inspectionLineId: line.inspectionLineId,
        goodsReceiptLineId: line.goodsReceiptLineId,
        outcome: lineOutcome,
        derivedRemainingShelfLifeDays:
          critRes.value?.remainingShelfLifeByLine.get(line.inspectionLineId) ?? null,
        passedQty: q.passedQty,
        conditionallyPassedQty: q.conditionallyPassedQty,
        failedQty: q.failedQty,
        quarantinedQty: q.quarantinedQty,
        pendingInspectionQty: q.pendingInspectionQty,
        missingCriterionIds: Object.freeze(missingIds.sort(cmpAscii)),
        evidenceRefsUsed: Object.freeze([...lineEv].sort(cmpAscii)),
      }),
    );
  }

  let overallOutcome: AcceptanceEligibilityOutcome;
  if (policyUnresolved) {
    overallOutcome = 'UNRESOLVED_POLICY_REQUIRED';
  } else if (evidenceInsufficient || blockedCount > 0) {
    overallOutcome = 'BLOCKED_PENDING_EVIDENCE';
  } else if (partialCount > 0 || (eligibleCount > 0 && rejectedCount > 0)) {
    overallOutcome = 'PARTIALLY_ELIGIBLE';
  } else if (rejectedCount > 0) {
    overallOutcome = 'REJECTED_UNDER_SUPPLIED_POLICY';
  } else {
    overallOutcome = 'ELIGIBLE_FOR_ACCEPTANCE_REVIEW';
  }

  const totals = qtyRes.value!;
  const discCount =
    inspection.headerDiscrepancies.length +
    inspection.lines.reduce((acc, l) => acc + l.discrepancies.length, 0);

  return makeResult<InspectionQualityGateSummary>(
    Object.freeze({
      inspectionId: inspection.inspectionId,
      goodsReceiptId: inspection.goodsReceiptId,
      policyId: inspection.policy.policyId,
      policyVersionId: inspection.policy.policyVersionId,
      inspectedBusinessDate: scopeRes.value!.inspectedBusinessDate,
      eligibilityOutcome: overallOutcome,
      lineResults: Object.freeze(lineResults),
      totalPhysicallyReceivedQty: totals.totalPhysicallyReceivedQty,
      totalInspectedQty: totals.totalInspectedQty,
      totalPassedQty: totals.totalPassedQty,
      totalConditionallyPassedQty: totals.totalConditionallyPassedQty,
      totalFailedQty: totals.totalFailedQty,
      totalDamagedQty: totals.totalDamagedQty,
      totalRejectedQty: totals.totalRejectedQty,
      totalQuarantinedQty: totals.totalQuarantinedQty,
      totalPendingInspectionQty: totals.totalPendingInspectionQty,
      discrepancyCount: discCount,
      evidenceRefsUsed: Object.freeze([...allEvidenceRefs].sort(cmpAscii)),
      isFinalGrnAcceptance: false,
      isInventoryPosted: false,
      isSellableStockAvailable: false,
      isValuationOrCostingAuthority: false,
      isInvoiceRecognized: false,
      isAccountsPayableEffect: false,
      rolePermissionMatrixVerified: false,
    }),
    findings,
  );
}
