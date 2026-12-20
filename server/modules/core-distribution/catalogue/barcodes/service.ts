/**
 * Barcode Management & Validation service for DISTROVA Phase 2 (P3.2.6).
 *
 * Reuses verified P3.2.1–P3.2.5 taxonomy contracts, GS1 Mod-10 check-digit
 * helpers, error codes, governance guards, and DomainEventBus infrastructure.
 *
 * STRICT SYMBOLOGY-SPECIFIC NORMALIZATION (NO BLIND TRIMMING/UPPERCASING/COERCION):
 * - EAN-8 / EAN-13 / UPC-A / ITF-14:
 *   Exact fixed length (8/13/12/14), ASCII digits 0-9 only, NO trimming,
 *   leading zeros preserved verbatim, GS1 Mod-10 check digit verified.
 *   UPC-A (12 digits) and EAN-13 (13 digits) remain strictly DISTINCT identities.
 * - CODE128:
 *   1-80 printable ASCII (0x20-0x7E), no leading/trailing spaces, no control
 *   characters, case-sensitive, NO GTIN check digit.
 * - GS1-128:
 *   1-80 printable non-whitespace ASCII (0x21-0x7E), no control characters
 *   (including ASCII 0x1D FNC1/GS). Syntactic representation check ONLY — does
 *   NOT claim full GS1 Application Identifier parsing or barcode encoding.
 * - INTERNAL:
 *   3-64 ASCII alphanumeric + ".", "_", "-" starting with alphanumeric, NO
 *   whitespace/trimming; explicit ASCII uppercase folding ONLY, preserving
 *   leading zeros verbatim. NO GTIN check digit.
 *
 * NOTE ON P3.2.2 COMPATIBILITY:
 * Shared `normalizeBarcodeValue` / `validateBarcodeFormat` in
 * `src/shared/catalogueTaxonomy.ts` trim surrounding whitespace (asserted by
 * P3.2.2 unit tests). To preserve P3.2.2 tests untouched while enforcing
 * P3.2.6's strict no-silent-trimming policy, this service implements
 * `normalizeAndValidateBarcodeStrict` while reusing `assertValidSymbology`,
 * `computeGtinCheckDigit`, and `validateGtinCheckDigit` directly.
 *
 * NON-ATOMIC LIMITATION (in-memory adapter):
 * Without ACID transactions, multi-process row locking, partial unique indexes,
 * PostgreSQL RLS, or a transactional outbox, if `appendHistory` or
 * `eventBus.publish` fails after a repository write succeeds, the mutation
 * remains persisted in memory while history, event publication, and the
 * idempotency cache remain incomplete.
 */

import crypto from 'node:crypto';
import {
  asProductId,
  ProductLifecycleStatus,
  validateIdentifier,
  type ProductId,
} from '../../../../../src/shared/catalogue.ts';
import {
  asBarcodeId,
  asPackagingId,
  assertValidSymbology,
  BarcodeSymbology,
  computeGtinCheckDigit,
  TAXONOMY_EVENT_TYPES,
  TAXONOMY_PERMISSIONS,
  TaxonomyError,
  TaxonomyErrorCode,
  TaxonomyLifecycleStatus,
  validateGtinCheckDigit,
  type BarcodeId,
  type BarcodeLookupResult,
  type GtinSymbology,
  type PackagingId,
  type ProductBarcodeCreateInput,
  type ProductBarcodeDeactivateInput,
  type ProductBarcodeRecord,
  type ProductBarcodeUpdateInput,
  type TaxonomyEventType,
  type TaxonomyFieldChange,
  type TaxonomyHistoryEntry,
} from '../../../../../src/shared/catalogueTaxonomy.ts';
import { DomainId } from '../../../../../src/shared/constants.ts';
import type { DomainEventEnvelope } from '../../../../../src/shared/events.ts';
import {
  evaluateGovernanceGuard,
  type AuthPrincipal,
  type PermissionCode,
  type TenantId,
} from '../../../../../src/shared/security.ts';
import type { DomainEventBus } from '../../../../events/eventBus.ts';
import type { ProductPackagingRepository } from '../packaging/repository.ts';
import type { ActivePackagingReferenceChecker } from '../packaging/service.ts';
import type { ProductRepository } from '../repository.ts';
import type {
  BarcodeListFilter,
  BarcodeListResult,
  ProductBarcodeRepository,
} from './repository.ts';

