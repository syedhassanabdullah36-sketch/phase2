/**
 * P8.04 — Deterministic, Fail-Closed Delivery State-Machine & Transition Evaluator.
 *
 * Pure, DB-agnostic, isomorphic evaluator enforcing every transition rule,
 * actor capability, SoD rule, optimistic concurrency check, idempotency check,
 * cross-tenant boundary, policy gate, and non-claim separation rule defined in
 * `src/shared/deliveryWorkflowContracts.ts`.
 *
 * Purity & Security Guarantees:
 * - Zero `Date.now`, `new Date`, `Math.random`, `.localeCompare`, `parseFloat`,
 *   `.toFixed`, `process.env`, `localStorage`, `sessionStorage`, `console.log`,
 *   `eval`, `new Function`.
 * - Descriptor-first hostile-input scanning (prototype pollution, accessor traps,
 *   forged bypass/override keys, circular refs, depth/node bounds).
 * - Deeply frozen evaluation outputs; zero mutation of caller inputs.
 * - Zero stock, reservation, invoice, receipt, credit-note, refund, or bin mutations.
 */

import { MAX_COST_PAISA } from './costEvidenceContracts.ts';
import { MAX_POD_BYTE_LENGTH } from './deliveryContracts.ts';
import {
  DELIVERY_RECOVERY_PLAYBOOK,
  DELIVERY_WORKFLOW_CONTRACT_VERSION,
  DELIVERY_WORKFLOW_MACHINES,
  DeliveryWorkflowErrorCode,
  MAX_WORKFLOW_EVIDENCE_KEYS,
  MAX_WORKFLOW_REASON_LENGTH,
  MAX_WORKFLOW_REF_KEYS,
  type DeliveryCorrectionWorkflowKind,
  type DeliveryExternalAuthorityRequest,
  type DeliveryExternalAuthorityRequestKind,
  type DeliveryPreconditionKey,
  type DeliveryRecoveryPlaybookEntry,
  type DeliveryTransitionEvaluation,
  type DeliveryTransitionPreconditionFacts,
  type DeliveryTransitionRequest,
  type DeliveryTransitionRule,
  type DeliveryWorkflowDomain,
} from './deliveryWorkflowContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from './inventory.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind, evaluateGovernanceGuard } from './security.ts';

// ---------------------------------------------------------------------------
// Constants & Patterns
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const STRICT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 5_000;

const FORBIDDEN_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'bypassauth',
  'bypasssod',
  'overrideaiguard',
  'enablewarehouseposting',
  'posttoledger',
  'forceverifypod',
  'autowriteoffvariance',
  'autorestockfaileddelivery',
  'treatdeclarationasreceipt',
  'overridepolicygate',
]);

const EXTERNAL_REQUEST_NOTES: Readonly<Record<DeliveryExternalAuthorityRequestKind, string>> =
  Object.freeze({
    p3_3_stock_issue_intent:
      'Non-posting intent only; P3.3 StockLedgerService remains sole stock authority (WAREHOUSE_POSTING_DISABLED).',
    p3_3_stock_return_intent_after_p7_inspection:
      'Non-posting intent only; requires P7.15 inspection and P6-OD-07 before any P3.3 movement.',
    p7_15_return_inspection_request:
      'Physical uninspected dock handover hand-off to P7.15 inspection; does not make stock pickable.',
    p6_sales_return_request:
      'Commercial return request intent only; P6 owns SalesReturn approval, CreditNote, and refunds.',
    p6_payment_receipt_intent:
      'Non-posting PaymentReceipt intent only; P6 Payments service is unimplemented today (P6-OD-08/09).',
    p6_exception_commercial_review_request:
      'Commercial review request for partial/short/disputed delivery outcome; zero automatic invoice change.',
  });

const VALID_DOMAINS: ReadonlySet<string> = new Set(Object.keys(DELIVERY_WORKFLOW_MACHINES));

