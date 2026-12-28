/**
 * DISTROVA — P6.16: Offline Sales, Retry Safety & Synchronization Reliability.
 *
 * Module Version: `p6.16.v1`
 *
 * CRITICAL AUTHORITY & INFRASTRUCTURE BOUNDARY (VERIFIED):
 * - Provides a strict, versioned offline command envelope, descriptor-first
 *   hostile-input validation, canonical payload hashing, deterministic replay
 *   and duplicate detection, explicit conflict classification (zero implicit
 *   last-write-wins), server-verified tenant/actor authority enforcement,
 *   NO_AI gating, audit-evidence emission, and a fail-closed persistence port.
 * - Reuses P6.02 (`P6_OWNER_DECISION_REGISTER`, `SALES_PROVISIONAL_PERMISSIONS`),
 *   P6.07 (`TransactionalUnitOfWork`, `createCanonicalLockKey`,
 *   `sortAndDedupeCanonicalLocks`), `src/shared/constants.ts`
 *   (`AiAuthorityLevel`, `DomainId`, `QUANTITY_SCALE`),
 *   `src/shared/inventory.ts` (`MAX_INVENTORY_SCALED_QUANTITY`), and
 *   `src/shared/security.ts` (`ActorKind`, `evaluateGovernanceGuard`).
 * - NEVER mutates inventory, reservations, customer ledger, credit exposure,
 *   invoices, taxes, credit notes, or payments.
 * - NEVER trusts client-supplied tenant, actor, timestamp, price, discount,
 *   credit-override, tax, invoice-number, or owner-ratification claims.
 * - NEVER treats an in-memory Map as durable idempotency. Default persistence
 *   adapter fails closed (`persistence_unavailable`).
 * - Live PostgreSQL ACID (`RC-DB-01`, `P2.4`), durable cross-process
 *   idempotency (`RC-IDEM-01`), persisted audit sink (`NO_PERSISTED_AUDIT_SINK`),
 *   and owner policy gate `P6-OD-10` remain UNRESOLVED.
 */

import type { ProductId } from '../../src/shared/catalogue.ts';
import type { UnitId } from '../../src/shared/catalogueTaxonomy.ts';
import {
  AiAuthorityLevel,
  DomainId,
  QUANTITY_SCALE,
} from '../../src/shared/constants.ts';
import {
  SUPPORTED_COST_CURRENCY,
  type SupportedCostCurrency,
} from '../../src/shared/costEvidenceContracts.ts';
import { MAX_INVENTORY_SCALED_QUANTITY } from '../../src/shared/inventory.ts';
import type { CustomerId } from '../../src/shared/partyIdentityContracts.ts';
import type { CustomerRelationshipId } from '../../src/shared/relationshipLifecycleArchitectureContracts.ts';
import {
  P6_OWNER_DECISION_REGISTER,
  SALES_PROVISIONAL_PERMISSIONS,
  type P6OwnerDecisionId,
  type SalesOrderId,
  type SalesOrderLineId,
} from '../../src/shared/salesOrderContracts.ts';
import {
  ActorKind,
  evaluateGovernanceGuard,
  type ActorId,
  type AuthPrincipal,
  type PermissionCode,
  type TenantContext,
  type TenantId,
} from '../../src/shared/security.ts';
import type { WarehouseId } from '../../src/shared/warehouse.ts';
import {
  createCanonicalLockKey,
  sortAndDedupeCanonicalLocks,
  type CanonicalLockKey,
  type TransactionalUnitOfWork,
  type UnitOfWorkAtomicityClaim,
  type UnitOfWorkDriverKind,
} from '../db/unitOfWork.ts';

export const OFFLINE_SYNC_VERSION = 'p6.16.v1' as const;
export const OFFLINE_SYNC_INTEGRITY_ALGORITHM = 'canonical-json-fnv1a64x2' as const;
export const OFFLINE_SYNC_QUANTITY_SCALE = QUANTITY_SCALE;

export const SUPPORTED_OFFLINE_SCHEMA_VERSIONS = Object.freeze(['sales.offline.v1'] as const);
export type SupportedOfflineSchemaVersion = (typeof SUPPORTED_OFFLINE_SCHEMA_VERSIONS)[number];

export const SUPPORTED_OFFLINE_COMMAND_TYPES = Object.freeze([
  'sales_order.create_draft',
  'sales_order.amend_draft',
  'sales_order.submit_provisional',
] as const);
export type SupportedOfflineCommandType = (typeof SUPPORTED_OFFLINE_COMMAND_TYPES)[number];

export const MAX_OFFLINE_PAYLOAD_BYTES = 16_384;
export const MAX_OFFLINE_LINES = 100;
export const MAX_OFFLINE_DEPENDENCIES = 32;
const MAX_ID_LENGTH = 128;
const MAX_REASON_LENGTH = 512;
const MAX_SCAN_DEPTH = 12;
const MAX_SCAN_NODES = 10_000;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const STRICT_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const DIGEST_HEX_PATTERN = /^[a-f0-9]{32}$/;

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Keys that offline clients may NEVER supply inside command payloads because
 * pricing, discounts, credit limits, stock, taxes, numbering, approvals, and
 * tenant/actor identity are exclusively server-authoritative.
 */
const FORBIDDEN_CLIENT_OVERRIDE_KEYS: ReadonlySet<string> = new Set([
  'unitpricepaisa',
  'unitlistpricepaisa',
  'unitnetpricepaisa',
  'overrideprice',
  'priceoverride',
  'discountamountpaisa',
  'discountbps',
  'discountrate',
  'discountoverride',
  'creditlimitpaisa',
  'creditoverride',
  'taxamountpaisa',
  'taxrate',
  'grandtotalpaisa',
  'finalinvoicenumber',
  'assignedinvoicenumber',
  'stockdelta',
  'reservedqty',
  'ledgerentry',
  'isapproved',
  'approvedbyactorid',
  'ownerratificationclaim',
  'tenantid',
  'actorid',
  'actorkind',
  'permissions',
  'roleids',
]);

const FORBIDDEN_DIRECT_MUTATION_PREFIXES: readonly string[] = Object.freeze([
  'inventory.',
  'reservation.',
  'stock.',
  'ledger.',
  'credit.',
  'payment.',
  'ar.',
  'invoice.',
  'tax.',
  'credit_note.',
  'gl.',
  'ap.',
  'refund.',
]);

const ALLOWED_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'envelopeVersion',
  'schemaVersion',
  'commandId',
  'idempotencyKey',
  'deviceId',
  'deviceSequence',
  'correlationId',
  'commandType',
  'claimedTenantId',
  'claimedActorId',
  'claimedActorKind',
  'customerId',
  'customerRelationshipId',
  'salesOrderId',
  'warehouseId',
  'currency',
  'expectedBusinessVersion',
  'clientCreatedAtIso',
  'dependencyCommandIds',
  'payload',
  'payloadHash',
  'syncMetadata',
]);

const ALLOWED_SYNC_META_KEYS: ReadonlySet<string> = new Set([
  'attemptNumber',
  'originChannel',
  'appVersion',
  'offlineQueueId',
]);

const ALLOWED_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'notes',
  'requestedDeliveryDateIso',
  'lines',
  'amendReason',
]);

const ALLOWED_LINE_KEYS: ReadonlySet<string> = new Set([
  'salesOrderLineId',
  'productId',
  'baseUnitId',
  'requestedQty',
]);

// ---------------------------------------------------------------------------
// 1. Public Contracts & Classification Types
// ---------------------------------------------------------------------------

export type OfflineSyncConflictOutcome =
  | 'accepted_provisional_staged'
  | 'duplicate_command'
  | 'payload_mismatch'
  | 'missing_dependency'
  | 'out_of_order_command'
  | 'stale_business_version'
  | 'tenant_mismatch'
  | 'unsupported_schema'
  | 'policy_or_auth_rejected'
  | 'persistence_unavailable'
  | 'ambiguous_transaction_outcome';

