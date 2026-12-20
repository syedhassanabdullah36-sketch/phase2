/**
 * Product Packaging & Unit Configuration service for DISTROVA Phase 2 (P3.2.5).
 *
 * Reuses the verified P3.2.2/P3.2.4 exact BigInt rational conversion engine and
 * taxonomy validation primitives. Does NOT introduce a second conversion system.
 *
 * Enforces:
 * - Authenticated principal & tenant isolation via evaluateGovernanceGuard
 * - Explicit RBAC permissions (AI actors strictly blocked from mutations)
 * - Multiple packaging configurations per product, anchored to exactly ONE
 *   immutable product base unit (`baseUnitId`)
 * - Direct authoritative ratio (`baseQtyPerPackage`) expressed directly against
 *   `baseUnitId`; optional `parentPackagingId` is strictly display-only and is
 *   NEVER consulted during conversion math
 * - Normalized unique packaging codes per (tenantId, productId)
 * - Unique active default flags for stock, sales, and purchase per product
 * - Same-tenant product & active unit validation + dimension compatibility
 * - Immutable effective ratio, unitId, baseUnitId, productId, and code
 * - Display hierarchy cycle prevention & max depth (including subtree height)
 * - Optimistic concurrency (`expectedVersion`), one-way `lockPackaging`,
 *   non-destructive archival blocked by active children or external references
 * - Reusable immutable `PackagingConversionSnapshot` + pure deterministic
 *   reconstruction helper `convertFromPackagingSnapshot`
 * - Mandatory idempotency keys with canonical SHA-256 payload hashing and
 *   single-process in-flight deduplication
 *
 * NON-ATOMIC LIMITATION (in-memory adapter):
 * Without ACID transactions, multi-process row locking, or a transactional
 * outbox, if `appendHistory` or `eventBus.publish` fails after a repository
 * write succeeds, the mutation remains persisted in memory while history,
 * event publication, and the idempotency cache remain incomplete.
 */

