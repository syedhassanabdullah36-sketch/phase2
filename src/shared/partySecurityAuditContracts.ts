/**
 * DISTROVA — P5 Original Session 17: Security, Privacy, Audit Envelope & Redaction Contracts.
 *
 * Schema Version: `p5.security-privacy.v1`
 * Workstream: WS-D — Assurance & Closure
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses `DomainId`, `AiAuthorityLevel` (`./constants.ts`), `DOMAIN_MANIFESTS`
 *   (`./domains.ts`), `TenantContext`, `AuthPrincipal`, `ActorKind`, `PermissionCode`,
 *   `TenantId`, `ActorId` (`./security.ts`).
 * - Reuses P5.2 `DISALLOWED_PARTY_PII_FIELDS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PartyAuditEventId`, `PartyId`
 *   (`./partyIdentityContracts.ts`).
 * - Reuses P4.3 `SUPPLIER_PROVISIONAL_PERMISSIONS` (`./supplierIdentityContracts.ts`).
 * - Reuses P5.4 `CUSTOMER_PROVISIONAL_PERMISSIONS`
 *   (`./relationshipLifecycleArchitectureContracts.ts`).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 * - Zero modifications to P1–P4 or P5.16/P5.17 authorities.
 *
 * STRICT SCOPE BOUNDARIES:
 * - Contract-level provisional security, privacy, redaction, and audit-envelope
 *   controls ONLY; ZERO persisted audit sink, ZERO live JWT/session verification,
 *   ZERO PostgreSQL RLS, ZERO verified production RBAC matrix.
 * - `rolePermissionMatrixVerified` MUST remain `false` (`OD-10` / `P5-OD-01`).
 * - `auditPersistenceRequired` is `true` for mutating actions (fail-closed contract flag).
 * - Preserves all inherited blockers without claiming production readiness.
 */

import { AiAuthorityLevel, DomainId } from './constants.ts';
import { getDomainManifest } from './domains.ts';
import {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
  type PartyAuditEventId,
  type PartyGovernanceNonClaims,
  type PartyId,
} from './partyIdentityContracts.ts';
import { CUSTOMER_PROVISIONAL_PERMISSIONS } from './relationshipLifecycleArchitectureContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';
import { SUPPLIER_PROVISIONAL_PERMISSIONS } from './supplierIdentityContracts.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Canonical Domain Manifest Parity
// ---------------------------------------------------------------------------

export const PARTY_SECURITY_AUDIT_CONTRACT_VERSION = 'p5.security-privacy.v1' as const;

export const MAX_SECURITY_ID_LENGTH = 128 as const;
export const MAX_SECURITY_TEXT_LENGTH = 512 as const;
export const MAX_SECURITY_COLLECTION_SIZE = 200 as const;
export const MAX_SECURITY_NESTING_DEPTH = 12 as const;
export const MAX_SECURITY_SCANNED_NODES = 10_000 as const;

export const CONTROL_RELIABILITY_MANIFEST = getDomainManifest(DomainId.ControlReliability);
export const CORE_DISTRIBUTION_MANIFEST = getDomainManifest(DomainId.CoreDistribution);
export const DIGITAL_OPERATIONS_MANIFEST = getDomainManifest(DomainId.DigitalOperations);

export {
  DISALLOWED_PARTY_PII_FIELDS,
  PARTY_PROVISIONAL_PERMISSIONS,
  SUPPLIER_PROVISIONAL_PERMISSIONS,
  CUSTOMER_PROVISIONAL_PERMISSIONS,
};

// ---------------------------------------------------------------------------
// Preserved Inherited Blockers & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const PARTY_SECURITY_INHERITED_BLOCKERS = Object.freeze([
  'P5-OD-01',
  'P5-OD-02',
  'P5-OD-05',
  'P5-OD-08',
  'P5-OD-09',
  'SESSION_15_NOT_READY',
  'P5R-F03',
  'P5R-F04',
  'WSB-F05',
  'WSB-F06',
  'WSB-V2-OBS-01',
  'WSB-V2-OBS-02',
  'OD-01..OD-10',
  'PRODUCTION_BLOCKER_A',
  'PRODUCTION_BLOCKER_B',
  'NO_PERSISTED_AUDIT_SINK',
] as const);