export interface BarcodeExecutionContext {
  readonly principal: AuthPrincipal;
  readonly targetTenantId: TenantId;
  readonly correlationId: string;
  readonly idempotencyKey?: string;
}

export interface BarcodeReactivateInput {
  readonly tenantId?: TenantId;
  readonly expectedVersion: number;
  readonly reason: string;
  /**
   * Optional explicit primary override upon reactivation.
   * When omitted, the barcode's preserved `isPrimary` flag is revalidated
   * against active primary uniqueness on its packaging.
   */
  readonly isPrimary?: boolean;
}

export interface BarcodeAuditEventPayload {
  readonly entityType: 'barcode';
  readonly entityId: BarcodeId;
  readonly productId: ProductId;
  readonly packagingId: PackagingId;
  readonly symbology: BarcodeSymbology;
  readonly value: string;
  readonly checkDigitVerified: boolean;
  readonly isPrimary: boolean;
  readonly lifecycleStatus: TaxonomyLifecycleStatus;
  readonly version: number;
  readonly summary: string;
  readonly changes: readonly TaxonomyFieldChange[];
}

export interface StrictBarcodeValidationResult {
  readonly symbology: BarcodeSymbology;
  readonly value: string;
  readonly checkDigitVerified: boolean;
  readonly normalizationApplied: 'none' | 'internal_ascii_uppercase';
}

export interface CachedBarcodeMutation {
  readonly requestHash: string;
  readonly record: ProductBarcodeRecord;
}

/**
 * EXPLICITLY NON-PRODUCTION single-process idempotency cache using unambiguous
 * JSON tuple keys to prevent delimiter collisions.
 */
export class InMemoryBarcodeIdempotencyStore {
  readonly isNonProductionStore = true as const;
  private readonly entries = new Map<string, CachedBarcodeMutation>();
  private readonly maxEntries: number;

  constructor(maxEntries = 5000) {
    this.maxEntries = maxEntries;
  }

  get(scopedKey: string): CachedBarcodeMutation | undefined {
    return this.entries.get(scopedKey);
  }

