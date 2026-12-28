/**
 * P8.06 — Stable Delivery Workflow Error Taxonomy & Diagnostic Contracts.
 *
 * Pure, DB-agnostic, isomorphic error classification mapping P8.04 workflow
 * errors and P8.06 engine/invariant errors into structured, machine-readable
 * diagnostics with category, recovery class, and retryability.
 *
 * Never classifies an unavailable dependency or unverified authority as success.
 * Deep-import only; `src/shared/index.ts` is intentionally NOT modified.
 */

import {
  DeliveryWorkflowErrorCode,
  type DeliveryWorkflowDomain,
} from './deliveryWorkflowContracts.ts';

export const DELIVERY_WORKFLOW_ENGINE_VERSION = 'p8.06.v1' as const;

export type DeliveryErrorCategory =
  | 'invalid_input'
  | 'forbidden_transition'
  | 'authorization_unavailable'
  | 'authority_dependency_unavailable'
  | 'stale_version'
  | 'duplicate_operation'
  | 'evidence_incomplete'
  | 'reconciliation_failure'
  | 'persistence_unavailable';

export type DeliveryRetryability =
  | 'never'
  | 'after_reconciliation'
  | 'after_reload'
  | 'after_evidence_fix'
  | 'after_dependency_available';

export type DeliveryRecoveryClass =
  | 'fix_input'
  | 'reconcile_before_resend'
  | 'reload_current_version'
  | 'use_versioned_amendment'
  | 'use_compensating_event'
  | 'await_external_authority'
  | 'supply_missing_evidence'
  | 'escalate_to_supervisor'
  | 'block_permanently';

export enum DeliveryEngineErrorCode {
  AuthResolverUnavailable = 'DLV_ENG_AUTH_UNAVAILABLE',
  WarehouseAccessUnavailable = 'DLV_ENG_WAREHOUSE_ACCESS_UNAVAILABLE',
  UntrustedAuthClaim = 'DLV_ENG_UNTRUSTED_AUTH_CLAIM',
  AuthorityDependencyUnavailable = 'DLV_ENG_AUTHORITY_UNAVAILABLE',
  PersistenceUnavailable = 'DLV_ENG_PERSISTENCE_UNAVAILABLE',
  UpstreamReferenceMissing = 'DLV_ENG_UPSTREAM_REF_MISSING',
  DuplicateIdentifier = 'DLV_ENG_DUPLICATE_IDENTIFIER',
  ConflictingIdentifier = 'DLV_ENG_CONFLICTING_IDENTIFIER',
  QuantityPrecisionInvalid = 'DLV_ENG_QUANTITY_PRECISION_INVALID',
  QuantityConservationFailed = 'DLV_ENG_QUANTITY_CONSERVATION_FAILED',
  QuantityOverAllocated = 'DLV_ENG_QUANTITY_OVER_ALLOCATED',
  MoneyPrecisionInvalid = 'DLV_ENG_MONEY_PRECISION_INVALID',
  NonClaimBoundaryBreach = 'DLV_ENG_NON_CLAIM_BREACH',
}

export type AnyDeliveryWorkflowErrorCode =
  | DeliveryWorkflowErrorCode
  | DeliveryEngineErrorCode;

export interface DeliveryWorkflowDiagnostic {
  readonly code: AnyDeliveryWorkflowErrorCode;
  readonly domain: DeliveryWorkflowDomain;
  readonly category: DeliveryErrorCategory;
  readonly entityRef: string | null;
  readonly operationId: string | null;
  readonly recoveryClass: DeliveryRecoveryClass;
  readonly retryability: DeliveryRetryability;
  readonly message: string;
  readonly recoveryGuidance: string;
}

interface Classification {
  readonly category: DeliveryErrorCategory;
  readonly recoveryClass: DeliveryRecoveryClass;
  readonly retryability: DeliveryRetryability;
}