import crypto from 'node:crypto';
import {
  asProductId,
  ProductLifecycleStatus,
  validateIdentifier,
  type ProductId,
} from '../../../../../src/shared/catalogue.ts';
import {
  asPackagingId,
  asUnitId,
  assertDimensionCompatible,
  assertNoHierarchyCycle,
  convertQuantityBetweenUnits,
  DEFAULT_MAX_HIERARCHY_DEPTH,
  invertRational,
  parsePositiveRational,
  serializeRational,
  TAXONOMY_EVENT_TYPES,
  TAXONOMY_PERMISSIONS,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  validatePackagingCreateInput,
  type PackagingId,
  type ProductPackagingCreateInput,
  type ProductPackagingDeactivateInput,
  type ProductPackagingRecord,
  type ProductPackagingUpdateInput,
  type SerializedRational,
  type TaxonomyEventType,
  type TaxonomyFieldChange,
  type TaxonomyHistoryEntry,
  type UnitDimension,
  type UnitId,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import { DomainId } from '../../../../../src/shared/constants.ts';
import type { DomainEventEnvelope } from '../../../../../src/shared/events.ts';
import { RoundingMode } from '../../../../../src/shared/money.ts';
import {
  parseScaledQuantity,
  scaledQuantityFromInteger,
  scaledQuantityToString,
  serializeScaledQuantity,
  type ScaledQuantity,
} from '../../../../../src/shared/quantity.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../../src/shared/security.ts';
import type { DomainEventBus } from '../../../../events/eventBus.ts';
import type { ProductRepository } from '../repository.ts';
import type { UnitRepository } from '../units/repository.ts';
import {
  MAX_QUANTITY_DIGITS,
  MAX_RATIONAL_DIGITS,
  type ActiveUnitReferenceChecker,
} from '../units/service.ts';
import type {
  PackagingListFilter,
  PackagingListResult,
  ProductPackagingRepository,
} from './repository.ts';

export type PackagingConversionDirection = 'to_base' | 'from_base';

export interface PackagingExecutionContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

export interface PackagingAuditEventPayload {
  readonly entityType: 'packaging';
  readonly entityId: PackagingId;
  readonly productId: ProductId;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly TaxonomyFieldChange[];
}

/**
 * Immutable, JSON-serializable snapshot capturing the exact packaging and unit
 * conversion semantics in force at business-transaction time.
 *
 * Safe to store inside future order, invoice, GRN, or ledger lines so exact
 * historical reconstruction succeeds deterministically even after packaging
 * configs are updated, locked, replaced, or archived.
 */
export interface PackagingConversionSnapshot {
  readonly snapshotSchemaVersion: 1;
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly packagingId: PackagingId;
  readonly packagingVersion: number;
  readonly packagingCode: string;
  readonly unitId: UnitId;
  readonly unitCode: string;
  readonly unitSymbol: string;
  readonly unitDimension: UnitDimension;
  readonly baseUnitId: UnitId;
  readonly baseUnitCode: string;
  readonly baseUnitSymbol: string;
  readonly baseUnitDimension: UnitDimension;
  readonly baseQtyPerPackage: SerializedRational;
  readonly packagingLifecycleStatus: TaxonomyLifecycleStatus;
  readonly capturedAt: string;
}

export interface PackagingConversionRequest {
  readonly packagingId: string;
  /** Provide either decimal string (max 3 decimals) OR scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
  readonly roundingMode?: RoundingMode;
}

export interface SnapshotConversionRequest {
  readonly direction: PackagingConversionDirection;
  /** Provide either decimal string (max 3 decimals) OR scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
  readonly roundingMode?: RoundingMode;
}

export interface PackagingConversionResult {
  readonly tenantId: TenantId;
  readonly productId: ProductId;
  readonly packagingId: PackagingId;
  readonly packagingVersion: number;
  readonly direction: PackagingConversionDirection;
  readonly dimension: UnitDimension;
  readonly unitId: UnitId;
  readonly baseUnitId: UnitId;
  readonly inputQuantity: string;
  readonly inputDecimal: string;
  readonly outputQuantity: string;
  readonly outputDecimal: string;
  readonly appliedFactor: SerializedRational;
  readonly roundingMode: RoundingMode;
}

export interface CachedPackagingMutation {
  readonly requestHash: string;
  readonly record: ProductPackagingRecord;
}

/**
 * EXPLICITLY NON-PRODUCTION single-process idempotency cache using unambiguous
 * JSON tuple keys to prevent colon delimiter collisions.
 */
export class InMemoryPackagingIdempotencyStore {
  readonly isNonProductionStore = true as const;
  private readonly entries = new Map<string, CachedPackagingMutation>();
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  get(scopedKey: string): CachedPackagingMutation | undefined {
    return this.entries.get(scopedKey);
  }

  set(scopedKey: string, value: CachedPackagingMutation): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(scopedKey)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(scopedKey, {
      requestHash: value.requestHash,
      record: Object.freeze({
        ...value.record,
        baseQtyPerPackage: Object.freeze({ ...value.record.baseQtyPerPackage }),
      }),
    });
  }
}

export type ActivePackagingReferenceChecker = (
  tenantId: TenantId,
  packagingId: PackagingId,
) => Promise<boolean>;

/**
 * Optional resolver bridging the current P3.1 `ProductRecord` gap (which does
 * not yet carry a `baseUnitId` column) so an authoritative product base unit
 * can be enforced before any packaging config is created.
 */
export type ProductBaseUnitResolver = (
  tenantId: TenantId,
  productId: ProductId,
) => Promise<UnitId | null>;

/**
 * Reusable adapter helper allowing `UnitService` to block archival of any unit
 * still referenced as `unitId` or `baseUnitId` by an active packaging config.
 */
export function createPackagingUnitReferenceChecker(
  packagingRepository: ProductPackagingRepository,
  additionalChecker?: ActiveUnitReferenceChecker,
): ActiveUnitReferenceChecker {
  return async (tenantId: TenantId, unitId: UnitId): Promise<boolean> => {
    const referencedByPackaging = await packagingRepository.hasActiveUnitReference(
      tenantId,
      unitId,
    );
    if (referencedByPackaging) {
      return true;
    }
    if (additionalChecker) {
      return additionalChecker(tenantId, unitId);
    }
    return false;
  };
}

export interface PackagingServiceOptions {
  readonly repository: ProductPackagingRepository;
  readonly productRepository: ProductRepository;
  readonly unitRepository: UnitRepository;
  readonly eventBus: DomainEventBus;
  readonly resolveProductBaseUnit?: ProductBaseUnitResolver;
  readonly hasActiveReferences?: ActivePackagingReferenceChecker;
  readonly idempotencyStore?: InMemoryPackagingIdempotencyStore;
  readonly maxDepth?: number;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const DIGITS_ONLY_PATTERN = /^\d+$/;
const VALID_ROUNDING_MODES = new Set<string>(Object.values(RoundingMode));

const IMMUTABLE_PACKAGING_UPDATE_FIELDS = new Set<string>([
  'id',
  'productId',
  'code',
  'unitId',
  'baseUnitId',
  'baseQtyPerPackage',
  'isLocked',
  'lifecycleStatus',
  'version',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'deactivatedAt',
  'deactivationReason',
]);

const PACKAGING_COMPARED_FIELDS: readonly (keyof ProductPackagingRecord)[] = [
  'nameEn',
  'nameUr',
  'parentPackagingId',
  'isDefaultStock',
  'isDefaultSales',
  'isDefaultPurchase',
  'grossWeightGrams',
  'netWeightGrams',
  'isLocked',
  'lifecycleStatus',
  'deactivatedAt',
  'deactivationReason',
];

function clonePackaging(record: ProductPackagingRecord): ProductPackagingRecord {
  return Object.freeze({
    ...record,
    baseQtyPerPackage: Object.freeze({ ...record.baseQtyPerPackage }),
  });
}

function safeValidateId(raw: unknown, fieldName: string): string {
  try {
    return validateIdentifier(raw, fieldName);
  } catch (err) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      err instanceof Error ? err.message : `Invalid ${fieldName} identifier format.`,
    );
  }
}

