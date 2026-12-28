/**
 * DISTROVA — P5 Original Session 18: P3/P4 Integration Compatibility.
 *
 * Schema Version: `p5.integration-compatibility.v1`
 * Workstream: WS-D — Assurance & Closure
 *
 * CANONICAL OWNERSHIP & REUSE BOUNDARY:
 * - Pure, deterministic, database-agnostic, browser-safe TypeScript ONLY.
 * - Zero `node:*`, zero `fs`, zero `crypto`, zero `process.env`, zero `Date.now`,
 *   zero `new Date`, zero `Math.random`, zero `.localeCompare`, zero `fetch`,
 *   zero hidden mutable state, zero mutation of caller-owned inputs.
 * - Reuses canonical owners verbatim (zero competing definitions):
 *   - `DomainEventEnvelope`, `SyncEnvelope<TPayload>`, `SyncConflictPolicy`,
 *     `SyncOperationState` (`./events.ts`)
 *   - `SupplierId` (`./catalogue.ts`)
 *   - `CustomerId`, `PartyId`, `PartyRoleReference`,
 *     `PARTY_EVIDENCE_COMPLETENESS_STATES`, `PARTY_PROVISIONAL_PERMISSIONS`
 *     (`./partyIdentityContracts.ts`)
 *   - `OutletId` (`./outletIdentityContracts.ts`)
 *   - `SUPPLIER_PROVISIONAL_PERMISSIONS` (`./supplierIdentityContracts.ts`)
 *   - `CUSTOMER_PROVISIONAL_PERMISSIONS` (`./relationshipLifecycleArchitectureContracts.ts`)
 *   - `PaisaAmount`, `parsePaisaFromMajor` (`./money.ts`)
 *   - `DOMAIN_MANIFESTS`, `getDomainManifest` (`./domains.ts`)
 *   - `evaluateGovernanceGuard`, `ActorKind`, `AuthPrincipal`, `TenantContext`,
 *     `TenantId` (`./security.ts`)
 *   - Session 17 `PARTY_SECURITY_AUDIT_NON_CLAIMS`, `PARTY_PROVISIONAL_ACTION_RULES`,
 *     `redactDiagnosticMessage` (`./partySecurityAudit*.ts`)
 * - Deep-import ONLY — do NOT add to `src/shared/index.ts` (`P414-F03`).
 * - Zero modifications to P1–P4, Session 17, or P5.16/P5.17 files.
 *
 * STRICT SCOPE BOUNDARIES:
 * - Pure compatibility adapters, validators, and authority-inventory checks ONLY.
 * - Preserves ALL inherited P3/P4/P5 blockers without claiming production readiness.
 * - Never auto-merges identities, silently converts references, transfers
 *   authority, or bypasses read-only / posting-disabled boundaries.
 */

import type { SupplierId } from './catalogue.ts';
import { AiAuthorityLevel, DatabaseRole, DomainId } from './constants.ts';
import { DOMAIN_MANIFESTS, getDomainManifest } from './domains.ts';
import {
  SyncConflictPolicy,
  SyncOperationState,
  type SyncEnvelope,
} from './events.ts';
import { parsePaisaFromMajor, type PaisaAmount } from './money.ts';
import type { OutletId } from './outletIdentityContracts.ts';
import {
  PARTY_EVIDENCE_COMPLETENESS_STATES,
  PARTY_PROVISIONAL_PERMISSIONS,
  type CustomerId,
  type PartyId,
  type PartyRoleReference,
} from './partyIdentityContracts.ts';
import {
  PARTY_SECURITY_AUDIT_NON_CLAIMS,
  type PartySecurityAuditNonClaims,
} from './partySecurityAuditContracts.ts';
import { PARTY_PROVISIONAL_ACTION_RULES } from './partySecurityAuditValidators.ts';
import { CUSTOMER_PROVISIONAL_PERMISSIONS } from './relationshipLifecycleArchitectureContracts.ts';
import {
  ActorKind,
  type AuthPrincipal,
  type TenantContext,
  type TenantId,
} from './security.ts';
import { SUPPLIER_PROVISIONAL_PERMISSIONS } from './supplierIdentityContracts.ts';

// ---------------------------------------------------------------------------
// Schema Version, Bounds & Canonical Constants
// ---------------------------------------------------------------------------

export const P5_CROSS_DOMAIN_COMPAT_VERSION = 'p5.integration-compatibility.v1' as const;

const SAFE_COMPAT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA256_LOWER_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const MAX_COMPAT_COLLECTION_SIZE = 500 as const;

const VALID_CONFLICT_POLICIES: ReadonlySet<SyncConflictPolicy> = new Set([
  SyncConflictPolicy.ServerAuthoritativeReject,
  SyncConflictPolicy.ManualReview,
  SyncConflictPolicy.IdempotentReplay,
]);