// ---------------------------------------------------------------------------
// Pure Helpers
// ---------------------------------------------------------------------------

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Reflect.ownKeys(obj)) {
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidStrictId(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= 128 &&
    !CONTROL_CHAR_RE.test(raw) &&
    STRICT_ID_RE.test(raw)
  );
}

function isValidBoundedText(raw: unknown, maxLen: number = MAX_WORKFLOW_REASON_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length > 0 &&
    raw.length <= maxLen &&
    raw === raw.trim() &&
    !CONTROL_CHAR_RE.test(raw)
  );
}

function isValidSha256(raw: unknown): raw is string {
  return typeof raw === 'string' && SHA256_HEX_RE.test(raw);
}

function isValidIsoUtc(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !STRICT_ISO_UTC_RE.test(raw)) return false;
  const month = Number.parseInt(raw.slice(5, 7), 10);
  const day = Number.parseInt(raw.slice(8, 10), 10);
  const hour = Number.parseInt(raw.slice(11, 13), 10);
  const minute = Number.parseInt(raw.slice(14, 16), 10);
  const second = Number.parseInt(raw.slice(17, 19), 10);
  return (
    month >= 1 && month <= 12 &&
    day >= 1 && day <= 31 &&
    hour >= 0 && hour <= 23 &&
    minute >= 0 && minute <= 59 &&
    second >= 0 && second <= 59
  );
}

function isSafeNonNegInt(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0;
}

function isNonNegScaledBigInt(raw: unknown): raw is bigint {
  return typeof raw === 'bigint' && raw >= 0n && raw <= MAX_INVENTORY_SCALED_QUANTITY;
}

function isPaisaBigInt(raw: unknown, allowNegative: boolean): raw is bigint {
  if (typeof raw !== 'bigint') return false;
  if (!allowNegative && raw < 0n) return false;
  return raw >= -MAX_COST_PAISA && raw <= MAX_COST_PAISA;
}

function scanHostile(
  root: unknown,
): { readonly ok: true } | { readonly ok: false; readonly code: DeliveryWorkflowErrorCode; readonly reason: string } {
  let nodes = 0;
  const active = new WeakSet<object>();

  const visit = (
    value: unknown,
    path: string,
    depth: number,
  ): { readonly ok: true } | { readonly ok: false; readonly code: DeliveryWorkflowErrorCode; readonly reason: string } => {
    nodes += 1;
    if (nodes > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH) {
      return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Input bounds exceeded at ${path}.` };
    }
    if (value === null || typeof value !== 'object') {
      if (typeof value === 'function' || typeof value === 'symbol') {
        return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Disallowed value type at ${path}.` };
      }
      return { ok: true };
    }
    if (value instanceof Map || value instanceof Set) {
      return { ok: true };
    }
    const obj = value as object;
    if (active.has(obj)) {
      return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Circular reference at ${path}.` };
    }
    if (Array.isArray(obj)) {
      active.add(obj);
      for (let i = 0; i < obj.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(obj, i);
        if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
          return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Accessor rejected at ${path}[${i}].` };
        }
        const sub = visit(obj[i], `${path}[${i}]`, depth + 1);
        if (!sub.ok) return sub;
      }
      active.delete(obj);
      return { ok: true };
    }
    if (!isPlainObject(obj)) {
      return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Non-plain object rejected at ${path}.` };
    }
    active.add(obj);
    for (const key of Object.getOwnPropertyNames(obj)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Prototype key "${key}" rejected at ${path}.` };
      }
      if (FORBIDDEN_OVERRIDE_KEYS.has(key.toLowerCase())) {
        return { ok: false, code: DeliveryWorkflowErrorCode.ForgedOverrideKey, reason: `Override key "${key}" rejected at ${path}.` };
      }
      const desc = Object.getOwnPropertyDescriptor(obj, key);
      if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
        return { ok: false, code: DeliveryWorkflowErrorCode.HostileInput, reason: `Accessor rejected at ${path}.${key}.` };
      }
      const sub = visit(obj[key], `${path}.${key}`, depth + 1);
      if (!sub.ok) return sub;
    }
    active.delete(obj);
    return { ok: true };
  };

  return visit(root, '$', 0);
}