function validateRequiredText(raw: unknown, fieldName: string, maxLength: number): string {
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} is required and must be a string.`,
    );
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} cannot contain control characters.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TaxonomyError(TaxonomyErrorCode.ValidationError, `${fieldName} cannot be empty.`);
  }
  if (trimmed.length > maxLength) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} exceeds maximum length of ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function validateOptionalWeightGrams(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must be a positive integer string in grams or null.`,
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!DIGITS_ONLY_PATTERN.test(trimmed)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must contain digits only (positive integer grams as string).`,
    );
  }
  const parsed = BigInt(trimmed);
  if (parsed <= 0n) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `${fieldName} must be strictly greater than zero grams.`,
    );
  }
  return parsed.toString();
}

function validateExpectedVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'expectedVersion must be a positive integer.',
    );
  }
  return raw;
}

function assertRationalBounds(factor: SerializedRational): void {
  if (
    factor.numerator.length > MAX_RATIONAL_DIGITS ||
    factor.denominator.length > MAX_RATIONAL_DIGITS
  ) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidConversionFactor,
      `Rational factor components cannot exceed ${MAX_RATIONAL_DIGITS} decimal digits.`,
      { maxDigits: MAX_RATIONAL_DIGITS },
    );
  }
}

function parseInputQuantity(req: {
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
}): ScaledQuantity {
  const hasDecimal = req.quantityDecimal !== undefined;
  const hasScaled = req.quantityScaled !== undefined;
  if (hasDecimal === hasScaled) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'Provide exactly one of quantityDecimal or quantityScaled.',
    );
  }

  let parsed: ScaledQuantity;
  try {
    parsed = hasDecimal
      ? parseScaledQuantity(req.quantityDecimal!)
      : scaledQuantityFromInteger(req.quantityScaled!);
  } catch (err) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      err instanceof Error ? err.message : 'Invalid quantity input.',
    );
  }

  const magnitudeDigits = (parsed < 0n ? -parsed : parsed).toString();
  if (magnitudeDigits.length > MAX_QUANTITY_DIGITS) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Quantity magnitude exceeds maximum allowed limit of ${MAX_QUANTITY_DIGITS} scaled digits.`,
      { maxDigits: MAX_QUANTITY_DIGITS },
    );
  }
  return parsed;
}

function parseRoundingMode(raw: RoundingMode | undefined): RoundingMode {
  if (raw === undefined) {
    return RoundingMode.HalfUp;
  }
  if (!VALID_ROUNDING_MODES.has(raw)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Invalid roundingMode: "${String(raw)}".`,
    );
  }
  return raw;
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalizeForHash((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function hashMutationPayload(targetId: string | null, input: unknown): string {
  const canonical = JSON.stringify(canonicalizeForHash({ targetId, input: input ?? null }));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function computePackagingChanges(
  before: ProductPackagingRecord,
  after: ProductPackagingRecord,
): TaxonomyFieldChange[] {
  const changes: TaxonomyFieldChange[] = [];
  for (const field of PACKAGING_COMPARED_FIELDS) {
    const prev = before[field];
    const next = after[field];
    if (prev !== next) {
      changes.push({
        field,
        previousValue: prev === undefined ? null : (prev as string | number | boolean | null),
        nextValue: next === undefined ? null : (next as string | number | boolean | null),
      });
    }
  }
  return changes;
}

function computeSubtreeHeight(
  rootId: PackagingId,
  allItems: readonly ProductPackagingRecord[],
): number {
  const childrenMap = new Map<PackagingId, PackagingId[]>();
  for (const item of allItems) {
    if (item.parentPackagingId !== null) {
      const list = childrenMap.get(item.parentPackagingId) ?? [];
      list.push(item.id);
      childrenMap.set(item.parentPackagingId, list);
    }
  }

  const visiting = new Set<PackagingId>();
  const memo = new Map<PackagingId, number>();

  const heightOf = (nodeId: PackagingId): number => {
    const cached = memo.get(nodeId);
    if (cached !== undefined) {
      return cached;
    }
    if (visiting.has(nodeId)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.HierarchyCycle,
        `Existing packaging display hierarchy cycle detected at "${nodeId}".`,
      );
    }
    visiting.add(nodeId);
    const children = childrenMap.get(nodeId) ?? [];
    let maxChildHeight = 0;
    for (const childId of children) {
      const candidate = 1 + heightOf(childId);
      if (candidate > maxChildHeight) {
        maxChildHeight = candidate;
      }
    }
    visiting.delete(nodeId);
    memo.set(nodeId, maxChildHeight);
    return maxChildHeight;
  };

  return heightOf(rootId);
}

/**
 * Pure deterministic reconstruction helper executing strictly from an immutable
 * `PackagingConversionSnapshot` with zero repository calls and zero floats.
 * Performs exact BigInt rational arithmetic and rounds exactly ONCE at the end.
 */
export function convertFromPackagingSnapshot(
  snapshot: PackagingConversionSnapshot,
  req: SnapshotConversionRequest,
): PackagingConversionResult {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'Packaging conversion snapshot must be a plain object.',
    );
  }
  if (snapshot.snapshotSchemaVersion !== 1) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Unsupported packaging conversion snapshot schema version: "${String(snapshot.snapshotSchemaVersion)}".`,
    );
  }
  if (req.direction !== 'to_base' && req.direction !== 'from_base') {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      `Invalid conversion direction: "${String(req.direction)}". Expected "to_base" or "from_base".`,
    );
  }

  const tenantId = safeValidateId(snapshot.tenantId, 'snapshot.tenantId') as TenantId;
  const productId = asProductId(safeValidateId(snapshot.productId, 'snapshot.productId'));
  const packagingId = asPackagingId(safeValidateId(snapshot.packagingId, 'snapshot.packagingId'));
  const unitId = asUnitId(safeValidateId(snapshot.unitId, 'snapshot.unitId'));
  const baseUnitId = asUnitId(safeValidateId(snapshot.baseUnitId, 'snapshot.baseUnitId'));
  const packagingVersion = validateExpectedVersion(snapshot.packagingVersion);

  assertDimensionCompatible(snapshot.unitDimension, snapshot.baseUnitDimension);
  assertRationalBounds(snapshot.baseQtyPerPackage);

  const directRatio = parsePositiveRational(snapshot.baseQtyPerPackage);
  const effectiveFactor = req.direction === 'to_base' ? directRatio : invertRational(directRatio);
  const quantity = parseInputQuantity(req);
  const roundingMode = parseRoundingMode(req.roundingMode);

  const converted = convertQuantityBetweenUnits(
    quantity,
    req.direction === 'to_base' ? snapshot.unitDimension : snapshot.baseUnitDimension,
    req.direction === 'to_base' ? snapshot.baseUnitDimension : snapshot.unitDimension,
    effectiveFactor,
    roundingMode,
  );

  return Object.freeze({
    tenantId,
    productId,
    packagingId,
    packagingVersion,
    direction: req.direction,
    dimension: snapshot.unitDimension,
    unitId,
    baseUnitId,
    inputQuantity: serializeScaledQuantity(quantity),
    inputDecimal: scaledQuantityToString(quantity),
    outputQuantity: serializeScaledQuantity(converted),
    outputDecimal: scaledQuantityToString(converted),
    appliedFactor: Object.freeze(serializeRational(effectiveFactor)),
    roundingMode,
  });
}

