/**
 * P9.19 — Pure, Fail-Closed Security, Adversarial & Integration Assurance Validators.
 *
 * DB-agnostic, isomorphic, deterministic, non-mutating validators verifying:
 * - Real P9.02–P9.18 contract version alignment & honest compatibility statuses.
 * - Cross-module tenant isolation, version, chronology, unit/batch, and
 *   evidence-level escalation guards.
 * - Identity, auth_token verification, revocation/staleness, non-AI, SoD
 *   self-approval, and unverified EmployeeId guards.
 * - Replay, duplicate ID, mutated payload, concurrent in-flight, uncertain commit,
 *   duplicate ack, superseded, and expired operation guards.
 * - Unconditional rejection of P9 authority escalations (stock/reservation/receipt/
 *   Khata/AR/GL/approvals/refunds/AI-as-auth/null-as-zero/unsafe paisa).
 * - Recursion-stack hostile-input scanner blocking prototype pollution, getter
 *   traps, symbols, circular refs, and unsafe runtime overrides.
 * - Zero `Date.now`, `new Date`, `Math.random`, DOM, or Node I/O.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import { FORBIDDEN_PROTOTYPE_KEYS } from './inventoryEvidenceContracts.ts';
import { ActorKind } from './security.ts';
import { isValidIsoUtcTimestamp } from './vanSalesValidators.ts';
import {
  P9_INTEGRATION_COMPATIBILITY_MATRIX,
  VAN_SECURITY_ASSURANCE_NON_CLAIMS,
  VAN_SECURITY_ASSURANCE_VERSION,
  VanSecurityAssuranceErrorCode,
  type P9ModuleCompatibilityEntry,
  type VanAssuranceRunId,
  type VanAssuranceSummaryReport,
  type VanAssuranceThreatCategory,
  type VanAuthzAndSodCheckInput,
  type VanBoundaryEscalationRequest,
  type VanCrossModuleLinkCheckInput,
  type VanReplayThreatInput,
} from './vanSecurityAssuranceContracts.ts';

export interface VanAssuranceFinding {
  readonly code: VanSecurityAssuranceErrorCode;
  readonly category: VanAssuranceThreatCategory;
  readonly severity: 'blocking' | 'warning';
  readonly path: string;
  readonly message: string;
}

export type VanAssuranceResult<T> =
  | { readonly ok: true; readonly value: T; readonly findings: readonly [] }
  | { readonly ok: false; readonly findings: readonly VanAssuranceFinding[] };

const MAX_SCAN_DEPTH = 10;
const MAX_SCAN_NODES = 2_000;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

const FORBIDDEN_ESCALATION_LABELS: Readonly<Record<VanBoundaryEscalationRequest['action'], VanSecurityAssuranceErrorCode>> =
  Object.freeze({
    post_stock: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation,
    create_authoritative_reservation: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation,
    issue_authoritative_receipt: VanSecurityAssuranceErrorCode.UnverifiedCollectionAsReceipt,
    post_khata_ar_or_gl: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation,
    approve_credit_discount_or_expense: VanSecurityAssuranceErrorCode.UnverifiedExpenseAsApproved,
    authorize_refund: VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation,
    convert_delivery_to_verified_stock: VanSecurityAssuranceErrorCode.UnverifiedReturnAsStock,
    treat_driver_statement_as_authority: VanSecurityAssuranceErrorCode.EvidenceLevelEscalation,
    treat_unverified_return_as_stock: VanSecurityAssuranceErrorCode.UnverifiedReturnAsStock,
    treat_unverified_collection_as_receipt: VanSecurityAssuranceErrorCode.UnverifiedCollectionAsReceipt,
    treat_expense_declaration_as_approved: VanSecurityAssuranceErrorCode.UnverifiedExpenseAsApproved,
    treat_readiness_as_settlement: VanSecurityAssuranceErrorCode.ReadinessAsSettlement,
    execute_ai_insight_as_authorization: VanSecurityAssuranceErrorCode.AiInsightAsAuthorization,
    coerce_null_money_to_zero: VanSecurityAssuranceErrorCode.NullCoercedToZero,
    enable_warehouse_posting: VanSecurityAssuranceErrorCode.WarehousePostingEnabledForbidden,
    rank_employees_without_verified_data: VanSecurityAssuranceErrorCode.InvalidWorkforceRanking,
  });

function addFinding(
  findings: VanAssuranceFinding[],
  code: VanSecurityAssuranceErrorCode,
  category: VanAssuranceThreatCategory,
  path: string,
  message: string,
): void {
  findings.push({ code, category, severity: 'blocking', path, message });
}

function finalize<T>(value: T, findings: VanAssuranceFinding[]): VanAssuranceResult<T> {
  if (findings.some((f) => f.severity === 'blocking')) {
    return Object.freeze({ ok: false as const, findings: Object.freeze([...findings]) });
  }
  const empty: readonly [] = Object.freeze([]);
  return Object.freeze({ ok: true as const, value, findings: empty });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseIsoUtcEpochMs(iso: string): number | null {
  if (!isValidIsoUtcTimestamp(iso)) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(iso);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = Number((match[7] ?? '0').padEnd(3, '0'));
  const yAdj = month <= 2 ? year - 1 : year;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const mAdj = month > 2 ? month - 3 : month + 9;
  const doy = Math.floor((153 * mAdj + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  return (days * 86_400 + hour * 3_600 + minute * 60 + second) * 1_000 + ms;
}

function scanHostileInput(
  root: unknown,
  rootPath: string,
  findings: VanAssuranceFinding[],
): boolean {
  let nodeCount = 0;
  const inStack = new WeakSet<object>();
  let ok = true;

  function visit(node: unknown, path: string, depth: number): void {
    if (!ok) return;
    if (depth > MAX_SCAN_DEPTH) {
      addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', path, 'Max scan depth exceeded.');
      ok = false;
      return;
    }
    if (typeof node === 'symbol' || typeof node === 'function') {
      addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', path, `Forbidden value type '${typeof node}'.`);
      ok = false;
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (inStack.has(node)) {
      addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', path, 'Circular reference detected.');
      ok = false;
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_SCAN_NODES) {
      addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', path, 'Max scan node count exceeded.');
      ok = false;
      return;
    }
    inStack.add(node);

    if (Object.getOwnPropertySymbols(node).length > 0) {
      addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', path, 'Symbol keys are forbidden.');
      ok = false;
      return;
    }

    for (const key of Object.getOwnPropertyNames(node)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', `${path}.${key}`, `Forbidden prototype key '${key}'.`);
        ok = false;
        return;
      }
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc) continue;
      if (typeof desc.get === 'function' || typeof desc.set === 'function') {
        addFinding(findings, VanSecurityAssuranceErrorCode.HostileInput, 'authority_boundary', `${path}.${key}`, `Accessor trap '${key}' forbidden.`);
        ok = false;
        return;
      }
      if (Array.isArray(node) && key === 'length') continue;
      visit(desc.value, `${path}.${key}`, depth + 1);
      if (!ok) return;
    }
    inStack.delete(node);
  }

  visit(root, rootPath, 0);
  return ok;
}

// ---------------------------------------------------------------------------
// 1. Integration Matrix & Preserved Boundary Verifier
// ---------------------------------------------------------------------------

export function verifyIntegrationMatrixAndAuthorities(
  matrix: readonly P9ModuleCompatibilityEntry[] = P9_INTEGRATION_COMPATIBILITY_MATRIX,
  runId: VanAssuranceRunId,
): VanAssuranceResult<VanAssuranceSummaryReport> {
  const findings: VanAssuranceFinding[] = [];
  if (!scanHostileInput(matrix, 'matrix', findings)) {
    return finalize(null as unknown as VanAssuranceSummaryReport, findings);
  }

  let allVersionsMatch = true;
  for (let i = 0; i < matrix.length; i += 1) {
    const entry = matrix[i];
    if (entry.actualExportedVersion !== entry.expectedVersion) {
      allVersionsMatch = false;
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.VersionIncompatibility,
        'cross_module_compatibility',
        `matrix[${i}].${entry.moduleCode}`,
        `Version mismatch: expected '${entry.expectedVersion}', got '${entry.actualExportedVersion}'.`,
      );
    }
    if (entry.operationalCompatibility === 'verified_pure_contract') {
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.FalseOperationalReadinessClaim,
        'cross_module_compatibility',
        `matrix[${i}].${entry.moduleCode}.operationalCompatibility`,
        'Operational compatibility cannot be claimed verified while live infrastructure is absent.',
      );
    }
  }

  const deliveryLockSubTierPreserved = DELIVERY_LOCK_SUB_TIER === '5.75';
  if (!deliveryLockSubTierPreserved) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.LockSubTierDrift,
      'authority_boundary',
      'DELIVERY_LOCK_SUB_TIER',
      `DELIVERY_LOCK_SUB_TIER drifted from '5.75' to '${String(DELIVERY_LOCK_SUB_TIER)}'.`,
    );
  }

  const warehousePostingDisabledPreserved =
    VAN_SECURITY_ASSURANCE_NON_CLAIMS.warehousePostingFlag === 'WAREHOUSE_POSTING_DISABLED' &&
    VAN_SECURITY_ASSURANCE_NON_CLAIMS.enablesWarehousePosting === false;
  if (!warehousePostingDisabledPreserved) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.WarehousePostingEnabledForbidden,
      'authority_boundary',
      'VAN_SECURITY_ASSURANCE_NON_CLAIMS',
      'WAREHOUSE_POSTING_DISABLED must remain strictly enforced.',
    );
  }

  return finalize(
    Object.freeze({
      contractVersion: VAN_SECURITY_ASSURANCE_VERSION,
      runId,
      modulesChecked: matrix.length,
      allVersionsMatch,
      deliveryLockSubTierPreserved,
      warehousePostingDisabledPreserved,
      operationalCompatibilityVerified: false as const,
      isProductionSecurityCertification: false as const,
      isLiveIntegrationVerified: false as const,
      findingCount: findings.length,
      authorityNonClaims: VAN_SECURITY_ASSURANCE_NON_CLAIMS,
    }),
    findings,
  );
}

// ---------------------------------------------------------------------------
// 2. Cross-Module Tenant, Version, Evidence & Unit Link Guard
// ---------------------------------------------------------------------------

export function evaluateTenantAndCrossModuleLink(
  input: VanCrossModuleLinkCheckInput,
): VanAssuranceResult<VanCrossModuleLinkCheckInput> {
  const findings: VanAssuranceFinding[] = [];
  if (!scanHostileInput(input, 'link', findings)) {
    return finalize(input, findings);
  }

  if (input.sourceTenantId !== input.targetTenantId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.CrossTenantReference,
      'tenant_isolation',
      'link.tenantId',
      `Cross-tenant link rejected (${input.sourceModule}:${input.sourceTenantId} -> ${input.targetModule}:${input.targetTenantId}).`,
    );
  }
  if (input.sourceContractVersion !== input.expectedSourceVersion) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.VersionIncompatibility,
      'cross_module_compatibility',
      'link.sourceContractVersion',
      `Incompatible contract version '${input.sourceContractVersion}' (expected '${input.expectedSourceVersion}').`,
    );
  }
  const srcMs = parseIsoUtcEpochMs(input.sourceTimestampUtc);
  const tgtMs = parseIsoUtcEpochMs(input.targetTimestampUtc);
  if (srcMs === null || tgtMs === null || tgtMs < srcMs) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.InvalidLifecycleChronology,
      'cross_module_compatibility',
      'link.timestamps',
      'Target timestamp must be valid ISO-8601 UTC and must not precede source timestamp.',
    );
  }
  if (!input.hasSupportingEvidence) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.MissingEvidence,
      'evidence_integrity',
      'link.hasSupportingEvidence',
      'Cross-module link requires supporting evidence.',
    );
  }
  if (input.sourceEvidenceVersion !== input.expectedEvidenceVersion) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.ConflictingEvidenceVersion,
      'evidence_integrity',
      'link.sourceEvidenceVersion',
      `Conflicting evidence version (${input.sourceEvidenceVersion} vs ${input.expectedEvidenceVersion}).`,
    );
  }
  if (input.sourceEvidenceLevel !== 'VERIFIED' && input.targetEvidenceLevel === 'VERIFIED') {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.EvidenceLevelEscalation,
      'evidence_integrity',
      'link.evidenceLevel',
      `Cannot promote '${input.sourceEvidenceLevel}' source evidence to 'VERIFIED' in target module.`,
    );
  }
  if (input.sourceUnitKey !== null && input.targetUnitKey !== null && input.sourceUnitKey !== input.targetUnitKey) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UnitOrCurrencyMismatch,
      'inventory_integrity',
      'link.unitKey',
      `Incompatible unit/currency (${input.sourceUnitKey} vs ${input.targetUnitKey}).`,
    );
  }
  if (input.sourceBatchId !== null && input.targetBatchId !== null && input.sourceBatchId !== input.targetBatchId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.BatchMismatch,
      'inventory_integrity',
      'link.batchId',
      `Batch mismatch (${input.sourceBatchId} vs ${input.targetBatchId}).`,
    );
  }

  return finalize(input, findings);
}

// ---------------------------------------------------------------------------
// 3. Identity, Authorization & SoD Guard
// ---------------------------------------------------------------------------

export function evaluateAuthorizationAndSod(
  input: VanAuthzAndSodCheckInput,
): VanAssuranceResult<VanAuthzAndSodCheckInput> {
  const findings: VanAssuranceFinding[] = [];
  if (!scanHostileInput(input, 'authz', findings)) {
    return finalize(input, findings);
  }

  if (input.tenantContextSource !== 'auth_token') {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UnverifiedTenantSource,
      'tenant_isolation',
      'authz.tenantContextSource',
      'Tenant context must come from verified auth_token, never header_unverified.',
    );
  }
  if (input.actualTenantId !== input.expectedTenantId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.CrossTenantReference,
      'tenant_isolation',
      'authz.actualTenantId',
      'Authorization tenant mismatch.',
    );
  }
  if (!input.initiatorActorId || input.initiatorActorId.trim().length < 3) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.MissingActorIdentity,
      'identity_and_authorization',
      'authz.initiatorActorId',
      'Verified initiator actor identity is required.',
    );
  }
  if (input.actorKind === ActorKind.AiAgent) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.AiActorForbidden,
      'ai_and_bi_safety',
      'authz.actorKind',
      'AI agents are forbidden from operational authorization or approval.',
    );
  }
  if (!input.allowedRoles.includes(input.actorRole)) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UnauthorizedRole,
      'identity_and_authorization',
      'authz.actorRole',
      `Role '${input.actorRole}' is not authorized.`,
    );
  }
  if (input.sessionRevoked) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.StaleOrRevokedAuthz,
      'identity_and_authorization',
      'authz.sessionRevoked',
      'Authorization session is revoked.',
    );
  }
  const expMs = parseIsoUtcEpochMs(input.authExpiresAtUtc);
  const evalMs = parseIsoUtcEpochMs(input.evaluatedAtUtc);
  if (expMs === null || evalMs === null || evalMs > expMs) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.StaleOrRevokedAuthz,
      'identity_and_authorization',
      'authz.authExpiresAtUtc',
      'Authorization token/context is expired or invalid.',
    );
  }
  if (input.approverActorId !== null && input.initiatorActorId === input.approverActorId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.SelfApprovalSodViolation,
      'identity_and_authorization',
      'authz.approverActorId',
      'Self-approval violates Segregation of Duties (SoD).',
    );
  }
  if (input.usesUnverifiedEmployeeId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UnverifiedEmployeeIdAssumption,
      'identity_and_authorization',
      'authz.usesUnverifiedEmployeeId',
      'Fabricated/unverified EmployeeId authority is forbidden; use P5 PartyId / ActorId.',
    );
  }

  return finalize(input, findings);
}

// ---------------------------------------------------------------------------
// 4. Replay & Idempotency Threat Guard
// ---------------------------------------------------------------------------

export function evaluateReplayAndIdempotencyThreat(
  input: VanReplayThreatInput,
): VanAssuranceResult<VanReplayThreatInput> {
  const findings: VanAssuranceFinding[] = [];
  if (!scanHostileInput(input, 'replay', findings)) {
    return finalize(input, findings);
  }

  if (!SHA256_HEX_REGEX.test(input.payloadDigestSha256) || !SHA256_HEX_REGEX.test(input.priorPayloadDigestSha256)) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.MalformedInput,
      'idempotency_and_replay',
      'replay.payloadDigestSha256',
      'Valid SHA-256 hex payload digests are required.',
    );
  }
  if (input.tenantId !== input.priorTenantId) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.TenantSubstitution,
      'tenant_isolation',
      'replay.tenantId',
      'Tenant substitution detected during replay.',
    );
  }
  if (input.priorOperationIds.includes(input.operationId)) {
    if (input.payloadDigestSha256 !== input.priorPayloadDigestSha256) {
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.MutatedReplayPayload,
        'idempotency_and_replay',
        'replay.payloadDigestSha256',
        `Mutated payload detected for duplicate operationId '${input.operationId}'.`,
      );
    } else {
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.DuplicateOperationId,
        'idempotency_and_replay',
        'replay.operationId',
        `Duplicate operationId '${input.operationId}' detected.`,
      );
    }
  }
  if (input.isConcurrentInFlight) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.ConcurrentReplayConflict,
      'idempotency_and_replay',
      'replay.isConcurrentInFlight',
      'Concurrent in-flight replay conflict detected.',
    );
  }
  if (input.isUncertainCommitOutcome && input.treatedAsSuccess) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UncertainCommitAsSuccess,
      'idempotency_and_replay',
      'replay.treatedAsSuccess',
      'Uncertain commit outcomes must never be treated as success.',
    );
  }
  if (input.isDuplicateAck) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.DuplicateAcknowledgement,
      'idempotency_and_replay',
      'replay.isDuplicateAck',
      'Duplicate acknowledgement detected.',
    );
  }
  if (input.isSuperseded || input.isExpired) {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.SupersededOrExpiredReplay,
      'idempotency_and_replay',
      'replay.lifecycle',
      'Superseded or expired operations must not be replayed.',
    );
  }

  return finalize(input, findings);
}

// ---------------------------------------------------------------------------
// 5. Authority-Boundary Escalation Guard
// ---------------------------------------------------------------------------

export function evaluateAuthorityEscalationAttempt(
  request: unknown,
): VanAssuranceResult<never> {
  const findings: VanAssuranceFinding[] = [];
  if (!scanHostileInput(request, 'escalation', findings)) {
    return finalize(null as never, findings);
  }
  if (!isRecord(request)) {
    addFinding(findings, VanSecurityAssuranceErrorCode.MalformedInput, 'authority_boundary', 'escalation', 'Request must be an object.');
    return finalize(null as never, findings);
  }

  const action = request.action as VanBoundaryEscalationRequest['action'];
  const code = FORBIDDEN_ESCALATION_LABELS[action];
  if (code) {
    addFinding(
      findings,
      code,
      'authority_boundary',
      'escalation.action',
      `Forbidden P9 authority escalation '${String(action)}' from '${String(request.sourceModule)}' rejected.`,
    );
  } else {
    addFinding(
      findings,
      VanSecurityAssuranceErrorCode.UnauthorizedPostingEscalation,
      'authority_boundary',
      'escalation.action',
      `Unrecognized escalation action '${String(action)}' failed closed.`,
    );
  }

  if (request.attemptedAmountPaisa !== undefined) {
    if (request.attemptedAmountPaisa === null) {
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.NullCoercedToZero,
        'financial_integrity',
        'escalation.attemptedAmountPaisa',
        'Null monetary amount must never be coerced to zero.',
      );
    } else if (typeof request.attemptedAmountPaisa !== 'bigint') {
      addFinding(
        findings,
        VanSecurityAssuranceErrorCode.UnsafeMonetaryValue,
        'financial_integrity',
        'escalation.attemptedAmountPaisa',
        'Monetary value must be an exact BigInt integer paisa amount.',
      );
    }
  }

  return finalize(null as never, findings);
}