function reject(
  domain: DeliveryWorkflowDomain,
  from: string,
  to: string,
  code: DeliveryWorkflowErrorCode,
  reason: string,
  recoveryPath: string,
  options?: {
    readonly rule?: DeliveryTransitionRule | null;
    readonly idempotentReplay?: boolean;
  },
): DeliveryTransitionEvaluation {
  const rule = options?.rule ?? null;
  return deepFreeze({
    allowed: false,
    code,
    reason,
    domain,
    from,
    to,
    nextVersion: null,
    isTerminalTarget: rule?.isTerminalTarget ?? false,
    isCorrectionOrRecovery: rule?.isCorrectionOrRecovery ?? false,
    idempotentReplay: options?.idempotentReplay ?? false,
    requiredPermission: rule?.requiredPermission ?? null,
    idempotencyScope: rule?.idempotencyScope ?? null,
    policyGate: rule?.policyGate ?? null,
    recoveryPath,
    emittedExternalRequests: [],
    changesStockQuantities: false,
    mutatesReservations: false,
    postsFinancialReceipt: false,
    issuesCommercialReturnOrRefund: false,
    enablesWarehousePosting: false,
  });
}

// ---------------------------------------------------------------------------
// Public Lookup Helpers
// ---------------------------------------------------------------------------

export function getDeliveryTransitionRule(
  domain: DeliveryWorkflowDomain,
  from: string,
  to: string,
): DeliveryTransitionRule | null {
  const spec = DELIVERY_WORKFLOW_MACHINES[domain];
  if (!spec) return null;
  return spec.transitions.find((t) => t.from === from && t.to === to) ?? null;
}

export function listPermittedTransitionsFrom(
  domain: DeliveryWorkflowDomain,
  from: string,
): readonly DeliveryTransitionRule[] {
  const spec = DELIVERY_WORKFLOW_MACHINES[domain];
  if (!spec) return Object.freeze([]);
  return Object.freeze(spec.transitions.filter((t) => t.from === from));
}

export function getDeliveryRecoveryPlaybook(
  kind: DeliveryCorrectionWorkflowKind,
): DeliveryRecoveryPlaybookEntry | null {
  return DELIVERY_RECOVERY_PLAYBOOK[kind] ?? null;
}

// ---------------------------------------------------------------------------
// Precondition Evaluation (Fail-Closed)
// ---------------------------------------------------------------------------

interface PreconditionFailure {
  readonly code: DeliveryWorkflowErrorCode;
  readonly reason: string;
}

