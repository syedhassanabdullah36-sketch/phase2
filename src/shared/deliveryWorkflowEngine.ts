/**
 * P8.06 — Single Shared Pure Delivery Workflow Governance Engine.
 *
 * Unifies P8.03 domain contracts, P8.04 state machines (as the SOLE lifecycle
 * source of truth — zero state-machine duplication), P8.05 reliability/security
 * boundaries, and P8.06 composable invariants into one deterministic,
 * fail-closed evaluation entry point.
 *
 * STRICT BOUNDARIES:
 * - Pure deterministic logic only (zero clock, locale, float, env, storage, IO).
 * - Never mutates caller-supplied objects; returns deeply frozen outcomes.
 * - Caller-supplied authorization/role/approval claims are treated as UNTRUSTED;
 *   requires server-verified `AuthPrincipal`, `TenantContext` (`auth_token`),
 *   and explicit availability flags for auth resolver, warehouse access,
 *   upstream authorities, and persistence.
 * - Preserves lock sub-tier `5.75` and `WAREHOUSE_POSTING_DISABLED`.
 * - External authority requests are returned strictly as `nonPosting: true`
 *   intents and are NEVER executed here.
 *
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import { DELIVERY_LOCK_SUB_TIER } from './deliveryContracts.ts';
import type {
  DeliveryExternalAuthorityRequest,
  DeliveryPolicyGate,
  DeliveryTransitionCommand,
  DeliveryTransitionPreconditionFacts,
  DeliveryWorkflowDomain,
} from './deliveryWorkflowContracts.ts';
import {
  buildDeliveryDiagnostic,
  DELIVERY_WORKFLOW_ENGINE_VERSION,
  DeliveryEngineErrorCode,
  type DeliveryWorkflowDiagnostic,
} from './deliveryWorkflowErrors.ts';
import {
  validateAuthorityBoundariesInvariant,
  validateCashIntegrityInvariant,
  validateIdentityAndUpstreamReferences,
  validateManifestAmendmentInvariant,
  validatePodEvidenceIntegrityInvariant,
  validateQuantityConservationInvariant,
  validateReturnSeparationInvariant,
  type AuthorityBoundaryClaims,
  type CashIntegrityInput,
  type IdentityReferenceInput,
  type ManifestAmendmentInvariantInput,
  type PodEvidenceInvariantInput,
  type QuantityConservationLine,
  type ReturnSeparationInvariantInput,
} from './deliveryWorkflowInvariants.ts';
import { evaluateDeliveryTransition } from './deliveryWorkflowValidators.ts';
import type { AuthPrincipal, TenantContext, TenantId } from './security.ts';

// ---------------------------------------------------------------------------
// Engine Input / Output Contracts
// ---------------------------------------------------------------------------

/**
 * Explicitly untrusted client claims — logged for mismatch rejection only,
 * NEVER used to grant authorization, bypass SoD, or fabricate approvals.
 */
export interface UntrustedClientClaims {
  readonly assertedTenantId?: string | null;
  readonly assertedActorId?: string | null;
  readonly assertedRoles?: readonly string[];
  readonly assertedApproved?: boolean;
  readonly bypassAuth?: boolean;
  readonly bypassSod?: boolean;
}

export interface DeliveryEngineAvailabilityContext {
  /** Whether a real server-side IdP / principal resolver verified `principal`. */
  readonly authResolverAvailable: boolean;
  /** Whether warehouse access grant (`MW-GAP-10`) is verified (required for warehouse-scoped transitions). */
  readonly warehouseAccessVerified?: boolean;
  /** Set true ONLY for operations requiring live durable DB writes. Defaults to false (pure evaluation). */
  readonly requireLivePersistence?: boolean;
  /** Actual durable PostgreSQL availability (`false` today under `RC-DB-01`). */
  readonly persistenceAvailable?: boolean;
}

export interface DeliveryWorkflowInvariantBundle {
  readonly identityAndRefs?: Omit<IdentityReferenceInput, 'domain' | 'expectedTenantId' | 'operationId'>;
  readonly quantityLines?: readonly QuantityConservationLine[];
  readonly cashIntegrity?: Omit<CashIntegrityInput, 'domain' | 'operationId'>;
  readonly manifestAmendment?: Omit<ManifestAmendmentInvariantInput, 'operationId'>;
  readonly podEvidence?: Omit<PodEvidenceInvariantInput, 'expectedTenantId' | 'operationId'>;
  readonly returnSeparation?: Omit<ReturnSeparationInvariantInput, 'operationId'>;
  readonly authorityBoundaryClaims?: AuthorityBoundaryClaims;
}

export interface DeliveryWorkflowEvaluationInput {
  readonly domain: DeliveryWorkflowDomain;
  readonly tenantId: TenantId;
  readonly entityRef?: string | null;
  readonly currentState: string;
  readonly targetState: string;
  readonly currentVersion: number;
  readonly command: DeliveryTransitionCommand;
  readonly tenantContext: TenantContext;
  readonly principal: AuthPrincipal;
  readonly availability: DeliveryEngineAvailabilityContext;
  readonly untrustedClaims?: UntrustedClientClaims | null;
  readonly facts?: DeliveryTransitionPreconditionFacts | null;
  readonly invariants?: DeliveryWorkflowInvariantBundle | null;
  readonly priorOperationHashes?: ReadonlyMap<string, string>;
  readonly ratifiedPolicyGates?: ReadonlySet<DeliveryPolicyGate>;
}