export type OfflineSyncReasonCode =
  | 'STAGED_PENDING_SERVER_REVALIDATION'
  | 'EXACT_DUPLICATE_REPLAY'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'MISSING_DEPENDENCY'
  | 'OUT_OF_ORDER_SEQUENCE'
  | 'STALE_BUSINESS_VERSION'
  | 'TENANT_MISMATCH'
  | 'UNVERIFIED_TENANT_CONTEXT'
  | 'FORGED_AUTHORITY_CLAIM'
  | 'AI_ACTOR_FORBIDDEN'
  | 'PERMISSION_DENIED'
  | 'UNSUPPORTED_SCHEMA'
  | 'INVALID_INPUT'
  | 'UNSAFE_OBJECT_STRUCTURE'
  | 'PAYLOAD_TOO_LARGE'
  | 'FLOAT_NUMBER_FORBIDDEN'
  | 'INVALID_PAYLOAD_HASH'
  | 'UNAUTHORIZED_COMMERCIAL_OVERRIDE'
  | 'DIRECT_MUTATION_FORBIDDEN'
  | 'DUPLICATE_LINE_REFERENCE'
  | 'CURRENCY_UNSUPPORTED'
  | 'PERSISTENCE_UNAVAILABLE'
  | 'AMBIGUOUS_COMMIT_OUTCOME'
  | 'POLICY_GATE_UNRESOLVED'
  | 'SNAPSHOT_INTEGRITY_MISMATCH';

export type OfflineSyncRecoveryAction =
  | 'route_to_authorized_p6_boundary'
  | 'none_safe_to_ignore'
  | 'manual_reconciliation_required'
  | 'wait_for_dependency_and_resubmit'
  | 'resync_device_sequence'
  | 'retry_when_persistence_available';

export interface OfflineSyncDiagnostic {
  readonly code: OfflineSyncReasonCode;
  readonly severity: 'blocking' | 'warning' | 'info';
  readonly path: string;
  readonly message: string;
}

export interface OfflineOrderLinePayload {
  readonly salesOrderLineId: SalesOrderLineId;
  readonly productId: ProductId;
  readonly baseUnitId: UnitId;
  /** Exact scaled quantity (`QUANTITY_SCALE = 1000`). Must be positive BigInt. */
  readonly requestedQty: bigint;
}

export interface OfflineSalesCommandPayload {
  readonly lines: readonly OfflineOrderLinePayload[];
  readonly notes: string | null;
  readonly requestedDeliveryDateIso: string | null;
  readonly amendReason: string | null;
}

export interface OfflineSyncMetadata {
  readonly attemptNumber: number;
  readonly originChannel: 'offline_field' | 'pos_offline';
  readonly appVersion: string;
  readonly offlineQueueId: string | null;
}

export interface OfflineCommandEnvelope {
  readonly envelopeVersion: typeof OFFLINE_SYNC_VERSION;
  readonly schemaVersion: SupportedOfflineSchemaVersion;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly deviceId: string;
  readonly deviceSequence: number;
  readonly correlationId: string;
  readonly commandType: SupportedOfflineCommandType;
  /** Informational claim ONLY — validated against verified server TenantContext. */
  readonly claimedTenantId: TenantId | null;
  /** Informational claim ONLY — validated against verified server AuthPrincipal. */
  readonly claimedActorId: ActorId | null;
  /** Informational claim ONLY — validated against verified server AuthPrincipal. */
  readonly claimedActorKind: ActorKind | null;
  readonly customerId: CustomerId;
  readonly customerRelationshipId: CustomerRelationshipId;
  readonly salesOrderId: SalesOrderId;
  readonly warehouseId: WarehouseId;
  readonly currency: SupportedCostCurrency;
  /** Must be `null` for `sales_order.create_draft`, non-negative integer otherwise. */
  readonly expectedBusinessVersion: number | null;
  /** Informational ONLY — NEVER used for ordering, auth, or conflict resolution. */
  readonly clientCreatedAtIso: string;
  readonly dependencyCommandIds: readonly string[];
  readonly payload: OfflineSalesCommandPayload;
  readonly payloadHash: string;
  readonly syncMetadata: OfflineSyncMetadata;
}

export interface OfflineCommandValidationResult {
  readonly valid: boolean;
  readonly outcome: OfflineSyncConflictOutcome | null;
  readonly payloadHashComputed: string | null;
  readonly payloadByteLength: number;
  readonly diagnostics: readonly OfflineSyncDiagnostic[];
}

export interface OfflineSyncReceipt {
  readonly version: typeof OFFLINE_SYNC_VERSION;
  readonly integrityAlgorithm: typeof OFFLINE_SYNC_INTEGRITY_ALGORITHM;
  readonly integrityDigest: string;
  readonly tenantId: TenantId;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly deviceId: string;
  readonly deviceSequence: number;
  readonly salesOrderId: SalesOrderId;
  readonly commandType: SupportedOfflineCommandType;
  readonly payloadHash: string;
  readonly outcome: Exclude<OfflineSyncConflictOutcome, 'persistence_unavailable'>;
  readonly reasonCode: OfflineSyncReasonCode;
  readonly recoveryAction: OfflineSyncRecoveryAction;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly serverReceivedAtIso: string;
  /** Client timestamp stored strictly as informational metadata. */
  readonly clientCreatedAtIsoInformational: string;
  readonly businessVersionExpected: number | null;
  readonly isAmbiguous: boolean;
  readonly isDurable: boolean;
  readonly realPostgresVerified: false;
}

export type RecordOfflineReceiptOutcome =
  | { readonly status: 'recorded'; readonly receipt: OfflineSyncReceipt }
  | { readonly status: 'duplicate_existing'; readonly receipt: OfflineSyncReceipt }
  | { readonly status: 'payload_conflict'; readonly receipt: OfflineSyncReceipt }
  | { readonly status: 'ambiguous_outcome'; readonly receipt: OfflineSyncReceipt | null; readonly message: string }
  | { readonly status: 'persistence_unavailable'; readonly message: string };

export interface RecordOfflineReceiptInput {
  readonly tenantId: TenantId;
  readonly receipt: OfflineSyncReceipt;
}

export interface OfflineSyncPersistencePort {
  readonly isDurable: boolean;
  readonly adapterKind: 'unavailable_default' | 'controlled_test_double' | 'postgres_adapter';
  readonly realPostgresVerified: false;
  lookupReceiptByIdempotencyKey(
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<OfflineSyncReceipt | null>;
  lookupReceiptByCommandId(
    tenantId: TenantId,
    commandId: string,
  ): Promise<OfflineSyncReceipt | null>;
  getNextExpectedDeviceSequence(
    tenantId: TenantId,
    deviceId: string,
  ): Promise<number>;
  checkDependenciesCommitted(
    tenantId: TenantId,
    dependencyCommandIds: readonly string[],
  ): Promise<{ readonly missingIds: readonly string[] }>;
  getCurrentBusinessVersion(
    tenantId: TenantId,
    salesOrderId: SalesOrderId,
  ): Promise<number | null>;
  recordReceiptAtomic(
    input: RecordOfflineReceiptInput,
  ): Promise<RecordOfflineReceiptOutcome>;
}

export interface OfflineSyncAuditEvent {
  readonly eventType: 'offline_sync_evaluated';
  readonly tenantId: TenantId;
  readonly actorId: ActorId;
  readonly actorKind: ActorKind;
  readonly commandId: string | null;
  readonly idempotencyKey: string | null;
  readonly deviceId: string | null;
  readonly deviceSequence: number | null;
  readonly payloadHash: string | null;
  readonly serverReceivedAtIso: string;
  readonly clientCreatedAtIsoInformational: string | null;
  readonly outcome: OfflineSyncConflictOutcome;
  readonly reasonCode: OfflineSyncReasonCode;
  readonly recoveryAction: OfflineSyncRecoveryAction;
  readonly isPersisted: false;
}

export interface ProcessOfflineCommandInput {
  readonly envelope: unknown;
  readonly principal: AuthPrincipal;
  readonly tenantContext: TenantContext;
  /** Explicit server clock supplied by caller/host for determinism (no implicit system clock read). */
  readonly serverReceivedAtIso: string;
}

export interface OfflineSyncResult {
  readonly ok: boolean;
  readonly outcome: OfflineSyncConflictOutcome;
  readonly reasonCode: OfflineSyncReasonCode;
  readonly recoveryAction: OfflineSyncRecoveryAction;
  readonly routingDecision: 'staged_pending_p6_revalidation' | 'none';
  readonly receipt: OfflineSyncReceipt | null;
  readonly auditEvent: OfflineSyncAuditEvent;
  readonly diagnostics: readonly OfflineSyncDiagnostic[];
  readonly canonicalLockOrder: readonly CanonicalLockKey[];
  readonly blockedPolicyGates: readonly P6OwnerDecisionId[];
  readonly missingDependencyIds: readonly string[];
  readonly expectedDeviceSequence: number | null;
  readonly currentBusinessVersion: number | null;
  readonly clientTimestampUsedForOrdering: false;
  readonly clientTimestampUsedForAuth: false;
  readonly businessStateMutated: false;
  readonly inventoryMutated: false;
  readonly ledgerMutated: false;
  readonly invoiceFinalized: false;
  readonly taxComputed: false;
  readonly paymentPosted: false;
  readonly autoRetried: false;
  readonly implicitLastWriteWins: false;
  readonly realPostgresVerified: false;
  readonly isProductionReady: false;
  readonly driverKind: UnitOfWorkDriverKind | 'none';
  readonly atomicityClaim: UnitOfWorkAtomicityClaim | 'none_no_database';
  readonly persistenceAdapterKind: OfflineSyncPersistencePort['adapterKind'];
}

export interface OfflineSyncRecoveryReport {
  readonly tenantId: TenantId;
  readonly commandId: string;
  readonly idempotencyKey: string;
  readonly status:
    | 'committed_receipt_found'
    | 'missing_durable_receipt_fail_closed'
    | 'ambiguous_receipt_manual_review'
    | 'persistence_unavailable';
  readonly safeToAutoRetry: false;
  readonly receipt: OfflineSyncReceipt | null;
  readonly realPostgresVerified: false;
}

export interface ReceiptVerificationResult {
  readonly valid: boolean;
  readonly version: string | null;
  readonly diagnostics: readonly OfflineSyncDiagnostic[];
}

// ---------------------------------------------------------------------------
// 2. Internal Pure Helpers (Zero Non-Deterministic APIs)
// ---------------------------------------------------------------------------

function utf16Compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const obj = value as unknown as object;
  if (seen.has(obj)) return value;
  seen.add(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidTrimmedId(raw: unknown, maxLen = MAX_ID_LENGTH): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim().length > 0 &&
    raw === raw.trim() &&
    raw.length <= maxLen &&
    !CONTROL_CHAR_PATTERN.test(raw)
  );
}