function checkPrecondition(
  key: DeliveryPreconditionKey,
  req: DeliveryTransitionRequest,
  facts: DeliveryTransitionPreconditionFacts,
): PreconditionFailure | null {
  switch (key) {
    case 'warehouse_readiness_verified':
      if (facts.warehouseReadinessStatus !== 'ready_pending_authorization') {
        return {
          code: DeliveryWorkflowErrorCode.WarehouseReadinessRequired,
          reason: 'P7.11 warehouse dispatch readiness must be "ready_pending_authorization".',
        };
      }
      return null;

    case 'active_assignment_present':
      if (facts.activeAssignmentValid !== true) {
        return {
          code: DeliveryWorkflowErrorCode.ActiveAssignmentRequired,
          reason: 'Transition requires a valid active driver/vehicle assignment.',
        };
      }
      return null;

    case 'driver_not_vehicle':
      if (facts.driverIsVehicle === true) {
        return {
          code: DeliveryWorkflowErrorCode.VehicleAsCustodianForbidden,
          reason: 'A vehicle reference can never act as custodian or driver actor.',
        };
      }
      return null;

    case 'manifest_digest_present':
      if (!isValidSha256(facts.manifestDigestSha256)) {
        return {
          code: DeliveryWorkflowErrorCode.ManifestImmutable,
          reason: 'Manifest requires a valid lowercase 64-hex SHA-256 content digest.',
        };
      }
      return null;

    case 'manifest_pre_handover_only':
      if (facts.manifestStatusBefore === 'handed_over') {
        return {
          code: DeliveryWorkflowErrorCode.ManifestImmutable,
          reason: 'Post-handover manifest is immutable; use compensating exception or return events.',
        };
      }
      return null;

    case 'versioned_amendment_metadata_present':
      if (
        !isValidStrictId(facts.supersedesManifestId) ||
        !isSafeNonNegInt(facts.nextManifestVersion) ||
        facts.nextManifestVersion < 2 ||
        !isValidBoundedText(req.command.reason)
      ) {
        return {
          code: DeliveryWorkflowErrorCode.ManifestImmutable,
          reason: 'Manifest amendment requires supersedesManifestId, nextManifestVersion >= 2, and explicit reason.',
        };
      }
      return null;

    case 'explicit_reason_present':
      if (!isValidBoundedText(req.command.reason)) {
        return {
          code: DeliveryWorkflowErrorCode.MissingReason,
          reason: 'Transition requires an explicit non-empty bounded reason.',
        };
      }
      return null;

    case 'delivery_line_accounting_complete': {
      const e = facts.expectedQtyScaled;
      const d = facts.deliveredQtyScaled;
      const r = facts.returnedToVehicleQtyScaled;
      const u = facts.unresolvedQtyScaled;
      if (
        !isNonNegScaledBigInt(e) ||
        !isNonNegScaledBigInt(d) ||
        !isNonNegScaledBigInt(r) ||
        !isNonNegScaledBigInt(u)
      ) {
        return {
          code: DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete,
          reason: 'Exact non-negative BigInt expected, delivered, returned, and unresolved quantities are required.',
        };
      }
      if (d + r + u !== e) {
        return {
          code: DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete,
          reason: 'Line accounting conservation failed: delivered + returnedToVehicle + unresolved must equal expectedQty.',
        };
      }
      return null;
    }

    case 'failed_delivery_zero_delivered':
      if (!isNonNegScaledBigInt(facts.deliveredQtyScaled) || facts.deliveredQtyScaled !== 0n) {
        return {
          code: DeliveryWorkflowErrorCode.FailedDeliveryDeliveredQty,
          reason: 'Failed/refused/post-dispatch cancelled delivery must have deliveredQtyScaled === 0n.',
        };
      }
      return null;

    case 'no_auto_stock_return':
      if (facts.autoRestockRequested === true) {
        return {
          code: DeliveryWorkflowErrorCode.AutoStockReturnForbidden,
          reason: 'Automatic stock return/restock after failed, partial, or returned delivery is forbidden.',
        };
      }
      return null;

    case 'pod_persisted_and_integrity_verified':
      if (
        facts.podWriteOnce !== true ||
        facts.podStorageConfirmed !== true ||
        facts.podIntegrityVerified !== true ||
        !isValidSha256(facts.podSha256Digest) ||
        typeof facts.podByteLength !== 'number' ||
        !Number.isSafeInteger(facts.podByteLength) ||
        facts.podByteLength <= 0 ||
        facts.podByteLength > MAX_POD_BYTE_LENGTH
      ) {
        return {
          code: DeliveryWorkflowErrorCode.PodPersistenceRequired,
          reason: 'POD must be write-once persisted with confirmed storage, valid SHA-256 digest, bounded byteLength, and integrityVerified=true.',
        };
      }
      return null;

    case 'pod_immutable_no_overwrite':
      if (facts.podAlreadyVerified === true) {
        return {
          code: DeliveryWorkflowErrorCode.PodOverwriteForbidden,
          reason: 'Existing verified POD evidence is immutable and cannot be overwritten; create a superseding PodRecordId.',
        };
      }
      return null;

    case 'cash_independent_verification_present':
      if (facts.cashVerificationRecordPresent !== true) {
        return {
          code: DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden,
          reason: 'Cash verification cannot proceed from driver declaration alone; independent verification record is required.',
        };
      }
      return null;

    case 'cash_variance_explained_and_approved': {
      const decl = facts.cashDeclaredPaisa;
      const ver = facts.cashVerifiedPaisa;
      const variance = facts.cashVariancePaisa;
      if (!isPaisaBigInt(decl, false) || !isPaisaBigInt(ver, false) || !isPaisaBigInt(variance, true)) {
        return {
          code: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
          reason: 'Exact BigInt cashDeclaredPaisa, cashVerifiedPaisa, and cashVariancePaisa are required.',
        };
      }
      if (ver - decl !== variance) {
        return {
          code: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
          reason: 'Cash variance mismatch: cashVerifiedPaisa - cashDeclaredPaisa must equal cashVariancePaisa.',
        };
      }
      if (variance !== 0n) {
        if (!isValidBoundedText(req.command.reason) || facts.cashVarianceApproved !== true) {
          return {
            code: DeliveryWorkflowErrorCode.CashVarianceUnresolved,
            reason: 'Non-zero cash variance requires explicit explanation and independent approval; automatic write-off is forbidden.',
          };
        }
      }
      return null;
    }

    case 'reconciliation_balanced': {
      const delta = facts.reconciliationDeltaQtyScaled;
      const unresolved = facts.reconciliationUnresolvedQtyScaled;
      const cashVar = facts.reconciliationCashVariancePaisa;
      const openEx = facts.openExceptionCount;
      if (
        typeof delta !== 'bigint' ||
        delta !== 0n ||
        !isNonNegScaledBigInt(unresolved) ||
        unresolved !== 0n ||
        !isPaisaBigInt(cashVar, true) ||
        cashVar !== 0n ||
        !isSafeNonNegInt(openEx) ||
        openEx !== 0
      ) {
        return {
          code: DeliveryWorkflowErrorCode.ReconciliationUnresolved,
          reason: 'Reconciliation requires zero quantity delta, zero unresolved qty, zero cash variance, and zero open exceptions.',
        };
      }
      return null;
    }

    case 'return_handover_discrepancy_flagged': {
      const d = facts.returnDeclaredQtyScaled;
      const r = facts.returnPhysicallyReceivedQtyScaled;
      if (!isNonNegScaledBigInt(d) || !isNonNegScaledBigInt(r) || r - d === 0n) {
        return {
          code: DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired,
          reason: 'Handover discrepancy status requires non-zero variance (physicallyReceivedQty - declaredQty !== 0n).',
        };
      }
      return null;
    }

    case 'return_physical_only':
      if (facts.returnClaimsCommercialOrFinancial === true) {
        return {
          code: DeliveryWorkflowErrorCode.ReturnBoundaryViolation,
          reason: 'Physical return handover cannot assert commercial return, credit note, refund, or stock pickability.',
        };
      }
      return null;
  }
}

