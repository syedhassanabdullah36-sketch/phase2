/**
 * DISTROVA — P5.17: Deterministic CSV Import Preview Engine Contracts.
 *
 * Schema Version: `p5.17.v1`
 * Builds on P5.16 (`p5.16.v1`) Import, External Mapping & Offline-Readiness Contracts.
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript contracts ONLY.
 * - Reuses P5.16 bounds, identifiers, `PARTY_IMPORT_OFFLINE_NON_CLAIMS`,
 *   `PartyImportRowClassification`, `PartyImportRowAssessment`,
 *   `PartyImportBatchAssessment`, `PartyImportEntityKind`, and `ExternalMappingRecord`
 *   verbatim (`./partyImportOfflineContracts.ts`).
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 * - Zero modifications to P5.16 canonical authorities.
 *
 * STRICT SCOPE BOUNDARIES (P5.17):
 * - Non-persistent preview ONLY; ZERO Party creation, update, merge, or DB write.
 * - ZERO API routes, UI, filesystem, network, or browser-only dependencies.
 * - Preserves all inherited blockers and `UNRESOLVED_POLICY_REQUIRED` states.
 */

import {
  MAX_IMPORT_BATCH_ROWS,
  MAX_IMPORT_EXTERNAL_REF_LENGTH,
  MAX_IMPORT_ID_LENGTH,
  MAX_IMPORT_PRIOR_KEYS,
  MAX_IMPORT_TEXT_LENGTH,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
  PARTY_IMPORT_OFFLINE_NON_CLAIMS,
  type ExternalMappingRecord,
  type PartyImportBatchAssessment,
  type PartyImportBatchId,
  type PartyImportEntityKind,
  type PartyImportOfflineNonClaims,
  type PartyImportRowAssessment,
  type PartyImportRowClassification,
  type PriorIdempotencyRecord,
} from './partyImportOfflineContracts.ts';
import type {
  AuthPrincipal,
  PermissionCode,
  TenantContext,
  TenantId,
} from './security.ts';

// ---------------------------------------------------------------------------
// Schema Version, Canonical P5.16 Bounds & Documented Technical Safeguards
// ---------------------------------------------------------------------------

export const PARTY_CSV_IMPORT_PREVIEW_VERSION = 'p5.17.v1' as const;

export {
  MAX_IMPORT_BATCH_ROWS,
  MAX_IMPORT_EXTERNAL_REF_LENGTH,
  MAX_IMPORT_ID_LENGTH,
  MAX_IMPORT_PRIOR_KEYS,
  MAX_IMPORT_TEXT_LENGTH,
  PARTY_IMPORT_OFFLINE_CONTRACT_VERSION,
};

/**
 * Non-policy technical safeguards only.
 * P5.16 does NOT define raw CSV byte/char size, max column count, or max
 * single-field length limits. These technical bounds exist solely to avoid
 * uncontrolled allocation during pure in-memory parsing. They are NOT business
 * policy limits and are surfaced via `policyIndicators` when reached or noted.
 */
export const CSV_TECHNICAL_MAX_INPUT_CHARS = 1_048_576 as const;
export const CSV_TECHNICAL_MAX_COLUMNS = 64 as const;
export const CSV_TECHNICAL_MAX_FIELD_CHARS = 16_384 as const;

// ---------------------------------------------------------------------------
// Inherited Blockers (Strictly Preserved — Zero Production-Readiness Claims)
// ---------------------------------------------------------------------------