export interface DeliveryWorkflowEvaluationOutcome {
  readonly engineVersion: typeof DELIVERY_WORKFLOW_ENGINE_VERSION;
  readonly lockSubTier: typeof DELIVERY_LOCK_SUB_TIER;
  readonly allowed: boolean;
  readonly domain: DeliveryWorkflowDomain;
  readonly from: string;
  readonly to: string;
  readonly nextVersion: number | null;
  readonly isTerminalTarget: boolean;
  readonly isCorrectionOrRecovery: boolean;
  readonly idempotentReplay: boolean;
  readonly primaryError: DeliveryWorkflowDiagnostic | null;
  readonly diagnostics: readonly DeliveryWorkflowDiagnostic[];
  readonly emittedExternalRequests: readonly DeliveryExternalAuthorityRequest[];
  readonly recoveryPath: string;
  readonly changesStockQuantities: false;
  readonly mutatesReservations: false;
  readonly postsFinancialReceipt: false;
  readonly issuesCommercialReturnOrRefund: false;
  readonly enablesWarehousePosting: false;
}

// ---------------------------------------------------------------------------
// Internal Deep Freeze (Never Mutates Caller Objects)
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

function buildFailureOutcome(
  input: DeliveryWorkflowEvaluationInput,
  diagnostics: readonly DeliveryWorkflowDiagnostic[],
  options?: {
    readonly idempotentReplay?: boolean;
    readonly recoveryPath?: string;
  },
): DeliveryWorkflowEvaluationOutcome {
  const primary = diagnostics[0] ?? null;
  return deepFreeze({
    engineVersion: DELIVERY_WORKFLOW_ENGINE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed: false,
    domain: input.domain,
    from: input.currentState,
    to: input.targetState,
    nextVersion: null,
    isTerminalTarget: false,
    isCorrectionOrRecovery: false,
    idempotentReplay: options?.idempotentReplay ?? false,
    primaryError: primary,
    diagnostics: Object.freeze([...diagnostics]),
    emittedExternalRequests: Object.freeze([]),
    recoveryPath: options?.recoveryPath ?? primary?.recoveryGuidance ?? 'Inspect diagnostics and resolve failure before retrying.',
    changesStockQuantities: false,
    mutatesReservations: false,
    postsFinancialReceipt: false,
    issuesCommercialReturnOrRefund: false,
    enablesWarehousePosting: false,
  });
}

// ---------------------------------------------------------------------------
// Shared Pure Workflow Evaluation Entry Point
// ---------------------------------------------------------------------------

