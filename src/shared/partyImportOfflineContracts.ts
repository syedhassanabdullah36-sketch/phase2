/**
 * DISTROVA — P5.16: Import, External Mapping & Offline-Readiness Contracts.
 *
 * Schema Version: `p5.16.v1`
 * Workstream: WS-D — Import, Offline Sync & Integration Readiness
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses `DomainId.DigitalOperations`, `DatabaseRole.Offline`,
 *   `DatabaseRole.Authoritative`, `AiAuthorityLevel.None` (`./constants.ts`).
 * - Aligns with `DOMAIN_MANIFESTS[DomainId.DigitalOperations]` (`./domains.ts`):
 *   `offlineSyncSupport: 'queued_idempotent'`, `aiGovernance: NO_AI`.
 * - Reuses `SyncEnvelope<TPayload>`, `SyncOperationState`, `SyncConflictPolicy`
 *   verbatim (`./events.ts`) — ZERO competing sync envelope.
 * - Reuses P5.2 `PartyId`, `PartyExternalIdRecordId`, `PartyExternalIdentifierType`,
 *   `PartyEvidenceVerificationState`, `PartyGovernanceNonClaims`,
 *   `PARTY_GOVERNANCE_NON_CLAIMS`, `PARTY_PROVISIONAL_PERMISSIONS`,
 *   `PartyProvenanceRecord` (`./partyIdentityContracts.ts`).
 * - Reuses P5.9 `ContactId`, `PartyContactAssociationId` (`./partyContactContracts.ts`).
 * - Reuses P5.10 `OutletId` (`./outletIdentityContracts.ts`) — ZERO `AddressId`
 *   master created here (`WSB-F05` remains deferred/blocked).
 * - Reuses P5.11 `DuplicateCandidateId` (`./partyGovernanceResolutionContracts.ts`).
 * - Reuses P5.13 pure-TS FIPS 180-4 SHA-256 (`computeCanonicalPayloadSha256Hex`,
 *   `P5R-F12`) inside `partyImportOfflineValidators.ts` — ZERO `node:crypto`.
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 *
 * STRICT SCOPE BOUNDARIES (P5.16):
 * - Pure contract envelopes & validators ONLY; ZERO CSV/Excel parser IO,
 *   ZERO SQLite/PostgreSQL runtime, ZERO network/API/UI.
 * - ZERO silent last-write-wins overwrite on conflict.
 * - `P5-OD-05` (partial-import commit mode: atomic rollback vs row-level
 *   partial accept) remains strictly `UNRESOLVED_POLICY_REQUIRED`.
 * - Preserves `rolePermissionMatrixVerified: false`, `isDurableIdempotency: false`,
 *   `isPersistedQueue: false`, `isDatabaseUnique: false`, `isPersistedAuditRecord: false`,
 *   and `AiAuthorityLevel.None` (`NO_AI`).
 * - ZERO dependency on Session 15 Customer KPI authority, `P5-OD-08`, or `P5-OD-09`.
 */