const VALID_SYNC_STATES: ReadonlySet<SyncOperationState> = new Set([
  SyncOperationState.PendingLocal,
  SyncOperationState.QueuedForUpload,
  SyncOperationState.InFlight,
  SyncOperationState.AppliedAuthoritative,
  SyncOperationState.ConflictManualReview,
  SyncOperationState.Rejected,
]);

const VALID_NO_AI_DOMAINS: ReadonlySet<DomainId> = new Set([
  DomainId.CoreDistribution,
  DomainId.DigitalOperations,
  DomainId.ControlReliability,
]);

const EXPECTED_COMPLETENESS_STATES = [
  'COMPLETE',
  'PARTIAL',
  'MISSING',
  'UNAVAILABLE',
] as const;

const NAMESPACE_PREFIX_BY_RULE: Readonly<Record<string, string>> = Object.freeze({
  party: `${DomainId.CoreDistribution}:party:`,
  supplier: `${DomainId.CoreDistribution}:procurement:supplier:`,
  customer: `${DomainId.CoreDistribution}:customer:`,
  import: `${DomainId.CoreDistribution}:party:`,
  audit: `${DomainId.CoreDistribution}:party:`,
});

// ---------------------------------------------------------------------------
// Preserved P3 / P4 / P5 Blockers & Explicit Non-Claims
// ---------------------------------------------------------------------------