function isValidIsoUtc(iso: unknown): iso is string {
  if (typeof iso !== 'string' || !STRICT_ISO_UTC_PATTERN.test(iso)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(iso);
  if (!match) return false;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = Number.parseInt(match[6], 10);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day >= 1 && day <= daysInMonth;
}

function diag(
  code: OfflineSyncReasonCode,
  severity: OfflineSyncDiagnostic['severity'],
  path: string,
  message: string,
): OfflineSyncDiagnostic {
  return Object.freeze({ code, severity, path, message });
}

function measureUtf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function scanHostileObject(
  value: unknown,
  path: string,
  diagnostics: OfflineSyncDiagnostic[],
  seen = new WeakSet<object>(),
  depth = 0,
  counter = { count: 0 },
): void {
  if (depth > MAX_SCAN_DEPTH) {
    diagnostics.push(
      diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Object nesting exceeds safe depth.'),
    );
    return;
  }
  counter.count += 1;
  if (counter.count > MAX_SCAN_NODES) {
    diagnostics.push(
      diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Object graph exceeds safe node bound.'),
    );
    return;
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'bigint') {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      diagnostics.push(
        diag(
          'FLOAT_NUMBER_FORBIDDEN',
          'blocking',
          path,
          'Floating-point, NaN, or infinite numbers are forbidden in offline sync payloads.',
        ),
      );
    }
    return;
  }
  if (typeof value === 'undefined') {
    return;
  }
  if (typeof value !== 'object') {
    diagnostics.push(
      diag(
        'UNSAFE_OBJECT_STRUCTURE',
        'blocking',
        path,
        `Unsupported value type "${typeof value}" rejected.`,
      ),
    );
    return;
  }
  if (seen.has(value)) {
    diagnostics.push(
      diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', path, 'Circular object reference rejected.'),
    );
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (!desc || desc.get || desc.set) {
        diagnostics.push(
          diag(
            'UNSAFE_OBJECT_STRUCTURE',
            'blocking',
            `${path}[${i}]`,
            'Sparse or accessor array elements are rejected.',
          ),
        );
        return;
      }
      scanHostileObject(desc.value, `${path}[${i}]`, diagnostics, seen, depth + 1, counter);
    }
    return;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(
      diag(
        'UNSAFE_OBJECT_STRUCTURE',
        'blocking',
        path,
        'Only plain data objects and arrays are accepted.',
      ),
    );
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      diagnostics.push(
        diag(
          'UNSAFE_OBJECT_STRUCTURE',
          'blocking',
          path,
          `Forbidden key "${String(key)}" rejected.`,
        ),
      );
      return;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || desc.get || desc.set) {
      diagnostics.push(
        diag(
          'UNSAFE_OBJECT_STRUCTURE',
          'blocking',
          `${path}.${key}`,
          'Accessor properties are rejected.',
        ),
      );
      return;
    }
    scanHostileObject(desc.value, `${path}.${key}`, diagnostics, seen, depth + 1, counter);
  }
}

function scanForbiddenOverrideKeys(
  value: unknown,
  path: string,
  diagnostics: OfflineSyncDiagnostic[],
  seen = new WeakSet<object>(),
): void {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (desc && !desc.get && !desc.set) {
        scanForbiddenOverrideKeys(desc.value, `${path}[${i}]`, diagnostics, seen);
      }
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CLIENT_OVERRIDE_KEYS.has(key.toLowerCase())) {
      diagnostics.push(
        diag(
          'UNAUTHORIZED_COMMERCIAL_OVERRIDE',
          'blocking',
          `${path}.${key}`,
          `Client payload cannot supply authoritative field "${key}".`,
        ),
      );
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc && !desc.get && !desc.set) {
      scanForbiddenOverrideKeys(desc.value, `${path}.${key}`, diagnostics, seen);
    }
  }
}