export class PackagingService {
  private readonly repository: ProductPackagingRepository;
  private readonly productRepository: ProductRepository;
  private readonly unitRepository: UnitRepository;
  private readonly eventBus: DomainEventBus;
  private readonly resolveProductBaseUnit?: ProductBaseUnitResolver;
  private readonly hasActiveReferences?: ActivePackagingReferenceChecker;
  private readonly idempotencyStore: InMemoryPackagingIdempotencyStore;
  private readonly maxDepth: number;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;
  private readonly inFlight = new Map<
    string,
    { readonly requestHash: string; readonly promise: Promise<ProductPackagingRecord> }
  >();

  constructor(options: PackagingServiceOptions) {
    this.repository = options.repository;
    this.productRepository = options.productRepository;
    this.unitRepository = options.unitRepository;
    this.eventBus = options.eventBus;
    this.resolveProductBaseUnit = options.resolveProductBaseUnit;
    this.hasActiveReferences = options.hasActiveReferences;
    this.idempotencyStore =
      options.idempotencyStore ?? new InMemoryPackagingIdempotencyStore();
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_HIERARCHY_DEPTH;
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private assertAuthorized(
    ctx: PackagingExecutionContext,
    requiredPermission: PermissionCode,
    isStateMutating: boolean,
  ): {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string | null;
  } {
    if (!ctx?.principal) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Authenticated principal context is required.',
      );
    }

    const actorId = safeValidateId(ctx.principal.actorId, 'principal.actorId');
    const principalTenantId = safeValidateId(ctx.principal.tenantId, 'principal.tenantId');
    const targetTenantId = safeValidateId(ctx.targetTenantId, 'targetTenantId');
    const correlationId = safeValidateId(ctx.correlationId, 'correlationId');

    const decision = evaluateGovernanceGuard({
      principal: {
        ...ctx.principal,
        actorId,
        tenantId: principalTenantId,
      },
      targetTenantId,
      requiredPermission,
      isStateMutating,
    });

    if (!decision.allowed) {
      const isCrossTenant = principalTenantId !== targetTenantId;
      throw new TaxonomyError(
        isCrossTenant ? TaxonomyErrorCode.TenantMismatch : TaxonomyErrorCode.LifecycleBlocked,
        decision.reason,
        { reason: decision.reason },
      );
    }

    let idempotencyKey: string | null = null;
    if (isStateMutating) {
      idempotencyKey = safeValidateId(ctx.idempotencyKey, 'idempotencyKey');
    }