  set(scopedKey: string, value: CachedBarcodeMutation): void {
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

/**
 * Reusable adapter helper allowing `PackagingService` to block archival of any
 * packaging record still referenced by an active barcode.
 */
export function createBarcodePackagingReferenceChecker(
  barcodeRepository: ProductBarcodeRepository,
  additionalChecker?: ActivePackagingReferenceChecker,
): ActivePackagingReferenceChecker {
  return async (tenantId: TenantId, packagingId: PackagingId): Promise<boolean> => {
    const referencedByBarcode = await barcodeRepository.hasActivePackagingReference(
      tenantId,
      packagingId,
    );
    if (referencedByBarcode) {
      return true;
    }
    if (additionalChecker) {
      return additionalChecker(tenantId, packagingId);
    }
    return false;
  };
}

export interface BarcodeServiceOptions {
  readonly repository: ProductBarcodeRepository;
  readonly productRepository: ProductRepository;
  readonly packagingRepository: ProductPackagingRepository;
  readonly eventBus: DomainEventBus;
  readonly idempotencyStore?: InMemoryBarcodeIdempotencyStore;
  readonly clock?: () => Date;
  readonly idGenerator?: () => string;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const DIGITS_ONLY_PATTERN = /^\d+$/;
// Printable ASCII (0x20-0x7E) without leading/trailing whitespace.
const CODE128_PATTERN = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/;
// Printable non-whitespace ASCII (0x21-0x7E). Rejects control chars including FNC1/GS (0x1D).
const GS1_128_PATTERN = /^[\x21-\x7E]{1,80}$/;
// ASCII alphanumeric + ".", "_", "-", starting with alphanumeric, length 3-64.
const INTERNAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

const GTIN_LENGTHS: Readonly<Record<GtinSymbology, number>> = {
  [BarcodeSymbology.Ean8]: 8,
  [BarcodeSymbology.Ean13]: 13,
  [BarcodeSymbology.UpcA]: 12,
  [BarcodeSymbology.Itf14]: 14,
};

const IMMUTABLE_BARCODE_UPDATE_FIELDS = new Set<string>([
  'id',
  'productId',
  'packagingId',
  'symbology',
  'value',
  'checkDigitVerified',
  'lifecycleStatus',
  'version',
  'createdAt',
  'updatedAt',
  'createdBy',
  'updatedBy',
  'deactivatedAt',
  'deactivationReason',
]);

const BARCODE_COMPARED_FIELDS: readonly (keyof ProductBarcodeRecord)[] = [
  'isPrimary',
  'lifecycleStatus',
  'deactivatedAt',
  'deactivationReason',
];

function isGtinSymbology(symbology: BarcodeSymbology): symbology is GtinSymbology {
  return symbology in GTIN_LENGTHS;
}

function cloneBarcode(record: ProductBarcodeRecord): ProductBarcodeRecord {
  return Object.freeze({ ...record });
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

function validateExpectedVersion(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new TaxonomyError(
      TaxonomyErrorCode.ValidationError,
      'expectedVersion must be a positive integer.',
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

function computeBarcodeChanges(
  before: ProductBarcodeRecord,
  after: ProductBarcodeRecord,
): TaxonomyFieldChange[] {
  const changes: TaxonomyFieldChange[] = [];
  for (const field of BARCODE_COMPARED_FIELDS) {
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

/**
 * Pure, deterministic, symbology-specific barcode validator & canonicalizer.
 * NEVER blindly trims, uppercases, or numerically converts barcode strings.
 */
export function normalizeAndValidateBarcodeStrict(
  rawValue: unknown,
  rawSymbology: unknown,
): StrictBarcodeValidationResult {
  const symbology = assertValidSymbology(rawSymbology);

  if (typeof rawValue !== 'string') {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value must be a string (numeric coercion is prohibited).',
      { symbology },
    );
  }
  if (rawValue.length === 0) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value cannot be empty.',
      { symbology },
    );
  }
  if (CONTROL_CHAR_PATTERN.test(rawValue)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'Barcode value cannot contain control characters.',
      { symbology },
    );
  }

  if (isGtinSymbology(symbology)) {
    const expectedLength = GTIN_LENGTHS[symbology];
    if (!DIGITS_ONLY_PATTERN.test(rawValue)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        `${symbology} barcode must contain ASCII digits (0-9) only with no whitespace or separators.`,
        { symbology },
      );
    }
    if (rawValue.length !== expectedLength) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        `${symbology} barcode must be exactly ${expectedLength} digits (received ${rawValue.length}).`,
        { symbology, expectedLength, actualLength: rawValue.length },
      );
    }
    if (!validateGtinCheckDigit(rawValue, symbology)) {
      const expectedCheckDigit = computeGtinCheckDigit(rawValue.slice(0, -1));
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidCheckDigit,
        `Invalid ${symbology} GS1 Mod-10 check digit for "${rawValue}" (expected trailing digit "${expectedCheckDigit}").`,
        { symbology, expectedCheckDigit },
      );
    }
    return Object.freeze({
      symbology,
      value: rawValue,
      checkDigitVerified: true,
      normalizationApplied: 'none' as const,
    });
  }

  if (symbology === BarcodeSymbology.Code128) {
    if (rawValue.length > 80 || !CODE128_PATTERN.test(rawValue)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        'CODE128 barcode must be 1-80 printable ASCII characters (0x20-0x7E) without leading or trailing spaces.',
        { symbology },
      );
    }
    return Object.freeze({
      symbology,
      value: rawValue,
      checkDigitVerified: false,
      normalizationApplied: 'none' as const,
    });
  }

  if (symbology === BarcodeSymbology.Gs1_128) {
    if (!GS1_128_PATTERN.test(rawValue)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.InvalidBarcodeFormat,
        'GS1_128 barcode must be 1-80 printable non-whitespace ASCII characters (0x21-0x7E) without control characters.',
        { symbology },
      );
    }
    return Object.freeze({
      symbology,
      value: rawValue,
      checkDigitVerified: false,
      normalizationApplied: 'none' as const,
    });
  }

  // INTERNAL: explicit uppercase ASCII folding only, no trimming, leading zeros preserved.
  if (!INTERNAL_PATTERN.test(rawValue)) {
    throw new TaxonomyError(
      TaxonomyErrorCode.InvalidBarcodeFormat,
      'INTERNAL barcode must be 3-64 ASCII alphanumeric characters (may include ".", "_", "-"), starting with an alphanumeric character and containing no whitespace.',
      { symbology },
    );
  }
  const canonicalInternal = rawValue.toUpperCase();
  return Object.freeze({
    symbology,
    value: canonicalInternal,
    checkDigitVerified: false,
    normalizationApplied: 'internal_ascii_uppercase' as const,
  });
}