export const P5_CROSS_DOMAIN_PRESERVED_BLOCKERS = Object.freeze([
  'P3.5_HIGH_01',
  'P3.7.5_PRODUCTION_POSTING_BLOCKER',
  'P3.7.10_READ_ONLY_501_BOUNDARIES',
  'P3.7.13_QUALIFIED_READ_ONLY_ADVISORY',
  'P3.8_READ_ONLY_NON_PERSISTENT',
  'P3.9_READ_ONLY_NON_PERSISTENT',
  'P3.10_PRODUCTION_BLOCKERS',
  'WAREHOUSE_POSTING_DISABLED',
  'MW_GAP_10',
  'P2.4',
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

export interface P5CrossDomainCompatNonClaims extends PartySecurityAuditNonClaims {
  readonly crossDomainCompatVersion: typeof P5_CROSS_DOMAIN_COMPAT_VERSION;
  readonly isSupplierIdAuthorityDuplicated: false;
  readonly isSyncEnvelopeRedefined: false;
  readonly isAutoMergeEnabled: false;
  readonly isProductionPostingEnabled: false;
  readonly isFinancialPrecisionModified: false;
  readonly isWarehousePostingEnabled: false;
  readonly isReadOnlyBoundaryBypassed: false;
  readonly preservedBlockers: readonly string[];
}

export const P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS: P5CrossDomainCompatNonClaims = Object.freeze({
  ...PARTY_SECURITY_AUDIT_NON_CLAIMS,
  crossDomainCompatVersion: P5_CROSS_DOMAIN_COMPAT_VERSION,
  isSupplierIdAuthorityDuplicated: false,
  isSyncEnvelopeRedefined: false,
  isAutoMergeEnabled: false,
  isProductionPostingEnabled: false,
  isFinancialPrecisionModified: false,
  isWarehousePostingEnabled: false,
  isReadOnlyBoundaryBypassed: false,
  preservedBlockers: P5_CROSS_DOMAIN_PRESERVED_BLOCKERS,
});

// ---------------------------------------------------------------------------
// Error Codes, Findings & Result Envelope
// ---------------------------------------------------------------------------

export enum P5CrossDomainCompatErrorCode {
  MalformedInput = 'P5_COMPAT_MALFORMED_INPUT',
  InvalidIdentifier = 'P5_COMPAT_INVALID_IDENTIFIER',
  CollectionLimitExceeded = 'P5_COMPAT_COLLECTION_LIMIT_EXCEEDED',
  UntrustedTenantContext = 'P5_COMPAT_UNTRUSTED_TENANT_CONTEXT',
  TenantMismatch = 'P5_COMPAT_TENANT_MISMATCH',
  AiAuthorityForbidden = 'P5_COMPAT_AI_AUTHORITY_FORBIDDEN',
  UnresolvedReference = 'P5_COMPAT_UNRESOLVED_REFERENCE',
  DuplicateReference = 'P5_COMPAT_DUPLICATE_REFERENCE',
  AmbiguousMultiPartyLink = 'P5_COMPAT_AMBIGUOUS_MULTI_PARTY_LINK',
  InvalidSyncDomain = 'P5_COMPAT_INVALID_SYNC_DOMAIN',
  InvalidSyncDatabaseRole = 'P5_COMPAT_INVALID_SYNC_DATABASE_ROLE',
  InvalidSyncConflictPolicy = 'P5_COMPAT_INVALID_SYNC_CONFLICT_POLICY',
  InvalidSyncState = 'P5_COMPAT_INVALID_SYNC_STATE',
  InvalidSyncTimestamp = 'P5_COMPAT_INVALID_SYNC_TIMESTAMP',
  InvalidSyncChecksum = 'P5_COMPAT_INVALID_SYNC_CHECKSUM',
  InvalidSyncVersion = 'P5_COMPAT_INVALID_SYNC_VERSION',
  InvalidPaisaPrecision = 'P5_COMPAT_INVALID_PAISA_PRECISION',
  AuthorityInventoryDrift = 'P5_COMPAT_AUTHORITY_INVENTORY_DRIFT',
}

export interface P5CrossDomainCompatFinding {
  readonly code: P5CrossDomainCompatErrorCode;
  readonly severity: 'ERROR' | 'CRITICAL';
  readonly field: string;
  readonly message: string; // Guaranteed free of foreign tenant/party IDs
}

export interface P5CrossDomainCompatResult<TValue> {
  readonly valid: boolean;
  readonly value: TValue | null;
  readonly findings: readonly P5CrossDomainCompatFinding[];
  readonly contractVersion: typeof P5_CROSS_DOMAIN_COMPAT_VERSION;
  readonly nonClaims: P5CrossDomainCompatNonClaims;
}

export interface VerifiedCustomerLink {
  readonly customerId: CustomerId;
  readonly p3CustomerId: string;
  readonly partyId: PartyId;
  readonly tenantId: TenantId;
  readonly linkId: PartyRoleReference['linkId'];
  readonly isAutoMerged: false;
  readonly isRelationshipLifecycleAuthority: false;
}

export interface VerifiedSupplierLink {
  readonly supplierId: SupplierId;
  readonly partyId: PartyId;
  readonly tenantId: TenantId;
  readonly linkId: PartyRoleReference['linkId'];
  readonly isSupplierIdAuthorityOwner: 'P4.3';
  readonly isAutoMerged: false;
  readonly isRelationshipLifecycleAuthority: false;
}

export interface SyncEnvelopeParityAssessment {
  readonly domain: DomainId;
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly originDatabase: DatabaseRole.Offline;
  readonly targetDatabase: DatabaseRole.Authoritative;
  readonly conflictPolicy: SyncConflictPolicy;
  readonly state: SyncOperationState;
  readonly aiAuthorityLevel: AiAuthorityLevel;
  readonly payloadChecksum: string;
  readonly isSyncEnvelopeCanonical: true;
  readonly isDurableIdempotency: false;
}

export interface PaisaCompatibilityAssessment {
  readonly amount: PaisaAmount;
  readonly exactIntegerString: string;
  readonly isBigIntPreserved: true;
  readonly isFloatingPointUsed: false;
}

export interface CrossDomainAuthorityInventoryReport {
  readonly allManifestsVerified: boolean;
  readonly noAiDomainsVerified: readonly DomainId[];
  readonly advisoryDomainsVerified: readonly DomainId[];
  readonly completenessStatesVerified: boolean;
  readonly provisionalPermissionPrefixesVerified: boolean;
  readonly provisionalActionRuleCount: number;
  readonly rolePermissionMatrixVerified: false;
  readonly allActionRulesDisallowAi: boolean;
  readonly preservedBlockerCount: number;
}

// ---------------------------------------------------------------------------
// Compile-Time Assignability Witnesses (Zero Runtime Overhead)
// ---------------------------------------------------------------------------

export type P5PartyIdStringCompatible = PartyId extends string ? true : false;
export type P5CustomerIdStringCompatible = CustomerId extends string ? true : false;
export type P5SupplierIdStringCompatible = SupplierId extends string ? true : false;
export type P5OutletIdStringCompatible = OutletId extends string ? true : false;

// ---------------------------------------------------------------------------
// Pure Internal Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwnAccessor(obj: unknown): boolean {
  if (!isPlainObject(obj)) {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  const keys = Object.getOwnPropertyNames(rec);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(rec, keys[i]);
    if (desc && (typeof desc.get === 'function' || typeof desc.set === 'function')) {
      return true;
    }
  }
  return false;
}

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_COMPAT_ID_PATTERN.test(value);
}

function deepFreeze<T>(value: T, seen: Set<unknown> = new Set()): T {
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      deepFreeze(value[i], seen);
    }
    return Object.freeze(value);
  }
  const keys = Object.getOwnPropertyNames(value);
  for (let i = 0; i < keys.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(value, keys[i]);
    if (desc && 'value' in desc) {
      deepFreeze(desc.value, seen);
    }
  }
  return Object.freeze(value);
}