import { AiAuthorityLevel, DatabaseRole, DomainId } from './constants.ts';
import { DOMAIN_MANIFESTS } from './domains.ts';
import type {
  SyncConflictPolicy,
  SyncEnvelope,
  SyncOperationState,
} from './events.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import type {
  ContactId,
  PartyContactAssociationId,
} from './partyContactContracts.ts';
import type { DuplicateCandidateId } from './partyGovernanceResolutionContracts.ts';
import type {
  PartyEvidenceVerificationState,
  PartyExternalIdRecordId,
  PartyExternalIdentifierType,
  PartyGovernanceNonClaims,
  PartyId,
  PartyProvenanceRecord,
} from './partyIdentityContracts.ts';
import {
  PARTY_GOVERNANCE_NON_CLAIMS,
  PARTY_PROVISIONAL_PERMISSIONS,
} from './partyIdentityContracts.ts';
import type {
  ActorId,
  ActorKind,
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & DigitalOperations Manifest Reference
// ---------------------------------------------------------------------------

export const PARTY_IMPORT_OFFLINE_CONTRACT_VERSION = 'p5.16.v1' as const;

export const MAX_IMPORT_BATCH_ROWS = 200 as const;
export const MAX_IMPORT_PRIOR_KEYS = 500 as const;
export const MAX_IMPORT_ID_LENGTH = 128 as const;
export const MAX_IMPORT_TEXT_LENGTH = 256 as const;
export const MAX_IMPORT_EXTERNAL_REF_LENGTH = 128 as const;
export const MAX_IMPORT_NESTING_DEPTH = 12 as const;
export const MAX_IMPORT_SCANNED_NODES = 10_000 as const;

export const DIGITAL_OPERATIONS_MANIFEST = DOMAIN_MANIFESTS.find(
  (m) => m.id === DomainId.DigitalOperations,
)!;

export {
  PARTY_PROVISIONAL_PERMISSIONS,
  DatabaseRole,
  DomainId,
  AiAuthorityLevel,
};

// ---------------------------------------------------------------------------
// Branded Identifiers (ZERO competing PartyId / ContactId / OutletId)
// ---------------------------------------------------------------------------

declare const partyImportBatchIdBrand: unique symbol;
declare const partyImportRowIdBrand: unique symbol;
declare const externalMappingEntryIdBrand: unique symbol;
declare const offlineSyncRecordIdBrand: unique symbol;

export type PartyImportBatchId = string & {
  readonly [partyImportBatchIdBrand]: true;
};
export type PartyImportRowId = string & {
  readonly [partyImportRowIdBrand]: true;
};
export type ExternalMappingEntryId = string & {
  readonly [externalMappingEntryIdBrand]: true;
};
export type OfflineSyncRecordId = string & {
  readonly [offlineSyncRecordIdBrand]: true;
};

export const asPartyImportBatchId = (v: string): PartyImportBatchId =>
  v as PartyImportBatchId;
export const asPartyImportRowId = (v: string): PartyImportRowId =>
  v as PartyImportRowId;
export const asExternalMappingEntryId = (v: string): ExternalMappingEntryId =>
  v as ExternalMappingEntryId;
export const asOfflineSyncRecordId = (v: string): OfflineSyncRecordId =>
  v as OfflineSyncRecordId;

// ---------------------------------------------------------------------------
// Explicit Non-Claims (`p5.16.v1` extending `p5.2.v1`)
// ---------------------------------------------------------------------------

export interface PartyImportOfflineNonClaims extends PartyGovernanceNonClaims {
  readonly partyImportOfflineVersion: typeof PARTY_IMPORT_OFFLINE_CONTRACT_VERSION;
  readonly offlineSyncSupport: 'queued_idempotent';
  readonly isDurableIdempotency: false;
  readonly isPersistedQueue: false;
  readonly isPersistedAuditRecord: false;
  readonly isDatabaseUnique: false;
  readonly isExternalApiOrCsvParserIncluded: false;
  readonly isSilentOverwritePermitted: false;
  readonly isPartialCommitPolicyRatified: false;
  readonly commitPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly isAddressMasterIncluded: false;
  readonly isAutoMergeEnabled: false;
  readonly isProductionReady: false;
  readonly rolePermissionMatrixVerified: false;
  readonly aiAuthorityLevel: AiAuthorityLevel.None;
}

export const PARTY_IMPORT_OFFLINE_NON_CLAIMS: PartyImportOfflineNonClaims =
  Object.freeze({
    ...PARTY_GOVERNANCE_NON_CLAIMS,
    partyImportOfflineVersion: PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
    offlineSyncSupport: 'queued_idempotent',
    isDurableIdempotency: false,
    isPersistedQueue: false,
    isPersistedAuditRecord: false,
    isDatabaseUnique: false,
    isExternalApiOrCsvParserIncluded: false,
    isSilentOverwritePermitted: false,
    isPartialCommitPolicyRatified: false,
    commitPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED',
    isAddressMasterIncluded: false,
    isAutoMergeEnabled: false,
    isProductionReady: false,
    rolePermissionMatrixVerified: false,
    aiAuthorityLevel: AiAuthorityLevel.None,
  });

// ---------------------------------------------------------------------------
// Error Codes, Severity & Validation Result
// ---------------------------------------------------------------------------

export enum PartyImportOfflineErrorCode {
  MalformedInput = 'P5_IMPORT_MALFORMED_INPUT',
  UnknownField = 'P5_IMPORT_UNKNOWN_FIELD',
  PrototypePollutionKey = 'P5_IMPORT_PROTOTYPE_POLLUTION_KEY',
  AccessorPropertyForbidden = 'P5_IMPORT_ACCESSOR_PROPERTY_FORBIDDEN',
  CircularReference = 'P5_IMPORT_CIRCULAR_REFERENCE',
  DepthOrNodeLimitExceeded = 'P5_IMPORT_DEPTH_OR_NODE_LIMIT_EXCEEDED',
  CollectionLimitExceeded = 'P5_IMPORT_COLLECTION_LIMIT_EXCEEDED',
  TextLimitExceeded = 'P5_IMPORT_TEXT_LIMIT_EXCEEDED',
  DisallowedPiiField = 'P5_IMPORT_DISALLOWED_PII_FIELD',
  InvalidIdentifier = 'P5_IMPORT_INVALID_IDENTIFIER',
  InvalidTimestamp = 'P5_IMPORT_INVALID_TIMESTAMP',
  InvalidChecksum = 'P5_IMPORT_INVALID_CHECKSUM',
  ChecksumMismatch = 'P5_IMPORT_CHECKSUM_MISMATCH',
  TenantMismatch = 'P5_IMPORT_TENANT_MISMATCH',
  UntrustedTenantContext = 'P5_IMPORT_UNTRUSTED_TENANT_CONTEXT',
  AiActorDenied = 'P5_IMPORT_AI_ACTOR_DENIED',
  PermissionDenied = 'P5_IMPORT_PERMISSION_DENIED',
  InvalidDomainOrDatabaseRole = 'P5_IMPORT_INVALID_DOMAIN_OR_DB_ROLE',
  SilentOverwriteForbidden = 'P5_IMPORT_SILENT_OVERWRITE_FORBIDDEN',
  ReplayPayloadMismatch = 'P5_IMPORT_REPLAY_PAYLOAD_MISMATCH',
  VersionConflictManualReview = 'P5_IMPORT_VERSION_CONFLICT_MANUAL_REVIEW',
  DuplicateRowQuarantined = 'P5_IMPORT_DUPLICATE_ROW_QUARANTINED',
  PolicyUnresolved = 'P5_IMPORT_POLICY_UNRESOLVED',
  ExternalAuthorityClaimForbidden = 'P5_IMPORT_EXTERNAL_AUTHORITY_CLAIM_FORBIDDEN',
  AddressMasterScopeDeferred = 'P5_IMPORT_ADDRESS_MASTER_SCOPE_DEFERRED',
  InvalidNonClaims = 'P5_IMPORT_INVALID_NON_CLAIMS',
}

export enum PartyImportOfflineSeverity {
  Info = 'INFO',
  Warning = 'WARNING',
  Error = 'ERROR',
  Critical = 'CRITICAL',
}

export interface PartyImportOfflineFinding {
  readonly code: PartyImportOfflineErrorCode;
  readonly severity: PartyImportOfflineSeverity;
  readonly field: string;
  readonly message: string;
}

export interface PartyImportOfflineResult<TValue = true> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly PartyImportOfflineFinding[];
  readonly contractVersion: typeof PARTY_IMPORT_OFFLINE_CONTRACT_VERSION;
  readonly nonClaims: PartyImportOfflineNonClaims;
}