export function evaluateDeliveryWorkflow(
  input: DeliveryWorkflowEvaluationInput,
): DeliveryWorkflowEvaluationOutcome {
  const opId = input.command?.operationId ?? null;
  const entityRef = input.entityRef ?? null;
  const diagnostics: DeliveryWorkflowDiagnostic[] = [];

  // 1. Fail closed if server-side authorization resolver is unavailable.
  if (input.availability?.authResolverAvailable !== true) {
    diagnostics.push(
      buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.AuthResolverUnavailable,
        domain: input.domain,
        entityRef,
        operationId: opId,
        message: 'Server-side authorization resolver is unavailable (MW-GAP-10 fail-closed).',
        recoveryGuidance: 'Wire verified resolvePrincipal before executing mutating delivery transitions.',
      }),
    );
    return buildFailureOutcome(input, diagnostics);
  }

  // 2. Reject untrusted client override / spoofed authority claims immediately.
  if (input.untrustedClaims) {
    const c = input.untrustedClaims;
    if (
      c.bypassAuth === true ||
      c.bypassSod === true ||
      c.assertedApproved === true ||
      (c.assertedTenantId != null && c.assertedTenantId !== input.tenantContext?.tenantId) ||
      (c.assertedActorId != null && c.assertedActorId !== input.principal?.actorId)
    ) {
      diagnostics.push(
        buildDeliveryDiagnostic({
          code: DeliveryEngineErrorCode.UntrustedAuthClaim,
          domain: input.domain,
          entityRef,
          operationId: opId,
          message: 'Client-supplied tenant, actor, approval, or bypass claim is untrusted and rejected.',
          recoveryGuidance: 'Use server-verified principal, tenant context, and independent approval references only.',
        }),
      );
      return buildFailureOutcome(input, diagnostics);
    }
  }

  // 3. Warehouse-scoped authorization availability check (when explicitly requested).
  if (input.availability.warehouseAccessVerified === false) {
    diagnostics.push(
      buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.WarehouseAccessUnavailable,
        domain: input.domain,
        entityRef,
        operationId: opId,
        message: 'WarehouseAccessGrant verification is unavailable or denied (MW-GAP-10).',
        recoveryGuidance: 'Obtain verified WarehouseAccessGrant for the target warehouse before continuing.',
      }),
    );
    return buildFailureOutcome(input, diagnostics);
  }

  // 4. Persistence availability gate (never claim live write success without DB).
  if (input.availability.requireLivePersistence === true && input.availability.persistenceAvailable !== true) {
    diagnostics.push(
      buildDeliveryDiagnostic({
        code: DeliveryEngineErrorCode.PersistenceUnavailable,
        domain: input.domain,
        entityRef,
        operationId: opId,
        message: 'Authoritative database persistence is unavailable (RC-DB-01 fail-closed).',
        recoveryGuidance: 'Provision PostgreSQL driver/schema and UnitOfWork adapter before executing live writes.',
      }),
    );
    return buildFailureOutcome(input, diagnostics);
  }

  // 5. Run composable P8.06 invariants (zero mutation, zero authority duplication).
  const bundle = input.invariants;
  if (bundle) {
    if (bundle.authorityBoundaryClaims) {
      diagnostics.push(
        ...validateAuthorityBoundariesInvariant(
          input.domain,
          bundle.authorityBoundaryClaims,
          entityRef,
          opId,
        ),
      );
    }
    if (bundle.identityAndRefs) {
      diagnostics.push(
        ...validateIdentityAndUpstreamReferences({
          domain: input.domain,
          expectedTenantId: input.tenantId,
          entityRef: bundle.identityAndRefs.entityRef ?? entityRef,
          operationId: opId,
          upstreamRefs: bundle.identityAndRefs.upstreamRefs,
          uniqueIdentifiers: bundle.identityAndRefs.uniqueIdentifiers,
          conflictingPairs: bundle.identityAndRefs.conflictingPairs,
        }),
      );
    }
    if (bundle.quantityLines) {
      diagnostics.push(
        ...validateQuantityConservationInvariant({
          domain: input.domain,
          entityRef,
          operationId: opId,
          lines: bundle.quantityLines,
        }),
      );
    }
    if (bundle.cashIntegrity) {
      diagnostics.push(
        ...validateCashIntegrityInvariant({
          ...bundle.cashIntegrity,
          domain: input.domain,
          entityRef: bundle.cashIntegrity.entityRef ?? entityRef,
          operationId: opId,
        }),
      );
    }
    if (bundle.manifestAmendment) {
      diagnostics.push(
        ...validateManifestAmendmentInvariant({
          ...bundle.manifestAmendment,
          entityRef: bundle.manifestAmendment.entityRef ?? entityRef,
          operationId: opId,
        }),
      );
    }
    if (bundle.podEvidence) {
      diagnostics.push(
        ...validatePodEvidenceIntegrityInvariant({
          ...bundle.podEvidence,
          expectedTenantId: input.tenantId,
          entityRef: bundle.podEvidence.entityRef ?? entityRef,
          operationId: opId,
        }),
      );
    }
    if (bundle.returnSeparation) {
      diagnostics.push(
        ...validateReturnSeparationInvariant({
          ...bundle.returnSeparation,
          entityRef: bundle.returnSeparation.entityRef ?? entityRef,
          operationId: opId,
        }),
      );
    }
  }

  // 6. Evaluate P8.04 state machine transition (single lifecycle source of truth).
  const transition = evaluateDeliveryTransition({
    domain: input.domain,
    tenantId: input.tenantId,
    currentState: input.currentState,
    targetState: input.targetState,
    currentVersion: input.currentVersion,
    command: input.command,
    tenantContext: input.tenantContext,
    principal: input.principal,
    facts: input.facts ?? undefined,
    priorOperationHashes: input.priorOperationHashes,
    ratifiedPolicyGates: input.ratifiedPolicyGates,
  });

  if (!transition.allowed && transition.code !== null) {
    diagnostics.push(
      buildDeliveryDiagnostic({
        code: transition.code,
        domain: input.domain,
        entityRef,
        operationId: opId,
        message: transition.reason,
        recoveryGuidance: transition.recoveryPath,
      }),
    );
  }

  if (diagnostics.length > 0) {
    return buildFailureOutcome(input, diagnostics, {
      idempotentReplay: transition.idempotentReplay,
      recoveryPath: transition.recoveryPath,
    });
  }

  return deepFreeze({
    engineVersion: DELIVERY_WORKFLOW_ENGINE_VERSION,
    lockSubTier: DELIVERY_LOCK_SUB_TIER,
    allowed: true,
    domain: input.domain,
    from: transition.from,
    to: transition.to,
    nextVersion: transition.nextVersion,
    isTerminalTarget: transition.isTerminalTarget,
    isCorrectionOrRecovery: transition.isCorrectionOrRecovery,
    idempotentReplay: false,
    primaryError: null,
    diagnostics: Object.freeze([]),
    emittedExternalRequests: transition.emittedExternalRequests,
    recoveryPath: transition.recoveryPath,
    changesStockQuantities: false,
    mutatesReservations: false,
    postsFinancialReceipt: false,
    issuesCommercialReturnOrRefund: false,
    enablesWarehousePosting: false,
  });
}