    return { tenantId: targetTenantId, actorId, correlationId, idempotencyKey };
  }

  private async executeIdempotent(
    tenantId: TenantId,
    operation: string,
    idempotencyKey: string,
    targetId: string | null,
    rawInput: unknown,
    work: () => Promise<ProductPackagingRecord>,
  ): Promise<ProductPackagingRecord> {
    const scopedKey = JSON.stringify([tenantId, operation, idempotencyKey]);
    const requestHash = hashMutationPayload(targetId, rawInput);

    const cached = this.idempotencyStore.get(scopedKey);
    if (cached) {
      if (cached.requestHash !== requestHash) {
        throw new TaxonomyError(
          TaxonomyErrorCode.IdempotencyConflict,
          'Idempotency key was already used with a different request payload.',
          { operation },
        );
      }
      return clonePackaging(cached.record);
    }

    const pending = this.inFlight.get(scopedKey);
    if (pending) {
      if (pending.requestHash !== requestHash) {
        throw new TaxonomyError(
          TaxonomyErrorCode.IdempotencyConflict,
          'Idempotency key is already in flight with a different request payload.',
          { operation },
        );
      }
      return clonePackaging(await pending.promise);
    }

    const promise = work();
    this.inFlight.set(scopedKey, { requestHash, promise });
    try {
      const result = await promise;
      this.idempotencyStore.set(scopedKey, { requestHash, record: result });
      return clonePackaging(result);
    } finally {
      this.inFlight.delete(scopedKey);
    }
  }

  private async recordAudit(params: {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly occurredAt: string;
    readonly record: ProductPackagingRecord;
    readonly eventType: TaxonomyEventType;
    readonly summary: string;
    readonly changes: readonly TaxonomyFieldChange[];
  }): Promise<TaxonomyHistoryEntry> {
    const entry: TaxonomyHistoryEntry = {
      id: this.idGenerator(),
      tenantId: params.tenantId,
      entityType: 'packaging',
      entityId: params.record.id,
      eventType: params.eventType,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      version: params.record.version,
      summary: params.summary,
      changes: params.changes,
    };

    const stored = await this.repository.appendHistory(entry);

    const event: DomainEventEnvelope<TaxonomyEventType, PackagingAuditEventPayload> = {
      eventId: stored.id,
      eventType: params.eventType,
      schemaVersion: 1,
      sourceDomain: DomainId.CoreDistribution,
      tenantId: params.tenantId,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      payload: {
        entityType: 'packaging',
        entityId: params.record.id,
        productId: params.record.productId,
        unitId: params.record.unitId,
        baseUnitId: params.record.baseUnitId,
        lifecycleStatus: params.record.lifecycleStatus,
        version: params.record.version,
        summary: params.summary,
        changes: params.changes,
      },
    };

    await this.eventBus.publish(event);
    return stored;
  }

  private async validateDisplayParent(params: {
    readonly tenantId: TenantId;
    readonly productId: ProductId;
    readonly nodeId: PackagingId;
    readonly parentPackagingId: PackagingId | null;
    readonly isUpdate: boolean;
  }): Promise<void> {
    if (params.parentPackagingId === null) {
      return;
    }

    if (params.parentPackagingId === params.nodeId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.HierarchyCycle,
        `Packaging "${params.nodeId}" cannot reference itself as parent.`,
        { nodeId: params.nodeId, proposedParentId: params.parentPackagingId },
      );
    }

    const parent = await this.repository.getById(params.tenantId, params.parentPackagingId);
    if (!parent) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Parent packaging "${params.parentPackagingId}" was not found in tenant scope.`,
      );
    }
    if (parent.productId !== params.productId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        `Parent packaging "${parent.code}" belongs to a different product and cannot be assigned.`,
        { parentProductId: parent.productId, expectedProductId: params.productId },
      );
    }
    if (parent.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Archived parent packaging "${parent.code}" cannot be assigned to active packaging.`,
      );
    }

    const allProductPackaging = await this.repository.listByProduct(
      params.tenantId,
      params.productId,
    );
    const parentLookup = new Map<PackagingId, PackagingId | null>();
    for (const item of allProductPackaging) {
      parentLookup.set(item.id, item.parentPackagingId);
    }

    const assignedDepth = assertNoHierarchyCycle<PackagingId>(
      params.nodeId,
      params.parentPackagingId,
      (id) => parentLookup.get(id) ?? null,
      this.maxDepth,
    );

    if (params.isUpdate) {
      const subtreeHeight = computeSubtreeHeight(params.nodeId, allProductPackaging);
      if (assignedDepth + subtreeHeight > this.maxDepth) {
        throw new TaxonomyError(
          TaxonomyErrorCode.MaxDepthExceeded,
          `Reparenting would push descendant packaging past maximum depth of ${this.maxDepth}.`,
          { assignedDepth, subtreeHeight, maxDepth: this.maxDepth },
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Packaging CRUD, Locking & Non-Destructive Lifecycle
  // -------------------------------------------------------------------------

  async createPackaging(
    ctx: PackagingExecutionContext,
    rawInput: ProductPackagingCreateInput,
  ): Promise<ProductPackagingRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const data = validatePackagingCreateInput(rawInput, auth.tenantId);
    assertRationalBounds(data.baseQtyPerPackage);

    return this.executeIdempotent(
      auth.tenantId,
      'packaging:create',
      auth.idempotencyKey!,
      null,
      rawInput,
      async () => {
        const [product, unit, baseUnit, resolvedBaseUnitId, anchoredBaseUnitId] =
          await Promise.all([
            this.productRepository.getById(auth.tenantId, data.productId),
            this.unitRepository.getUnitById(auth.tenantId, data.unitId),
            this.unitRepository.getUnitById(auth.tenantId, data.baseUnitId),
            this.resolveProductBaseUnit
              ? this.resolveProductBaseUnit(auth.tenantId, data.productId)
              : Promise.resolve(null),
            this.repository.getProductBaseUnitId(auth.tenantId, data.productId),
          ]);

        if (!product) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Product "${data.productId}" was not found in tenant scope.`,
          );
        }
        if (product.lifecycleStatus === ProductLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived product "${product.sku}" cannot accept new packaging configurations.`,
          );
        }

        if (!unit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Packaging unit "${data.unitId}" was not found in tenant scope.`,
          );
        }
        if (unit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived unit "${unit.code}" cannot be used in new packaging configurations.`,
          );
        }

        if (!baseUnit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Base unit "${data.baseUnitId}" was not found in tenant scope.`,
          );
        }
        if (baseUnit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived base unit "${baseUnit.code}" cannot be used in new packaging configurations.`,
          );
        }

        assertDimensionCompatible(unit.dimension, baseUnit.dimension);

        // Enforce single immutable base unit per product.
        if (
          resolvedBaseUnitId !== null &&
          anchoredBaseUnitId !== null &&
          resolvedBaseUnitId !== anchoredBaseUnitId
        ) {
          throw new TaxonomyError(
            TaxonomyErrorCode.PrimaryConflict,
            `Product "${product.sku}" has conflicting authoritative base unit "${resolvedBaseUnitId}" vs anchored packaging base unit "${anchoredBaseUnitId}".`,
            {
              productId: data.productId,
              resolvedBaseUnitId,
              anchoredBaseUnitId,
            },
          );
        }
        const authoritativeBaseUnitId = resolvedBaseUnitId ?? anchoredBaseUnitId;
        if (authoritativeBaseUnitId !== null && data.baseUnitId !== authoritativeBaseUnitId) {
          throw new TaxonomyError(
            TaxonomyErrorCode.PrimaryConflict,
            `Product "${product.sku}" is already anchored to base unit "${authoritativeBaseUnitId}" and cannot use "${data.baseUnitId}".`,
            {
              productId: data.productId,
              expectedBaseUnitId: authoritativeBaseUnitId,
              providedBaseUnitId: data.baseUnitId,
            },
          );
        }

        const existingCode = await this.repository.getByProductAndCode(
          auth.tenantId,
          data.productId,
          data.code,
        );
        if (existingCode) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DuplicateCode,
            `Packaging code "${data.code}" already exists for product "${product.sku}".`,
            { productId: data.productId, code: data.code },
          );
        }

        const newId = asPackagingId(this.idGenerator());
        await this.validateDisplayParent({
          tenantId: auth.tenantId,
          productId: data.productId,
          nodeId: newId,
          parentPackagingId: data.parentPackagingId,
          isUpdate: false,
        });

        const now = this.clock().toISOString();
        const record: ProductPackagingRecord = {
          id: newId,
          tenantId: auth.tenantId,
          productId: data.productId,
          code: data.code,
          nameEn: data.nameEn,
          nameUr: data.nameUr,
          unitId: data.unitId,
          baseUnitId: data.baseUnitId,
          baseQtyPerPackage: data.baseQtyPerPackage,
          parentPackagingId: data.parentPackagingId,
          isDefaultStock: data.isDefaultStock,
          isDefaultSales: data.isDefaultSales,
          isDefaultPurchase: data.isDefaultPurchase,
          grossWeightGrams: data.grossWeightGrams,
          netWeightGrams: data.netWeightGrams,
          isLocked: false,
          lifecycleStatus: TaxonomyLifecycleStatus.Active,
          version: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: auth.actorId,
          updatedBy: auth.actorId,
          deactivatedAt: null,
          deactivationReason: null,
        };

        const created = await this.repository.create(record);

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: created,
          eventType: TAXONOMY_EVENT_TYPES.PACKAGING_CREATED,
          summary: `Created packaging ${created.code} for product ${product.sku} (${created.baseQtyPerPackage.numerator}/${created.baseQtyPerPackage.denominator} ${baseUnit.symbol}).`,
          changes: [
            { field: 'productId', previousValue: null, nextValue: created.productId },
            { field: 'code', previousValue: null, nextValue: created.code },
            { field: 'unitId', previousValue: null, nextValue: created.unitId },
            { field: 'baseUnitId', previousValue: null, nextValue: created.baseUnitId },
            {
              field: 'baseQtyPerPackage',
              previousValue: null,
              nextValue: `${created.baseQtyPerPackage.numerator}/${created.baseQtyPerPackage.denominator}`,
            },
            { field: 'parentPackagingId', previousValue: null, nextValue: created.parentPackagingId },
            { field: 'isDefaultStock', previousValue: null, nextValue: created.isDefaultStock },
            { field: 'isDefaultSales', previousValue: null, nextValue: created.isDefaultSales },
            {
              field: 'isDefaultPurchase',
              previousValue: null,
              nextValue: created.isDefaultPurchase,
            },
            { field: 'lifecycleStatus', previousValue: null, nextValue: created.lifecycleStatus },
          ],
        });

        return created;
      },
    );
  }

  async getPackaging(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
  ): Promise<ProductPackagingRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));

    const record = await this.repository.getById(auth.tenantId, packagingId);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${packagingId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  async listPackaging(
    ctx: PackagingExecutionContext,
    filter: PackagingListFilter = {},
  ): Promise<PackagingListResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    return this.repository.list(auth.tenantId, filter);
  }

  async listPackagingByProduct(
    ctx: PackagingExecutionContext,
    rawProductId: string,
  ): Promise<readonly ProductPackagingRecord[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const productId = asProductId(safeValidateId(rawProductId, 'productId'));
    return this.repository.listByProduct(auth.tenantId, productId);
  }

  async getPackagingHistory(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));
    const existing = await this.repository.getById(auth.tenantId, packagingId);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${packagingId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, packagingId);
  }

  async updatePackaging(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
    rawInput: ProductPackagingUpdateInput,
  ): Promise<ProductPackagingRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Packaging update input must be a plain object.',
      );
    }

    const inputRecord = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in inputRecord && inputRecord.tenantId !== undefined) {
      const provided = safeValidateId(inputRecord.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    for (const key of Object.keys(inputRecord)) {
      if (IMMUTABLE_PACKAGING_UPDATE_FIELDS.has(key)) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          `Field "${key}" is immutable and cannot be updated.`,
        );
      }
    }

    const expectedVersion = validateExpectedVersion(inputRecord.expectedVersion);

    const patch: {
      nameEn?: string;
      nameUr?: string;
      parentPackagingId?: PackagingId | null;
      isDefaultStock?: boolean;
      isDefaultSales?: boolean;
      isDefaultPurchase?: boolean;
      grossWeightGrams?: string | null;
      netWeightGrams?: string | null;
    } = {};
    let hasField = false;

    const checkOptionalBool = (key: 'isDefaultStock' | 'isDefaultSales' | 'isDefaultPurchase') => {
      if (key in inputRecord && inputRecord[key] !== undefined) {
        if (typeof inputRecord[key] !== 'boolean') {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            `${key} must be a boolean.`,
          );
        }
        patch[key] = inputRecord[key] as boolean;
        hasField = true;
      }
    };

    if ('nameEn' in inputRecord && inputRecord.nameEn !== undefined) {
      patch.nameEn = validateRequiredText(inputRecord.nameEn, 'nameEn', 160);
      hasField = true;
    }
    if ('nameUr' in inputRecord && inputRecord.nameUr !== undefined) {
      patch.nameUr = validateRequiredText(inputRecord.nameUr, 'nameUr', 160);
      hasField = true;
    }
    if ('parentPackagingId' in inputRecord && inputRecord.parentPackagingId !== undefined) {
      patch.parentPackagingId =
        inputRecord.parentPackagingId === null
          ? null
          : asPackagingId(safeValidateId(inputRecord.parentPackagingId, 'parentPackagingId'));
      hasField = true;
    }
    checkOptionalBool('isDefaultStock');
    checkOptionalBool('isDefaultSales');
    checkOptionalBool('isDefaultPurchase');
    if ('grossWeightGrams' in inputRecord && inputRecord.grossWeightGrams !== undefined) {
      patch.grossWeightGrams = validateOptionalWeightGrams(
        inputRecord.grossWeightGrams,
        'grossWeightGrams',
      );
      hasField = true;
    }
    if ('netWeightGrams' in inputRecord && inputRecord.netWeightGrams !== undefined) {
      patch.netWeightGrams = validateOptionalWeightGrams(
        inputRecord.netWeightGrams,
        'netWeightGrams',
      );
      hasField = true;
    }

    if (!hasField) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'At least one permitted mutable field must be provided for packaging update.',
      );
    }

    return this.executeIdempotent(
      auth.tenantId,
      'packaging:update',
      auth.idempotencyKey!,
      packagingId,
      rawInput,
      async () => {
        const existing = await this.repository.getById(auth.tenantId, packagingId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Packaging "${packagingId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived packaging "${existing.code}" is read-only and cannot be modified.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const nextParentId =
          'parentPackagingId' in patch ? patch.parentPackagingId! : existing.parentPackagingId;
        if (nextParentId !== existing.parentPackagingId) {
          await this.validateDisplayParent({
            tenantId: auth.tenantId,
            productId: existing.productId,
            nodeId: existing.id,
            parentPackagingId: nextParentId,
            isUpdate: true,
          });
        }

        const nextGross =
          'grossWeightGrams' in patch ? patch.grossWeightGrams! : existing.grossWeightGrams;
        const nextNet =
          'netWeightGrams' in patch ? patch.netWeightGrams! : existing.netWeightGrams;
        if (nextGross !== null && nextNet !== null && BigInt(nextNet) > BigInt(nextGross)) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            'netWeightGrams cannot exceed grossWeightGrams.',
          );
        }

        const now = this.clock().toISOString();
        const nextRecord: ProductPackagingRecord = {
          ...existing,
          nameEn: patch.nameEn ?? existing.nameEn,
          nameUr: patch.nameUr ?? existing.nameUr,
          parentPackagingId: nextParentId,
          isDefaultStock: patch.isDefaultStock ?? existing.isDefaultStock,
          isDefaultSales: patch.isDefaultSales ?? existing.isDefaultSales,
          isDefaultPurchase: patch.isDefaultPurchase ?? existing.isDefaultPurchase,
          grossWeightGrams: nextGross,
          netWeightGrams: nextNet,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const changes = computePackagingChanges(existing, nextRecord);
        if (changes.length === 0) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            'No effective changes detected for packaging update.',
          );
        }

        const updated = await this.repository.update(
          auth.tenantId,
          packagingId,
          expectedVersion,
          nextRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: updated,
          eventType: TAXONOMY_EVENT_TYPES.PACKAGING_UPDATED,
          summary: `Updated packaging ${updated.code} (${changes.map((c) => c.field).join(', ')}).`,
          changes,
        });

        return updated;
      },
    );
  }

  /**
   * Permanently marks a packaging configuration as referenced/locked by
   * historical records. One-way transition: cannot be unlocked or modified.
   */
  async lockPackaging(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
    rawInput: { readonly tenantId?: TenantId; readonly expectedVersion: number },
  ): Promise<ProductPackagingRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Packaging lock input must be a plain object.',
      );
    }
    const inputRecord = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in inputRecord && inputRecord.tenantId !== undefined) {
      const provided = safeValidateId(inputRecord.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }
    const expectedVersion = validateExpectedVersion(inputRecord.expectedVersion);

    return this.executeIdempotent(
      auth.tenantId,
      'packaging:lock',
      auth.idempotencyKey!,
      packagingId,
      rawInput,
      async () => {
        const existing = await this.repository.getById(auth.tenantId, packagingId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Packaging "${packagingId}" was not found in tenant scope.`,
          );
        }
        if (existing.isLocked) {
          throw new TaxonomyError(
            TaxonomyErrorCode.PackagingLocked,
            `Packaging "${existing.code}" is already permanently locked.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const now = this.clock().toISOString();
        const nextRecord: ProductPackagingRecord = {
          ...existing,
          isLocked: true,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.update(
          auth.tenantId,
          packagingId,
          expectedVersion,
          nextRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: updated,
          eventType: TAXONOMY_EVENT_TYPES.PACKAGING_UPDATED,
          summary: `Locked packaging ${updated.code} to protect historical references.`,
          changes: [{ field: 'isLocked', previousValue: false, nextValue: true }],
        });

        return updated;
      },
    );
  }

  /**
   * Non-destructively archives a packaging configuration. Never cascades to
   * child packaging; blocks when active child packaging or external active
   * references exist. Preserves exact ratios for historical snapshots.
   */
  async archivePackaging(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
    rawInput: ProductPackagingDeactivateInput,
  ): Promise<ProductPackagingRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Packaging archive input must be a plain object.',
      );
    }

    const inputRecord = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in inputRecord && inputRecord.tenantId !== undefined) {
      const provided = safeValidateId(inputRecord.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    const expectedVersion = validateExpectedVersion(inputRecord.expectedVersion);
    const reason = validateRequiredText(inputRecord.reason, 'reason', 500);

    return this.executeIdempotent(
      auth.tenantId,
      'packaging:archive',
      auth.idempotencyKey!,
      packagingId,
      rawInput,
      async () => {
        const existing = await this.repository.getById(auth.tenantId, packagingId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Packaging "${packagingId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Packaging "${existing.code}" is already archived and read-only.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const hasChildren = await this.repository.hasActiveChildren(auth.tenantId, packagingId);
        if (hasChildren) {
          throw new TaxonomyError(
            TaxonomyErrorCode.LifecycleBlocked,
            `Cannot archive packaging "${existing.code}" while active child packaging references it.`,
            { packagingId, reason: 'active_children' },
          );
        }

        if (this.hasActiveReferences) {
          const hasRefs = await this.hasActiveReferences(auth.tenantId, packagingId);
          if (hasRefs) {
            throw new TaxonomyError(
              TaxonomyErrorCode.LifecycleBlocked,
              `Cannot archive packaging "${existing.code}" while active barcode or business references exist.`,
              { packagingId, reason: 'active_references' },
            );
          }
        }

        const now = this.clock().toISOString();
        const archivedRecord: ProductPackagingRecord = {
          ...existing,
          lifecycleStatus: TaxonomyLifecycleStatus.Archived,
          deactivatedAt: now,
          deactivationReason: reason,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.archive(
          auth.tenantId,
          packagingId,
          expectedVersion,
          archivedRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: updated,
          eventType: TAXONOMY_EVENT_TYPES.PACKAGING_DEACTIVATED,
          summary: `Archived packaging ${updated.code}: ${reason}`,
          changes: computePackagingChanges(existing, updated),
        });

        return updated;
      },
    );
  }

  // -------------------------------------------------------------------------
  // Direct Package <-> Product Base Unit Conversion & Snapshot Capture
  // -------------------------------------------------------------------------

  private async loadPackagingSnapshotInternal(
    tenantId: TenantId,
    packagingId: PackagingId,
    requireActive: boolean,
  ): Promise<PackagingConversionSnapshot> {
    const packaging = await this.repository.getById(tenantId, packagingId);
    if (!packaging) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${packagingId}" was not found in tenant scope.`,
      );
    }
    if (requireActive && packaging.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Archived packaging "${packaging.code}" cannot be used for new live conversions; use a historical PackagingConversionSnapshot.`,
      );
    }

    const [unit, baseUnit] = await Promise.all([
      this.unitRepository.getUnitById(tenantId, packaging.unitId),
      this.unitRepository.getUnitById(tenantId, packaging.baseUnitId),
    ]);
    if (!unit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging unit "${packaging.unitId}" was not found in tenant scope.`,
      );
    }
    if (!baseUnit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Base unit "${packaging.baseUnitId}" was not found in tenant scope.`,
      );
    }
    assertDimensionCompatible(unit.dimension, baseUnit.dimension);
    assertRationalBounds(packaging.baseQtyPerPackage);

    return Object.freeze({
      snapshotSchemaVersion: 1 as const,
      tenantId: packaging.tenantId,
      productId: packaging.productId,
      packagingId: packaging.id,
      packagingVersion: packaging.version,
      packagingCode: packaging.code,
      unitId: unit.id,
      unitCode: unit.code,
      unitSymbol: unit.symbol,
      unitDimension: unit.dimension,
      baseUnitId: baseUnit.id,
      baseUnitCode: baseUnit.code,
      baseUnitSymbol: baseUnit.symbol,
      baseUnitDimension: baseUnit.dimension,
      baseQtyPerPackage: Object.freeze(
        serializeRational(parsePositiveRational(packaging.baseQtyPerPackage)),
      ),
      packagingLifecycleStatus: packaging.lifecycleStatus,
      capturedAt: this.clock().toISOString(),
    });
  }

  /**
   * Captures an immutable, self-contained conversion snapshot for a packaging
   * configuration (works for both active and archived packaging so historical
   * reconstruction remains deterministic).
   */
  async capturePackagingSnapshot(
    ctx: PackagingExecutionContext,
    rawPackagingId: string,
  ): Promise<PackagingConversionSnapshot> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const packagingId = asPackagingId(safeValidateId(rawPackagingId, 'packagingId'));
    return this.loadPackagingSnapshotInternal(auth.tenantId, packagingId, false);
  }

  /**
   * Directly converts package quantity into the product's single base unit using
   * `packaging.baseQtyPerPackage`. NEVER walks `parentPackagingId`.
   */
  async convertPackageToBase(
    ctx: PackagingExecutionContext,
    req: PackagingConversionRequest,
  ): Promise<PackagingConversionResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const packagingId = asPackagingId(safeValidateId(req.packagingId, 'packagingId'));
    const snapshot = await this.loadPackagingSnapshotInternal(auth.tenantId, packagingId, true);
    return convertFromPackagingSnapshot(snapshot, {
      direction: 'to_base',
      quantityDecimal: req.quantityDecimal,
      quantityScaled: req.quantityScaled,
      roundingMode: req.roundingMode,
    });
  }

  /**
   * Directly converts product base-unit quantity into package units using the
   * exact reciprocal of `packaging.baseQtyPerPackage`. NEVER walks `parentPackagingId`.
   */
  async convertBaseToPackage(
    ctx: PackagingExecutionContext,
    req: PackagingConversionRequest,
  ): Promise<PackagingConversionResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const packagingId = asPackagingId(safeValidateId(req.packagingId, 'packagingId'));
    const snapshot = await this.loadPackagingSnapshotInternal(auth.tenantId, packagingId, true);
    return convertFromPackagingSnapshot(snapshot, {
      direction: 'from_base',
      quantityDecimal: req.quantityDecimal,
      quantityScaled: req.quantityScaled,
      roundingMode: req.roundingMode,
    });
  }
}