// ---------------------------------------------------------------------------
// Primary Pure Transition Evaluator
// ---------------------------------------------------------------------------

export function evaluateDeliveryTransition(
  request: DeliveryTransitionRequest,
): DeliveryTransitionEvaluation {
  const safeDomain: DeliveryWorkflowDomain =
    isPlainObject(request) && typeof request.domain === 'string' && VALID_DOMAINS.has(request.domain)
      ? (request.domain as DeliveryWorkflowDomain)
      : 'delivery_trip';
  const safeFrom = isPlainObject(request) && typeof request.currentState === 'string' ? request.currentState : '';
  const safeTo = isPlainObject(request) && typeof request.targetState === 'string' ? request.targetState : '';

  if (!isPlainObject(request)) {
    return reject(safeDomain, safeFrom, safeTo, DeliveryWorkflowErrorCode.MalformedInput, 'Transition request must be a plain object.', 'Submit a well-formed plain transition request.');
  }

  const scan = scanHostile(request);
  if (!scan.ok) {
    return reject(safeDomain, safeFrom, safeTo, scan.code, scan.reason, 'Remove forbidden prototype, accessor, or override keys.');
  }

  if (typeof request.domain !== 'string' || !VALID_DOMAINS.has(request.domain)) {
    return reject(safeDomain, safeFrom, safeTo, DeliveryWorkflowErrorCode.InvalidDomain, 'Unknown delivery workflow domain.', 'Use one of the 12 canonical P8 delivery workflow domains.');
  }
  const spec = DELIVERY_WORKFLOW_MACHINES[request.domain];

  // Validate tenant context & principal
  if (!isPlainObject(request.tenantContext) || request.tenantContext.source !== 'auth_token') {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.UnverifiedTenantContext, 'TenantContext must originate from verified auth_token.', 'Re-authenticate with server-verified principal and tenant context.');
  }
  if (!isValidStrictId(request.tenantId) || request.tenantContext.tenantId !== request.tenantId) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.CrossTenantMismatch, 'Request tenantId does not match verified TenantContext.', 'Ensure all workflow targets match the verified tenant.');
  }
  if (!isPlainObject(request.principal) || request.principal.tenantId !== request.tenantId) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.CrossTenantMismatch, 'Principal tenantId does not match target tenant.', 'Cross-tenant transitions are permanently rejected.');
  }
  if (request.principal.actorKind === ActorKind.AiAgent) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.AiMutationForbidden, 'AI actors cannot execute delivery state transitions.', 'Route transition to an authorized human or approved service principal.');
  }

  // Validate command envelope
  const cmd = request.command;
  if (!isPlainObject(cmd) || cmd.contractVersion !== DELIVERY_WORKFLOW_CONTRACT_VERSION) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.MalformedInput, `Command contractVersion must be "${DELIVERY_WORKFLOW_CONTRACT_VERSION}".`, 'Send command matching current P8.04 contract version.');
  }
  if (Array.isArray(cmd.referenceTenantIds)) {
    for (const refTenant of cmd.referenceTenantIds) {
      if (!isValidStrictId(refTenant) || refTenant !== request.tenantId) {
        return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.CrossTenantMismatch, 'Referenced entity belongs to another tenant.', 'Remove cross-tenant references and retry within tenant boundary.');
      }
    }
  }
  if (!isValidStrictId(cmd.operationId) || !isValidStrictId(cmd.idempotencyKey) || !isValidSha256(cmd.requestHashSha256)) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.InvalidIdempotency, 'Command requires valid operationId, idempotencyKey, and lowercase 64-hex requestHashSha256.', 'Generate unique operation/idempotency keys and canonical SHA-256 request digest.');
  }
  if (!isValidIsoUtc(cmd.occurredAtUtc)) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.MalformedInput, 'Command occurredAtUtc must be valid ISO-8601 UTC.', 'Supply strict UTC timestamp.');
  }
  if (!Array.isArray(cmd.evidenceKeys) || cmd.evidenceKeys.length > MAX_WORKFLOW_EVIDENCE_KEYS) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.MalformedInput, 'evidenceKeys must be a bounded string array.', 'Pass bounded evidence key identifiers.');
  }
  if (!Array.isArray(cmd.referenceKeys) || cmd.referenceKeys.length > MAX_WORKFLOW_REF_KEYS) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.MalformedInput, 'referenceKeys must be a bounded string array.', 'Pass bounded reference key identifiers.');
  }

  // Validate state literals
  if (!spec.states.includes(safeFrom) || !spec.states.includes(safeTo)) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.InvalidState, `Unknown state literal for domain "${request.domain}".`, 'Use canonical states defined in DELIVERY_WORKFLOW_MACHINES.');
  }

  // Terminal state lock — never silently reset terminal states
  if (spec.terminals.has(safeFrom)) {
    return reject(
      request.domain,
      safeFrom,
      safeTo,
      DeliveryWorkflowErrorCode.TerminalStateLocked,
      `Terminal state "${safeFrom}" in "${request.domain}" is immutable and cannot transition to "${safeTo}".`,
      'Use a versioned superseding record or compensating exception event instead of resetting a terminal state.',
    );
  }

  // Rule lookup — reject skipped/backward/unpermitted transitions
  const rule = getDeliveryTransitionRule(request.domain, safeFrom, safeTo);
  if (!rule) {
    const allowedNext = spec.transitions.filter((t) => t.from === safeFrom).map((t) => t.to);
    return reject(
      request.domain,
      safeFrom,
      safeTo,
      DeliveryWorkflowErrorCode.IllegalTransition,
      `Transition "${safeFrom}" -> "${safeTo}" is not permitted in "${request.domain}".`,
      allowedNext.length > 0
        ? `Permitted targets from "${safeFrom}": ${allowedNext.join(', ')}.`
        : `No permitted transitions exist from "${safeFrom}".`,
    );
  }

  // Idempotency duplicate / conflict check
  if (request.priorOperationHashes && request.priorOperationHashes.has(cmd.operationId)) {
    const priorHash = request.priorOperationHashes.get(cmd.operationId);
    if (priorHash === cmd.requestHashSha256) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.DuplicateIdempotentAck,
        `Operation "${cmd.operationId}" was already processed with identical payload hash; no duplicate transition executed.`,
        'Return cached idempotent acknowledgement without re-executing side effects.',
        { rule, idempotentReplay: true },
      );
    }
    return reject(
      request.domain,
      safeFrom,
      safeTo,
      DeliveryWorkflowErrorCode.IdempotencyPayloadConflict,
      `Operation "${cmd.operationId}" was previously recorded with a different payload hash.`,
      'Halt retry and reconcile conflicting payload under a new operationId if legitimately distinct.',
      { rule },
    );
  }

  // Optimistic concurrency check
  if (!isSafeNonNegInt(request.currentVersion) || !isSafeNonNegInt(cmd.expectedVersion)) {
    return reject(request.domain, safeFrom, safeTo, DeliveryWorkflowErrorCode.VersionConflict, 'currentVersion and expectedVersion must be non-negative safe integers.', 'Reload current aggregate version and retry.', { rule });
  }
  if (rule.expectedVersionRequired && cmd.expectedVersion !== request.currentVersion) {
    return reject(
      request.domain,
      safeFrom,
      safeTo,
      DeliveryWorkflowErrorCode.VersionConflict,
      `Stale or mismatched version: expected ${cmd.expectedVersion}, current ${request.currentVersion}.`,
      'Reload latest aggregate state, inspect concurrent changes, and re-submit with current version.',
      { rule },
    );
  }

  // Policy gate check (WAREHOUSE_POSTING_DISABLED can never be lifted here)
  if (rule.policyGate !== null) {
    const isCleared =
      rule.policyGate !== 'WAREHOUSE_POSTING_DISABLED' &&
      request.ratifiedPolicyGates?.has(rule.policyGate) === true;
    if (!isCleared) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.PolicyGateBlocked,
        `Transition blocked by unratified policy gate "${rule.policyGate}".`,
        rule.recoveryPath,
        { rule },
      );
    }
  }

  // RBAC & NO_AI governance guard
  const gov = evaluateGovernanceGuard({
    principal: request.principal,
    targetTenantId: request.tenantId,
    requiredPermission: rule.requiredPermission,
    isStateMutating: true,
  });
  if (!gov.allowed) {
    return reject(
      request.domain,
      safeFrom,
      safeTo,
      DeliveryWorkflowErrorCode.PermissionDenied,
      gov.reason,
      `Grant authorized permission "${rule.requiredPermission}" within tenant scope.`,
      { rule },
    );
  }

  // Required evidence & references
  const evidenceSet = new Set(cmd.evidenceKeys);
  for (const reqEv of rule.requiredEvidence) {
    if (!evidenceSet.has(reqEv)) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.MissingEvidence,
        `Missing required evidence key "${reqEv}".`,
        rule.recoveryPath,
        { rule },
      );
    }
  }
  const refSet = new Set(cmd.referenceKeys);
  for (const reqRef of rule.requiredReferences) {
    if (!refSet.has(reqRef)) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.MissingReference,
        `Missing required reference key "${reqRef}".`,
        rule.recoveryPath,
        { rule },
      );
    }
  }

  // Approval check
  if (rule.requiresApproval) {
    if (!isValidStrictId(cmd.approvalRefId)) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.MissingApproval,
        'Transition requires an explicit approvalRefId.',
        rule.recoveryPath,
        { rule },
      );
    }
    if (cmd.approverActorId != null && cmd.initiatorActorId != null && cmd.approverActorId === cmd.initiatorActorId) {
      return reject(
        request.domain,
        safeFrom,
        safeTo,
        DeliveryWorkflowErrorCode.SodViolation,
        'Self-approval rejected: approverActorId must differ from initiatorActorId.',
        'Obtain approval from an independent authorized supervisor.',
        { rule },
      );
    }
  }

  // SoD enforcement
  const facts: DeliveryTransitionPreconditionFacts = request.facts ?? {};
  if (rule.sodRule !== null) {
    if (rule.sodRule === 'warehouse_issuer_ne_driver') {
      if (
        !isValidStrictId(facts.warehouseIssuerActorId) ||
        !isValidStrictId(facts.receivingDriverActorId) ||
        facts.warehouseIssuerActorId === facts.receivingDriverActorId
      ) {
        return reject(
          request.domain,
          safeFrom,
          safeTo,
          DeliveryWorkflowErrorCode.SodViolation,
          'SoD violation: warehouseIssuerActorId and receivingDriverActorId must be distinct valid actors.',
          'Assign separate warehouse issuer and receiving driver actors.',
          { rule },
        );
      }
    } else if (rule.sodRule === 'approver_ne_initiator') {
      const actor = cmd.approverActorId ?? request.principal.actorId;
      if (!isValidStrictId(cmd.initiatorActorId) || actor === cmd.initiatorActorId) {
        return reject(
          request.domain,
          safeFrom,
          safeTo,
          DeliveryWorkflowErrorCode.SodViolation,
          'SoD violation: approver/executor must differ from initiatorActorId.',
          'Submit approval from an independent actor.',
          { rule },
        );
      }
    } else {
      // pod_verifier_ne_driver, return_receiver_ne_driver, cashier_verifier_ne_driver, exception_resolver_ne_driver
      if (!isValidStrictId(facts.driverActorId) || request.principal.actorId === facts.driverActorId) {
        return reject(
          request.domain,
          safeFrom,
          safeTo,
          DeliveryWorkflowErrorCode.SodViolation,
          `SoD violation (${rule.sodRule}): executing actor cannot equal driverActorId.`,
          'Route verification, return receipt, or resolution to an independent actor.',
          { rule },
        );
      }
    }
  }

  // Domain-specific preconditions
  for (const pre of rule.preconditions) {
    const failure = checkPrecondition(pre, request, facts);
    if (failure) {
      return reject(request.domain, safeFrom, safeTo, failure.code, failure.reason, rule.recoveryPath, { rule });
    }
  }

  // Build explicit non-posting external authority requests
  const emittedExternalRequests: DeliveryExternalAuthorityRequest[] = [];
  if (rule.externalAuthorityRequest !== null) {
    emittedExternalRequests.push(
      Object.freeze({
        kind: rule.externalAuthorityRequest,
        tenantId: request.tenantId,
        operationId: cmd.operationId,
        nonPosting: true,
        note: EXTERNAL_REQUEST_NOTES[rule.externalAuthorityRequest],
      }),
    );
  }

  return deepFreeze({
    allowed: true,
    code: null,
    reason: `Transition "${safeFrom}" -> "${safeTo}" permitted under P8.04 governance (non-posting).`,
    domain: request.domain,
    from: safeFrom,
    to: safeTo,
    nextVersion: request.currentVersion + 1,
    isTerminalTarget: rule.isTerminalTarget,
    isCorrectionOrRecovery: rule.isCorrectionOrRecovery,
    idempotentReplay: false,
    requiredPermission: rule.requiredPermission,
    idempotencyScope: rule.idempotencyScope,
    policyGate: rule.policyGate,
    recoveryPath: rule.recoveryPath,
    emittedExternalRequests,
    changesStockQuantities: false,
    mutatesReservations: false,
    postsFinancialReceipt: false,
    issuesCommercialReturnOrRefund: false,
    enablesWarehousePosting: false,
  });
}