function canonicalJsonStringify(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'bigint') {
    return `{"$bigint":${JSON.stringify(value.toString())}}`;
  }
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJsonStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort(utf16Compare);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(',')}}`;
}

function computeCanonicalDigest(payload: unknown): string {
  const text = canonicalJsonStringify(payload);
  const MASK_64 = 0xffffffffffffffffn;
  const PRIME_64 = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  for (let i = 0; i < text.length; i += 1) {
    const code = BigInt(text.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * PRIME_64) & MASK_64;
    h2 ^= code ^ BigInt((i + 1) & 0xff);
    h2 = (h2 * PRIME_64) & MASK_64;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

export function computeCanonicalPayloadHash(payload: unknown): string {
  const diagnostics: OfflineSyncDiagnostic[] = [];
  scanHostileObject(payload, 'payload', diagnostics);
  if (diagnostics.length > 0) {
    throw new Error(`Cannot hash unsafe payload: ${diagnostics[0].code} (${diagnostics[0].message})`);
  }
  return computeCanonicalDigest(payload);
}

function requiredPermissionForCommand(commandType: SupportedOfflineCommandType): PermissionCode {
  if (commandType === 'sales_order.create_draft' || commandType === 'sales_order.amend_draft') {
    return SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK;
  }
  return SALES_PROVISIONAL_PERMISSIONS.ORDER_BOOK;
}

function collectBlockedPolicyGates(): readonly P6OwnerDecisionId[] {
  const gates: P6OwnerDecisionId[] = [];
  for (const id of ['P6-OD-02', 'P6-OD-03', 'P6-OD-09', 'P6-OD-10'] as const) {
    if (P6_OWNER_DECISION_REGISTER[id]?.status === 'UNRESOLVED_POLICY_REQUIRED') {
      gates.push(id);
    }
  }
  return Object.freeze(gates);
}

function isDirectMutationCommandType(commandType: string): boolean {
  const lower = commandType.toLowerCase();
  return FORBIDDEN_DIRECT_MUTATION_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function buildUnsignedReceipt(receipt: Omit<OfflineSyncReceipt, 'integrityDigest'>): Omit<OfflineSyncReceipt, 'integrityDigest'> {
  return {
    version: receipt.version,
    integrityAlgorithm: receipt.integrityAlgorithm,
    tenantId: receipt.tenantId,
    commandId: receipt.commandId,
    idempotencyKey: receipt.idempotencyKey,
    deviceId: receipt.deviceId,
    deviceSequence: receipt.deviceSequence,
    salesOrderId: receipt.salesOrderId,
    commandType: receipt.commandType,
    payloadHash: receipt.payloadHash,
    outcome: receipt.outcome,
    reasonCode: receipt.reasonCode,
    recoveryAction: receipt.recoveryAction,
    actorId: receipt.actorId,
    actorKind: receipt.actorKind,
    serverReceivedAtIso: receipt.serverReceivedAtIso,
    clientCreatedAtIsoInformational: receipt.clientCreatedAtIsoInformational,
    businessVersionExpected: receipt.businessVersionExpected,
    isAmbiguous: receipt.isAmbiguous,
    isDurable: receipt.isDurable,
    realPostgresVerified: false,
  };
}

function createSignedReceipt(
  fields: Omit<OfflineSyncReceipt, 'version' | 'integrityAlgorithm' | 'integrityDigest' | 'realPostgresVerified'>,
): OfflineSyncReceipt {
  const unsigned = buildUnsignedReceipt({
    ...fields,
    version: OFFLINE_SYNC_VERSION,
    integrityAlgorithm: OFFLINE_SYNC_INTEGRITY_ALGORITHM,
    realPostgresVerified: false,
  });
  return deepFreeze({
    ...unsigned,
    integrityDigest: computeCanonicalDigest(unsigned),
  });
}

// ---------------------------------------------------------------------------
// 3. Receipt Integrity Verifier & Canonical Lock Ordering
// ---------------------------------------------------------------------------

export function verifyOfflineSyncReceipt(receipt: unknown): ReceiptVerificationResult {
  const diagnostics: OfflineSyncDiagnostic[] = [];
  scanHostileObject(receipt, 'receipt', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(receipt)) {
    return deepFreeze({
      valid: false,
      version: null,
      diagnostics: diagnostics.length > 0 ? diagnostics : [diag('INVALID_INPUT', 'blocking', 'receipt', 'Receipt must be a plain object.')],
    });
  }
  const version = typeof receipt.version === 'string' ? receipt.version : null;
  if (version !== OFFLINE_SYNC_VERSION) {
    return deepFreeze({
      valid: false,
      version,
      diagnostics: [diag('UNSUPPORTED_SCHEMA', 'blocking', 'receipt.version', 'Unsupported offline sync receipt version.')],
    });
  }
  if (
    receipt.integrityAlgorithm !== OFFLINE_SYNC_INTEGRITY_ALGORITHM ||
    receipt.realPostgresVerified !== false ||
    typeof receipt.integrityDigest !== 'string' ||
    !DIGEST_HEX_PATTERN.test(receipt.integrityDigest)
  ) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'receipt', 'Receipt algorithm, non-claim flag, or digest format invalid.'));
    return deepFreeze({ valid: false, version, diagnostics });
  }
  const unsigned = buildUnsignedReceipt(receipt as unknown as Omit<OfflineSyncReceipt, 'integrityDigest'>);
  if (computeCanonicalDigest(unsigned) !== receipt.integrityDigest) {
    diagnostics.push(diag('SNAPSHOT_INTEGRITY_MISMATCH', 'blocking', 'receipt.integrityDigest', 'Receipt integrity digest mismatch.'));
  }
  return deepFreeze({ valid: diagnostics.length === 0, version, diagnostics });
}

export function buildOfflineSyncLockKeys(params: {
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly salesOrderId: SalesOrderId;
}): readonly CanonicalLockKey[] {
  return sortAndDedupeCanonicalLocks([
    createCanonicalLockKey('idempotency', params.tenantId, `offline_sync:${params.idempotencyKey}`),
    createCanonicalLockKey('sales_order', params.tenantId, params.salesOrderId),
  ]);
}

// ---------------------------------------------------------------------------
// 4. Default Fail-Closed Persistence Adapter
// ---------------------------------------------------------------------------

export function createUnavailableOfflineSyncPersistencePort(): OfflineSyncPersistencePort {
  return Object.freeze({
    isDurable: false,
    adapterKind: 'unavailable_default' as const,
    realPostgresVerified: false as const,
    async lookupReceiptByIdempotencyKey() {
      throw new Error('Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).');
    },
    async lookupReceiptByCommandId() {
      throw new Error('Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).');
    },
    async getNextExpectedDeviceSequence() {
      throw new Error('Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).');
    },
    async checkDependenciesCommitted() {
      throw new Error('Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).');
    },
    async getCurrentBusinessVersion() {
      throw new Error('Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).');
    },
    async recordReceiptAtomic(): Promise<RecordOfflineReceiptOutcome> {
      return Object.freeze({
        status: 'persistence_unavailable' as const,
        message: 'Offline sync durable persistence is unavailable (RC-DB-01 / RC-IDEM-01).',
      });
    },
  });
}

// ---------------------------------------------------------------------------
// 5. Descriptor-First Hostile-Input Envelope Validator
// ---------------------------------------------------------------------------

export function validateOfflineCommandEnvelope(envelope: unknown): OfflineCommandValidationResult {
  const diagnostics: OfflineSyncDiagnostic[] = [];
  scanHostileObject(envelope, 'envelope', diagnostics);
  if (diagnostics.length > 0 || !isPlainObject(envelope)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics:
        diagnostics.length > 0
          ? diagnostics
          : [diag('UNSAFE_OBJECT_STRUCTURE', 'blocking', 'envelope', 'Envelope must be a plain object.')],
    });
  }

  for (const key of Object.keys(envelope)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) {
      diagnostics.push(
        diag('INVALID_INPUT', 'blocking', `envelope.${key}`, `Unexpected envelope field "${key}".`),
      );
    }
  }
  if (diagnostics.length > 0) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics,
    });
  }

  if (envelope.envelopeVersion !== OFFLINE_SYNC_VERSION) {
    return deepFreeze({
      valid: false,
      outcome: 'unsupported_schema',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag(
          'UNSUPPORTED_SCHEMA',
          'blocking',
          'envelope.envelopeVersion',
          `Unsupported envelopeVersion (expected "${OFFLINE_SYNC_VERSION}").`,
        ),
      ],
    });
  }

  if (
    typeof envelope.schemaVersion !== 'string' ||
    !(SUPPORTED_OFFLINE_SCHEMA_VERSIONS as readonly string[]).includes(envelope.schemaVersion)
  ) {
    return deepFreeze({
      valid: false,
      outcome: 'unsupported_schema',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag(
          'UNSUPPORTED_SCHEMA',
          'blocking',
          'envelope.schemaVersion',
          'Unsupported offline command schemaVersion.',
        ),
      ],
    });
  }

  if (typeof envelope.commandType !== 'string' || envelope.commandType.trim().length === 0) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.commandType', 'commandType is required.')],
    });
  }
  if (isDirectMutationCommandType(envelope.commandType)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag(
          'DIRECT_MUTATION_FORBIDDEN',
          'blocking',
          'envelope.commandType',
          `Offline commandType "${envelope.commandType}" cannot directly mutate inventory, ledger, invoices, tax, credit notes, or payments.`,
        ),
      ],
    });
  }
  if (!(SUPPORTED_OFFLINE_COMMAND_TYPES as readonly string[]).includes(envelope.commandType)) {
    return deepFreeze({
      valid: false,
      outcome: 'unsupported_schema',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag(
          'UNSUPPORTED_SCHEMA',
          'blocking',
          'envelope.commandType',
          `Unsupported offline commandType "${envelope.commandType}".`,
        ),
      ],
    });
  }

  const commandType = envelope.commandType as SupportedOfflineCommandType;

  if (
    !isValidTrimmedId(envelope.commandId) ||
    !isValidTrimmedId(envelope.idempotencyKey) ||
    !isValidTrimmedId(envelope.deviceId) ||
    !isValidTrimmedId(envelope.correlationId) ||
    !isValidTrimmedId(envelope.customerId) ||
    !isValidTrimmedId(envelope.customerRelationshipId) ||
    !isValidTrimmedId(envelope.salesOrderId) ||
    !isValidTrimmedId(envelope.warehouseId)
  ) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope', 'Required offline envelope identifiers are invalid.'),
      ],
    });
  }

  if (
    typeof envelope.deviceSequence !== 'number' ||
    !Number.isSafeInteger(envelope.deviceSequence) ||
    envelope.deviceSequence < 1
  ) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope.deviceSequence', 'deviceSequence must be a positive safe integer.'),
      ],
    });
  }

  if (envelope.currency !== SUPPORTED_COST_CURRENCY) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('CURRENCY_UNSUPPORTED', 'blocking', 'envelope.currency', `Only "${SUPPORTED_COST_CURRENCY}" is supported.`),
      ],
    });
  }

  if (commandType === 'sales_order.create_draft') {
    if (envelope.expectedBusinessVersion !== null) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength: 0,
        diagnostics: [
          diag('INVALID_INPUT', 'blocking', 'envelope.expectedBusinessVersion', 'create_draft requires expectedBusinessVersion === null.'),
        ],
      });
    }
  } else if (
    typeof envelope.expectedBusinessVersion !== 'number' ||
    !Number.isSafeInteger(envelope.expectedBusinessVersion) ||
    envelope.expectedBusinessVersion < 0
  ) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope.expectedBusinessVersion', 'Amendment/submit commands require a non-negative integer expectedBusinessVersion.'),
      ],
    });
  }

  if (!isValidIsoUtc(envelope.clientCreatedAtIso)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope.clientCreatedAtIso', 'clientCreatedAtIso must be a valid ISO-8601 UTC timestamp.'),
      ],
    });
  }

  if (!Array.isArray(envelope.dependencyCommandIds) || envelope.dependencyCommandIds.length > MAX_OFFLINE_DEPENDENCIES) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope.dependencyCommandIds', 'dependencyCommandIds must be a bounded array.'),
      ],
    });
  }
  const seenDeps = new Set<string>();
  for (let i = 0; i < envelope.dependencyCommandIds.length; i += 1) {
    const dep = envelope.dependencyCommandIds[i];
    if (!isValidTrimmedId(dep) || dep === envelope.commandId || seenDeps.has(dep)) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength: 0,
        diagnostics: [
          diag('INVALID_INPUT', 'blocking', `envelope.dependencyCommandIds[${i}]`, 'Dependencies must be unique, valid, and non-self-referential.'),
        ],
      });
    }
    seenDeps.add(dep);
  }

  // Validate syncMetadata
  if (!isPlainObject(envelope.syncMetadata)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.syncMetadata', 'syncMetadata must be a plain object.')],
    });
  }
  for (const key of Object.keys(envelope.syncMetadata)) {
    if (!ALLOWED_SYNC_META_KEYS.has(key)) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength: 0,
        diagnostics: [diag('INVALID_INPUT', 'blocking', `envelope.syncMetadata.${key}`, `Unexpected syncMetadata field "${key}".`)],
      });
    }
  }
  const sm = envelope.syncMetadata;
  if (
    typeof sm.attemptNumber !== 'number' ||
    !Number.isSafeInteger(sm.attemptNumber) ||
    sm.attemptNumber < 1 ||
    (sm.originChannel !== 'offline_field' && sm.originChannel !== 'pos_offline') ||
    !isValidTrimmedId(sm.appVersion) ||
    (sm.offlineQueueId !== null && !isValidTrimmedId(sm.offlineQueueId))
  ) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.syncMetadata', 'Invalid syncMetadata fields.')],
    });
  }

  // Validate payload structure, override keys, size, and canonical hash
  if (!isPlainObject(envelope.payload)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.payload', 'payload must be a plain object.')],
    });
  }

  const overrideDiags: OfflineSyncDiagnostic[] = [];
  scanForbiddenOverrideKeys(envelope.payload, 'envelope.payload', overrideDiags);
  if (overrideDiags.length > 0) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength: 0,
      diagnostics: overrideDiags,
    });
  }

  for (const key of Object.keys(envelope.payload)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(key)) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength: 0,
        diagnostics: [
          diag('INVALID_INPUT', 'blocking', `envelope.payload.${key}`, `Disallowed payload field "${key}".`),
        ],
      });
    }
  }

  const canonicalPayloadStr = canonicalJsonStringify(envelope.payload);
  const payloadByteLength = measureUtf8Bytes(canonicalPayloadStr);
  if (payloadByteLength > MAX_OFFLINE_PAYLOAD_BYTES) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength,
      diagnostics: [
        diag(
          'PAYLOAD_TOO_LARGE',
          'blocking',
          'envelope.payload',
          `Payload size (${payloadByteLength} bytes) exceeds maximum (${MAX_OFFLINE_PAYLOAD_BYTES} bytes).`,
        ),
      ],
    });
  }

  const payload = envelope.payload;
  if (!Array.isArray(payload.lines) || payload.lines.length === 0 || payload.lines.length > MAX_OFFLINE_LINES) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength,
      diagnostics: [
        diag('INVALID_INPUT', 'blocking', 'envelope.payload.lines', `lines must contain between 1 and ${MAX_OFFLINE_LINES} entries.`),
      ],
    });
  }
  const seenLineIds = new Set<string>();
  for (let i = 0; i < payload.lines.length; i += 1) {
    const line = payload.lines[i];
    if (!isPlainObject(line)) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength,
        diagnostics: [diag('INVALID_INPUT', 'blocking', `envelope.payload.lines[${i}]`, 'Line must be a plain object.')],
      });
    }
    for (const lk of Object.keys(line)) {
      if (!ALLOWED_LINE_KEYS.has(lk)) {
        return deepFreeze({
          valid: false,
          outcome: 'policy_or_auth_rejected',
          payloadHashComputed: null,
          payloadByteLength,
          diagnostics: [diag('INVALID_INPUT', 'blocking', `envelope.payload.lines[${i}].${lk}`, `Disallowed line field "${lk}".`)],
        });
      }
    }
    if (
      !isValidTrimmedId(line.salesOrderLineId) ||
      !isValidTrimmedId(line.productId) ||
      !isValidTrimmedId(line.baseUnitId)
    ) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength,
        diagnostics: [diag('INVALID_INPUT', 'blocking', `envelope.payload.lines[${i}]`, 'Line identifiers must be valid non-empty strings.')],
      });
    }
    if (seenLineIds.has(line.salesOrderLineId)) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength,
        diagnostics: [
          diag('DUPLICATE_LINE_REFERENCE', 'blocking', `envelope.payload.lines[${i}].salesOrderLineId`, `Duplicate line "${line.salesOrderLineId}".`),
        ],
      });
    }
    seenLineIds.add(line.salesOrderLineId);
    if (
      typeof line.requestedQty !== 'bigint' ||
      line.requestedQty <= 0n ||
      line.requestedQty > MAX_INVENTORY_SCALED_QUANTITY
    ) {
      return deepFreeze({
        valid: false,
        outcome: 'policy_or_auth_rejected',
        payloadHashComputed: null,
        payloadByteLength,
        diagnostics: [
          diag(
            'INVALID_INPUT',
            'blocking',
            `envelope.payload.lines[${i}].requestedQty`,
            'requestedQty must be a positive BigInt scaled by QUANTITY_SCALE = 1000.',
          ),
        ],
      });
    }
  }

  if (payload.notes !== null && (typeof payload.notes !== 'string' || payload.notes.length > MAX_REASON_LENGTH || CONTROL_CHAR_PATTERN.test(payload.notes))) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.payload.notes', 'Invalid notes field.')],
    });
  }
  if (payload.requestedDeliveryDateIso !== null && !isValidIsoUtc(payload.requestedDeliveryDateIso)) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.payload.requestedDeliveryDateIso', 'Invalid requestedDeliveryDateIso.')],
    });
  }
  if (payload.amendReason !== null && (typeof payload.amendReason !== 'string' || payload.amendReason.trim().length === 0 || payload.amendReason.length > MAX_REASON_LENGTH || CONTROL_CHAR_PATTERN.test(payload.amendReason))) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: null,
      payloadByteLength,
      diagnostics: [diag('INVALID_INPUT', 'blocking', 'envelope.payload.amendReason', 'Invalid amendReason field.')],
    });
  }

  const computedHash = computeCanonicalDigest(envelope.payload);
  if (typeof envelope.payloadHash !== 'string' || !DIGEST_HEX_PATTERN.test(envelope.payloadHash) || envelope.payloadHash !== computedHash) {
    return deepFreeze({
      valid: false,
      outcome: 'policy_or_auth_rejected',
      payloadHashComputed: computedHash,
      payloadByteLength,
      diagnostics: [
        diag('INVALID_PAYLOAD_HASH', 'blocking', 'envelope.payloadHash', 'payloadHash does not match canonical payload digest.'),
      ],
    });
  }

  return deepFreeze({
    valid: true,
    outcome: null,
    payloadHashComputed: computedHash,
    payloadByteLength,
    diagnostics: [],
  });
}

// ---------------------------------------------------------------------------
// 6. Offline Synchronization Coordinator (Fail-Closed & Deterministic)
// ---------------------------------------------------------------------------

export class OfflineSyncCoordinator {
  private readonly persistence: OfflineSyncPersistencePort;
  private readonly uow: TransactionalUnitOfWork | null;

  constructor(
    persistence: OfflineSyncPersistencePort = createUnavailableOfflineSyncPersistencePort(),
    uow: TransactionalUnitOfWork | null = null,
  ) {
    this.persistence = persistence;
    this.uow = uow;
  }

  private buildResult(params: {
    readonly ok: boolean;
    readonly outcome: OfflineSyncConflictOutcome;
    readonly reasonCode: OfflineSyncReasonCode;
    readonly recoveryAction: OfflineSyncRecoveryAction;
    readonly routingDecision: OfflineSyncResult['routingDecision'];
    readonly tenantId: TenantId;
    readonly principal: AuthPrincipal;
    readonly serverReceivedAtIso: string;
    readonly env?: Partial<OfflineCommandEnvelope> | null;
    readonly receipt?: OfflineSyncReceipt | null;
    readonly diagnostics: readonly OfflineSyncDiagnostic[];
    readonly canonicalLockOrder?: readonly CanonicalLockKey[];
    readonly missingDependencyIds?: readonly string[];
    readonly expectedDeviceSequence?: number | null;
    readonly currentBusinessVersion?: number | null;
  }): OfflineSyncResult {
    const auditEvent: OfflineSyncAuditEvent = Object.freeze({
      eventType: 'offline_sync_evaluated',
      tenantId: params.tenantId,
      actorId: params.principal.actorId,
      actorKind: params.principal.actorKind,
      commandId: typeof params.env?.commandId === 'string' ? params.env.commandId : null,
      idempotencyKey: typeof params.env?.idempotencyKey === 'string' ? params.env.idempotencyKey : null,
      deviceId: typeof params.env?.deviceId === 'string' ? params.env.deviceId : null,
      deviceSequence: typeof params.env?.deviceSequence === 'number' ? params.env.deviceSequence : null,
      payloadHash: typeof params.env?.payloadHash === 'string' ? params.env.payloadHash : null,
      serverReceivedAtIso: params.serverReceivedAtIso,
      clientCreatedAtIsoInformational:
        typeof params.env?.clientCreatedAtIso === 'string' ? params.env.clientCreatedAtIso : null,
      outcome: params.outcome,
      reasonCode: params.reasonCode,
      recoveryAction: params.recoveryAction,
      isPersisted: false,
    });

    return deepFreeze({
      ok: params.ok,
      outcome: params.outcome,
      reasonCode: params.reasonCode,
      recoveryAction: params.recoveryAction,
      routingDecision: params.routingDecision,
      receipt: params.receipt ?? null,
      auditEvent,
      diagnostics: params.diagnostics,
      canonicalLockOrder: params.canonicalLockOrder ?? [],
      blockedPolicyGates: collectBlockedPolicyGates(),
      missingDependencyIds: params.missingDependencyIds ?? [],
      expectedDeviceSequence: params.expectedDeviceSequence ?? null,
      currentBusinessVersion: params.currentBusinessVersion ?? null,
      clientTimestampUsedForOrdering: false,
      clientTimestampUsedForAuth: false,
      businessStateMutated: false,
      inventoryMutated: false,
      ledgerMutated: false,
      invoiceFinalized: false,
      taxComputed: false,
      paymentPosted: false,
      autoRetried: false,
      implicitLastWriteWins: false,
      realPostgresVerified: false,
      isProductionReady: false,
      driverKind: this.uow ? this.uow.getDriverKind() : 'none',
      atomicityClaim: this.uow ? this.uow.getAtomicityClaim() : 'none_no_database',
      persistenceAdapterKind: this.persistence.adapterKind,
    });
  }

  async processOfflineCommand(input: ProcessOfflineCommandInput): Promise<OfflineSyncResult> {
    const trustedTenantId = input.tenantContext?.tenantId ?? ('' as TenantId);
    const serverIso = isValidIsoUtc(input.serverReceivedAtIso)
      ? input.serverReceivedAtIso
      : '1970-01-01T00:00:00Z';

    // 1. Validate trusted server tenant context and timestamp
    if (
      !input.tenantContext ||
      input.tenantContext.source !== 'auth_token' ||
      input.tenantContext.isolationMode !== 'strict_row_scoped' ||
      !isValidTrimmedId(input.tenantContext.tenantId)
    ) {
      return this.buildResult({
        ok: false,
        outcome: 'policy_or_auth_rejected',
        reasonCode: 'UNVERIFIED_TENANT_CONTEXT',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        diagnostics: [
          diag('UNVERIFIED_TENANT_CONTEXT', 'blocking', 'tenantContext', 'Server-verified auth_token TenantContext with strict_row_scoped isolation is required.'),
        ],
      });
    }

    if (!isValidIsoUtc(input.serverReceivedAtIso)) {
      return this.buildResult({
        ok: false,
        outcome: 'policy_or_auth_rejected',
        reasonCode: 'INVALID_INPUT',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        diagnostics: [diag('INVALID_INPUT', 'blocking', 'serverReceivedAtIso', 'Valid server ISO-8601 UTC timestamp is required.')],
      });
    }

    // 2. Enforce NO_AI immediately before inspecting mutable command effects
    if (!input.principal || input.principal.actorKind === ActorKind.AiAgent) {
      return this.buildResult({
        ok: false,
        outcome: 'policy_or_auth_rejected',
        reasonCode: 'AI_ACTOR_FORBIDDEN',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        diagnostics: [
          diag('AI_ACTOR_FORBIDDEN', 'blocking', 'principal.actorKind', 'AI actors cannot submit or synchronize mutating sales commands (NO_AI).'),
        ],
      });
    }

    if (input.principal.tenantId !== trustedTenantId) {
      return this.buildResult({
        ok: false,
        outcome: 'tenant_mismatch',
        reasonCode: 'TENANT_MISMATCH',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        diagnostics: [
          diag('TENANT_MISMATCH', 'blocking', 'principal.tenantId', 'Authenticated principal tenant does not match verified TenantContext.'),
        ],
      });
    }

    // 3. Validate envelope structure, hostile inputs, override restrictions, and payload hash
    const validation = validateOfflineCommandEnvelope(input.envelope);
    const maybeEnv = isPlainObject(input.envelope)
      ? (input.envelope as Partial<OfflineCommandEnvelope>)
      : null;

    if (!validation.valid) {
      return this.buildResult({
        ok: false,
        outcome: validation.outcome ?? 'policy_or_auth_rejected',
        reasonCode: validation.diagnostics[0]?.code ?? 'INVALID_INPUT',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env: maybeEnv,
        diagnostics: validation.diagnostics,
      });
    }

    const env = input.envelope as OfflineCommandEnvelope;

    // 4. Reject forged client tenant / actor claims
    if (env.claimedTenantId !== null && env.claimedTenantId !== trustedTenantId) {
      return this.buildResult({
        ok: false,
        outcome: 'tenant_mismatch',
        reasonCode: 'FORGED_AUTHORITY_CLAIM',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        diagnostics: [
          diag('FORGED_AUTHORITY_CLAIM', 'blocking', 'envelope.claimedTenantId', 'Client claimedTenantId does not match server-verified tenant.'),
        ],
      });
    }
    if (
      (env.claimedActorId !== null && env.claimedActorId !== input.principal.actorId) ||
      (env.claimedActorKind !== null && env.claimedActorKind !== input.principal.actorKind)
    ) {
      return this.buildResult({
        ok: false,
        outcome: 'policy_or_auth_rejected',
        reasonCode: 'FORGED_AUTHORITY_CLAIM',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        diagnostics: [
          diag('FORGED_AUTHORITY_CLAIM', 'blocking', 'envelope.claimedActor', 'Client claimed actor identity does not match authenticated principal.'),
        ],
      });
    }

    // 5. Revalidate server permission (NO_AI + tenant + provisional RBAC)
    const guard = evaluateGovernanceGuard({
      principal: input.principal,
      targetTenantId: trustedTenantId,
      requiredPermission: requiredPermissionForCommand(env.commandType),
      isStateMutating: true,
    });
    if (!guard.allowed) {
      return this.buildResult({
        ok: false,
        outcome: 'policy_or_auth_rejected',
        reasonCode: 'PERMISSION_DENIED',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        diagnostics: [diag('PERMISSION_DENIED', 'blocking', 'principal.permissions', guard.reason)],
      });
    }

    const canonicalLockOrder = buildOfflineSyncLockKeys({
      tenantId: trustedTenantId,
      idempotencyKey: env.idempotencyKey,
      salesOrderId: env.salesOrderId,
    });

    // 6. Fail closed when durable persistence is unavailable
    if (!this.persistence.isDurable || this.persistence.adapterKind === 'unavailable_default') {
      return this.buildResult({
        ok: false,
        outcome: 'persistence_unavailable',
        reasonCode: 'PERSISTENCE_UNAVAILABLE',
        recoveryAction: 'retry_when_persistence_available',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        canonicalLockOrder,
        diagnostics: [
          diag(
            'PERSISTENCE_UNAVAILABLE',
            'blocking',
            'persistence',
            'Durable offline sync persistence is unavailable; never falls back to in-memory Map idempotency.',
          ),
        ],
      });
    }

    try {
      // 7. Replay / duplicate / conflict / ambiguity lookup (tenant-scoped)
      const existingByKey = await this.persistence.lookupReceiptByIdempotencyKey(
        trustedTenantId,
        env.idempotencyKey,
      );
      if (existingByKey) {
        if (existingByKey.tenantId !== trustedTenantId) {
          return this.buildResult({
            ok: false,
            outcome: 'tenant_mismatch',
            reasonCode: 'TENANT_MISMATCH',
            recoveryAction: 'manual_reconciliation_required',
            routingDecision: 'none',
            tenantId: trustedTenantId,
            principal: input.principal,
            serverReceivedAtIso: serverIso,
            env,
            canonicalLockOrder,
            diagnostics: [diag('TENANT_MISMATCH', 'blocking', 'idempotencyKey', 'Stored receipt tenant mismatch.')],
          });
        }
        if (existingByKey.isAmbiguous || existingByKey.outcome === 'ambiguous_transaction_outcome') {
          return this.buildResult({
            ok: false,
            outcome: 'ambiguous_transaction_outcome',
            reasonCode: 'AMBIGUOUS_COMMIT_OUTCOME',
            recoveryAction: 'manual_reconciliation_required',
            routingDecision: 'none',
            tenantId: trustedTenantId,
            principal: input.principal,
            serverReceivedAtIso: serverIso,
            env,
            receipt: existingByKey,
            canonicalLockOrder,
            diagnostics: [
              diag('AMBIGUOUS_COMMIT_OUTCOME', 'blocking', 'idempotencyKey', 'Prior transaction outcome is ambiguous; automatic retry is forbidden.'),
            ],
          });
        }
        if (existingByKey.payloadHash !== env.payloadHash) {
          return this.buildResult({
            ok: false,
            outcome: 'payload_mismatch',
            reasonCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            recoveryAction: 'manual_reconciliation_required',
            routingDecision: 'none',
            tenantId: trustedTenantId,
            principal: input.principal,
            serverReceivedAtIso: serverIso,
            env,
            receipt: existingByKey,
            canonicalLockOrder,
            diagnostics: [
              diag('IDEMPOTENCY_PAYLOAD_MISMATCH', 'blocking', 'payloadHash', 'Same idempotencyKey replayed with a different canonical payload hash.'),
            ],
          });
        }
        return this.buildResult({
          ok: true,
          outcome: 'duplicate_command',
          reasonCode: 'EXACT_DUPLICATE_REPLAY',
          recoveryAction: 'none_safe_to_ignore',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: existingByKey,
          canonicalLockOrder,
          diagnostics: [
            diag('EXACT_DUPLICATE_REPLAY', 'info', 'idempotencyKey', 'Exact duplicate command recognized; zero business effects repeated.'),
          ],
        });
      }

      // 8. Also check commandId collision across different idempotency keys
      const existingByCmdId = await this.persistence.lookupReceiptByCommandId(
        trustedTenantId,
        env.commandId,
      );
      if (existingByCmdId && existingByCmdId.payloadHash !== env.payloadHash) {
        return this.buildResult({
          ok: false,
          outcome: 'payload_mismatch',
          reasonCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
          recoveryAction: 'manual_reconciliation_required',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: existingByCmdId,
          canonicalLockOrder,
          diagnostics: [
            diag('IDEMPOTENCY_PAYLOAD_MISMATCH', 'blocking', 'commandId', 'commandId already recorded with a different payload hash.'),
          ],
        });
      }
      if (existingByCmdId) {
        return this.buildResult({
          ok: true,
          outcome: 'duplicate_command',
          reasonCode: 'EXACT_DUPLICATE_REPLAY',
          recoveryAction: 'none_safe_to_ignore',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: existingByCmdId,
          canonicalLockOrder,
          diagnostics: [
            diag('EXACT_DUPLICATE_REPLAY', 'info', 'commandId', 'Existing receipt found for commandId; zero effects repeated.'),
          ],
        });
      }

      // 9. Dependency completeness check (tenant-scoped)
      if (env.dependencyCommandIds.length > 0) {
        const depCheck = await this.persistence.checkDependenciesCommitted(
          trustedTenantId,
          env.dependencyCommandIds,
        );
        if (depCheck.missingIds.length > 0) {
          const sortedMissing = [...depCheck.missingIds].sort(utf16Compare);
          return this.buildResult({
            ok: false,
            outcome: 'missing_dependency',
            reasonCode: 'MISSING_DEPENDENCY',
            recoveryAction: 'wait_for_dependency_and_resubmit',
            routingDecision: 'none',
            tenantId: trustedTenantId,
            principal: input.principal,
            serverReceivedAtIso: serverIso,
            env,
            canonicalLockOrder,
            missingDependencyIds: sortedMissing,
            diagnostics: [
              diag('MISSING_DEPENDENCY', 'blocking', 'dependencyCommandIds', `Missing durable dependency command(s): ${sortedMissing.join(', ')}.`),
            ],
          });
        }
      }

      // 10. Deterministic device-sequence ordering (client timestamp never used!)
      const expectedSeq = await this.persistence.getNextExpectedDeviceSequence(
        trustedTenantId,
        env.deviceId,
      );
      if (env.deviceSequence !== expectedSeq) {
        return this.buildResult({
          ok: false,
          outcome: 'out_of_order_command',
          reasonCode: 'OUT_OF_ORDER_SEQUENCE',
          recoveryAction: 'resync_device_sequence',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          canonicalLockOrder,
          expectedDeviceSequence: expectedSeq,
          diagnostics: [
            diag(
              'OUT_OF_ORDER_SEQUENCE',
              'blocking',
              'deviceSequence',
              `Expected deviceSequence ${expectedSeq} for device "${env.deviceId}", received ${env.deviceSequence}.`,
            ),
          ],
        });
      }

      // 11. Optimistic business-version check (zero implicit last-write-wins!)
      const currentVersion = await this.persistence.getCurrentBusinessVersion(
        trustedTenantId,
        env.salesOrderId,
      );
      if (env.commandType === 'sales_order.create_draft') {
        if (currentVersion !== null) {
          return this.buildResult({
            ok: false,
            outcome: 'stale_business_version',
            reasonCode: 'STALE_BUSINESS_VERSION',
            recoveryAction: 'manual_reconciliation_required',
            routingDecision: 'none',
            tenantId: trustedTenantId,
            principal: input.principal,
            serverReceivedAtIso: serverIso,
            env,
            canonicalLockOrder,
            expectedDeviceSequence: expectedSeq,
            currentBusinessVersion: currentVersion,
            diagnostics: [
              diag('STALE_BUSINESS_VERSION', 'blocking', 'salesOrderId', `Sales order "${env.salesOrderId}" already exists at version ${currentVersion}.`),
            ],
          });
        }
      } else if (currentVersion === null || currentVersion !== env.expectedBusinessVersion) {
        return this.buildResult({
          ok: false,
          outcome: 'stale_business_version',
          reasonCode: 'STALE_BUSINESS_VERSION',
          recoveryAction: 'manual_reconciliation_required',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          canonicalLockOrder,
          expectedDeviceSequence: expectedSeq,
          currentBusinessVersion: currentVersion,
          diagnostics: [
            diag(
              'STALE_BUSINESS_VERSION',
              'blocking',
              'expectedBusinessVersion',
              `Expected business version ${env.expectedBusinessVersion}, current server version is ${currentVersion === null ? 'missing' : currentVersion}.`,
            ),
          ],
        });
      }

      // 12. Atomically record provisional receipt (never mutates inventory/AR/invoices/payments)
      const receipt = createSignedReceipt({
        tenantId: trustedTenantId,
        commandId: env.commandId,
        idempotencyKey: env.idempotencyKey,
        deviceId: env.deviceId,
        deviceSequence: env.deviceSequence,
        salesOrderId: env.salesOrderId,
        commandType: env.commandType,
        payloadHash: env.payloadHash,
        outcome: 'accepted_provisional_staged',
        reasonCode: 'STAGED_PENDING_SERVER_REVALIDATION',
        recoveryAction: 'route_to_authorized_p6_boundary',
        actorId: input.principal.actorId,
        actorKind: input.principal.actorKind,
        serverReceivedAtIso: serverIso,
        clientCreatedAtIsoInformational: env.clientCreatedAtIso,
        businessVersionExpected: env.expectedBusinessVersion,
        isAmbiguous: false,
        isDurable: this.persistence.isDurable,
      });

      const recorded = await this.persistence.recordReceiptAtomic({
        tenantId: trustedTenantId,
        receipt,
      });

      if (recorded.status === 'duplicate_existing') {
        return this.buildResult({
          ok: true,
          outcome: 'duplicate_command',
          reasonCode: 'EXACT_DUPLICATE_REPLAY',
          recoveryAction: 'none_safe_to_ignore',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: recorded.receipt,
          canonicalLockOrder,
          expectedDeviceSequence: expectedSeq,
          currentBusinessVersion: currentVersion,
          diagnostics: [
            diag('EXACT_DUPLICATE_REPLAY', 'info', 'idempotencyKey', 'Concurrent duplicate converged to single recorded receipt.'),
          ],
        });
      }

      if (recorded.status === 'payload_conflict') {
        return this.buildResult({
          ok: false,
          outcome: 'payload_mismatch',
          reasonCode: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
          recoveryAction: 'manual_reconciliation_required',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: recorded.receipt,
          canonicalLockOrder,
          expectedDeviceSequence: expectedSeq,
          currentBusinessVersion: currentVersion,
          diagnostics: [
            diag('IDEMPOTENCY_PAYLOAD_MISMATCH', 'blocking', 'payloadHash', 'Concurrent submission conflicted on idempotencyKey payload hash.'),
          ],
        });
      }

      if (recorded.status === 'ambiguous_outcome') {
        return this.buildResult({
          ok: false,
          outcome: 'ambiguous_transaction_outcome',
          reasonCode: 'AMBIGUOUS_COMMIT_OUTCOME',
          recoveryAction: 'manual_reconciliation_required',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          receipt: recorded.receipt,
          canonicalLockOrder,
          expectedDeviceSequence: expectedSeq,
          currentBusinessVersion: currentVersion,
          diagnostics: [
            diag('AMBIGUOUS_COMMIT_OUTCOME', 'blocking', 'persistence', recorded.message),
          ],
        });
      }

      if (recorded.status === 'persistence_unavailable') {
        return this.buildResult({
          ok: false,
          outcome: 'persistence_unavailable',
          reasonCode: 'PERSISTENCE_UNAVAILABLE',
          recoveryAction: 'retry_when_persistence_available',
          routingDecision: 'none',
          tenantId: trustedTenantId,
          principal: input.principal,
          serverReceivedAtIso: serverIso,
          env,
          canonicalLockOrder,
          diagnostics: [
            diag('PERSISTENCE_UNAVAILABLE', 'blocking', 'persistence', recorded.message),
          ],
        });
      }

      return this.buildResult({
        ok: true,
        outcome: 'accepted_provisional_staged',
        reasonCode: 'STAGED_PENDING_SERVER_REVALIDATION',
        recoveryAction: 'route_to_authorized_p6_boundary',
        routingDecision: 'staged_pending_p6_revalidation',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        receipt: recorded.receipt,
        canonicalLockOrder,
        expectedDeviceSequence: expectedSeq,
        currentBusinessVersion: currentVersion,
        diagnostics: [
          diag(
            'POLICY_GATE_UNRESOLVED',
            'warning',
            'blockedPolicyGates',
            'Offline command staged provisionally only; P6-OD-10 and downstream pricing/credit/stock/tax boundaries require authorized server re-validation.',
          ),
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected persistence error.';
      return this.buildResult({
        ok: false,
        outcome: 'ambiguous_transaction_outcome',
        reasonCode: 'AMBIGUOUS_COMMIT_OUTCOME',
        recoveryAction: 'manual_reconciliation_required',
        routingDecision: 'none',
        tenantId: trustedTenantId,
        principal: input.principal,
        serverReceivedAtIso: serverIso,
        env,
        canonicalLockOrder,
        diagnostics: [
          diag(
            'AMBIGUOUS_COMMIT_OUTCOME',
            'blocking',
            'persistence',
            `Persistence failure produced an uncertain outcome (${msg}); automatic retry is forbidden.`,
          ),
        ],
      });
    }
  }

  /**
   * Explicit restart recovery check: looks up durable receipt by
   * `(tenantId, idempotencyKey)` and fails closed when missing or ambiguous.
   */
  async recoverCommandOutcome(params: {
    readonly tenantContext: TenantContext;
    readonly commandId: string;
    readonly idempotencyKey: string;
  }): Promise<OfflineSyncRecoveryReport> {
    const tenantId = params.tenantContext?.tenantId ?? ('' as TenantId);
    if (
      !params.tenantContext ||
      params.tenantContext.source !== 'auth_token' ||
      params.tenantContext.isolationMode !== 'strict_row_scoped' ||
      !this.persistence.isDurable ||
      this.persistence.adapterKind === 'unavailable_default'
    ) {
      return deepFreeze({
        tenantId,
        commandId: params.commandId,
        idempotencyKey: params.idempotencyKey,
        status: 'persistence_unavailable',
        safeToAutoRetry: false,
        receipt: null,
        realPostgresVerified: false,
      });
    }

    try {
      const receipt = await this.persistence.lookupReceiptByIdempotencyKey(
        tenantId,
        params.idempotencyKey,
      );
      if (!receipt || receipt.commandId !== params.commandId || receipt.tenantId !== tenantId) {
        return deepFreeze({
          tenantId,
          commandId: params.commandId,
          idempotencyKey: params.idempotencyKey,
          status: 'missing_durable_receipt_fail_closed',
          safeToAutoRetry: false,
          receipt: null,
          realPostgresVerified: false,
        });
      }
      const verified = verifyOfflineSyncReceipt(receipt);
      if (!verified.valid || receipt.isAmbiguous || receipt.outcome === 'ambiguous_transaction_outcome') {
        return deepFreeze({
          tenantId,
          commandId: params.commandId,
          idempotencyKey: params.idempotencyKey,
          status: 'ambiguous_receipt_manual_review',
          safeToAutoRetry: false,
          receipt,
          realPostgresVerified: false,
        });
      }
      return deepFreeze({
        tenantId,
        commandId: params.commandId,
        idempotencyKey: params.idempotencyKey,
        status: 'committed_receipt_found',
        safeToAutoRetry: false,
        receipt,
        realPostgresVerified: false,
      });
    } catch {
      return deepFreeze({
        tenantId,
        commandId: params.commandId,
        idempotencyKey: params.idempotencyKey,
        status: 'persistence_unavailable',
        safeToAutoRetry: false,
        receipt: null,
        realPostgresVerified: false,
      });
    }
  }
}

export { DomainId, AiAuthorityLevel };