function makeFinding(
  code: P5CrossDomainCompatErrorCode,
  severity: P5CrossDomainCompatFinding['severity'],
  field: string,
  message: string,
): P5CrossDomainCompatFinding {
  return Object.freeze({ code, severity, field, message });
}

function okResult<TValue>(value: TValue): P5CrossDomainCompatResult<TValue> {
  return deepFreeze({
    valid: true,
    value,
    findings: [],
    contractVersion: P5_CROSS_DOMAIN_COMPAT_VERSION,
    nonClaims: P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS,
  });
}

function failResult<TValue>(
  findings: readonly P5CrossDomainCompatFinding[],
): P5CrossDomainCompatResult<TValue> {
  return deepFreeze({
    valid: false,
    value: null,
    findings: [...findings],
    contractVersion: P5_CROSS_DOMAIN_COMPAT_VERSION,
    nonClaims: P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS,
  });
}

function validateTenantAndActor(
  tenantContext: TenantContext,
  actor: AuthPrincipal,
  findings: P5CrossDomainCompatFinding[],
): boolean {
  if (
    !isPlainObject(tenantContext) ||
    hasOwnAccessor(tenantContext) ||
    !isSafeId(tenantContext.tenantId) ||
    tenantContext.source !== 'auth_token'
  ) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.UntrustedTenantContext,
        'CRITICAL',
        'tenantContext',
        'Untrusted or invalid tenant context denied fail-closed.',
      ),
    );
    return false;
  }
  if (!isPlainObject(actor) || hasOwnAccessor(actor) || !isSafeId(actor.actorId)) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.MalformedInput,
        'CRITICAL',
        'actor',
        'Valid AuthPrincipal is required.',
      ),
    );
    return false;
  }
  if (actor.tenantId !== tenantContext.tenantId) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.TenantMismatch,
        'CRITICAL',
        'actor.tenantId',
        'Cross-tenant actor rejected (foreign identifier suppressed).',
      ),
    );
    return false;
  }
  if (actor.actorKind === ActorKind.AiAgent) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AiAuthorityForbidden,
        'CRITICAL',
        'actor.actorKind',
        'AI actors cannot authorize cross-domain identity linkage checks under NO_AI governance.',
      ),
    );
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// 1. P3.7 String-Based CustomerId <-> P5 CustomerId / PartyRoleReference Adapter
// ---------------------------------------------------------------------------

/**
 * Explicitly widens a canonical P5 `CustomerId` to the plain `string` type
 * consumed by P3.7 (`vanLoadPlanningEngine.ts`, `vehicleStockReturnsOffline.ts`).
 * Throws deterministically if called at runtime with a non-string or unsafe ID.
 */
export function adaptCustomerIdForP3(customerId: CustomerId): string {
  if (!isSafeId(customerId)) {
    throw new RangeError('CustomerId must be a valid bounded identifier.');
  }
  return String(customerId);
}

/**
 * Validates a P3.7 string `customerId` against tenant-scoped P5 `PartyRoleReference`
 * links. Fails closed on untrusted tenant context, AI actor, cross-tenant links,
 * empty/malformed IDs, unresolved references, duplicates, or ambiguous multi-Party
 * linkage. Never auto-merges or echoes foreign tenant/party identifiers.
 */