// ---------------------------------------------------------------------------
// External Mapping Contract (Reusing P5.2 External Identifier Semantics)
// ---------------------------------------------------------------------------

export interface ExternalMappingRecord {
  readonly mappingId: ExternalMappingEntryId;
  readonly externalIdRecordId: PartyExternalIdRecordId;
  readonly tenantId: TenantId;
  readonly partyId: PartyId;
  readonly sourceSystem: string;
  readonly identifierType: PartyExternalIdentifierType;
  readonly rawExternalCode: string;
  readonly normalizedExternalCode: string | null;
  readonly verificationState: PartyEvidenceVerificationState;
  readonly effectiveFromIso: string;
  readonly effectiveUntilIso: string | null;
  readonly isCanonicalIdentity: false;
  readonly isGloballyUnique: false;
  readonly isExternalAuthorityVerified: false;
  readonly provenance: PartyProvenanceRecord;
}

// ---------------------------------------------------------------------------
// Import Batch & Row Classification (`P5-OD-05` Unresolved Commit Policy)
// ---------------------------------------------------------------------------

/**
 * Supported import entity kinds — intentionally excludes `'address_master'`
 * because canonical Address Master (`WSB-F05`) remains deferred/blocked.
 */
export type PartyImportEntityKind =
  | 'party'
  | 'external_identifier'
  | 'contact'
  | 'contact_association'
  | 'outlet_ref';

export type PartyImportCommitModeRequest =
  | 'atomic_batch_rollback'
  | 'partial_row_accept'
  | 'unspecified';

export type PartyImportRowClassification =
  | 'VALID_CANDIDATE'
  | 'INVALID_QUARANTINED'
  | 'DUPLICATE_QUARANTINED'
  | 'CONFLICT_MANUAL_REVIEW'
  | 'CROSS_TENANT_REJECTED';

export type PartySyncReplayOutcome =
  | 'FIRST_SEEN_ACCEPTED'
  | 'REPLAY_NO_OP'
  | 'REPLAY_PAYLOAD_MISMATCH'
  | 'CONFLICT_ESCALATED_MANUAL_REVIEW'
  | 'REJECTED_INVALID';

