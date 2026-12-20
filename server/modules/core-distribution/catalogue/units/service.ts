/**
 * Measurement Unit & Exact Rational Conversion Engine service for DISTROVA Phase 2.
 *
 * Enforces:
 * - Authenticated principal & tenant isolation via evaluateGovernanceGuard
 * - Explicit RBAC permissions (AI actors strictly blocked from mutations)
 * - Normalized tenant-unique unit codes and bilingual English/Urdu names
 * - Exactly ONE active base unit per (tenantId, dimension)
 * - Direct star-topology conversions ONLY (non-base unit -> dimension base unit);
 *   no unrestricted conversion graph, eliminating cycles and ambiguity
 * - Full-precision BigInt rational arithmetic (GCD-reduced, ZERO floats) with a
 *   single final rounding step preserving QUANTITY_SCALE = 1000 and RoundingMode
 * - Immutable conversion factors (never overwritten in place); non-destructive
 *   archival preserving historical records for exact reconstruction
 * - Optimistic concurrency (`expectedVersion`), idempotency replay/conflict,
 *   append-only history, and DomainEventBus event emission
 *
 * NON-ATOMIC LIMITATION (in-memory adapter):
 * Without ACID transactions or a transactional outbox, if `appendHistory` or
 * `eventBus.publish` fails after a repository write succeeds, the mutation
 * remains persisted in memory while history/event/idempotency cache are
 * incomplete.
 */