export const PARTY_CSV_PREVIEW_INHERITED_BLOCKERS = Object.freeze([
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

export interface PartyCsvImportPreviewNonClaims extends PartyImportOfflineNonClaims {
  readonly partyCsvImportPreviewVersion: typeof PARTY_CSV_IMPORT_PREVIEW_VERSION;
  readonly isPreviewOnly: true;
  readonly isPersistent: false;
  readonly isPartyCreatedOrModified: false;
  readonly isCanonicalIdReassigned: false;
  readonly isCsvInputLimitPolicyRatified: false;
  readonly isHeaderNormalizationPolicyRatified: false;
  readonly isDuplicatePrecedencePolicyRatified: false;
  readonly inheritedBlockers: readonly string[];
}

export const PARTY_CSV_IMPORT_PREVIEW_NON_CLAIMS: PartyCsvImportPreviewNonClaims =
  Object.freeze({
    ...PARTY_IMPORT_OFFLINE_NON_CLAIMS,
    partyCsvImportPreviewVersion: PARTY_CSV_IMPORT_PREVIEW_VERSION,
    isPreviewOnly: true,
    isPersistent: false,
    isPartyCreatedOrModified: false,
    isCanonicalIdReassigned: false,
    isCsvInputLimitPolicyRatified: false,
    isHeaderNormalizationPolicyRatified: false,
    isDuplicatePrecedencePolicyRatified: false,
    inheritedBlockers: PARTY_CSV_PREVIEW_INHERITED_BLOCKERS,
  });

// ---------------------------------------------------------------------------
// Structured Error Model & Policy Gap Indicators
// ---------------------------------------------------------------------------

export type PartyCsvErrorCategory =
  | 'INPUT'
  | 'CSV_SYNTAX'
  | 'HEADER'
  | 'ROW_STRUCTURE'
  | 'CANONICAL_VALIDATION'
  | 'MAPPING_RESOLUTION'
  | 'UNSUPPORTED_POLICY';

export type PartyCsvErrorSeverity = 'INFO' | 'WARNING' | 'ERROR' | 'CRITICAL';

export enum PartyCsvErrorCode {
  // Input errors
  InputInvalidType = 'P5_CSV_INPUT_INVALID_TYPE',
  InputEmpty = 'P5_CSV_INPUT_EMPTY',
  InputLimitExceeded = 'P5_CSV_INPUT_LIMIT_EXCEEDED',
  InputBatchRowLimitExceeded = 'P5_CSV_INPUT_BATCH_ROW_LIMIT_EXCEEDED',
  InputColumnLimitExceeded = 'P5_CSV_INPUT_COLUMN_LIMIT_EXCEEDED',
  InputFieldLimitExceeded = 'P5_CSV_INPUT_FIELD_LIMIT_EXCEEDED',
  InputInvalidOptions = 'P5_CSV_INPUT_INVALID_OPTIONS',
  InputAuthOrTenantRejected = 'P5_CSV_INPUT_AUTH_OR_TENANT_REJECTED',

  // CSV syntax errors
  SyntaxUnterminatedQuote = 'P5_CSV_SYNTAX_UNTERMINATED_QUOTE',
  SyntaxIllegalQuote = 'P5_CSV_SYNTAX_ILLEGAL_QUOTE',
  SyntaxIllegalLineEnding = 'P5_CSV_SYNTAX_ILLEGAL_LINE_ENDING',

  // Header errors
  HeaderEmpty = 'P5_CSV_HEADER_EMPTY',
  HeaderDuplicate = 'P5_CSV_HEADER_DUPLICATE',
  HeaderMissingRequired = 'P5_CSV_HEADER_MISSING_REQUIRED',
  HeaderUnexpected = 'P5_CSV_HEADER_UNEXPECTED',
  HeaderForbiddenKey = 'P5_CSV_HEADER_FORBIDDEN_KEY',

  // Row structure errors
  RowWidthMismatch = 'P5_CSV_ROW_WIDTH_MISMATCH',

  // Canonical / field validation errors
  FieldRequiredEmpty = 'P5_CSV_FIELD_REQUIRED_EMPTY',
  FieldInvalidInteger = 'P5_CSV_FIELD_INVALID_INTEGER',
  FieldInvalidEntityKind = 'P5_CSV_FIELD_INVALID_ENTITY_KIND',
  CanonicalValidationFailed = 'P5_CSV_CANONICAL_VALIDATION_FAILED',

  // Mapping & identity resolution errors
  MappingUnresolved = 'P5_CSV_MAPPING_UNRESOLVED',
  MappingAmbiguous = 'P5_CSV_MAPPING_AMBIGUOUS',
  MappingConflicted = 'P5_CSV_MAPPING_CONFLICTED',
  MappingNotUsable = 'P5_CSV_MAPPING_NOT_USABLE',
  MappingPartyConflict = 'P5_CSV_MAPPING_PARTY_CONFLICT',
  MappingRegistryInvalid = 'P5_CSV_MAPPING_REGISTRY_INVALID',
  IntraBatchIdentityConflict = 'P5_CSV_INTRA_BATCH_IDENTITY_CONFLICT',

  // Unresolved policy or capability indicators
  PolicyHeaderUnspecified = 'P5_CSV_POLICY_HEADER_UNSPECIFIED',
  PolicyResourceLimitTechnicalOnly = 'P5_CSV_POLICY_RESOURCE_LIMIT_TECHNICAL_ONLY',
  PolicyDuplicatePrecedenceUnspecified = 'P5_CSV_POLICY_DUPLICATE_PRECEDENCE_UNSPECIFIED',
  PolicyExternalMappingAuthorityUnavailable = 'P5_CSV_POLICY_EXTERNAL_MAPPING_AUTHORITY_UNAVAILABLE',
  PolicyPartialCommitUnresolved = 'P5_CSV_POLICY_PARTIAL_COMMIT_UNRESOLVED',
}

export interface PartyCsvSourceLocation {
  readonly recordNumber: number; // 1-based record index (header is 1; first data row is 2)
  readonly startLine: number;    // 1-based line where record/field starts
  readonly endLine: number;      // 1-based line where record/field ends
  readonly column?: number;      // 1-based column (field index or character column for syntax errors)
}

export interface PartyCsvError {
  readonly code: PartyCsvErrorCode | string;
  readonly category: PartyCsvErrorCategory;
  readonly severity: PartyCsvErrorSeverity;
  readonly field: string | null;
  readonly message: string;
  readonly location: PartyCsvSourceLocation | null;
}

export type PartyCsvPolicyIndicatorCode =
  | 'HEADER_POLICY_UNSPECIFIED'
  | 'HEADER_NORMALIZATION_POLICY_UNSPECIFIED'
  | 'CSV_SIZE_AND_COLUMN_LIMITS_TECHNICAL_ONLY'
  | 'DUPLICATE_PRECEDENCE_POLICY_UNSPECIFIED'
  | 'EXTERNAL_MAPPING_AUTHORITY_UNAVAILABLE'
  | 'P5_OD_05_COMMIT_POLICY_UNRESOLVED';

export interface PartyCsvPolicyIndicator {
  readonly code: PartyCsvPolicyIndicatorCode;
  readonly status: 'UNRESOLVED_POLICY_REQUIRED' | 'TECHNICAL_SAFEGUARD_APPLIED';
  readonly message: string;
}

// ---------------------------------------------------------------------------
// CSV Structural Parser Types
// ---------------------------------------------------------------------------

export interface ParsedCsvField {
  readonly columnIndex: number; // 0-based
  readonly value: string;
  readonly wasQuoted: boolean;
  readonly startLine: number;
  readonly endLine: number;
}

export interface ParsedCsvRecord {
  readonly recordNumber: number; // 1-based (header is 1)
  readonly startLine: number;
  readonly endLine: number;
  readonly fields: readonly ParsedCsvField[];
}

export interface CsvParseOptions {
  /** Technical safeguard only (defaults to `CSV_TECHNICAL_MAX_INPUT_CHARS`). */
  readonly maxInputChars?: number;
  /** Technical safeguard only (defaults to `CSV_TECHNICAL_MAX_COLUMNS`). */
  readonly maxColumns?: number;
  /** Technical safeguard only (defaults to `CSV_TECHNICAL_MAX_FIELD_CHARS`). */
  readonly maxFieldChars?: number;
  /** Canonical P5.16 data-row cap (defaults to `MAX_IMPORT_BATCH_ROWS`, excludes header). */
  readonly maxDataRows?: number;
}

export interface CsvParseResult {
  readonly ok: boolean;
  readonly hasUtf8Bom: boolean;
  readonly records: readonly ParsedCsvRecord[];
  readonly dataRowCount: number;
  readonly errors: readonly PartyCsvError[];
  readonly policyIndicators: readonly PartyCsvPolicyIndicator[];
}

// ---------------------------------------------------------------------------
// Header Validation Contract
// ---------------------------------------------------------------------------

export type CsvHeaderNormalizer = (rawHeader: string) => string;

export interface CsvHeaderPolicy {
  /**
   * Optional explicit header normalization function.
   * Defaults to exact identity `(h) => h` because P5.16 defines no header
   * normalization policy (no invented trimming or case-folding).
   */
  readonly normalizer?: CsvHeaderNormalizer;
  /** Required normalized header names (none invented if omitted). */
  readonly requiredHeaders?: readonly string[];
  /** Allowed normalized header names (if omitted, unexpected headers are not rejected). */
  readonly allowedHeaders?: readonly string[];
  /** Required non-empty cell values for specified normalized headers. */
  readonly requiredValueHeaders?: readonly string[];
  /**
   * Handling of headers outside `allowedHeaders`.
   * Defaults to `'reject'` when `allowedHeaders` is supplied.
   */
  readonly unexpectedHeaderPolicy?: 'reject' | 'preserve_in_payload';
}

export interface CsvHeaderValidationResult {
  readonly ok: boolean;
  readonly rawHeaders: readonly string[];
  readonly normalizedHeaders: readonly string[];
  readonly errors: readonly PartyCsvError[];
  readonly policyIndicators: readonly PartyCsvPolicyIndicator[];
}

// ---------------------------------------------------------------------------
// Column Mapping & Preview Request
// ---------------------------------------------------------------------------

/**
 * Maps canonical `PartyImportRowInput` and external lookup properties to
 * normalized CSV header names. Defaults to exact 1:1 canonical property names.
 */
export interface PartyCsvColumnMapping {
  readonly rowId?: string;
  readonly tenantId?: string;
  readonly entityKind?: string;
  readonly idempotencyKey?: string;
  readonly payloadChecksum?: string;
  readonly baseVersion?: string;
  readonly currentAuthoritativeVersion?: string;
  readonly existingPartyId?: string;
  readonly existingExternalRefKey?: string;
  readonly existingDuplicateCandidateId?: string;
  readonly contactId?: string;
  readonly contactAssociationId?: string;
  readonly outletId?: string;
  readonly sourceSystem?: string;
  readonly identifierType?: string;
  readonly rawExternalCode?: string;
}

export interface PartyCsvPreviewRequest {
  readonly csvInput: unknown;
  readonly batchId: PartyImportBatchId;
  readonly tenantId: TenantId;
  readonly sourceSystem: string;
  readonly idempotencyKey: string;
  readonly submittedAtIso: string;
  readonly actor: AuthPrincipal;
  readonly tenantContext: TenantContext;
  readonly requiredPermission?: PermissionCode;
  readonly parseOptions?: CsvParseOptions;
  readonly headerPolicy?: CsvHeaderPolicy;
  readonly columnMapping?: PartyCsvColumnMapping;
  readonly priorBatchKeys?: readonly PriorIdempotencyRecord[];
  readonly existingExternalRefKeys?: readonly string[];
  readonly existingRowIdempotencyKeys?: readonly PriorIdempotencyRecord[];
  readonly externalMappings?: readonly ExternalMappingRecord[];
  /**
   * Default entity kind applied ONLY if the CSV has no `entityKind` column.
   * When omitted and no column is present, rows remain canonically invalid
   * rather than assuming an entity kind silently.
   */
  readonly defaultEntityKind?: PartyImportEntityKind;
}

// ---------------------------------------------------------------------------
// Mutually Exclusive Preview Row Outcomes & Reconciled Output Contract
// ---------------------------------------------------------------------------

export type PartyCsvPreviewRowClassification =
  | 'VALID_CANDIDATE'
  | 'STRUCTURALLY_INVALID'
  | 'CANONICALLY_INVALID'
  | 'DUPLICATE_CANDIDATE'
  | 'CONFLICT_MANUAL_REVIEW'
  | 'CROSS_TENANT_REJECTED'
  | 'UNRESOLVED_EXTERNAL_MAPPING'
  | 'AMBIGUOUS_IDENTITY_OR_MAPPING';

export type PartyCsvPreviewStatus =
  | 'PREVIEW_READY'
  | 'PREVIEW_REQUIRES_ACTION'
  | 'EMPTY_VALID'
  | 'FAILED_INPUT'
  | 'FAILED_SYNTAX'
  | 'FAILED_HEADER';

export type PartyCsvMappingResolutionStatus =
  | 'NOT_APPLICABLE'
  | 'RESOLVED_UNVERIFIED_MAPPING'
  | 'UNRESOLVED'
  | 'AMBIGUOUS';

export interface PartyCsvMappingResolution {
  readonly status: PartyCsvMappingResolutionStatus;
  readonly referenceKey: string | null;
  readonly matchedMappingIds: readonly string[];
  readonly matchedPartyIds: readonly string[];
  readonly reason: string | null;
}

export interface PartyCsvNormalizedRowValues {
  readonly rowId: string | null;
  readonly tenantId: string | null;
  readonly entityKind: string | null;
  readonly idempotencyKey: string | null;
  readonly payloadChecksum: string | null;
  readonly baseVersion: number | null;
  readonly currentAuthoritativeVersion: number | null;
  readonly existingPartyId: string | null;
  readonly existingExternalRefKey: string | null;
  readonly existingDuplicateCandidateId: string | null;
  readonly contactId: string | null;
  readonly contactAssociationId: string | null;
  readonly outletId: string | null;
  readonly sourceSystem: string | null;
  readonly identifierType: string | null;
  readonly rawExternalCode: string | null;
  readonly payload: Readonly<Record<string, string>>;
}

export interface PartyCsvPreviewRowOutcome {
  readonly rowIndex: number; // 0-based data row index preserving input order
  readonly sourceLocation: PartyCsvSourceLocation;
  readonly classification: PartyCsvPreviewRowClassification;
  readonly rawFields: readonly string[];
  readonly rawValues: Readonly<Record<string, string>>;
  readonly normalizedValues: PartyCsvNormalizedRowValues | null;
  readonly canonicalClassification: PartyImportRowClassification | null;
  readonly canonicalAssessment: PartyImportRowAssessment | null;
  readonly mappingResolution: PartyCsvMappingResolution;
  readonly issues: readonly PartyCsvError[];
  readonly policyIndicators: readonly PartyCsvPolicyIndicator[];
}

export interface PartyCsvPreviewCounts {
  readonly sourceRecordCount: number;
  readonly processedRowCount: number;
  readonly validCandidateCount: number;
  readonly structurallyInvalidCount: number;
  readonly canonicallyInvalidCount: number;
  readonly duplicateCandidateCount: number;
  readonly conflictManualReviewCount: number;
  readonly crossTenantRejectedCount: number;
  readonly unresolvedExternalMappingCount: number;
  readonly ambiguousIdentityOrMappingCount: number;
}

export interface PartyCsvImportPreviewResult {
  readonly contractVersion: typeof PARTY_CSV_IMPORT_PREVIEW_VERSION;
  readonly p516ContractVersion: typeof PARTY_IMPORT_OFFLINE_CONTRACT_VERSION;
  readonly status: PartyCsvPreviewStatus;
  readonly batchId: PartyImportBatchId | null;
  readonly tenantId: TenantId | null;
  readonly hasUtf8Bom: boolean;
  readonly rawHeaders: readonly string[];
  readonly normalizedHeaders: readonly string[];
  readonly counts: PartyCsvPreviewCounts;
  readonly rows: readonly PartyCsvPreviewRowOutcome[];
  readonly canonicalBatchAssessment: PartyImportBatchAssessment | null;
  readonly errors: readonly PartyCsvError[];
  readonly unresolvedPolicies: readonly PartyCsvPolicyIndicator[];
  readonly nonClaims: PartyCsvImportPreviewNonClaims;
}