export interface PartyImportRowInput {
  readonly rowId: PartyImportRowId;
  readonly rowIndex: number;
  readonly tenantId: TenantId;
  readonly entityKind: PartyImportEntityKind;
  readonly idempotencyKey: string;
  readonly payloadChecksum: string;
  readonly baseVersion: number;
  readonly currentAuthoritativeVersion: number | null;
  readonly existingPartyId: PartyId | null;
  readonly existingExternalRefKey: string | null;
  readonly existingDuplicateCandidateId: DuplicateCandidateId | null;
  readonly contactId: ContactId | null;
  readonly contactAssociationId: PartyContactAssociationId | null;
  readonly outletId: OutletId | null;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface PartyImportBatchRecord {
  readonly batchId: PartyImportBatchId;
  readonly tenantId: TenantId;
  readonly sourceSystem: string;
  readonly idempotencyKey: string;
  readonly batchChecksum: string;
  readonly submittedByActorId: ActorId;
  readonly submittedByActorKind: ActorKind;
  readonly submittedAtIso: string;
  readonly requestedCommitMode: PartyImportCommitModeRequest;
  readonly claimsCommitPolicyRatified: boolean;
  readonly rows: readonly PartyImportRowInput[];
  readonly nonClaims: PartyImportOfflineNonClaims;
}

export interface PriorIdempotencyRecord {
  readonly idempotencyKey: string;
  readonly payloadChecksum: string;
  readonly tenantId: TenantId;
}

export interface PartyImportBatchRequest {
  readonly batch: PartyImportBatchRecord;
  readonly priorBatchKeys: readonly PriorIdempotencyRecord[];
  readonly existingExternalRefKeys: readonly string[];
  readonly existingRowIdempotencyKeys: readonly PriorIdempotencyRecord[];
  readonly requiredPermission?: PermissionCode;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface PartyImportRowAssessment {
  readonly rowId: PartyImportRowId;
  readonly rowIndex: number;
  readonly entityKind: PartyImportEntityKind;
  readonly classification: PartyImportRowClassification;
  readonly replayOutcome: PartySyncReplayOutcome;
  readonly computedChecksum: string | null;
  readonly duplicateReason: string | null;
  readonly conflictReason: string | null;
  readonly findings: readonly PartyImportOfflineFinding[];
}

export interface PartyImportBatchAssessment {
  readonly batchId: PartyImportBatchId;
  readonly tenantId: TenantId;
  readonly batchReplayOutcome: PartySyncReplayOutcome;
  readonly computedBatchChecksum: string;
  readonly totalRows: number;
  readonly validCandidateCount: number;
  readonly invalidQuarantinedCount: number;
  readonly duplicateQuarantinedCount: number;
  readonly conflictManualReviewCount: number;
  readonly crossTenantRejectedCount: number;
  readonly commitPolicyStatus: 'UNRESOLVED_POLICY_REQUIRED';
  readonly effectiveCommitAuthorized: false;
  readonly isSilentOverwritePerformed: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedQueue: false;
  readonly rowAssessments: readonly PartyImportRowAssessment[];
}

// ---------------------------------------------------------------------------
// Offline Sync Envelope Wrapper (Reuses `./events.ts` SyncEnvelope<TPayload>)
// ---------------------------------------------------------------------------

export interface PartySyncPayload {
  readonly syncRecordId: OfflineSyncRecordId;
  readonly entityKind: PartyImportEntityKind;
  readonly partyId: PartyId | null;
  readonly contactId: ContactId | null;
  readonly outletId: OutletId | null;
  readonly externalMappingRef: string | null;
  readonly duplicateCandidateId: DuplicateCandidateId | null;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface PartySyncEnvelopeValidationInput {
  readonly envelope: SyncEnvelope<PartySyncPayload>;
  readonly priorKeys: readonly PriorIdempotencyRecord[];
  readonly currentAuthoritativeVersion: number | null;
  readonly hasExistingConflict: boolean;
  readonly claimsSilentOverwrite?: boolean;
  readonly requiredPermission?: PermissionCode;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
}

export interface PartySyncEnvelopeAssessment {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly replayOutcome: PartySyncReplayOutcome;
  readonly resultingState: SyncOperationState;
  readonly conflictPolicy: SyncConflictPolicy;
  readonly computedChecksum: string;
  readonly isSilentOverwritePerformed: false;
  readonly isDurableIdempotency: false;
  readonly isPersistedQueue: false;
  readonly isPersistedAuditRecord: false;
}