export function validateP3CustomerIdReference(
  rawCustomerId: string,
  links: readonly PartyRoleReference[],
  tenantContext: TenantContext,
  actor: AuthPrincipal,
): P5CrossDomainCompatResult<VerifiedCustomerLink> {
  const findings: P5CrossDomainCompatFinding[] = [];
  if (!validateTenantAndActor(tenantContext, actor, findings)) {
    return failResult(findings);
  }
  if (!isSafeId(rawCustomerId)) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidIdentifier,
        'ERROR',
        'rawCustomerId',
        'P3 customerId reference must be a valid bounded identifier.',
      ),
    ]);
  }
  if (!Array.isArray(links)) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.MalformedInput,
        'CRITICAL',
        'links',
        'PartyRoleReference collection must be an array.',
      ),
    ]);
  }
  if (links.length > MAX_COMPAT_COLLECTION_SIZE) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.CollectionLimitExceeded,
        'ERROR',
        'links',
        `PartyRoleReference collection exceeds cap of ${MAX_COMPAT_COLLECTION_SIZE}.`,
      ),
    ]);
  }

  let foreignMatchFound = false;
  const tenantMatches: Array<Extract<PartyRoleReference, { roleKind: 'customer' }>> = [];
  const partyIds = new Set<PartyId>();
  const linkIds = new Set<string>();

  for (let i = 0; i < links.length; i += 1) {
    const ref = links[i];
    if (hasOwnAccessor(ref)) {
      return failResult([
        makeFinding(
          P5CrossDomainCompatErrorCode.MalformedInput,
          'CRITICAL',
          `links[${i}]`,
          'Accessor properties are forbidden on PartyRoleReference entries.',
        ),
      ]);
    }
    if (!isPlainObject(ref) || ref.roleKind !== 'customer') {
      continue;
    }
    if (ref.customerId !== rawCustomerId) {
      continue;
    }
    if (ref.tenantId !== tenantContext.tenantId) {
      foreignMatchFound = true;
      continue;
    }
    if (!isSafeId(ref.partyId) || !isSafeId(ref.linkId)) {
      return failResult([
        makeFinding(
          P5CrossDomainCompatErrorCode.InvalidIdentifier,
          'ERROR',
          `links[${i}]`,
          'Matched customer PartyRoleReference contains an invalid identifier.',
        ),
      ]);
    }
    tenantMatches.push(ref);
    partyIds.add(ref.partyId);
    linkIds.add(ref.linkId);
  }

  if (foreignMatchFound) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.TenantMismatch,
        'CRITICAL',
        'links',
        'Cross-tenant customer reference detected and denied (foreign identifier suppressed).',
      ),
    ]);
  }

  if (tenantMatches.length === 0) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.UnresolvedReference,
        'ERROR',
        'rawCustomerId',
        'Customer reference does not resolve to any tenant-scoped PartyRoleReference.',
      ),
    ]);
  }

  if (partyIds.size > 1) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.AmbiguousMultiPartyLink,
        'CRITICAL',
        'links',
        'Customer reference ambiguously maps to multiple Party records; automatic merge forbidden.',
      ),
    ]);
  }

  if (tenantMatches.length > 1 || linkIds.size !== tenantMatches.length) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.DuplicateReference,
        'ERROR',
        'links',
        'Duplicate customer PartyRoleReference entries detected for the same identifier.',
      ),
    ]);
  }

  const matched = tenantMatches[0];
  return okResult({
    customerId: matched.customerId,
    p3CustomerId: adaptCustomerIdForP3(matched.customerId),
    partyId: matched.partyId,
    tenantId: matched.tenantId,
    linkId: matched.linkId,
    isAutoMerged: false,
    isRelationshipLifecycleAuthority: false,
  });
}

// ---------------------------------------------------------------------------
// 2. P4.3 SupplierId <-> P5 PartyRoleReference Compatibility Validator
// ---------------------------------------------------------------------------

/**
 * Validates that a canonical P4.3 `SupplierId` maps 1:1 to a single tenant-scoped
 * P5 `PartyRoleReference(roleKind: 'supplier')`. Preserves P4.3 ownership of
 * `SupplierId` and rejects cross-tenant, unresolved, duplicate, or ambiguous
 * multi-Party claims without silently merging or reassigning identity.
 */