const WORKFLOW_CODE_MAP: Readonly<Record<DeliveryWorkflowErrorCode, Classification>> =
  Object.freeze({
    [DeliveryWorkflowErrorCode.MalformedInput]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.HostileInput]: {
      category: 'invalid_input',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.ForgedOverrideKey]: {
      category: 'invalid_input',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.UnverifiedTenantContext]: {
      category: 'authorization_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryWorkflowErrorCode.CrossTenantMismatch]: {
      category: 'authorization_unavailable',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.InvalidDomain]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.InvalidState]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.IllegalTransition]: {
      category: 'forbidden_transition',
      recoveryClass: 'use_compensating_event',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.TerminalStateLocked]: {
      category: 'forbidden_transition',
      recoveryClass: 'use_versioned_amendment',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.PermissionDenied]: {
      category: 'authorization_unavailable',
      recoveryClass: 'escalate_to_supervisor',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.AiMutationForbidden]: {
      category: 'authorization_unavailable',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.SodViolation]: {
      category: 'authorization_unavailable',
      recoveryClass: 'escalate_to_supervisor',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.MissingApproval]: {
      category: 'evidence_incomplete',
      recoveryClass: 'escalate_to_supervisor',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.VersionConflict]: {
      category: 'stale_version',
      recoveryClass: 'reload_current_version',
      retryability: 'after_reload',
    },
    [DeliveryWorkflowErrorCode.InvalidIdempotency]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.DuplicateIdempotentAck]: {
      category: 'duplicate_operation',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.IdempotencyPayloadConflict]: {
      category: 'duplicate_operation',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'after_reconciliation',
    },
    [DeliveryWorkflowErrorCode.MissingEvidence]: {
      category: 'evidence_incomplete',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.MissingReference]: {
      category: 'evidence_incomplete',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.MissingReason]: {
      category: 'evidence_incomplete',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.WarehouseReadinessRequired]: {
      category: 'authority_dependency_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryWorkflowErrorCode.ManifestImmutable]: {
      category: 'forbidden_transition',
      recoveryClass: 'use_versioned_amendment',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.DeliveryAccountingIncomplete]: {
      category: 'reconciliation_failure',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.FailedDeliveryDeliveredQty]: {
      category: 'reconciliation_failure',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.AutoStockReturnForbidden]: {
      category: 'forbidden_transition',
      recoveryClass: 'use_compensating_event',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.PodPersistenceRequired]: {
      category: 'evidence_incomplete',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryWorkflowErrorCode.PodOverwriteForbidden]: {
      category: 'forbidden_transition',
      recoveryClass: 'use_versioned_amendment',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.CashDeclarationOnlyForbidden]: {
      category: 'evidence_incomplete',
      recoveryClass: 'await_external_authority',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.CashVarianceUnresolved]: {
      category: 'reconciliation_failure',
      recoveryClass: 'escalate_to_supervisor',
      retryability: 'after_reconciliation',
    },
    [DeliveryWorkflowErrorCode.ReconciliationUnresolved]: {
      category: 'reconciliation_failure',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'after_reconciliation',
    },
    [DeliveryWorkflowErrorCode.ReturnDiscrepancyRequired]: {
      category: 'reconciliation_failure',
      recoveryClass: 'use_compensating_event',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.ReturnBoundaryViolation]: {
      category: 'forbidden_transition',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.VehicleAsCustodianForbidden]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'never',
    },
    [DeliveryWorkflowErrorCode.ActiveAssignmentRequired]: {
      category: 'evidence_incomplete',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryWorkflowErrorCode.PolicyGateBlocked]: {
      category: 'authority_dependency_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryWorkflowErrorCode.ExternalAuthorityBoundary]: {
      category: 'authority_dependency_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
  });

const ENGINE_CODE_MAP: Readonly<Record<DeliveryEngineErrorCode, Classification>> =
  Object.freeze({
    [DeliveryEngineErrorCode.AuthResolverUnavailable]: {
      category: 'authorization_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryEngineErrorCode.WarehouseAccessUnavailable]: {
      category: 'authorization_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryEngineErrorCode.UntrustedAuthClaim]: {
      category: 'authorization_unavailable',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
    [DeliveryEngineErrorCode.AuthorityDependencyUnavailable]: {
      category: 'authority_dependency_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryEngineErrorCode.PersistenceUnavailable]: {
      category: 'persistence_unavailable',
      recoveryClass: 'await_external_authority',
      retryability: 'after_dependency_available',
    },
    [DeliveryEngineErrorCode.UpstreamReferenceMissing]: {
      category: 'evidence_incomplete',
      recoveryClass: 'supply_missing_evidence',
      retryability: 'after_evidence_fix',
    },
    [DeliveryEngineErrorCode.DuplicateIdentifier]: {
      category: 'duplicate_operation',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'never',
    },
    [DeliveryEngineErrorCode.ConflictingIdentifier]: {
      category: 'duplicate_operation',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'after_reconciliation',
    },
    [DeliveryEngineErrorCode.QuantityPrecisionInvalid]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryEngineErrorCode.QuantityConservationFailed]: {
      category: 'reconciliation_failure',
      recoveryClass: 'reconcile_before_resend',
      retryability: 'after_reconciliation',
    },
    [DeliveryEngineErrorCode.QuantityOverAllocated]: {
      category: 'reconciliation_failure',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryEngineErrorCode.MoneyPrecisionInvalid]: {
      category: 'invalid_input',
      recoveryClass: 'fix_input',
      retryability: 'after_evidence_fix',
    },
    [DeliveryEngineErrorCode.NonClaimBoundaryBreach]: {
      category: 'forbidden_transition',
      recoveryClass: 'block_permanently',
      retryability: 'never',
    },
  });

export function buildDeliveryDiagnostic(input: {
  readonly code: AnyDeliveryWorkflowErrorCode;
  readonly domain: DeliveryWorkflowDomain;
  readonly entityRef?: string | null;
  readonly operationId?: string | null;
  readonly message: string;
  readonly recoveryGuidance: string;
}): DeliveryWorkflowDiagnostic {
  const cls =
    (WORKFLOW_CODE_MAP as Readonly<Record<string, Classification>>)[input.code] ??
    (ENGINE_CODE_MAP as Readonly<Record<string, Classification>>)[input.code] ?? {
      category: 'invalid_input' as const,
      recoveryClass: 'block_permanently' as const,
      retryability: 'never' as const,
    };

  return Object.freeze({
    code: input.code,
    domain: input.domain,
    category: cls.category,
    entityRef: input.entityRef ?? null,
    operationId: input.operationId ?? null,
    recoveryClass: cls.recoveryClass,
    retryability: cls.retryability,
    message: input.message,
    recoveryGuidance: input.recoveryGuidance,
  });
}

export function isUnavailableDependencyCategory(category: DeliveryErrorCategory): boolean {
  return (
    category === 'authorization_unavailable' ||
    category === 'authority_dependency_unavailable' ||
    category === 'persistence_unavailable'
  );
}