import crypto from 'node:crypto';
import { validateIdentifier } from '../../../../../src/shared/catalogue.ts';
import {
  asUnitConversionId,
  asUnitId,
  convertQuantityBetweenUnits,
  invertRational,
  multiplyRationals,
  parsePositiveRational,
  serializeRational,
  TAXONOMY_EVENT_TYPES,
  TAXONOMY_PERMISSIONS,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  validateUnitConversionCreateInput,
  validateUnitCreateInput,
  type ExactRational,
  type SerializedRational,
  type TaxonomyEventType,
  type TaxonomyFieldChange,
  type TaxonomyHistoryEntry,
  type UnitConversionCreateInput,
  type UnitConversionDeactivateInput,
  type UnitConversionId,
  type UnitConversionRecord,
  type UnitCreateInput,
  type UnitDeactivateInput,
  type UnitDimension,
  type UnitId,
  type UnitRecord,
  type UnitUpdateInput,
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
import type {
  UnitConversionListFilter,
  UnitConversionListResult,
  UnitListFilter,
  UnitListResult,
  UnitRepository,
} from './repository.ts';

export const MAX_RATIONAL_DIGITS = 78 as const;
export const MAX_QUANTITY_DIGITS = 78 as const;

export interface UnitExecutionContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

export interface AppliedConversionSnapshot {
  readonly id: UnitConversionId;
  readonly version: number;
  readonly fromUnitId: UnitId;
  readonly toUnitId: UnitId;
  readonly factor: SerializedRational;
  readonly effectiveFrom: string;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
}

export interface UnitConversionRequest {
  readonly fromUnitId: string;
  readonly toUnitId: string;
  /** Provide either decimal string (max 3 decimals) OR scaled integer string (QUANTITY_SCALE = 1000). */
  readonly quantityDecimal?: string;
  readonly quantityScaled?: string;
  readonly roundingMode?: RoundingMode;
}

export interface HistoricalConversionRequest extends UnitConversionRequest {
  /** Exact conversion record IDs captured in a historical business snapshot. */
  readonly conversionIds: readonly string[];
}

export interface UnitConversionResult {
  readonly tenantId: TenantId;
  readonly dimension: UnitDimension;
  readonly fromUnitId: UnitId;
  readonly toUnitId: UnitId;
  readonly inputQuantity: string;
  readonly inputDecimal: string;
  readonly outputQuantity: string;
  readonly outputDecimal: string;
  readonly combinedFactor: SerializedRational;
  readonly roundingMode: RoundingMode;
  readonly appliedConversions: readonly AppliedConversionSnapshot[];
}

export interface UnitAuditEventPayload {
  readonly entityType: 'unit' | 'unit_conversion';
  readonly entityId: string;
  readonly dimension: UnitDimension;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly TaxonomyFieldChange[];
}

export interface CachedUnitMutation {
  readonly requestHash: string;
  readonly record: UnitRecord | UnitConversionRecord;
}

/**
 * EXPLICITLY NON-PRODUCTION single-process idempotency cache using unambiguous
 * JSON tuple keys to prevent colon delimiter collisions.
 */
export class InMemoryUnitIdempotencyStore {
  readonly isNonProductionStore = true as const;
  private readonly entries = new Map<string, CachedUnitMutation>();
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  get(scopedKey: string): CachedUnitMutation | undefined {
    return this.entries.get(scopedKey);
  }

  set(scopedKey: string, value: CachedUnitMutation): void {
    if (this.entries.size >= this.maxEntries && !this.entries.has(scopedKey)) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(scopedKey, {
      requestHash: value.requestHash,
      record: Object.freeze({ ...value.record }),
    });
  }
}

export type ActiveUnitReferenceChecker = (
  tenantId: TenantId,
  unitId: UnitId,
) => Promise<boolean>;

export interface UnitServiceOptions {
  readonly repository: UnitRepository;
  readonly eventBus: DomainEventBus;
  readonly hasActiveReferences?: ActiveUnitReferenceChecker;
  readonly idempotencyStore?: InMemoryUnitIdempotencyStore;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const VALID_ROUNDING_MODES = new Set<string>(Object.values(RoundingMode));
const IMMUTABLE_UNIT_UPDATE_FIELDS = new Set<string>([
  'id',
  'code',
  'dimension',
  'isBaseUnit',
  'lifecycleStatus',
  'version',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'deactivatedAt',
  'deactivationReason',
]);

const UNIT_COMPARED_FIELDS: readonly (keyof UnitRecord)[] = [
  'symbol',
  'nameEn',
  'nameUr',
  'precisionDecimals',
  'lifecycleStatus',
  'deactivatedAt',
  'deactivationReason',
];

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

function parseInputQuantity(req: UnitConversionRequest): ScaledQuantity {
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

function snapshotConversion(conv: UnitConversionRecord): AppliedConversionSnapshot {
  return Object.freeze({
    id: conv.id,
    version: conv.version,
    fromUnitId: conv.fromUnitId,
    toUnitId: conv.toUnitId,
    factor: Object.freeze({ ...conv.factor }),
    effectiveFrom: conv.effectiveFrom,
    lifecycleStatus: conv.lifecycleStatus,
  });
}

function computeUnitChanges(before: UnitRecord, after: UnitRecord): TaxonomyFieldChange[] {
  const changes: TaxonomyFieldChange[] = [];
  for (const field of UNIT_COMPARED_FIELDS) {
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

export class UnitService {
  private readonly repository: UnitRepository;
  private readonly eventBus: DomainEventBus;
  private readonly hasActiveReferences?: ActiveUnitReferenceChecker;
  private readonly idempotencyStore: InMemoryUnitIdempotencyStore;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;

  constructor(options: UnitServiceOptions) {
    this.repository = options.repository;
    this.eventBus = options.eventBus;
    this.hasActiveReferences = options.hasActiveReferences;
    this.idempotencyStore = options.idempotencyStore ?? new InMemoryUnitIdempotencyStore();
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private assertAuthorized(
    ctx: UnitExecutionContext,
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

  private async executeIdempotent<TRecord extends UnitRecord | UnitConversionRecord>(
    tenantId: TenantId,
    operation: string,
    idempotencyKey: string,
    targetId: string | null,
    rawInput: unknown,
    work: () => Promise<TRecord>,
  ): Promise<TRecord> {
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
      return Object.freeze({ ...cached.record }) as TRecord;
    }

    const result = await work();
    this.idempotencyStore.set(scopedKey, { requestHash, record: result });
    return result;
  }

  private async recordAudit(params: {
    readonly tenantId: TenantId;
    readonly actorId: string;
    readonly correlationId: string;
    readonly idempotencyKey: string;
    readonly occurredAt: string;
    readonly entityType: 'unit' | 'unit_conversion';
    readonly entityId: string;
    readonly dimension: UnitDimension;
    readonly lifecycleStatus: TaxonomyLifecycleStatus;
    readonly version: number;
    readonly eventType: TaxonomyEventType;
    readonly summary: string;
    readonly changes: readonly TaxonomyFieldChange[];
  }): Promise<TaxonomyHistoryEntry> {
    const entry: TaxonomyHistoryEntry = {
      id: this.idGenerator(),
      tenantId: params.tenantId,
      entityType: params.entityType,
      entityId: params.entityId,
      eventType: params.eventType,
      actorId: params.actorId,
      occurredAt: params.occurredAt,
      correlationId: params.correlationId,
      idempotencyKey: params.idempotencyKey,
      version: params.version,
      summary: params.summary,
      changes: params.changes,
    };

    const stored = await this.repository.appendHistory(entry);

    const event: DomainEventEnvelope<TaxonomyEventType, UnitAuditEventPayload> = {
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
        entityType: params.entityType,
        entityId: params.entityId,
        dimension: params.dimension,
        lifecycleStatus: params.lifecycleStatus,
        version: params.version,
        summary: params.summary,
        changes: params.changes,
      },
    };

    await this.eventBus.publish(event);
    return stored;
  }

  // -------------------------------------------------------------------------
  // Unit CRUD & Lifecycle
  // -------------------------------------------------------------------------

  async createUnit(ctx: UnitExecutionContext, rawInput: UnitCreateInput): Promise<UnitRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const data = validateUnitCreateInput(rawInput, auth.tenantId);

    return this.executeIdempotent(
      auth.tenantId,
      'unit:create',
      auth.idempotencyKey!,
      null,
      rawInput,
      async () => {
        const existingCode = await this.repository.getUnitByCode(auth.tenantId, data.code);
        if (existingCode) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DuplicateCode,
            `Unit code "${data.code}" already exists in tenant "${auth.tenantId}".`,
            { code: data.code },
          );
        }

        if (data.isBaseUnit) {
          const existingBase = await this.repository.getActiveBaseUnit(
            auth.tenantId,
            data.dimension,
          );
          if (existingBase) {
            throw new TaxonomyError(
              TaxonomyErrorCode.PrimaryConflict,
              `Dimension "${data.dimension}" already has active base unit "${existingBase.code}".`,
              { dimension: data.dimension, existingBaseUnitId: existingBase.id },
            );
          }
        }

        const now = this.clock().toISOString();
        const record: UnitRecord = {
          id: asUnitId(this.idGenerator()),
          tenantId: auth.tenantId,
          code: data.code,
          symbol: data.symbol,
          nameEn: data.nameEn,
          nameUr: data.nameUr,
          dimension: data.dimension,
          isBaseUnit: data.isBaseUnit,
          precisionDecimals: data.precisionDecimals,
          lifecycleStatus: TaxonomyLifecycleStatus.Active,
          version: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: auth.actorId,
          updatedBy: auth.actorId,
          deactivatedAt: null,
          deactivationReason: null,
        };

        const created = await this.repository.createUnit(record);

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit',
          entityId: created.id,
          dimension: created.dimension,
          lifecycleStatus: created.lifecycleStatus,
          version: created.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_CREATED,
          summary: `Created unit ${created.code} (${created.dimension}${created.isBaseUnit ? ', base' : ''}).`,
          changes: [
            { field: 'code', previousValue: null, nextValue: created.code },
            { field: 'symbol', previousValue: null, nextValue: created.symbol },
            { field: 'dimension', previousValue: null, nextValue: created.dimension },
            { field: 'isBaseUnit', previousValue: null, nextValue: created.isBaseUnit },
            { field: 'lifecycleStatus', previousValue: null, nextValue: created.lifecycleStatus },
          ],
        });

        return created;
      },
    );
  }

  async getUnit(ctx: UnitExecutionContext, rawUnitId: string): Promise<UnitRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const unitId = asUnitId(safeValidateId(rawUnitId, 'unitId'));

    const record = await this.repository.getUnitById(auth.tenantId, unitId);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit "${unitId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  async listUnits(
    ctx: UnitExecutionContext,
    filter: UnitListFilter = {},
  ): Promise<UnitListResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    return this.repository.listUnits(auth.tenantId, filter);
  }

  async getUnitHistory(
    ctx: UnitExecutionContext,
    rawUnitId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const unitId = asUnitId(safeValidateId(rawUnitId, 'unitId'));
    const existing = await this.repository.getUnitById(auth.tenantId, unitId);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit "${unitId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, 'unit', unitId);
  }

  async updateUnit(
    ctx: UnitExecutionContext,
    rawUnitId: string,
    rawInput: UnitUpdateInput,
  ): Promise<UnitRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const unitId = asUnitId(safeValidateId(rawUnitId, 'unitId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Unit update input must be a plain object.',
      );
    }

    const record = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in record && record.tenantId !== undefined) {
      const provided = safeValidateId(record.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    for (const key of Object.keys(record)) {
      if (IMMUTABLE_UNIT_UPDATE_FIELDS.has(key)) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          `Field "${key}" is immutable and cannot be updated.`,
        );
      }
    }

    const expectedVersion = validateExpectedVersion(record.expectedVersion);

    const patch: {
      symbol?: string;
      nameEn?: string;
      nameUr?: string;
      precisionDecimals?: 0 | 1 | 2 | 3;
    } = {};
    let hasField = false;

    if ('symbol' in record && record.symbol !== undefined) {
      patch.symbol = validateRequiredText(record.symbol, 'symbol', 16);
      hasField = true;
    }
    if ('nameEn' in record && record.nameEn !== undefined) {
      patch.nameEn = validateRequiredText(record.nameEn, 'nameEn', 120);
      hasField = true;
    }
    if ('nameUr' in record && record.nameUr !== undefined) {
      patch.nameUr = validateRequiredText(record.nameUr, 'nameUr', 120);
      hasField = true;
    }
    if ('precisionDecimals' in record && record.precisionDecimals !== undefined) {
      const prec = record.precisionDecimals;
      if (prec !== 0 && prec !== 1 && prec !== 2 && prec !== 3) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          'precisionDecimals must be an integer between 0 and 3.',
        );
      }
      patch.precisionDecimals = prec;
      hasField = true;
    }

    if (!hasField) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'At least one permitted mutable field must be provided for unit update.',
      );
    }

    return this.executeIdempotent(
      auth.tenantId,
      'unit:update',
      auth.idempotencyKey!,
      unitId,
      rawInput,
      async () => {
        const existing = await this.repository.getUnitById(auth.tenantId, unitId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Unit "${unitId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Archived unit "${existing.code}" is read-only and cannot be modified.`,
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
        const nextRecord: UnitRecord = {
          ...existing,
          symbol: patch.symbol ?? existing.symbol,
          nameEn: patch.nameEn ?? existing.nameEn,
          nameUr: patch.nameUr ?? existing.nameUr,
          precisionDecimals: patch.precisionDecimals ?? existing.precisionDecimals,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const changes = computeUnitChanges(existing, nextRecord);
        if (changes.length === 0) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            'No effective changes detected for unit update.',
          );
        }

        const updated = await this.repository.updateUnit(
          auth.tenantId,
          unitId,
          expectedVersion,
          nextRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit',
          entityId: updated.id,
          dimension: updated.dimension,
          lifecycleStatus: updated.lifecycleStatus,
          version: updated.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_UPDATED,
          summary: `Updated unit ${updated.code} (${changes.map((c) => c.field).join(', ')}).`,
          changes,
        });

        return updated;
      },
    );
  }

  async archiveUnit(
    ctx: UnitExecutionContext,
    rawUnitId: string,
    rawInput: UnitDeactivateInput,
  ): Promise<UnitRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const unitId = asUnitId(safeValidateId(rawUnitId, 'unitId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Unit archive input must be a plain object.',
      );
    }

    const record = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in record && record.tenantId !== undefined) {
      const provided = safeValidateId(record.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    const expectedVersion = validateExpectedVersion(record.expectedVersion);
    const reason = validateRequiredText(record.reason, 'reason', 500);

    return this.executeIdempotent(
      auth.tenantId,
      'unit:archive',
      auth.idempotencyKey!,
      unitId,
      rawInput,
      async () => {
        const existing = await this.repository.getUnitById(auth.tenantId, unitId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Unit "${unitId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Unit "${existing.code}" is already archived and read-only.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        const hasConversions = await this.repository.hasActiveConversionsForUnit(
          auth.tenantId,
          unitId,
        );
        if (hasConversions) {
          throw new TaxonomyError(
            TaxonomyErrorCode.LifecycleBlocked,
            `Cannot archive unit "${existing.code}" while active unit conversions reference it.`,
            { unitId, reason: 'active_conversions' },
          );
        }

        if (this.hasActiveReferences) {
          const hasRefs = await this.hasActiveReferences(auth.tenantId, unitId);
          if (hasRefs) {
            throw new TaxonomyError(
              TaxonomyErrorCode.LifecycleBlocked,
              `Cannot archive unit "${existing.code}" while active business or packaging references exist.`,
              { unitId, reason: 'active_references' },
            );
          }
        }

        const now = this.clock().toISOString();
        const archivedRecord: UnitRecord = {
          ...existing,
          lifecycleStatus: TaxonomyLifecycleStatus.Archived,
          deactivatedAt: now,
          deactivationReason: reason,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.archiveUnit(
          auth.tenantId,
          unitId,
          expectedVersion,
          archivedRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit',
          entityId: updated.id,
          dimension: updated.dimension,
          lifecycleStatus: updated.lifecycleStatus,
          version: updated.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_DEACTIVATED,
          summary: `Archived unit ${updated.code}: ${reason}`,
          changes: computeUnitChanges(existing, updated),
        });

        return updated;
      },
    );
  }

  // -------------------------------------------------------------------------
  // Direct-to-Base-Unit Conversions (Immutable factors, versioned lifecycle)
  // -------------------------------------------------------------------------

  async createConversion(
    ctx: UnitExecutionContext,
    rawInput: UnitConversionCreateInput,
  ): Promise<UnitConversionRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const data = validateUnitConversionCreateInput(rawInput, auth.tenantId);
    assertRationalBounds(data.factor);

    return this.executeIdempotent(
      auth.tenantId,
      'conversion:create',
      auth.idempotencyKey!,
      null,
      rawInput,
      async () => {
        const [fromUnit, toUnit] = await Promise.all([
          this.repository.getUnitById(auth.tenantId, data.fromUnitId),
          this.repository.getUnitById(auth.tenantId, data.toUnitId),
        ]);

        if (!fromUnit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Source unit "${data.fromUnitId}" was not found in tenant scope.`,
          );
        }
        if (!toUnit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Target unit "${data.toUnitId}" was not found in tenant scope.`,
          );
        }

        if (fromUnit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Source unit "${fromUnit.code}" is archived and cannot be used in new conversions.`,
          );
        }
        if (toUnit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Target unit "${toUnit.code}" is archived and cannot be used in new conversions.`,
          );
        }

        if (fromUnit.dimension !== toUnit.dimension || fromUnit.dimension !== data.dimension) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DimensionMismatch,
            `Conversion units must share declared dimension "${data.dimension}" (source="${fromUnit.dimension}", target="${toUnit.dimension}").`,
            {
              declaredDimension: data.dimension,
              sourceDimension: fromUnit.dimension,
              targetDimension: toUnit.dimension,
            },
          );
        }

        // Enforce direct star topology to the explicit dimension base unit.
        if (!toUnit.isBaseUnit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.InvalidConversionFactor,
            `Target unit "${toUnit.code}" must be the active base unit for dimension "${data.dimension}". Unrestricted unit graphs are disallowed.`,
            { toUnitId: toUnit.id, dimension: data.dimension },
          );
        }
        if (fromUnit.isBaseUnit) {
          throw new TaxonomyError(
            TaxonomyErrorCode.InvalidConversionFactor,
            `Base unit "${fromUnit.code}" cannot define an outgoing conversion to itself or another base unit.`,
            { fromUnitId: fromUnit.id, dimension: data.dimension },
          );
        }

        const existingActive = await this.repository.getActiveConversion(
          auth.tenantId,
          data.fromUnitId,
          data.toUnitId,
        );
        if (existingActive) {
          throw new TaxonomyError(
            TaxonomyErrorCode.PrimaryConflict,
            `An active conversion from "${fromUnit.code}" to "${toUnit.code}" already exists (archive it before defining a replacement).`,
            { existingConversionId: existingActive.id },
          );
        }

        const now = this.clock().toISOString();
        const record: UnitConversionRecord = {
          id: asUnitConversionId(this.idGenerator()),
          tenantId: auth.tenantId,
          fromUnitId: data.fromUnitId,
          toUnitId: data.toUnitId,
          dimension: data.dimension,
          factor: data.factor,
          effectiveFrom: data.effectiveFrom,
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

        const created = await this.repository.createConversion(record);

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit_conversion',
          entityId: created.id,
          dimension: created.dimension,
          lifecycleStatus: created.lifecycleStatus,
          version: created.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_CONVERSION_CREATED,
          summary: `Created conversion ${fromUnit.code} -> ${toUnit.code} (${created.factor.numerator}/${created.factor.denominator}).`,
          changes: [
            { field: 'fromUnitId', previousValue: null, nextValue: created.fromUnitId },
            { field: 'toUnitId', previousValue: null, nextValue: created.toUnitId },
            {
              field: 'factor',
              previousValue: null,
              nextValue: `${created.factor.numerator}/${created.factor.denominator}`,
            },
            { field: 'effectiveFrom', previousValue: null, nextValue: created.effectiveFrom },
          ],
        });

        return created;
      },
    );
  }

  async getConversion(
    ctx: UnitExecutionContext,
    rawConversionId: string,
  ): Promise<UnitConversionRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const conversionId = asUnitConversionId(safeValidateId(rawConversionId, 'conversionId'));

    const record = await this.repository.getConversionById(auth.tenantId, conversionId);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit conversion "${conversionId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  async listConversions(
    ctx: UnitExecutionContext,
    filter: UnitConversionListFilter = {},
  ): Promise<UnitConversionListResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    return this.repository.listConversions(auth.tenantId, filter);
  }

  async getConversionHistory(
    ctx: UnitExecutionContext,
    rawConversionId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const conversionId = asUnitConversionId(safeValidateId(rawConversionId, 'conversionId'));
    const existing = await this.repository.getConversionById(auth.tenantId, conversionId);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Unit conversion "${conversionId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, 'unit_conversion', conversionId);
  }

  /**
   * Permanently marks a conversion as referenced/locked by business records.
   * Locked conversions cannot be unlocked or modified in place.
   */
  async lockConversion(
    ctx: UnitExecutionContext,
    rawConversionId: string,
    rawInput: { readonly tenantId?: TenantId; readonly expectedVersion: number },
  ): Promise<UnitConversionRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const conversionId = asUnitConversionId(safeValidateId(rawConversionId, 'conversionId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Conversion lock input must be a plain object.',
      );
    }
    const expectedVersion = validateExpectedVersion(rawInput.expectedVersion);

    return this.executeIdempotent(
      auth.tenantId,
      'conversion:lock',
      auth.idempotencyKey!,
      conversionId,
      rawInput,
      async () => {
        const existing = await this.repository.getConversionById(auth.tenantId, conversionId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Unit conversion "${conversionId}" was not found in tenant scope.`,
          );
        }
        if (existing.isLocked) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ConversionLocked,
            `Unit conversion "${conversionId}" is already permanently locked.`,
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
        const nextRecord: UnitConversionRecord = {
          ...existing,
          isLocked: true,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.updateConversion(
          auth.tenantId,
          conversionId,
          expectedVersion,
          nextRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit_conversion',
          entityId: updated.id,
          dimension: updated.dimension,
          lifecycleStatus: updated.lifecycleStatus,
          version: updated.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_CONVERSION_CREATED,
          summary: `Locked unit conversion ${updated.id} to protect historical references.`,
          changes: [{ field: 'isLocked', previousValue: false, nextValue: true }],
        });

        return updated;
      },
    );
  }

  /**
   * Non-destructively archives a conversion definition so future conversions stop
   * selecting it while preserving its exact factor and version for historical
   * reconstruction.
   */
  async archiveConversion(
    ctx: UnitExecutionContext,
    rawConversionId: string,
    rawInput: UnitConversionDeactivateInput,
  ): Promise<UnitConversionRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const conversionId = asUnitConversionId(safeValidateId(rawConversionId, 'conversionId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Conversion archive input must be a plain object.',
      );
    }

    const record = rawInput as unknown as Record<string, unknown>;
    if ('tenantId' in record && record.tenantId !== undefined) {
      const provided = safeValidateId(record.tenantId, 'tenantId');
      if (provided !== auth.tenantId) {
        throw new TaxonomyError(
          TaxonomyErrorCode.TenantMismatch,
          'Payload tenantId does not match the authorized tenant context.',
        );
      }
    }

    const expectedVersion = validateExpectedVersion(record.expectedVersion);
    const reason = validateRequiredText(record.reason, 'reason', 500);

    return this.executeIdempotent(
      auth.tenantId,
      'conversion:archive',
      auth.idempotencyKey!,
      conversionId,
      rawInput,
      async () => {
        const existing = await this.repository.getConversionById(auth.tenantId, conversionId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Unit conversion "${conversionId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Unit conversion "${conversionId}" is already archived.`,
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
        const archivedRecord: UnitConversionRecord = {
          ...existing,
          lifecycleStatus: TaxonomyLifecycleStatus.Archived,
          deactivatedAt: now,
          deactivationReason: reason,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.archiveConversion(
          auth.tenantId,
          conversionId,
          expectedVersion,
          archivedRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          entityType: 'unit_conversion',
          entityId: updated.id,
          dimension: updated.dimension,
          lifecycleStatus: updated.lifecycleStatus,
          version: updated.version,
          eventType: TAXONOMY_EVENT_TYPES.UNIT_CONVERSION_DEACTIVATED,
          summary: `Archived unit conversion ${updated.id}: ${reason}`,
          changes: [
            {
              field: 'lifecycleStatus',
              previousValue: existing.lifecycleStatus,
              nextValue: updated.lifecycleStatus,
            },
            { field: 'deactivationReason', previousValue: null, nextValue: reason },
          ],
        });

        return updated;
      },
    );
  }

  // -------------------------------------------------------------------------
  // Exact Rational Conversion Engine (single final rounding step)
  // -------------------------------------------------------------------------

  private computeExactConversion(
    tenantId: TenantId,
    fromUnit: UnitRecord,
    toUnit: UnitRecord,
    quantity: ScaledQuantity,
    roundingMode: RoundingMode,
    fromToBaseConv: UnitConversionRecord | null,
    toToBaseConv: UnitConversionRecord | null,
  ): UnitConversionResult {
    let combinedFactor: ExactRational = { numerator: 1n, denominator: 1n };
    const applied: AppliedConversionSnapshot[] = [];

    if (fromUnit.id !== toUnit.id) {
      if (!fromUnit.isBaseUnit) {
        if (!fromToBaseConv) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `No conversion defined from "${fromUnit.code}" to base unit for dimension "${fromUnit.dimension}".`,
          );
        }
        const f = parsePositiveRational(fromToBaseConv.factor);
        combinedFactor = multiplyRationals(combinedFactor, f);
        applied.push(snapshotConversion(fromToBaseConv));
      }

      if (!toUnit.isBaseUnit) {
        if (!toToBaseConv) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `No conversion defined from "${toUnit.code}" to base unit for dimension "${toUnit.dimension}".`,
          );
        }
        const inv = invertRational(parsePositiveRational(toToBaseConv.factor));
        combinedFactor = multiplyRationals(combinedFactor, inv);
        applied.push(snapshotConversion(toToBaseConv));
      }
    }

    const serializedFactor = serializeRational(combinedFactor);
    const converted = convertQuantityBetweenUnits(
      quantity,
      fromUnit.dimension,
      toUnit.dimension,
      combinedFactor,
      roundingMode,
    );

    return {
      tenantId,
      dimension: fromUnit.dimension,
      fromUnitId: fromUnit.id,
      toUnitId: toUnit.id,
      inputQuantity: serializeScaledQuantity(quantity),
      inputDecimal: scaledQuantityToString(quantity),
      outputQuantity: serializeScaledQuantity(converted),
      outputDecimal: scaledQuantityToString(converted),
      combinedFactor: serializedFactor,
      roundingMode,
      appliedConversions: Object.freeze(applied),
    };
  }

  /**
   * Pure deterministic read converting a quantity between two active units of
   * the same dimension through the tenant's single explicit base unit.
   * Performs full BigInt rational math and rounds exactly ONCE at the end.
   */
  async convertQuantity(
    ctx: UnitExecutionContext,
    req: UnitConversionRequest,
  ): Promise<UnitConversionResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const fromUnitId = asUnitId(safeValidateId(req.fromUnitId, 'fromUnitId'));
    const toUnitId = asUnitId(safeValidateId(req.toUnitId, 'toUnitId'));
    const quantity = parseInputQuantity(req);
    const roundingMode = parseRoundingMode(req.roundingMode);

    const [fromUnit, toUnit] = await Promise.all([
      this.repository.getUnitById(auth.tenantId, fromUnitId),
      this.repository.getUnitById(auth.tenantId, toUnitId),
    ]);

    if (!fromUnit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Source unit "${fromUnitId}" was not found in tenant scope.`,
      );
    }
    if (!toUnit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Target unit "${toUnitId}" was not found in tenant scope.`,
      );
    }
    if (fromUnit.dimension !== toUnit.dimension) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DimensionMismatch,
        `Cannot convert between incompatible dimensions "${fromUnit.dimension}" and "${toUnit.dimension}".`,
        { sourceDimension: fromUnit.dimension, targetDimension: toUnit.dimension },
      );
    }
    if (fromUnit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Source unit "${fromUnit.code}" is archived.`,
      );
    }
    if (toUnit.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Target unit "${toUnit.code}" is archived.`,
      );
    }

    if (fromUnit.id === toUnit.id) {
      return this.computeExactConversion(
        auth.tenantId,
        fromUnit,
        toUnit,
        quantity,
        roundingMode,
        null,
        null,
      );
    }

    const baseUnit = await this.repository.getActiveBaseUnit(auth.tenantId, fromUnit.dimension);
    if (!baseUnit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `No active base unit is configured for dimension "${fromUnit.dimension}".`,
      );
    }

    const [fromToBaseConv, toToBaseConv] = await Promise.all([
      fromUnit.isBaseUnit
        ? Promise.resolve(null)
        : this.repository.getActiveConversion(auth.tenantId, fromUnit.id, baseUnit.id),
      toUnit.isBaseUnit
        ? Promise.resolve(null)
        : this.repository.getActiveConversion(auth.tenantId, toUnit.id, baseUnit.id),
    ]);

    return this.computeExactConversion(
      auth.tenantId,
      fromUnit,
      toUnit,
      quantity,
      roundingMode,
      fromToBaseConv,
      toToBaseConv,
    );
  }

  /**
   * Reconstructs a historical quantity conversion using the exact conversion
   * record IDs captured at transaction time (works even after those conversions
   * or units have been archived).
   */
  async reconstructHistoricalConversion(
    ctx: UnitExecutionContext,
    req: HistoricalConversionRequest,
  ): Promise<UnitConversionResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const fromUnitId = asUnitId(safeValidateId(req.fromUnitId, 'fromUnitId'));
    const toUnitId = asUnitId(safeValidateId(req.toUnitId, 'toUnitId'));
    const quantity = parseInputQuantity(req);
    const roundingMode = parseRoundingMode(req.roundingMode);

    const [fromUnit, toUnit] = await Promise.all([
      this.repository.getUnitById(auth.tenantId, fromUnitId),
      this.repository.getUnitById(auth.tenantId, toUnitId),
    ]);

    if (!fromUnit || !toUnit) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        'One or both units referenced by the historical snapshot were not found in tenant scope.',
      );
    }
    if (fromUnit.dimension !== toUnit.dimension) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DimensionMismatch,
        `Incompatible historical dimensions "${fromUnit.dimension}" and "${toUnit.dimension}".`,
      );
    }

    const loaded = await Promise.all(
      req.conversionIds.map(async (rawId) => {
        const id = asUnitConversionId(safeValidateId(rawId, 'conversionId'));
        const rec = await this.repository.getConversionById(auth.tenantId, id);
        if (!rec) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Historical conversion "${id}" was not found in tenant scope.`,
          );
        }
        return rec;
      }),
    );

    const fromToBaseConv = fromUnit.isBaseUnit
      ? null
      : (loaded.find((c) => c.fromUnitId === fromUnit.id) ?? null);
    const toToBaseConv = toUnit.isBaseUnit
      ? null
      : (loaded.find((c) => c.fromUnitId === toUnit.id) ?? null);

    if (fromToBaseConv && fromToBaseConv.dimension !== fromUnit.dimension) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DimensionMismatch,
        'Historical source conversion dimension does not match source unit.',
      );
    }
    if (toToBaseConv && toToBaseConv.dimension !== toUnit.dimension) {
      throw new TaxonomyError(
        TaxonomyErrorCode.DimensionMismatch,
        'Historical target conversion dimension does not match target unit.',
      );
    }
    if (fromToBaseConv && toToBaseConv && fromToBaseConv.toUnitId !== toToBaseConv.toUnitId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidConversionFactor,
        'Historical conversions do not share a common base unit.',
      );
    }
    if (fromUnit.isBaseUnit && toToBaseConv && toToBaseConv.toUnitId !== fromUnit.id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidConversionFactor,
        'Historical target conversion does not anchor to the specified source base unit.',
      );
    }
    if (toUnit.isBaseUnit && fromToBaseConv && fromToBaseConv.toUnitId !== toUnit.id) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidConversionFactor,
        'Historical source conversion does not anchor to the specified target base unit.',
      );
    }

    return this.computeExactConversion(
      auth.tenantId,
      fromUnit,
      toUnit,
      quantity,
      roundingMode,
      fromToBaseConv,
      toToBaseConv,
    );
  }
}