export function validateSupplierPartyLinkCompatibility(
  supplierId: SupplierId,
  partyRoleRefs: readonly PartyRoleReference[],
  tenantContext: TenantContext,
  actor: AuthPrincipal,
): P5CrossDomainCompatResult<VerifiedSupplierLink> {
  const findings: P5CrossDomainCompatFinding[] = [];
  if (!validateTenantAndActor(tenantContext, actor, findings)) {
    return failResult(findings);
  }
  if (!isSafeId(supplierId)) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidIdentifier,
        'ERROR',
        'supplierId',
        'P4.3 SupplierId must be a valid bounded identifier.',
      ),
    ]);
  }
  if (!Array.isArray(partyRoleRefs)) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.MalformedInput,
        'CRITICAL',
        'partyRoleRefs',
        'PartyRoleReference collection must be an array.',
      ),
    ]);
  }
  if (partyRoleRefs.length > MAX_COMPAT_COLLECTION_SIZE) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.CollectionLimitExceeded,
        'ERROR',
        'partyRoleRefs',
        `PartyRoleReference collection exceeds cap of ${MAX_COMPAT_COLLECTION_SIZE}.`,
      ),
    ]);
  }

  let foreignMatchFound = false;
  const tenantMatches: Array<Extract<PartyRoleReference, { roleKind: 'supplier' }>> = [];
  const partyIds = new Set<PartyId>();
  const linkIds = new Set<string>();

  for (let i = 0; i < partyRoleRefs.length; i += 1) {
    const ref = partyRoleRefs[i];
    if (hasOwnAccessor(ref)) {
      return failResult([
        makeFinding(
          P5CrossDomainCompatErrorCode.MalformedInput,
          'CRITICAL',
          `partyRoleRefs[${i}]`,
          'Accessor properties are forbidden on PartyRoleReference entries.',
        ),
      ]);
    }
    if (!isPlainObject(ref) || ref.roleKind !== 'supplier') {
      continue;
    }
    if (ref.supplierId !== supplierId) {
      continue;
    }
    if (ref.tenantId !== tenantContext.tenantId) {
      foreignMatchFound = true;
      continue;
    }
    if (!isSafeId(ref.partyId) || !isSafeId(ref.linkId)) {
      return failResult([
        makeFinding(
          P5CrossDomainCompatErrorCode.InvalidIdentifier,
          'ERROR',
          `partyRoleRefs[${i}]`,
          'Matched supplier PartyRoleReference contains an invalid identifier.',
        ),
      ]);
    }
    tenantMatches.push(ref);
    partyIds.add(ref.partyId);
    linkIds.add(ref.linkId);
  }

  if (foreignMatchFound) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.TenantMismatch,
        'CRITICAL',
        'partyRoleRefs',
        'Cross-tenant supplier reference detected and denied (foreign identifier suppressed).',
      ),
    ]);
  }

  if (tenantMatches.length === 0) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.UnresolvedReference,
        'ERROR',
        'supplierId',
        'SupplierId does not resolve to any tenant-scoped PartyRoleReference.',
      ),
    ]);
  }

  if (partyIds.size > 1) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.AmbiguousMultiPartyLink,
        'CRITICAL',
        'partyRoleRefs',
        'SupplierId ambiguously maps to multiple Party records; identity transfer forbidden.',
      ),
    ]);
  }

  if (tenantMatches.length > 1 || linkIds.size !== tenantMatches.length) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.DuplicateReference,
        'ERROR',
        'partyRoleRefs',
        'Duplicate supplier PartyRoleReference entries detected for the same SupplierId.',
      ),
    ]);
  }

  const matched = tenantMatches[0];
  return okResult({
    supplierId: matched.supplierId,
    partyId: matched.partyId,
    tenantId: matched.tenantId,
    linkId: matched.linkId,
    isSupplierIdAuthorityOwner: 'P4.3',
    isAutoMerged: false,
    isRelationshipLifecycleAuthority: false,
  });
}

// ---------------------------------------------------------------------------
// 3. Canonical SyncEnvelope<TPayload> Parity Verifier (P4 / P5 / P5.16)
// ---------------------------------------------------------------------------

/**
 * Verifies cross-domain parity for any envelope conforming to canonical
 * `SyncEnvelope<TPayload>` (`src/shared/events.ts`), including P4
 * `ProcurementSyncEnvelope`, P5 `PartyIdentitySyncEnvelope`, and P5.16
 * `SyncEnvelope<PartySyncPayload>`.
 */