export class BarcodeService {
  private readonly repository: ProductBarcodeRepository;
  private readonly productRepository: ProductRepository;
  private readonly packagingRepository: ProductPackagingRepository;
  private readonly eventBus: DomainEventBus;
  private readonly idempotencyStore: InMemoryBarcodeIdempotencyStore;
  private readonly clock: () => Date;
  private readonly idGenerator: () => string;
  private readonly inFlight = new Map<
    string,
    { readonly requestHash: string; readonly promise: Promise<ProductBarcodeRecord> }
  >();

  constructor(options: BarcodeServiceOptions) {
    this.repository = options.repository;
    this.productRepository = options.productRepository;
    this.packagingRepository = options.packagingRepository;
    this.eventBus = options.eventBus;
    this.idempotencyStore = options.idempotencyStore ?? new InMemoryBarcodeIdempotencyStore();
    this.clock = options.clock ?? (() => new Date());
    this.idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  }

  private assertAuthorized(
    ctx: BarcodeExecutionContext,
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
    canonicalPayload: unknown,
    work: () => Promise<ProductBarcodeRecord>,
  ): Promise<ProductBarcodeRecord> {
    const scopedKey = JSON.stringify([tenantId, operation, idempotencyKey]);
    const requestHash = hashMutationPayload(targetId, canonicalPayload);

    const cached = this.idempotencyStore.get(scopedKey);
    if (cached) {
      if (cached.requestHash !== requestHash) {
        throw new TaxonomyError(
          TaxonomyErrorCode.IdempotencyConflict,
          'Idempotency key was already used with a different request payload.',
          { operation },
        );
      }
      return cloneBarcode(cached.record);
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
      return cloneBarcode(await pending.promise);
    }

    const promise = work();
    this.inFlight.set(scopedKey, { requestHash, promise });
    try {
      const result = await promise;
      this.idempotencyStore.set(scopedKey, { requestHash, record: result });
      return cloneBarcode(result);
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
    readonly record: ProductBarcodeRecord;
    readonly eventType: TaxonomyEventType;
    readonly summary: string;
    readonly changes: readonly TaxonomyFieldChange[];
  }): Promise<TaxonomyHistoryEntry> {
    const entry: TaxonomyHistoryEntry = {
      id: this.idGenerator(),
      tenantId: params.tenantId,
      entityType: 'barcode',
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

    const event: DomainEventEnvelope<TaxonomyEventType, BarcodeAuditEventPayload> = {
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
        entityType: 'barcode',
        entityId: params.record.id,
        productId: params.record.productId,
        packagingId: params.record.packagingId,
        symbology: params.record.symbology,
        value: params.record.value,
        checkDigitVerified: params.record.checkDigitVerified,
        isPrimary: params.record.isPrimary,
        lifecycleStatus: params.record.lifecycleStatus,
        version: params.record.version,
        summary: params.summary,
        changes: params.changes,
      },
    };

    await this.eventBus.publish(event);
    return stored;
  }