export interface PartySecurityAuditNonClaims extends PartyGovernanceNonClaims {
  readonly partySecurityAuditVersion: typeof PARTY_SECURITY_AUDIT_CONTRACT_VERSION;
  readonly isPersistedAuditSinkAvailable: false;
  readonly isRuntimeTenantIsolationVerified: false;
  readonly isDatabaseRlsConfigured: false;
  readonly isJwtOrSessionAuthVerified: false;
  readonly isRetentionPolicyRatified: false;
  readonly rolePermissionMatrixVerified: false;
  readonly isAuthorizationEnforced: false;
  readonly isAuditSinkPersisted: false;
  readonly isProductionReady: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
  readonly inheritedBlockers: readonly string[];
}

export const PARTY_SECURITY_AUDIT_NON_CLAIMS: PartySecurityAuditNonClaims = Object.freeze({
  ...PARTY_GOVERNANCE_NON_CLAIMS,
  partySecurityAuditVersion: PARTY_SECURITY_AUDIT_CONTRACT_VERSION,
  isPersistedAuditSinkAvailable: false,
  isRuntimeTenantIsolationVerified: false,
  isDatabaseRlsConfigured: false,
  isJwtOrSessionAuthVerified: false,
  isRetentionPolicyRatified: false,
  rolePermissionMatrixVerified: false,
  isAuthorizationEnforced: false,
  isAuditSinkPersisted: false,
  isProductionReady: false,
  aiAuthorityLevel: AiAuthorityLevel.None,
  inheritedBlockers: PARTY_SECURITY_INHERITED_BLOCKERS,
});

// ---------------------------------------------------------------------------
// Error Codes, Severity & Finding Envelope
// ---------------------------------------------------------------------------

export enum PartySecurityAuditErrorCode {
  MalformedInput = 'P5_SEC_MALFORMED_INPUT',
  PrototypePollutionKey = 'P5_SEC_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'P5_SEC_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'P5_SEC_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'P5_SEC_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'P5_SEC_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'P5_SEC_TEXT_LIMIT_EXCEEDED',
  InvalidIdentifier = 'P5_SEC_INVALID_IDENTIFIER',
  InvalidTimestamp = 'P5_SEC_INVALID_TIMESTAMP',
  InvalidChecksum = 'P5_SEC_INVALID_CHECKSUM',
  ChecksumMismatch = 'P5_SEC_CHECKSUM_MISMATCH',
  InvalidNonClaims = 'P5_SEC_INVALID_NON_CLAIMS',
  UntrustedTenantContext = 'P5_SEC_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'P5_SEC_TENANT_MISMATCH',
  AiAuthorityForbidden = 'P5_SEC_AI_AUTHORITY_FORBIDDEN',
  PermissionDenied = 'P5_SEC_PERMISSION_DENIED',
  CrossNamespaceEscalation = 'P5_SEC_CROSS_NAMESPACE_ESCALATION',
  SegregationOfDutiesViolation = 'P5_SEC_SOD_VIOLATION',
  AuditPersistenceRequiredFailClosed = 'P5_SEC_AUDIT_PERSISTENCE_REQUIRED_FAIL_CLOSED',
  ClaimedPersistedAuditForbidden = 'P5_SEC_CLAIMED_PERSISTED_AUDIT_FORBIDDEN',
  InvalidDeliveryStatus = 'P5_SEC_INVALID_DELIVERY_STATUS',
  DisallowedPiiField = 'P5_SEC_DISALLOWED_PII_FIELD',
  SensitiveInlinePatternDetected = 'P5_SEC_SENSITIVE_INLINE_PATTERN_DETECTED',
  ForeignIdentifierLeakDetected = 'P5_SEC_FOREIGN_IDENTIFIER_LEAK_DETECTED',
  UnknownActionVerb = 'P5_SEC_UNKNOWN_ACTION_VERB',
  InvalidDomainGovernance = 'P5_SEC_INVALID_DOMAIN_GOVERNANCE',
}