export function verifyCrossDomainSyncEnvelopeParity(
  envelope: SyncEnvelope<unknown>,
  expectedDomain: DomainId,
): P5CrossDomainCompatResult<SyncEnvelopeParityAssessment> {
  const findings: P5CrossDomainCompatFinding[] = [];
  if (!isPlainObject(envelope) || hasOwnAccessor(envelope)) {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.MalformedInput,
        'CRITICAL',
        'envelope',
        'SyncEnvelope must be a plain data object without accessor properties.',
      ),
    ]);
  }

  if (!VALID_NO_AI_DOMAINS.has(expectedDomain) || envelope.domain !== expectedDomain) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncDomain,
        'CRITICAL',
        'envelope.domain',
        'SyncEnvelope domain does not match expected NO_AI governance domain.',
      ),
    );
  }

  const manifest = DOMAIN_MANIFESTS.find((entry) => entry.id === expectedDomain);
  if (!manifest || manifest.aiGovernance.level !== AiAuthorityLevel.None) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AiAuthorityForbidden,
        'CRITICAL',
        'envelope.domain',
        'Target domain manifest must enforce AiAuthorityLevel.None for sync envelopes.',
      ),
    );
  }

  if (
    envelope.originDatabase !== DatabaseRole.Offline ||
    envelope.targetDatabase !== DatabaseRole.Authoritative
  ) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncDatabaseRole,
        'CRITICAL',
        'envelope',
        'SyncEnvelope must flow strictly from DatabaseRole.Offline to DatabaseRole.Authoritative.',
      ),
    );
  }

  if (
    !isSafeId(envelope.operationId) ||
    !isSafeId(envelope.idempotencyKey) ||
    !isSafeId(envelope.tenantId) ||
    typeof envelope.actionType !== 'string' ||
    envelope.actionType.trim().length === 0
  ) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidIdentifier,
        'ERROR',
        'envelope',
        'SyncEnvelope requires valid operationId, idempotencyKey, tenantId, and actionType.',
      ),
    );
  }

  if (
    typeof envelope.baseVersion !== 'number' ||
    !Number.isSafeInteger(envelope.baseVersion) ||
    envelope.baseVersion < 0
  ) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncVersion,
        'ERROR',
        'envelope.baseVersion',
        'SyncEnvelope baseVersion must be a non-negative safe integer.',
      ),
    );
  }

  if (typeof envelope.clientOccurredAt !== 'string' || !ISO_UTC_PATTERN.test(envelope.clientOccurredAt)) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncTimestamp,
        'ERROR',
        'envelope.clientOccurredAt',
        'SyncEnvelope clientOccurredAt must be strict ISO-8601 UTC.',
      ),
    );
  }

  if (
    typeof envelope.payloadChecksum !== 'string' ||
    !SHA256_LOWER_HEX_PATTERN.test(envelope.payloadChecksum)
  ) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncChecksum,
        'ERROR',
        'envelope.payloadChecksum',
        'SyncEnvelope payloadChecksum must be a lowercase 64-character SHA-256 hex digest.',
      ),
    );
  }

  if (!VALID_CONFLICT_POLICIES.has(envelope.conflictPolicy)) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncConflictPolicy,
        'CRITICAL',
        'envelope.conflictPolicy',
        'SyncEnvelope conflictPolicy must be a canonical SyncConflictPolicy member.',
      ),
    );
  }

  if (!VALID_SYNC_STATES.has(envelope.state)) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidSyncState,
        'ERROR',
        'envelope.state',
        'SyncEnvelope state must be a canonical SyncOperationState member.',
      ),
    );
  }

  if (findings.length > 0) {
    return failResult(findings);
  }

  return okResult({
    domain: envelope.domain,
    operationId: envelope.operationId,
    idempotencyKey: envelope.idempotencyKey,
    originDatabase: envelope.originDatabase,
    targetDatabase: envelope.targetDatabase,
    conflictPolicy: envelope.conflictPolicy,
    state: envelope.state,
    aiAuthorityLevel: manifest!.aiGovernance.level,
    payloadChecksum: envelope.payloadChecksum,
    isSyncEnvelopeCanonical: true,
    isDurableIdempotency: false,
  });
}

// ---------------------------------------------------------------------------
// 4. BigInt Paisa Monetary Precision Preservation Check
// ---------------------------------------------------------------------------

/**
 * Verifies exact BigInt paisa precision across P3/P4/P5 boundaries.
 * Rejects floating-point numbers and decimal strings exceeding 2 decimal places.
 */