  private async assertActiveProductAndPackaging(
    tenantId: TenantId,
    productId: ProductId,
    packagingId: PackagingId,
  ) {
    const [product, packaging] = await Promise.all([
      this.productRepository.getById(tenantId, productId),
      this.packagingRepository.getById(tenantId, packagingId),
    ]);

    if (!product) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Product "${productId}" was not found in tenant scope.`,
      );
    }
    if (product.lifecycleStatus === ProductLifecycleStatus.Archived) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Archived product "${product.sku}" cannot accept active barcode assignments.`,
      );
    }
    if (!packaging) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${packagingId}" was not found in tenant scope.`,
      );
    }
    if (packaging.productId !== productId) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        `Packaging "${packaging.code}" belongs to product "${packaging.productId}", not "${productId}".`,
        { packagingProductId: packaging.productId, providedProductId: productId },
      );
    }
    if (packaging.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Archived packaging "${packaging.code}" cannot accept active barcode assignments.`,
      );
    }

    return { product, packaging };
  }

  // -------------------------------------------------------------------------
  // Registration, Queries & Lifecycle Operations
  // -------------------------------------------------------------------------

  async registerBarcode(
    ctx: BarcodeExecutionContext,
    rawInput: ProductBarcodeCreateInput,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Barcode registration input must be a plain object.',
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

    const productId = asProductId(safeValidateId(inputRecord.productId, 'productId'));
    const packagingId = asPackagingId(safeValidateId(inputRecord.packagingId, 'packagingId'));
    if (inputRecord.isPrimary !== undefined && typeof inputRecord.isPrimary !== 'boolean') {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'isPrimary must be a boolean.',
      );
    }
    const isPrimary = (inputRecord.isPrimary as boolean | undefined) ?? false;
    const validated = normalizeAndValidateBarcodeStrict(
      inputRecord.value,
      inputRecord.symbology,
    );

    const canonicalPayload = {
      productId,
      packagingId,
      symbology: validated.symbology,
      value: validated.value,
      isPrimary,
    };

    return this.executeIdempotent(
      auth.tenantId,
      'barcode:register',
      auth.idempotencyKey!,
      null,
      canonicalPayload,
      async () => {
        const { product, packaging } = await this.assertActiveProductAndPackaging(
          auth.tenantId,
          productId,
          packagingId,
        );

        const existing = await this.repository.getByCanonicalValue(
          auth.tenantId,
          validated.value,
        );
        if (existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DuplicateBarcode,
            `Barcode value "${validated.value}" is already registered in tenant scope (barcodeId="${existing.id}", status="${existing.lifecycleStatus}").`,
            {
              value: validated.value,
              existingBarcodeId: existing.id,
              existingLifecycleStatus: existing.lifecycleStatus,
            },
          );
        }

        const now = this.clock().toISOString();
        const record: ProductBarcodeRecord = {
          id: asBarcodeId(this.idGenerator()),
          tenantId: auth.tenantId,
          productId,
          packagingId,
          symbology: validated.symbology,
          value: validated.value,
          checkDigitVerified: validated.checkDigitVerified,
          isPrimary,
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
          eventType: TAXONOMY_EVENT_TYPES.BARCODE_REGISTERED,
          summary: `Registered ${created.symbology} barcode "${created.value}" for product ${product.sku} packaging ${packaging.code}.`,
          changes: [
            { field: 'productId', previousValue: null, nextValue: created.productId },
            { field: 'packagingId', previousValue: null, nextValue: created.packagingId },
            { field: 'symbology', previousValue: null, nextValue: created.symbology },
            { field: 'value', previousValue: null, nextValue: created.value },
            {
              field: 'checkDigitVerified',
              previousValue: null,
              nextValue: created.checkDigitVerified,
            },
            { field: 'isPrimary', previousValue: null, nextValue: created.isPrimary },
            { field: 'lifecycleStatus', previousValue: null, nextValue: created.lifecycleStatus },
          ],
        });

        return created;
      },
    );
  }

  async getBarcode(
    ctx: BarcodeExecutionContext,
    rawBarcodeId: string,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const barcodeId = asBarcodeId(safeValidateId(rawBarcodeId, 'barcodeId'));

    const record = await this.repository.getById(auth.tenantId, barcodeId);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Barcode "${barcodeId}" was not found in tenant scope.`,
      );
    }
    return record;
  }

  /**
   * Look up a barcode record (active OR inactive) by its symbology-validated
   * canonical value within the caller's tenant.
   */
  async getBarcodeByValue(
    ctx: BarcodeExecutionContext,
    rawValue: string,
    rawSymbology: BarcodeSymbology,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const validated = normalizeAndValidateBarcodeStrict(rawValue, rawSymbology);

    const record = await this.repository.getByCanonicalValue(auth.tenantId, validated.value);
    if (!record) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Barcode "${validated.value}" was not found in tenant scope.`,
      );
    }
    if (record.symbology !== validated.symbology) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        `Barcode "${validated.value}" is registered under symbology "${record.symbology}", not "${validated.symbology}".`,
        { storedSymbology: record.symbology, requestedSymbology: validated.symbology },
      );
    }
    return record;
  }

  /**
   * Operational scan lookup returning the active barcode, packaging record, and
   * direct authoritative `baseQtyPerPackage` ratio.
   */
  async lookupActiveBarcode(
    ctx: BarcodeExecutionContext,
    rawValue: string,
    rawSymbology: BarcodeSymbology,
  ): Promise<BarcodeLookupResult> {
    const record = await this.getBarcodeByValue(ctx, rawValue, rawSymbology);
    if (record.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Barcode "${record.value}" is inactive and cannot be used for active operational scans.`,
      );
    }
    const packaging = await this.packagingRepository.getById(record.tenantId, record.packagingId);
    if (!packaging) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Packaging "${record.packagingId}" referenced by barcode "${record.value}" was not found.`,
      );
    }
    if (packaging.lifecycleStatus !== TaxonomyLifecycleStatus.Active) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ArchivedReadOnly,
        `Packaging "${packaging.code}" referenced by barcode "${record.value}" is archived.`,
      );
    }
    return Object.freeze({
      barcode: record,
      productId: record.productId,
      packaging,
      directBaseQtyPerPackage: Object.freeze({ ...packaging.baseQtyPerPackage }),
    });
  }

  async listBarcodes(
    ctx: BarcodeExecutionContext,
    filter: BarcodeListFilter = {},
  ): Promise<BarcodeListResult> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    return this.repository.list(auth.tenantId, filter);
  }

  async getBarcodeHistory(
    ctx: BarcodeExecutionContext,
    rawBarcodeId: string,
  ): Promise<readonly TaxonomyHistoryEntry[]> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.READ, false);
    const barcodeId = asBarcodeId(safeValidateId(rawBarcodeId, 'barcodeId'));
    const existing = await this.repository.getById(auth.tenantId, barcodeId);
    if (!existing) {
      throw new TaxonomyError(
        TaxonomyErrorCode.NotFound,
        `Barcode "${barcodeId}" was not found in tenant scope.`,
      );
    }
    return this.repository.getHistory(auth.tenantId, barcodeId);
  }

  async updateBarcode(
    ctx: BarcodeExecutionContext,
    rawBarcodeId: string,
    rawInput: ProductBarcodeUpdateInput,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.WRITE, true);
    const barcodeId = asBarcodeId(safeValidateId(rawBarcodeId, 'barcodeId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Barcode update input must be a plain object.',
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
      if (IMMUTABLE_BARCODE_UPDATE_FIELDS.has(key)) {
        throw new TaxonomyError(
          TaxonomyErrorCode.ValidationError,
          `Field "${key}" is immutable and cannot be updated.`,
        );
      }
    }

    const expectedVersion = validateExpectedVersion(inputRecord.expectedVersion);

    if (!('isPrimary' in inputRecord) || typeof inputRecord.isPrimary !== 'boolean') {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'A boolean isPrimary value must be provided for barcode metadata update.',
      );
    }
    const nextIsPrimary = inputRecord.isPrimary as boolean;

    return this.executeIdempotent(
      auth.tenantId,
      'barcode:update',
      auth.idempotencyKey!,
      barcodeId,
      { expectedVersion, isPrimary: nextIsPrimary },
      async () => {
        const existing = await this.repository.getById(auth.tenantId, barcodeId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Barcode "${barcodeId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Inactive barcode "${existing.value}" is read-only; reactivate it before updating metadata.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }
        if (existing.isPrimary === nextIsPrimary) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ValidationError,
            'No effective changes detected for barcode update.',
          );
        }

        const now = this.clock().toISOString();
        const nextRecord: ProductBarcodeRecord = {
          ...existing,
          isPrimary: nextIsPrimary,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.update(
          auth.tenantId,
          barcodeId,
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
          eventType: TAXONOMY_EVENT_TYPES.BARCODE_UPDATED,
          summary: `Updated barcode "${updated.value}" metadata (isPrimary: ${existing.isPrimary} -> ${updated.isPrimary}).`,
          changes: computeBarcodeChanges(existing, updated),
        });

        return updated;
      },
    );
  }

  /**
   * Non-destructively deactivates a barcode while preserving its identity,
   * product/packaging association, reserved canonical value, and `isPrimary`
   * historical flag. Never silently promotes another barcode.
   */
  async deactivateBarcode(
    ctx: BarcodeExecutionContext,
    rawBarcodeId: string,
    rawInput: ProductBarcodeDeactivateInput,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const barcodeId = asBarcodeId(safeValidateId(rawBarcodeId, 'barcodeId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Barcode deactivation input must be a plain object.',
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
      'barcode:deactivate',
      auth.idempotencyKey!,
      barcodeId,
      { expectedVersion, reason },
      async () => {
        const existing = await this.repository.getById(auth.tenantId, barcodeId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Barcode "${barcodeId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Archived) {
          throw new TaxonomyError(
            TaxonomyErrorCode.ArchivedReadOnly,
            `Barcode "${existing.value}" is already inactive.`,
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
        const deactivatedRecord: ProductBarcodeRecord = {
          ...existing,
          lifecycleStatus: TaxonomyLifecycleStatus.Archived,
          deactivatedAt: now,
          deactivationReason: reason,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.deactivate(
          auth.tenantId,
          barcodeId,
          expectedVersion,
          deactivatedRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: updated,
          eventType: TAXONOMY_EVENT_TYPES.BARCODE_DEACTIVATED,
          summary: `Deactivated barcode "${updated.value}": ${reason}`,
          changes: computeBarcodeChanges(existing, updated),
        });

        return updated;
      },
    );
  }

  /**
   * Reactivates an inactive barcode after revalidating product/packaging active
   * status, tenant-wide canonical uniqueness, and active primary uniqueness.
   */
  async reactivateBarcode(
    ctx: BarcodeExecutionContext,
    rawBarcodeId: string,
    rawInput: BarcodeReactivateInput,
  ): Promise<ProductBarcodeRecord> {
    const auth = this.assertAuthorized(ctx, TAXONOMY_PERMISSIONS.LIFECYCLE, true);
    const barcodeId = asBarcodeId(safeValidateId(rawBarcodeId, 'barcodeId'));

    if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'Barcode reactivation input must be a plain object.',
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
    if (inputRecord.isPrimary !== undefined && typeof inputRecord.isPrimary !== 'boolean') {
      throw new TaxonomyError(
        TaxonomyErrorCode.ValidationError,
        'isPrimary must be a boolean when provided.',
      );
    }
    const requestedIsPrimary = inputRecord.isPrimary as boolean | undefined;

    return this.executeIdempotent(
      auth.tenantId,
      'barcode:reactivate',
      auth.idempotencyKey!,
      barcodeId,
      { expectedVersion, reason, ...(requestedIsPrimary !== undefined ? { isPrimary: requestedIsPrimary } : {}) },
      async () => {
        const existing = await this.repository.getById(auth.tenantId, barcodeId);
        if (!existing) {
          throw new TaxonomyError(
            TaxonomyErrorCode.NotFound,
            `Barcode "${barcodeId}" was not found in tenant scope.`,
          );
        }
        if (existing.lifecycleStatus === TaxonomyLifecycleStatus.Active) {
          throw new TaxonomyError(
            TaxonomyErrorCode.LifecycleBlocked,
            `Barcode "${existing.value}" is already active.`,
          );
        }
        if (existing.version !== expectedVersion) {
          throw new TaxonomyError(
            TaxonomyErrorCode.VersionConflict,
            `Expected version ${expectedVersion}, but current version is ${existing.version}.`,
            { expectedVersion, currentVersion: existing.version },
          );
        }

        await this.assertActiveProductAndPackaging(
          auth.tenantId,
          existing.productId,
          existing.packagingId,
        );

        const owner = await this.repository.getByCanonicalValue(auth.tenantId, existing.value);
        if (owner && owner.id !== existing.id) {
          throw new TaxonomyError(
            TaxonomyErrorCode.DuplicateBarcode,
            `Cannot reactivate barcode "${existing.value}" because another record ("${owner.id}") owns it.`,
            { value: existing.value, existingBarcodeId: owner.id },
          );
        }

        const nextIsPrimary = requestedIsPrimary ?? existing.isPrimary;
        const now = this.clock().toISOString();
        const reactivatedRecord: ProductBarcodeRecord = {
          ...existing,
          isPrimary: nextIsPrimary,
          lifecycleStatus: TaxonomyLifecycleStatus.Active,
          deactivatedAt: null,
          deactivationReason: null,
          version: existing.version + 1,
          updatedAt: now,
          updatedBy: auth.actorId,
        };

        const updated = await this.repository.reactivate(
          auth.tenantId,
          barcodeId,
          expectedVersion,
          reactivatedRecord,
        );

        await this.recordAudit({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          correlationId: auth.correlationId,
          idempotencyKey: auth.idempotencyKey!,
          occurredAt: now,
          record: updated,
          eventType: TAXONOMY_EVENT_TYPES.BARCODE_UPDATED,
          summary: `Reactivated barcode "${updated.value}": ${reason}`,
          changes: computeBarcodeChanges(existing, updated),
        });

        return updated;
      },
    );
  }
}