export type PartySecurityFindingSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export interface PartySecurityAuditFinding {
  readonly code: PartySecurityAuditErrorCode;
  readonly severity: PartySecurityFindingSeverity;
  readonly field: string;
  readonly message: string; // Guaranteed redacted: zero raw PII or foreign tenant IDs
}

export interface PartySecurityAuditResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly PartySecurityAuditFinding[];
  readonly contractVersion: typeof PARTY_SECURITY_AUDIT_CONTRACT_VERSION;
  readonly nonClaims: PartySecurityAuditNonClaims;
}

// ---------------------------------------------------------------------------
// Consolidated PartyAuditEventEnvelope
// ---------------------------------------------------------------------------

export type PartyAuditScope =
  | 'party'
  | 'supplier_relationship'
  | 'customer_relationship'
  | 'contact'
  | 'outlet'
  | 'duplicate_governance'
  | 'commercial_profile'
  | 'import_offline'
  | 'security_control';

export type PartyAuditDeliveryStatus = 'EMITTED_CONTRACT_ONLY';

export type PartyAuditOutcome =
  | 'ALLOWED_CONTRACT_ONLY'
  | 'DENIED_FAIL_CLOSED'
  | 'QUARANTINED'
  | 'ESCALATED_MANUAL_REVIEW';

export interface PartyAuditEventEnvelope {
  readonly eventId: PartyAuditEventId;
  readonly tenantId: TenantId;
  readonly domain: DomainId.CoreDistribution | DomainId.DigitalOperations | DomainId.ControlReliability;
  readonly scope: PartyAuditScope;
  readonly actionVerb: PartyProvisionalActionVerb;
  readonly subjectPartyId: PartyId | null;
  readonly subjectEntityId: string;
  readonly correlationId: string;
  readonly idempotencyKey: string | null;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly occurredAtIso: string;
  readonly isStateMutating: boolean;
  readonly outcome: PartyAuditOutcome;
  readonly reasonCode: string;
  readonly redactedSummary: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly payloadChecksum: string;
  /** Fail-closed contract flag: live mutations MUST abort if no audit sink commits. */
  readonly auditPersistenceRequired: boolean;
  readonly deliveryStatus: PartyAuditDeliveryStatus;
  readonly isPersistedAuditRecord: false;
  readonly nonClaims: PartySecurityAuditNonClaims;
}

export interface PartyAuditEventValidationInput {
  readonly envelope: PartyAuditEventEnvelope;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly hasVerifiedAuditSink?: boolean;
  readonly forbiddenForeignIds?: readonly string[];
}

export interface PartyAuditEventAssessment {
  readonly eventId: PartyAuditEventId;
  readonly tenantId: TenantId;
  readonly computedChecksum: string;
  readonly canExecuteLiveMutation: false;
  readonly auditPersistenceRequired: boolean;
  readonly deliveryStatus: PartyAuditDeliveryStatus;
  readonly isPersistedAuditRecord: false;
  readonly redactionApplied: boolean;
}

// ---------------------------------------------------------------------------
// Provisional RBAC Matrix Evaluator (`rolePermissionMatrixVerified: false`)
// ---------------------------------------------------------------------------