export function verifyBigIntPaisaCompatibility(
  amount: PaisaAmount | string,
): P5CrossDomainCompatResult<PaisaCompatibilityAssessment> {
  if (typeof amount === 'bigint') {
    return okResult({
      amount,
      exactIntegerString: amount.toString(),
      isBigIntPreserved: true,
      isFloatingPointUsed: false,
    });
  }
  if (typeof amount !== 'string') {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidPaisaPrecision,
        'CRITICAL',
        'amount',
        'Monetary value must be a bigint PaisaAmount or exact decimal string; floats are rejected.',
      ),
    ]);
  }
  try {
    const parsed = parsePaisaFromMajor(amount);
    return okResult({
      amount: parsed,
      exactIntegerString: parsed.toString(),
      isBigIntPreserved: true,
      isFloatingPointUsed: false,
    });
  } catch {
    return failResult([
      makeFinding(
        P5CrossDomainCompatErrorCode.InvalidPaisaPrecision,
        'ERROR',
        'amount',
        'Monetary string failed strict paisa precision parsing (max 2 decimal places).',
      ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// 5. Programmatic Cross-Domain Authority Inventory Verifier
// ---------------------------------------------------------------------------

/**
 * Programmatically verifies parity across canonical domain manifests (`NO_AI`
 * vs `AdvisoryOnly`), the 4-member `EvidenceCompletenessState` vocabulary,
 * provisional permission prefixes, `aiAllowed === false` across all Session 17
 * action rules, and preserved `rolePermissionMatrixVerified: false`.
 */
export function verifyCrossDomainAuthorityInventory(): P5CrossDomainCompatResult<CrossDomainAuthorityInventoryReport> {
  const findings: P5CrossDomainCompatFinding[] = [];

  const noAiDomains: DomainId[] = [
    DomainId.CoreDistribution,
    DomainId.DigitalOperations,
    DomainId.ControlReliability,
  ];
  const advisoryDomains: DomainId[] = [
    DomainId.CommercialIntelligence,
    DomainId.OperationalIntelligence,
  ];

  let allManifestsVerified = true;
  for (let i = 0; i < noAiDomains.length; i += 1) {
    const manifest = getDomainManifest(noAiDomains[i]);
    if (manifest.aiGovernance.level !== AiAuthorityLevel.None || manifest.aiGovernance.canMutateLedger !== false) {
      allManifestsVerified = false;
      findings.push(
        makeFinding(
          P5CrossDomainCompatErrorCode.AuthorityInventoryDrift,
          'CRITICAL',
          `domains.${noAiDomains[i]}`,
          'Core/Digital/Control domain manifest drifted from NO_AI governance.',
        ),
      );
    }
  }
  for (let i = 0; i < advisoryDomains.length; i += 1) {
    const manifest = getDomainManifest(advisoryDomains[i]);
    if (
      manifest.aiGovernance.level !== AiAuthorityLevel.AdvisoryOnly ||
      manifest.aiGovernance.canMutateLedger !== false ||
      manifest.aiGovernance.requiresHumanConfirmation !== true
    ) {
      allManifestsVerified = false;
      findings.push(
        makeFinding(
          P5CrossDomainCompatErrorCode.AuthorityInventoryDrift,
          'CRITICAL',
          `domains.${advisoryDomains[i]}`,
          'Intelligence domain manifest drifted from AdvisoryOnly governance.',
        ),
      );
    }
  }

  const completenessStatesVerified =
    PARTY_EVIDENCE_COMPLETENESS_STATES.length === EXPECTED_COMPLETENESS_STATES.length &&
    EXPECTED_COMPLETENESS_STATES.every((state, idx) => PARTY_EVIDENCE_COMPLETENESS_STATES[idx] === state);
  if (!completenessStatesVerified) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AuthorityInventoryDrift,
        'CRITICAL',
        'PARTY_EVIDENCE_COMPLETENESS_STATES',
        'P5 completeness states drifted from canonical 4-member EvidenceCompletenessState vocabulary.',
      ),
    );
  }

  const partyPrefixOk = Object.values(PARTY_PROVISIONAL_PERMISSIONS).every((perm) =>
    perm.startsWith(`${DomainId.CoreDistribution}:party:`),
  );
  const supplierPrefixOk = Object.values(SUPPLIER_PROVISIONAL_PERMISSIONS).every((perm) =>
    perm.startsWith(`${DomainId.CoreDistribution}:procurement:supplier:`),
  );
  const customerPrefixOk = Object.values(CUSTOMER_PROVISIONAL_PERMISSIONS).every((perm) =>
    perm.startsWith(`${DomainId.CoreDistribution}:customer:`),
  );

  const actionRules = Object.values(PARTY_PROVISIONAL_ACTION_RULES);
  const rulePrefixesOk = actionRules.every((rule) => {
    const prefix = NAMESPACE_PREFIX_BY_RULE[rule.namespace];
    return typeof prefix === 'string' && rule.requiredPermission.startsWith(prefix);
  });
  const allActionRulesDisallowAi = actionRules.every((rule) => rule.aiAllowed === false);

  const provisionalPermissionPrefixesVerified =
    partyPrefixOk && supplierPrefixOk && customerPrefixOk && rulePrefixesOk;
  if (!provisionalPermissionPrefixesVerified) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AuthorityInventoryDrift,
        'CRITICAL',
        'provisionalPermissions',
        'Provisional permission namespace prefixes drifted from canonical boundaries.',
      ),
    );
  }
  if (!allActionRulesDisallowAi) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AiAuthorityForbidden,
        'CRITICAL',
        'PARTY_PROVISIONAL_ACTION_RULES',
        'One or more P5 action rules failed to enforce aiAllowed === false.',
      ),
    );
  }

  if (P5_CROSS_DOMAIN_COMPAT_NON_CLAIMS.rolePermissionMatrixVerified !== false) {
    findings.push(
      makeFinding(
        P5CrossDomainCompatErrorCode.AuthorityInventoryDrift,
        'CRITICAL',
        'nonClaims.rolePermissionMatrixVerified',
        'rolePermissionMatrixVerified must remain false until owner ratification (OD-10 / P5-OD-01).',
      ),
    );
  }

  if (findings.length > 0) {
    return failResult(findings);
  }

  return okResult({
    allManifestsVerified,
    noAiDomainsVerified: noAiDomains,
    advisoryDomainsVerified: advisoryDomains,
    completenessStatesVerified,
    provisionalPermissionPrefixesVerified,
    provisionalActionRuleCount: actionRules.length,
    rolePermissionMatrixVerified: false,
    allActionRulesDisallowAi,
    preservedBlockerCount: P5_CROSS_DOMAIN_PRESERVED_BLOCKERS.length,
  });
}