export type PartyProvisionalActionVerb =
  // Party core
  | 'party.read'
  | 'party.write'
  | 'party.review'
  | 'party.activate'
  | 'party.hold'
  | 'party.release_hold'
  | 'party.verification_approve'
  | 'party.merge_propose'
  | 'party.merge_approve'
  | 'party.split_propose'
  | 'party.split_approve'
  | 'party.archive'
  // Supplier relationship (reuses P4.3 SUPPLIER_PROVISIONAL_PERMISSIONS verbatim)
  | 'supplier.read'
  | 'supplier.write'
  | 'supplier.review'
  | 'supplier.activate'
  | 'supplier.suspend'
  | 'supplier.block'
  | 'supplier.archive'
  | 'supplier.prefer'
  // Customer relationship (reuses P5.4 CUSTOMER_PROVISIONAL_PERMISSIONS verbatim)
  | 'customer.read'
  | 'customer.write'
  | 'customer.review'
  | 'customer.activate'
  | 'customer.suspend'
  | 'customer.block'
  | 'customer.archive'
  // Import & Offline sync (DigitalOperations, NO_AI)
  | 'import.preview'
  | 'import.stage'
  | 'import.commit'
  // Security / Audit control (ControlReliability, NO_AI)
  | 'audit.read'
  | 'audit.emit_contract';

export interface ProvisionalActionRule {
  readonly verb: PartyProvisionalActionVerb;
  readonly domain: DomainId.CoreDistribution | DomainId.DigitalOperations | DomainId.ControlReliability;
  readonly namespace: 'party' | 'supplier' | 'customer' | 'import' | 'audit';
  readonly requiredPermission: PermissionCode;
  readonly isStateMutating: boolean;
  readonly requiresSegregationOfDuties: boolean;
  readonly auditPersistenceRequired: boolean;
  readonly aiAllowed: false;
}

export interface ProvisionalRbacEvaluationInput {
  readonly verb: PartyProvisionalActionVerb;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly targetTenantId: TenantId;
  readonly submitterActorId?: ActorId | null;
  readonly hasVerifiedAuditSink?: boolean;
}

export interface ProvisionalRbacEvaluationResult {
  readonly allowedContractOnly: boolean;
  readonly canExecuteLiveMutation: false;
  readonly verb: PartyProvisionalActionVerb;
  readonly requiredPermission: PermissionCode | null;
  readonly namespace: ProvisionalActionRule['namespace'] | null;
  readonly auditPersistenceRequired: boolean;
  readonly rolePermissionMatrixVerified: false;
  readonly isAuthorizationEnforced: false;
  readonly denialCodes: readonly PartySecurityAuditErrorCode[];
  readonly findings: readonly PartySecurityAuditFinding[];
  readonly nonClaims: PartySecurityAuditNonClaims;
}

// ---------------------------------------------------------------------------
// Redaction Projector & Privacy Boundary Sweep Contracts
// ---------------------------------------------------------------------------

export interface RedactionOptions {
  /** Additional sensitive key names (matched case-insensitively). */
  readonly additionalSensitiveKeys?: readonly string[];
  /** Foreign tenant/party/record IDs that must never appear in projected output. */
  readonly forbiddenForeignIds?: readonly string[];
  /** Explicit raw secret/PII literal strings to scrub from string values. */
  readonly sensitiveLiteralValues?: readonly string[];
  /**
   * Whether price/commercial fields may pass through unredacted.
   * Defaults to `false` (redacted until `OD-10` ratified).
   */
  readonly allowPriceFields?: boolean;
}

export interface RedactionProjectionResult<TProjected = unknown> {
  readonly projected: TProjected;
  readonly redactedKeyCount: number;
  readonly redactedPatternCount: number;
  readonly redactedForeignRefCount: number;
  readonly blockedPrototypeKeyCount: number;
  readonly blockedAccessorCount: number;
  readonly truncatedForSafety: boolean;
}

export interface PrivacyBoundarySweepOptions {
  readonly forbiddenForeignIds?: readonly string[];
  readonly rootField?: string;
}

export interface PrivacyBoundarySweepReport {
  readonly clean: boolean;
  readonly findings: readonly PartySecurityAuditFinding[];
  readonly scannedNodeCount: number;
  readonly disallowedPiiKeyCount: number;
  readonly sensitivePatternCount: number;
  readonly foreignLeakCount: number;
  readonly prototypeKeyCount: number;
  readonly accessorCount: number;
}
